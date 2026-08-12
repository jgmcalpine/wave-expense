import type { AppConfig } from "../server/config.ts";
import { GatewayDatabase } from "../server/database.ts";
import type {
  PreparedSend,
  SendResult,
  Vtxo,
  WalletBalance,
  WalletEntry,
  WavelengthClient,
} from "../server/models.ts";
import { CardService } from "../server/service.ts";
import { WavelengthApiError } from "../server/wavelength.ts";

export class MockWavelength implements WavelengthClient {
  walletBalance: WalletBalance = {
    confirmedSat: 10_000,
    pendingInSat: 0,
    pendingOutSat: 0,
    creditAvailableSat: 0,
    creditReservedSat: 0,
  };
  entries: WalletEntry[] = [];
  vtxos: Vtxo[] = [{ outpoint: `${"a".repeat(64)}:0`, amountSat: 10_000, status: "live", batchExpiry: 100, relativeExpiry: 10, commitmentTxid: "b".repeat(64) }];
  prepareCalls = 0;
  sendCalls = 0;
  sendMode: "complete" | "pending" | "failed" | "api-error" = "complete";
  sendError: Error | null = null;
  rail = "LIGHTNING";
  quotedFeeSat = 1;
  totalOutflowSat: number | null = null;
  creditPreview: PreparedSend["creditPreview"] = null;
  private intents = new Map<string, { amount: number; fee: number; hash: string }>();

  status(): Promise<Record<string, unknown>> {
    return Promise.resolve({ ready: true, wallet_unlocked: true, network: "signet" });
  }

  balance(): Promise<WalletBalance> {
    return Promise.resolve({ ...this.walletBalance });
  }

  async prepareSend(invoice: string, _note: string, maxFeeSat = 0): Promise<PreparedSend> {
    this.prepareCalls += 1;
    await new Promise((resolve) => setImmediate(resolve));
    const amount = Number(invoice.match(/lnsb(\d+)/i)?.[1] || 50);
    const fee = this.quotedFeeSat;
    if (maxFeeSat > 0 && fee > maxFeeSat) throw new WavelengthApiError("fee cap", 400, 3);
    const hash = `hash-${invoice}`;
    const intent = `intent-${this.prepareCalls}`;
    this.intents.set(intent, { amount, fee, hash });
    return {
      sendIntentId: intent,
      amountSat: amount,
      expectedFeeSat: fee,
      feeKnown: true,
      expectedTotalOutflowSat: this.totalOutflowSat ?? amount + fee,
      totalOutflowKnown: true,
      rail: this.rail,
      quoteStatus: "COMPLETE",
      destinationSummary: "Lightning invoice",
      invoiceDescription: "test invoice",
      paymentHash: hash,
      expiresAtUnix: Math.floor(Date.now() / 1000) + 300,
      warning: "",
      creditPreview: this.creditPreview,
    };
  }

  send(intent: string): Promise<SendResult> {
    this.sendCalls += 1;
    if (this.sendError) return Promise.reject(this.sendError);
    if (this.sendMode === "api-error") {
      return Promise.reject(new WavelengthApiError("intent rejected", 400, 3));
    }
    const quote = this.intents.get(intent)!;
    const status = this.sendMode === "complete" ? "COMPLETE" : this.sendMode === "failed" ? "FAILED" : "PENDING";
    const entry: WalletEntry = {
      id: quote.hash,
      kind: "SEND",
      status,
      // Match v0.1.1's durable Lightning entry: the signed swap outflow can
      // already include the fee while feeSat exposes its display breakdown.
      amountSat: -(quote.amount + quote.fee),
      feeSat: quote.fee,
      counterparty: "lnsb…",
      note: "",
      failureReason: status === "FAILED" ? "mock failure" : "",
      failureCode: status === "FAILED" ? "FAILED" : "UNSPECIFIED",
      phase: status === "COMPLETE" ? "CONFIRMED" : "SETTLING",
      phaseLabel: status.toLowerCase(),
      paymentHash: quote.hash,
      updatedAtUnix: Math.floor(Date.now() / 1000),
    };
    this.entries.unshift(entry);
    return Promise.resolve({ entry, actualAmountSat: quote.amount });
  }

  listActivity(): Promise<WalletEntry[]> {
    return Promise.resolve(this.entries.map((entry) => ({ ...entry })));
  }

  listVtxos(): Promise<Vtxo[]> {
    return Promise.resolve(this.vtxos.map((vtxo) => ({ ...vtxo })));
  }

  getExitPlan(outpoints: string[]): Promise<Record<string, unknown>> {
    return Promise.resolve({ can_start: true, plans: outpoints.map((outpoint) => ({ outpoint, can_start: true })) });
  }

  completePending(): void {
    this.entries = this.entries.map((entry) => ({ ...entry, status: "COMPLETE", phase: "CONFIRMED", phaseLabel: "confirmed" }));
  }
}

export function testConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    network: "signet",
    allowMainnet: false,
    host: "127.0.0.1",
    port: 0,
    wavelengthApiUrl: "http://127.0.0.1:11031",
    wavelengthMacaroonPath: "/tmp/test-signet/admin.macaroon",
    gatewayDataDir: "/tmp/test-signet/gateway",
    dbPath: ":memory:",
    reconcileIntervalMs: 2_000,
    ...overrides,
  };
}

export function makeService(mock = new MockWavelength()): { service: CardService; mock: MockWavelength; db: GatewayDatabase } {
  const db = new GatewayDatabase(":memory:");
  const service = new CardService(db, mock, testConfig(), "test-pepper-that-is-long-enough", "test-owner-token-that-is-long-enough");
  return { service, mock, db };
}

export async function makeCard(
  service: CardService,
  name = "Research Agent",
  allowance = 1_000,
  limit = 300,
): Promise<{ card: any; token: string }> {
  return (await service.createCard({ name, allowance_sat: allowance, per_payment_limit_sat: limit, ttl_seconds: 3600 })) as any;
}
