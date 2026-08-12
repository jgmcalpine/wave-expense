import { randomUUID } from "node:crypto";
import type { AppConfig } from "./config.ts";
import { GatewayDatabase } from "./database.ts";
import { AppError } from "./errors.ts";
import type {
  CardRow,
  PaymentRow,
  PreparedSend,
  WalletEntry,
  WavelengthClient,
} from "./models.ts";
import { KeyedMutex } from "./mutex.ts";
import {
  hashCardToken,
  invoiceFingerprint,
  issueCardToken,
  safeEqual,
} from "./security.ts";
import { WavelengthApiError } from "./wavelength.ts";

type LogEvent = Record<string, unknown> & { event: string };

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

function positiveInteger(value: unknown, name: string): number {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number <= 0) {
    throw new AppError("INVALID_INPUT", `${name} must be a positive integer`);
  }
  return number;
}

function statusOf(card: CardRow, now = nowSeconds()): "ACTIVE" | "REVOKED" | "EXPIRED" {
  if (card.revoked_at) return "REVOKED";
  if (card.expires_at && card.expires_at <= now) return "EXPIRED";
  return "ACTIVE";
}

function paymentAgentPublic(payment: PaymentRow): Record<string, unknown> {
  return {
    id: payment.id,
    status: payment.status,
    amount_sat: payment.amount_sat,
    quoted_fee_sat: payment.quoted_fee_sat,
    reserved_sat: payment.reserved_sat,
    actual_fee_sat: payment.actual_fee_sat,
    actual_debit_sat: payment.actual_debit_sat,
    payment_type: "LIGHTNING_INVOICE",
    quote_status: payment.quote_status,
    description: payment.description,
    failure_reason: payment.failure_reason,
    invoice_fingerprint: payment.invoice_fingerprint,
    payment_hash: payment.payment_hash,
    created_at: payment.created_at,
    dispatched_at: payment.dispatched_at,
    completed_at: payment.completed_at,
    prepare_expires_at: payment.prepare_expires_at,
  };
}

function paymentOwnerPublic(payment: PaymentRow): Record<string, unknown> {
  return {
    ...paymentAgentPublic(payment),
    internal_settlement_rail: payment.internal_settlement_rail,
  };
}

function cardPublic(card: CardRow): Record<string, unknown> {
  const remaining = card.allowance_sat - card.spent_sat - card.reserved_pending_sat;
  return {
    id: card.id,
    name: card.name,
    allowance_sat: card.allowance_sat,
    per_payment_limit_sat: card.per_payment_limit_sat,
    spent_sat: card.spent_sat,
    reserved_pending_sat: card.reserved_pending_sat,
    remaining_sat: Math.max(0, remaining),
    allowed_payment_types: JSON.parse(card.allowed_payment_types),
    expires_at: card.expires_at,
    created_at: card.created_at,
    revoked_at: card.revoked_at,
    status: statusOf(card),
    unused_authority_sat: Math.max(0, card.allowance_sat - card.spent_sat - card.reserved_pending_sat),
  };
}

export class CardService {
  readonly db: GatewayDatabase;
  readonly wavelength: WavelengthClient;
  readonly config: AppConfig;
  private readonly pepper: string;
  private readonly ownerToken: string;
  private readonly locks = new KeyedMutex();
  private reconcileRunning = false;

  constructor(
    db: GatewayDatabase,
    wavelength: WavelengthClient,
    config: AppConfig,
    pepper: string,
    ownerToken: string,
  ) {
    this.db = db;
    this.wavelength = wavelength;
    this.config = config;
    this.pepper = pepper;
    this.ownerToken = ownerToken;
  }

  private log(event: LogEvent): void {
    console.log(JSON.stringify({ at: new Date().toISOString(), ...event }));
  }

  assertOwner(token: string | undefined): void {
    if (!token || !safeEqual(token, this.ownerToken)) {
      throw new AppError("OWNER_AUTH_REQUIRED", "Owner token is missing or invalid", 401);
    }
  }

