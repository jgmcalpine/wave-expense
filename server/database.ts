import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { CardRow, PaymentRow } from "./models.ts";

export class GatewayDatabase {
  readonly db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ":memory:") mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS cards (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        allowance_sat INTEGER NOT NULL CHECK (allowance_sat > 0),
        per_payment_limit_sat INTEGER NOT NULL CHECK (per_payment_limit_sat > 0),
        spent_sat INTEGER NOT NULL DEFAULT 0 CHECK (spent_sat >= 0),
        reserved_pending_sat INTEGER NOT NULL DEFAULT 0 CHECK (reserved_pending_sat >= 0),
        allowed_payment_types TEXT NOT NULL DEFAULT '["lightning_invoice"]',
        expires_at INTEGER,
        created_at INTEGER NOT NULL,
        revoked_at INTEGER,
        CHECK (spent_sat + reserved_pending_sat <= allowance_sat)
      );

      CREATE TABLE IF NOT EXISTS payments (
        id TEXT PRIMARY KEY,
        card_id TEXT NOT NULL REFERENCES cards(id),
        status TEXT NOT NULL,
        invoice_fingerprint TEXT NOT NULL,
        invoice TEXT NOT NULL,
        payment_hash TEXT,
        wavelength_intent_id TEXT,
        wavelength_entry_id TEXT,
        amount_sat INTEGER NOT NULL,
        quoted_fee_sat INTEGER NOT NULL,
        reserved_sat INTEGER NOT NULL,
        actual_fee_sat INTEGER,
        actual_debit_sat INTEGER,
        internal_settlement_rail TEXT NOT NULL,
        quote_status TEXT NOT NULL,
        description TEXT,
        failure_reason TEXT,
        created_at INTEGER NOT NULL,
        dispatched_at INTEGER,
        completed_at INTEGER,
        prepare_expires_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS payments_card_created
        ON payments(card_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS payments_wavelength_entry
        ON payments(wavelength_entry_id);
      CREATE INDEX IF NOT EXISTS payments_payment_hash
        ON payments(payment_hash);

      CREATE TABLE IF NOT EXISTS card_events (
        card_id TEXT NOT NULL REFERENCES cards(id),
        event TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (card_id, event)
      );
    `);

    // v1 initially named destination policy and Wavelength execution detail
    // as if both were "rails". Preserve existing demo state while correcting
    // those semantics in place.
    let cardColumns = this.db.prepare("PRAGMA table_info(cards)").all() as Array<{
      name: string;
      dflt_value: string | null;
    }>;
    if (cardColumns.some((column) => column.name === "allowed_rails")) {
      this.db.exec("ALTER TABLE cards RENAME COLUMN allowed_rails TO allowed_payment_types");
      cardColumns = this.db.prepare("PRAGMA table_info(cards)").all() as typeof cardColumns;
    }
    const paymentTypeColumn = cardColumns.find(
      (column) => column.name === "allowed_payment_types",
    );
    if (!String(paymentTypeColumn?.dflt_value || "").includes("lightning_invoice")) {
      this.db.exec(`
        ALTER TABLE cards RENAME COLUMN allowed_payment_types TO allowed_payment_types_legacy;
        ALTER TABLE cards ADD COLUMN allowed_payment_types TEXT NOT NULL DEFAULT '["lightning_invoice"]';
        UPDATE cards SET allowed_payment_types = CASE
          WHEN allowed_payment_types_legacy = '["lightning"]' THEN '["lightning_invoice"]'
          ELSE allowed_payment_types_legacy
        END;
        ALTER TABLE cards DROP COLUMN allowed_payment_types_legacy;
      `);
    }
    this.db
      .prepare("UPDATE cards SET allowed_payment_types = ? WHERE allowed_payment_types = ?")
      .run('["lightning_invoice"]', '["lightning"]');

    const paymentColumns = this.db.prepare("PRAGMA table_info(payments)").all() as Array<{ name: string }>;
    if (paymentColumns.some((column) => column.name === "rail")) {
      this.db.exec("ALTER TABLE payments RENAME COLUMN rail TO internal_settlement_rail");
    }
  }

  transaction<T>(operation: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const value = operation();
      this.db.exec("COMMIT");
      return value;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  cardById(id: string): CardRow | undefined {
    return this.db.prepare("SELECT * FROM cards WHERE id = ?").get(id) as CardRow | undefined;
  }

  cardByTokenHash(tokenHash: string): CardRow | undefined {
    return this.db
      .prepare("SELECT * FROM cards WHERE token_hash = ?")
      .get(tokenHash) as CardRow | undefined;
  }

  cards(): CardRow[] {
    return this.db.prepare("SELECT * FROM cards ORDER BY created_at DESC").all() as CardRow[];
  }

  paymentById(id: string): PaymentRow | undefined {
    return this.db.prepare("SELECT * FROM payments WHERE id = ?").get(id) as
      | PaymentRow
      | undefined;
  }

  paymentsForCard(cardId: string): PaymentRow[] {
    return this.db
      .prepare("SELECT * FROM payments WHERE card_id = ? ORDER BY created_at DESC")
      .all(cardId) as PaymentRow[];
  }

  unsettledPayments(): PaymentRow[] {
    return this.db
      .prepare(
        "SELECT * FROM payments WHERE status IN ('DISPATCHING','PENDING','PENDING_UNKNOWN')",
      )
      .all() as PaymentRow[];
  }

  close(): void {
    this.db.close();
  }
}
