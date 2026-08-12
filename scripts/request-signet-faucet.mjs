#!/usr/bin/env node
import { createHash } from "node:crypto";

const address = process.argv[2];
const faucet = (process.argv[3] || "https://robinet.eldamar.icu").replace(/\/$/, "");
if (!address || !/^tb1|^[mn2]/i.test(address)) {
  console.error("Usage: node scripts/request-signet-faucet.mjs <signet-address> [faucet-url]");
  process.exit(2);
}

function leadingZeroBits(buffer) {
  let bits = 0;
  for (const byte of buffer) {
    if (byte === 0) { bits += 8; continue; }
    for (let mask = 0x80; mask; mask >>= 1) {
      if (byte & mask) return bits;
      bits += 1;
    }
  }
  return bits;
}

const challengeResponse = await fetch(`${faucet}/api/challenge`);
const challenge = await challengeResponse.json();
if (!challengeResponse.ok) throw new Error(challenge.error || "Faucet challenge failed");
let nonce = 0;
const started = Date.now();
for (;; nonce += 1) {
  const digest = createHash("sha256").update(`${challenge.challenge}:${nonce}`).digest();
  if (leadingZeroBits(digest) >= challenge.difficulty) break;
  if (nonce > 0 && nonce % 1_000_000 === 0) {
    console.error(`Solved ${nonce.toLocaleString()} candidates…`);
  }
}
const response = await fetch(`${faucet}/api/faucet`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ address, challenge: challenge.challenge, nonce: String(nonce) }),
});
const result = await response.json();
if (!response.ok) throw new Error(result.error || `Faucet HTTP ${response.status}`);
console.log(JSON.stringify({ network: "signet", amount_btc: result.amount_btc, txid: result.txid, proof_tries: nonce + 1, seconds: (Date.now() - started) / 1000 }, null, 2));