  authenticate(rawToken: string | undefined, requireActive = false): CardRow {
    if (!rawToken || !rawToken.startsWith("wvc_")) {
      throw new AppError("CARD_AUTH_REQUIRED", "Card token is missing or invalid", 401);
    }
    const card = this.db.cardByTokenHash(hashCardToken(rawToken, this.pepper));
    if (!card) throw new AppError("CARD_AUTH_REQUIRED", "Card token is missing or invalid", 401);
    if (requireActive) this.assertCardActive(card);
    return card;
  }

  private assertCardActive(card: CardRow): void {
    const status = statusOf(card);
    if (status === "REVOKED") throw new AppError("CARD_REVOKED", "Card has been revoked", 403);
    if (status === "EXPIRED") throw new AppError("CARD_EXPIRED", "Card has expired", 403);
  }

  private releaseReservation(payment: PaymentRow, status: "FAILED" | "CANCELLED", reason: string): void {
    this.db.transaction(() => {
      const current = this.db.paymentById(payment.id);
      if (!current || !["RESERVED", "DISPATCHING", "PENDING", "PENDING_UNKNOWN"].includes(current.status)) {
        return;
      }
      this.db.db
        .prepare(
          "UPDATE cards SET reserved_pending_sat = reserved_pending_sat - ? WHERE id = ?",
        )
        .run(current.reserved_sat, current.card_id);
      this.db.db
        .prepare(
          "UPDATE payments SET status = ?, failure_reason = ?, completed_at = ? WHERE id = ?",
        )
        .run(status, reason, nowSeconds(), current.id);
    });
    this.log({ event: status === "FAILED" ? "payment_failed" : "payment_cancelled", payment_id: payment.id, card_id: payment.card_id, reason });
  }

  cleanupExpired(now = nowSeconds()): void {
    const expired = this.db.cards().filter((card) => statusOf(card, now) === "EXPIRED");
    for (const card of expired) {
      const firstNotice = this.db.db
        .prepare("INSERT OR IGNORE INTO card_events (card_id, event, created_at) VALUES (?, 'card_expired', ?)")
        .run(card.id, now);
      const prepared = this.db
        .paymentsForCard(card.id)
        .filter((payment) => payment.status === "RESERVED");
      for (const payment of prepared) this.releaseReservation(payment, "CANCELLED", "card expired before dispatch");
      if (firstNotice.changes === 1) this.log({ event: "card_expired", card_id: card.id });
    }
    const expiredPrepares = this.db.db
      .prepare("SELECT * FROM payments WHERE status = 'RESERVED' AND prepare_expires_at <= ?")
      .all(now) as PaymentRow[];
    for (const payment of expiredPrepares) {
      this.releaseReservation(payment, "CANCELLED", "payment preparation expired");
    }
  }

  async createCard(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    this.cleanupExpired();
    const name = String(input.name || "").trim();
    if (name.length < 2 || name.length > 80) {
      throw new AppError("INVALID_INPUT", "Card name must be 2–80 characters");
    }
    const allowanceSat = positiveInteger(input.allowance_sat, "allowance_sat");
    const perPaymentLimitSat = positiveInteger(
      input.per_payment_limit_sat,
      "per_payment_limit_sat",
    );
    if (perPaymentLimitSat > allowanceSat) {
      throw new AppError("INVALID_INPUT", "Per-payment limit cannot exceed allowance");
    }
    let expiresAt: number | null = null;
    if (input.expires_at) {
      expiresAt = positiveInteger(input.expires_at, "expires_at");
      if (expiresAt <= nowSeconds()) throw new AppError("INVALID_INPUT", "Expiry must be in the future");
    } else if (input.ttl_seconds) {
      expiresAt = nowSeconds() + positiveInteger(input.ttl_seconds, "ttl_seconds");
    }

    return this.locks.run("__treasury_card_allocation__", async () => {
      const balance = await this.wavelength.balance();
      const cards = this.db.cards();
      const delegated = cards
        .filter((card) => statusOf(card) === "ACTIVE")
        .reduce(
          (sum, card) =>
            sum + card.allowance_sat - card.spent_sat - card.reserved_pending_sat,
          0,
        );
      const pending = cards.reduce((sum, card) => sum + card.reserved_pending_sat, 0);
      const treasuryCapacity = balance.confirmedSat + balance.pendingOutSat;
      if (allowanceSat > Math.max(0, treasuryCapacity - delegated - pending)) {
        throw new AppError(
          "TREASURY_ALLOWANCE_UNAVAILABLE",
          "Allowance exceeds unallocated treasury capacity",
          409,
        );
      }

      const token = issueCardToken();
      const cardId = randomUUID();
      const createdAt = nowSeconds();
      this.db.db
        .prepare(`
          INSERT INTO cards (
            id, name, token_hash, allowance_sat, per_payment_limit_sat,
            allowed_payment_types, expires_at, created_at
          ) VALUES (?, ?, ?, ?, ?, '["lightning_invoice"]', ?, ?)
        `)
        .run(
          cardId,
          name,
          hashCardToken(token, this.pepper),
          allowanceSat,
          perPaymentLimitSat,
          expiresAt,
          createdAt,
        );
      this.log({ event: "card_created", card_id: cardId, allowance_sat: allowanceSat });
      return { card: cardPublic(this.db.cardById(cardId)!), token };
    });
  }

