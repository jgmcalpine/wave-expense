export type Network = "signet" | "mainnet";
export type PaymentStatus =
  | "RESERVED"
  | "DISPATCHING"
  | "PENDING"
  | "PENDING_UNKNOWN"
  | "COMPLETE"
  | "FAILED"
  | "CANCELLED";

export interface CardRow {
  id: string;
  name: string;
  token_hash: string;
  allowance_sat: number;
  per_payment_limit_sat: number;
  spent_sat: number;
  reserved_pending_sat: number;
  allowed_payment_types: string;
  expires_at: number | null;
  created_at: number;
  revoked_at: number | null;
}

export interface PaymentRow {
  id: string;
  card_id: string;
  status: PaymentStatus;
  invoice_fingerprint: string;
  invoice: string;
  payment_hash: string | null;
  wavelength_intent_id: string | null;
  wavelength_entry_id: string | null;
  amount_sat: number;
  quoted_fee_sat: number;
  reserved_sat: number;
  actual_fee_sat: number | null;
  actual_debit_sat: number | null;
  internal_settlement_rail: string;
  quote_status: string;
  description: string | null;
  failure_reason: string | null;
  created_at: number;
  dispatched_at: number | null;
  completed_at: number | null;
  prepare_expires_at: number;
}

export interface WalletBalance {
  confirmedSat: number;
  pendingInSat: number;
  pendingOutSat: number;
  creditAvailableSat: number;
  creditReservedSat: number;
}

export interface PreparedSend {
  sendIntentId: string;
  amountSat: number;
  expectedFeeSat: number;
  feeKnown: boolean;
  expectedTotalOutflowSat: number;
  totalOutflowKnown: boolean;
  rail: string;
  quoteStatus: string;
  destinationSummary: string;
  invoiceDescription: string;
  paymentHash: string;
  expiresAtUnix: number;
  warning: string;
  creditPreview: {
    mustUseCredit: boolean;
    creditAppliedSat: number;
    creditShortfallSat: number;
    creditTopupSat: number;
    arkFundingSat: number;
  } | null;
}

export interface WalletEntry {
  id: string;
  kind: string;
  status: "PENDING" | "COMPLETE" | "FAILED";
  amountSat: number;
  feeSat: number;
  counterparty: string;
  note: string;
  failureReason: string;
  failureCode: string;
  phase: string;
  phaseLabel: string;
  paymentHash: string;
  updatedAtUnix: number;
}

export interface SendResult {
  entry: WalletEntry;
  actualAmountSat: number;
}

export interface Vtxo {
  outpoint: string;
  amountSat: number;
  status: string;
  batchExpiry: number;
  relativeExpiry: number;
  commitmentTxid: string;
}

export interface WavelengthClient {
  status(): Promise<Record<string, unknown>>;
  balance(): Promise<WalletBalance>;
  prepareSend(invoice: string, note: string, maxFeeSat?: number): Promise<PreparedSend>;
  send(sendIntentId: string): Promise<SendResult>;
  listActivity(): Promise<WalletEntry[]>;
  listVtxos(): Promise<Vtxo[]>;
  getExitPlan(outpoints: string[]): Promise<Record<string, unknown>>;
}
