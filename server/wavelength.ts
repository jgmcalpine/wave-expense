import { readFileSync } from "node:fs";
import type {
  PreparedSend,
  SendResult,
  Vtxo,
  WalletBalance,
  WalletEntry,
  WavelengthClient,
} from "./models.ts";

export class WavelengthApiError extends Error {
  readonly httpStatus: number;
  readonly grpcCode?: number;
  readonly dispatchKnownNotStarted: boolean;

  constructor(message: string, httpStatus: number, grpcCode?: number) {
    super(message);
    this.name = "WavelengthApiError";
    this.httpStatus = httpStatus;
    this.grpcCode = grpcCode;
    // Only explicit request/auth/precondition failures prove that Send never
    // started. Server and transport failures are ambiguous and must remain
    // reserved until durable activity reconciliation resolves them.
    const nonDispatchGrpcCodes = new Set([3, 5, 7, 9, 16]);
    const nonDispatchHttpStatuses = new Set([400, 401, 403, 404, 422]);
    this.dispatchKnownNotStarted = grpcCode === undefined
      ? nonDispatchHttpStatuses.has(httpStatus)
      : nonDispatchGrpcCodes.has(grpcCode);
  }
}

function integer(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number.parseInt(String(value || "0"), 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

function compactEnum(value: unknown, prefix: string): string {
  return String(value || "UNSPECIFIED").replace(prefix, "");
}

function normalizeEntry(raw: Record<string, any>): WalletEntry {
  const progress = raw.progress || {};
  return {
    id: String(raw.id || ""),
    kind: compactEnum(raw.kind, "ENTRY_KIND_"),
    status: compactEnum(raw.status, "ENTRY_STATUS_") as WalletEntry["status"],
    amountSat: integer(raw.amount_sat),
    feeSat: Math.abs(integer(raw.fee_sat)),
    counterparty: String(raw.counterparty || ""),
    note: String(raw.note || ""),
    failureReason: String(raw.failure_reason || ""),
    failureCode: compactEnum(raw.failure_code, "ENTRY_FAILURE_CODE_"),
    phase: compactEnum(progress.phase, "WALLET_ENTRY_PHASE_"),
    phaseLabel: String(progress.phase_label || ""),
    paymentHash: String(progress.payment_hash || raw.request?.lightning_invoice?.payment_hash || ""),
    updatedAtUnix: integer(raw.updated_at_unix),
  };
}

export class RestWavelengthClient implements WavelengthClient {
  private readonly apiUrl: string;
  private readonly macaroonPath: string;

  constructor(apiUrl: string, macaroonPath: string) {
    this.apiUrl = apiUrl;
    this.macaroonPath = macaroonPath;
  }

  private async post(route: string, body: Record<string, unknown>): Promise<any> {
    const macaroon = readFileSync(this.macaroonPath).toString("hex");
    let response: Response;
    try {
      response = await fetch(`${this.apiUrl}${route}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          macaroon,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      throw new Error(`Wavelength transport unavailable: ${(error as Error).message}`);
    }
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new WavelengthApiError(
        String(payload.message || `Wavelength HTTP ${response.status}`),
        response.status,
        typeof payload.code === "number" ? payload.code : undefined,
      );
    }
    return payload;
  }

  status(): Promise<Record<string, unknown>> {
    return this.post("/v1/wallet/status", {});
  }

  async balance(): Promise<WalletBalance> {
    const raw = await this.post("/v1/wallet/balance", {});
    return {
      confirmedSat: integer(raw.confirmed_sat),
      pendingInSat: integer(raw.pending_in_sat),
      pendingOutSat: integer(raw.pending_out_sat),
      creditAvailableSat: integer(raw.credit_available_sat),
      creditReservedSat: integer(raw.credit_reserved_sat),
    };
  }

  async prepareSend(invoice: string, note: string, maxFeeSat = 0): Promise<PreparedSend> {
    const raw = await this.post("/v1/wallet/prepare-send", {
      invoice,
      note,
      max_fee_sat: String(maxFeeSat),
    });
    const credit = raw.credit_preview;
    return {
      sendIntentId: String(raw.send_intent_id || ""),
      amountSat: integer(raw.amount_sat),
      expectedFeeSat: integer(raw.expected_fee_sat),
      feeKnown: Boolean(raw.fee_known),
      expectedTotalOutflowSat: integer(raw.expected_total_outflow_sat),
      totalOutflowKnown: Boolean(raw.total_outflow_known),
      rail: compactEnum(raw.rail, "SEND_RAIL_"),
      quoteStatus: compactEnum(raw.quote_status, "SEND_QUOTE_STATUS_"),
      destinationSummary: String(raw.destination_summary || ""),
      invoiceDescription: String(raw.invoice_description || ""),
      paymentHash: String(raw.payment_hash || ""),
      expiresAtUnix: integer(raw.expires_at_unix),
      warning: String(raw.warning || ""),
      creditPreview: credit
        ? {
            mustUseCredit: Boolean(credit.must_use_credit),
            creditAppliedSat: integer(credit.credit_applied_sat),
            creditShortfallSat: integer(credit.credit_shortfall_sat),
            creditTopupSat: integer(credit.credit_topup_sat),
            arkFundingSat: integer(credit.ark_funding_sat),
          }
        : null,
    };
  }

  async send(sendIntentId: string): Promise<SendResult> {
    const raw = await this.post("/v1/wallet/send", { send_intent_id: sendIntentId });
    return {
      entry: normalizeEntry(raw.entry || {}),
      actualAmountSat: integer(raw.actual_amount_sat),
    };
  }

  async listActivity(): Promise<WalletEntry[]> {
    const raw = await this.post("/v1/wallet/list", {
      view: "LIST_VIEW_ACTIVITY",
      limit: 1000,
    });
    return (raw.activity?.entries || []).map(normalizeEntry);
  }

  async listVtxos(): Promise<Vtxo[]> {
    const raw = await this.post("/v1/wallet/list", {
      view: "LIST_VIEW_VTXOS",
      limit: 1000,
    });
    return (raw.vtxos?.vtxos || []).map((vtxo: Record<string, unknown>) => ({
      outpoint: String(vtxo.outpoint || ""),
      amountSat: integer(vtxo.amount_sat),
      status: String(vtxo.status || ""),
      batchExpiry: integer(vtxo.batch_expiry),
      relativeExpiry: integer(vtxo.relative_expiry),
      commitmentTxid: String(vtxo.commitment_txid || ""),
    }));
  }

  getExitPlan(outpoints: string[]): Promise<Record<string, unknown>> {
    return this.post("/v1/wallet/exit-plan", { outpoints, conf_target: 0 });
  }
}