  agentMe(card: CardRow): Record<string, unknown> {
    this.cleanupExpired();
    return { card: cardPublic(this.db.cardById(card.id)!) };
  }

  agentActivity(card: CardRow): Record<string, unknown> {
    return {
      payments: this.db.paymentsForCard(card.id).map(paymentAgentPublic),
    };
  }

  private validateQuoteEconomics(quote: PreparedSend): void {
    const credit = quote.creditPreview;
    const hasCreditCommitment = Boolean(
      credit &&
        (credit.mustUseCredit ||
          credit.creditAppliedSat > 0 ||
          credit.creditShortfallSat > 0 ||
          credit.creditTopupSat > 0),
    );
    if (quote.rail === "CREDIT" || quote.rail === "MIXED" || hasCreditCommitment) {
      throw new AppError(
        "UNPROVEN_CREDIT_ECONOMICS",
        "The BOLT11 destination is allowed, but this quote uses Wavelength credit economics that v1 cannot yet account for safely",
        409,
      );
    }
    if (quote.quoteStatus !== "COMPLETE" || !quote.feeKnown || !quote.totalOutflowKnown) {
      throw new AppError(
        "INCOMPLETE_QUOTE",
        "A complete Wavelength amount-and-fee quote is required before reserving card budget",
      );
    }
    if (
      !Number.isSafeInteger(quote.amountSat) ||
      !Number.isSafeInteger(quote.expectedFeeSat) ||
      !Number.isSafeInteger(quote.expectedTotalOutflowSat) ||
      quote.amountSat <= 0 ||
      quote.expectedFeeSat < 0 ||
      quote.expectedTotalOutflowSat !== quote.amountSat + quote.expectedFeeSat
    ) {
      throw new AppError("INVALID_WAVELENGTH_QUOTE", "Wavelength returned an inconsistent quote", 502);
    }
  }

