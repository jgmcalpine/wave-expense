#!/usr/bin/env node

const args = new Map<string, string>();
for (let index = 2; index < process.argv.length; index += 2) {
  const key = process.argv[index];
  const value = process.argv[index + 1];
  if (key?.startsWith("--") && value) args.set(key.slice(2), value);
}

const token = process.env.AGENT_CARD_TOKEN;
const invoice = args.get("invoice");
const gateway = (args.get("gateway") || "http://127.0.0.1:3000").replace(/\/$/, "");
const prepareOnly = process.argv.includes("--prepare-only");

if (!token || !invoice) {
  console.error(
    "Usage: AGENT_CARD_TOKEN=<token> npm run demo-agent -- --invoice <signet-bolt11> [--gateway http://127.0.0.1:3000]",
  );
  process.exit(2);
}

async function call(path: string, options: RequestInit = {}): Promise<any> {
  const response = await fetch(`${gateway}${path}`, {
    ...options,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      ...(options.headers || {}),
    },
  });
  const body = await response.json();
  if (!response.ok) throw new Error(`${body.error?.code || response.status}: ${body.error?.message || "request failed"}`);
  return body;
}

function showCard(card: any): void {
  console.log(
    `${card.name}: ${card.remaining_sat} sats available (${card.spent_sat} spent, ${card.reserved_pending_sat} pending) · ${card.status}`,
  );
}

try {
  console.log("1/5 Inspecting this card only…");
  showCard((await call("/agent/me")).card);

  console.log("2/5 Asking the gateway for a Wavelength quote…");
  const prepared = await call("/agent/prepare-payment", {
    method: "POST",
    body: JSON.stringify({ invoice, note: "deterministic demo agent" }),
  });
  console.log(
    `AUTHORIZED · ${prepared.quote.amount_sat} sats + ${prepared.quote.expected_fee_sat} fee · BOLT11 invoice · ${prepared.quote.quote_status}`,
  );
  if (prepareOnly) {
    console.log(`Prepared only. Reservation ${prepared.payment.id} expires at ${new Date(prepared.quote.expires_at * 1000).toISOString()}.`);
    process.exit(0);
  }

  console.log("3/5 Dispatching the opaque preparation through the gateway…");
  let payment = (
    await call("/agent/pay", {
      method: "POST",
      body: JSON.stringify({ payment_id: prepared.payment.id }),
    })
  ).payment;
  console.log(`Wavelength accepted dispatch · ${payment.status}`);

  console.log("4/5 Waiting for durable Wavelength activity…");
  const deadline = Date.now() + 5 * 60_000;
  while (!["COMPLETE", "FAILED", "CANCELLED"].includes(payment.status) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    const activity = await call("/agent/activity");
    payment = activity.payments.find((candidate: any) => candidate.id === prepared.payment.id) || payment;
    console.log(`  ${payment.status}`);
  }

  console.log("5/5 Updated private card view:");
  showCard((await call("/agent/me")).card);
  if (payment.status !== "COMPLETE") process.exitCode = 1;
} catch (error) {
  console.error(`REJECTED · ${(error as Error).message}`);
  process.exitCode = 1;
}
