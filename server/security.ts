import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export function issueCardToken(): string {
  return `wvc_${randomBytes(32).toString("base64url")}`;
}

export function hashCardToken(token: string, pepper: string): string {
  return createHmac("sha256", pepper).update(token).digest("hex");
}

export function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function loadOrCreateSecret(
  dataDir: string,
  fileName: string,
  supplied?: string,
): string {
  if (supplied && supplied.length >= 24) return supplied;
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const filePath = path.join(dataDir, fileName);
  if (existsSync(filePath)) return readFileSync(filePath, "utf8").trim();
  const secret = randomBytes(32).toString("base64url");
  writeFileSync(filePath, `${secret}\n`, { mode: 0o600, flag: "wx" });
  return secret;
}

export function invoiceFingerprint(invoice: string): string {
  return createHmac("sha256", "wavelength-card-invoice-fingerprint")
    .update(invoice)
    .digest("hex")
    .slice(0, 16);
}