  async preparePayment(card: CardRow, input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const current = this.db.cardById(card.id)!;
    this.assertCardActive(current);
    const invoice = String(input.invoice || "").trim();
    if (!/^ln(bc|tb|bcrt|sb)/i.test(invoice) || invoice.length > 5000) {
      throw new AppError("INVALID_INVOICE", "An amount-bearing BOLT11 invoice is required");
    }
    const note = String(input.note || `agent-card:${card.id}`).slice(0, 120);

    const discoveryQuote = await this.wavelength.prepareSend(invoice, note, 0);
    this.validateQuoteEconomics(discoveryQuote);
    const remaining = current.allowance_sat - current.spent_sat - current.reserved_pending_sat;
    const debitCeiling = Math.min(current.per_payment_limit_sat, remaining);
    if (discoveryQuote.expectedTotalOutflowSat > current.per_payment_limit_sat) {
      throw new AppError(
        "PER_PAYMENT_LIMIT_EXCEEDED",
        "Invoice principal plus quoted fee exceeds this card's per-payment limit",
        409,
      );
    }
    if (discoveryQuote.expectedTotalOutflowSat > remaining) {
      throw new AppError(
        "ALLOWANCE_EXCEEDED",
        "Invoice principal plus quoted fee exceeds this card's remaining allowance",
        409,
      );
    }
    const maxFeeSat = debitCeiling - discoveryQuote.amountSat;
    if (discoveryQuote.expectedFeeSat > maxFeeSat) {
      throw new AppError("FEE_LIMIT_EXCEEDED", "Quoted fee would exceed this card's debit limit", 409);
    }

    // Bind the Wavelength intent to an explicit fee ceiling derived from card policy.
    const quote = await this.wavelength.prepareSend(invoice, note, maxFeeSat);
    this.validateQuoteEconomics(quote);
    if (
      quote.amountSat !== discoveryQuote.amountSat ||
      quote.expectedTotalOutflowSat > debitCeiling
    ) {
      throw new AppError("QUOTE_CHANGED", "Wavelength quote changed while applying the card fee cap", 409);
    }

    const paymentId = randomUUID();
    const createdAt = nowSeconds();
    this.db.transaction(() => {
      const update = this.db.db
        .prepare(`
          UPDATE cards
          SET reserved_pending_sat = reserved_pending_sat + ?
          WHERE id = ?
            AND revoked_at IS NULL
            AND (expires_at IS NULL OR expires_at > ?)
            AND allowance_sat - spent_sat - reserved_pending_sat >= ?
            AND per_payment_limit_sat >= ?
        `)
        .run(
          quote.expectedTotalOutflowSat,
          current.id,
          createdAt,
          quote.expectedTotalOutflowSat,
          quote.expectedTotalOutflowSat,
        );
      if (update.changes !== 1) {
        throw new AppError("ALLOWANCE_RACE_LOST", "Card budget was reserved by another request", 409);
      }
      this.db.db
        .prepare(`
          INSERT INTO payments (
            id, card_id, status, invoice_fingerprint, invoice, payment_hash,
            wavelength_intent_id, amount_sat, quoted_fee_sat, reserved_sat,
            internal_settlement_rail, quote_status, description, created_at, prepare_expires_at
          ) VALUES (?, ?, 'RESERVED', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          paymentId,
          current.id,
          invoiceFingerprint(invoice),
          invoice,
          quote.paymentHash || null,
          quote.sendIntentId,
          quote.amountSat,
          quote.expectedFeeSat,
          quote.expectedTotalOutflowSat,
          quote.rail,
          quote.quoteStatus,
          quote.invoiceDescription || null,
          createdAt,
          quote.expiresAtUnix,
        );
    });
    this.log({ event: "payment_prepared", card_id: card.id, payment_id: paymentId, amount_sat: quote.amountSat, reserved_sat: quote.expectedTotalOutflowSat, internal_settlement_rail: quote.rail });
    return {
      payment: paymentAgentPublic(this.db.paymentById(paymentId)!),
      quote: {
        amount_sat: quote.amountSat,
        expected_fee_sat: quote.expectedFeeSat,
        expected_total_outflow_sat: quote.expectedTotalOutflowSat,
        payment_type: "LIGHTNING_INVOICE",
        quote_status: quote.quoteStatus,
        expires_at: quote.expiresAtUnix,
        destination_summary: quote.destinationSummary,
      },
    };
  }

  private applyEntry(payment: PaymentRow, entry: WalletEntry): void {
    if (entry.status === "FAILED") {
      this.releaseReservation(payment, "FAILED", entry.failureReason || entry.failureCode || "Wavelength payment failed");
      return;
    }
    if (entry.status !== "COMPLETE") {
      this.db.db
        .prepare(`
          UPDATE payments SET status = 'PENDING', wavelength_entry_id = ?,
            actual_fee_sat = ?, failure_reason = NULL
          WHERE id = ?
        `)
        .run(entry.id, entry.feeSat, payment.id);
      return;
    }

    // For v0.1.1 invoice sends WalletEntry.amount_sat may be the signed
    // negotiated outflow and already include fee. Reconstruct the card debit
    // from the immutable invoice principal plus the durable fee so the fee is
    // neither omitted nor counted twice.
    const actualDebit = payment.amount_sat + Math.abs(entry.feeSat);
    this.db.transaction(() => {
      const current = this.db.paymentById(payment.id);
      if (!current || current.status === "COMPLETE") return;
      const update = this.db.db
        .prepare(`
          UPDATE cards
          SET reserved_pending_sat = reserved_pending_sat - ?, spent_sat = spent_sat + ?
          WHERE id = ? AND spent_sat + reserved_pending_sat - ? + ? <= allowance_sat
        `)
        .run(current.reserved_sat, actualDebit, current.card_id, current.reserved_sat, actualDebit);
      if (update.changes !== 1) {
        throw new Error(`Critical card policy reconciliation breach for payment ${current.id}`);
      }
      this.db.db
        .prepare(`
          UPDATE payments SET status = 'COMPLETE', wavelength_entry_id = ?,
            actual_fee_sat = ?, actual_debit_sat = ?, completed_at = ?, failure_reason = NULL
          WHERE id = ?
        `)
        .run(entry.id, Math.abs(entry.feeSat), actualDebit, nowSeconds(), current.id);
    });
    this.log({ event: "payment_completed", card_id: payment.card_id, payment_id: payment.id, actual_debit_sat: actualDebit });
  }

  async pay(card: CardRow, paymentId: string): Promise<Record<string, unknown>> {
    return this.locks.run(card.id, async () => {
      const currentCard = this.db.cardById(card.id)!;
      this.assertCardActive(currentCard);
      const payment = this.db.paymentById(paymentId);
      if (!payment || payment.card_id !== card.id) {
        throw new AppError("PAYMENT_NOT_FOUND", "Payment preparation was not found", 404);
      }
      if (payment.status !== "RESERVED") {
        throw new AppError("PAYMENT_NOT_DISPATCHABLE", `Payment is already ${payment.status}`, 409);
      }
      if (payment.prepare_expires_at <= nowSeconds()) {
        this.releaseReservation(payment, "CANCELLED", "payment preparation expired");
        throw new AppError("PREPARATION_EXPIRED", "Payment preparation has expired", 409);
      }
      this.db.db
        .prepare("UPDATE payments SET status = 'DISPATCHING', dispatched_at = ? WHERE id = ?")
        .run(nowSeconds(), payment.id);
      this.log({ event: "payment_dispatched", card_id: card.id, payment_id: payment.id });
      try {
        // The card lock stays held until the daemon accepts/rejects dispatch. Revocation waits,
        // so anything it later reports as pending was already submitted before revocation.
        const result = await this.wavelength.send(payment.wavelength_intent_id!);
        const refreshed = this.db.paymentById(payment.id)!;
        this.db.db
          .prepare("UPDATE payments SET wavelength_entry_id = ? WHERE id = ?")
          .run(result.entry.id || null, payment.id);
        this.applyEntry(refreshed, result.entry);
      } catch (error) {
        if (error instanceof WavelengthApiError && error.dispatchKnownNotStarted) {
          this.releaseReservation(payment, "FAILED", error.message);
        } else {
          this.db.db
            .prepare(
              "UPDATE payments SET status = 'PENDING_UNKNOWN', failure_reason = ? WHERE id = ?",
            )
            .run("Dispatch response was lost; reservation retained pending durable reconciliation", payment.id);
        }
        throw error;
      }
      return { payment: paymentAgentPublic(this.db.paymentById(payment.id)!) };
    });
  }

  async revokeCard(cardId: string): Promise<Record<string, unknown>> {
    return this.locks.run(cardId, async () => {
      const card = this.db.cardById(cardId);
      if (!card) throw new AppError("CARD_NOT_FOUND", "Card was not found", 404);
      if (!card.revoked_at) {
        this.db.db.prepare("UPDATE cards SET revoked_at = ? WHERE id = ?").run(nowSeconds(), cardId);
        for (const payment of this.db.paymentsForCard(cardId)) {
          if (payment.status === "RESERVED") {
            this.releaseReservation(payment, "CANCELLED", "card revoked before dispatch");
          }
        }
        this.log({ event: "card_revoked", card_id: cardId });
      }
      return this.cardDetail(cardId);
    });
  }

  cardDetail(cardId: string): Record<string, unknown> {
    this.cleanupExpired();
    const card = this.db.cardById(cardId);
    if (!card) throw new AppError("CARD_NOT_FOUND", "Card was not found", 404);
    return {
      card: cardPublic(card),
      payments: this.db.paymentsForCard(cardId).map(paymentOwnerPublic),
    };
  }

  async overview(): Promise<Record<string, unknown>> {
    this.cleanupExpired();
    const balance = await this.wavelength.balance();
    const cards = this.db.cards();
    const delegated = cards
      .filter((card) => statusOf(card) === "ACTIVE")
      .reduce(
        (sum, card) =>
          sum + Math.max(0, card.allowance_sat - card.spent_sat - card.reserved_pending_sat),
        0,
      );
    const pending = cards.reduce((sum, card) => sum + card.reserved_pending_sat, 0);
    const treasuryCapacity = balance.confirmedSat + balance.pendingOutSat;
    return {
      network: this.config.network.toUpperCase(),
      network_warning: this.config.network === "mainnet" ? "REAL FUNDS — MAINNET" : "TEST COINS — SIGNET",
      treasury: {
        confirmed_sat: balance.confirmedSat,
        pending_in_sat: balance.pendingInSat,
        pending_out_sat: balance.pendingOutSat,
        accounting_capacity_sat: treasuryCapacity,
        delegated_sat: delegated,
        gateway_pending_sat: pending,
        unallocated_sat: Math.max(0, treasuryCapacity - delegated - pending),
      },
      cards: cards.map(cardPublic),
      delegation_boundary: "Allowances are enforced by this gateway, not by individual VTXOs.",
    };
  }

  async xray(): Promise<Record<string, unknown>> {
    const [status, balance, vtxos, activity] = await Promise.all([
      this.wavelength.status(),
      this.wavelength.balance(),
      this.wavelength.listVtxos(),
      this.wavelength.listActivity(),
    ]);
    const latestAgentPayment = this.db.db
      .prepare("SELECT * FROM payments WHERE dispatched_at IS NOT NULL ORDER BY dispatched_at DESC LIMIT 1")
      .get() as PaymentRow | undefined;
    return {
      network: this.config.network.toUpperCase(),
      daemon: status,
      balance,
      vtxos,
      vtxo_total_sat: vtxos.reduce((sum, vtxo) => sum + vtxo.amountSat, 0),
      latest_agent_payment: latestAgentPayment ? paymentOwnerPublic(latestAgentPayment) : null,
      latest_wavelength_activity: activity[0] || null,
      flow: ["Owner-controlled keys", "Ark-backed VTXOs", "Wavelength swap", "Lightning", "BOLT11 recipient"],
      user_managed_lightning_channels: "None required by this wallet architecture",
      card_vtxo_mapping: "None — cards are application accounting boundaries",
    };
  }

  exitPlan(outpoint: string): Promise<Record<string, unknown>> {
    if (!/^[0-9a-f]{64}:\d+$/i.test(outpoint)) {
      throw new AppError("INVALID_OUTPOINT", "A txid:index VTXO outpoint is required");
    }
    return this.wavelength.getExitPlan([outpoint]);
  }

  async reconcile(): Promise<void> {
    if (this.reconcileRunning) return;
    this.reconcileRunning = true;
    try {
      this.cleanupExpired();
      const unsettled = this.db.unsettledPayments();
      if (!unsettled.length) return;
      const entries = await this.wavelength.listActivity();
      for (const payment of unsettled) {
        const entry = entries.find(
          (candidate) =>
            (payment.wavelength_entry_id && candidate.id === payment.wavelength_entry_id) ||
            (payment.payment_hash && candidate.paymentHash === payment.payment_hash) ||
            (payment.payment_hash && candidate.id === payment.payment_hash),
        );
        if (entry) this.applyEntry(payment, entry);
      }
    } finally {
      this.reconcileRunning = false;
    }
  }
}
