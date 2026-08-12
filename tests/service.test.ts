import assert from "node:assert/strict";
import test from "node:test";
import { hashCardToken } from "../server/security.ts";
import { WavelengthApiError } from "../server/wavelength.ts";
import { makeCard, makeService } from "./helpers.ts";

test("card creation returns a token once and stores only its hash", async () => {
  const { service, db } = makeService();
  const created = await makeCard(service);
  assert.match(created.token, /^wvc_[A-Za-z0-9_-]{43}$/);
  const row = db.cardById(created.card.id)!;
  assert.notEqual(row.token_hash, created.token);
  assert.equal(row.token_hash, hashCardToken(created.token, "test-pepper-that-is-long-enough"));
  assert.equal(service.authenticate(created.token).id, created.card.id);
  assert.deepEqual(created.card.allowed_payment_types, ["lightning_invoice"]);
  assert.throws(() => service.authenticate(`${created.token}x`), { code: "CARD_AUTH_REQUIRED" });
});

test("destination policy accepts BOLT11 only and does not treat internal rail as card policy", async () => {
  const { service, mock } = makeService();
  const created = await makeCard(service, "Destination Agent", 200, 100);
  const card = service.authenticate(created.token, true);

  await assert.rejects(
    () => service.preparePayment(card, { invoice: "tb1q-onchain-destination" }),
    { code: "INVALID_INVOICE" },
  );
  assert.equal(mock.prepareCalls, 0);

  mock.rail = "IN_ARK";
  const prepared: any = await service.preparePayment(card, { invoice: "lnsb50-in-ark" });
  assert.equal(prepared.quote.payment_type, "LIGHTNING_INVOICE");
  assert.equal("rail" in prepared.quote, false);
  assert.equal("internal_settlement_rail" in prepared.payment, false);
  await service.pay(card, prepared.payment.id);

  const agentActivity: any = service.agentActivity(card);
  assert.equal(agentActivity.payments[0].payment_type, "LIGHTNING_INVOICE");
  assert.equal("internal_settlement_rail" in agentActivity.payments[0], false);
  const ownerDetail: any = service.cardDetail(card.id);
  assert.equal(ownerDetail.payments[0].internal_settlement_rail, "IN_ARK");
  const xray: any = await service.xray();
  assert.equal(xray.latest_agent_payment.internal_settlement_rail, "IN_ARK");
});

test("credit top-up quote is rejected because treasury commitment is unproven, not because BOLT11 is forbidden", async () => {
  const { service, mock } = makeService();
  const created = await makeCard(service, "Credit Safety Agent", 1_000, 300);
  const card = service.authenticate(created.token, true);
  mock.rail = "CREDIT";
  mock.quotedFeeSat = 0;
  mock.totalOutflowSat = 0;
  mock.creditPreview = {
    mustUseCredit: true,
    creditAppliedSat: 0,
    creditShortfallSat: 100,
    creditTopupSat: 1_000,
    arkFundingSat: 0,
  };

  await assert.rejects(
    () => service.preparePayment(card, { invoice: "lnsb100-credit-topup" }),
    { code: "UNPROVEN_CREDIT_ECONOMICS" },
  );
  assert.equal(mock.sendCalls, 0);
  assert.equal((service.agentMe(card).card as any).reserved_pending_sat, 0);
});

test("per-payment limit rejects before Wavelength dispatch", async () => {
  const { service, mock } = makeService();
  const created = await makeCard(service, "Coding Agent", 500, 100);
  const card = service.authenticate(created.token, true);
  await assert.rejects(() => service.preparePayment(card, { invoice: "lnsb101-over-limit" }), { code: "PER_PAYMENT_LIMIT_EXCEEDED" });
  assert.equal(mock.sendCalls, 0);
  assert.equal(service.agentMe(card).card.reserved_pending_sat, 0);
});

test("completed spend includes fees and total allowance is enforced", async () => {
  const { service } = makeService();
  const created = await makeCard(service, "Budget Agent", 200, 180);
  const card = service.authenticate(created.token, true);
  const prepared: any = await service.preparePayment(card, { invoice: "lnsb150-first" });
  await service.pay(card, prepared.payment.id);
  const after: any = service.agentMe(card).card;
  assert.equal(after.spent_sat, 151);
  assert.equal((service.agentActivity(card) as any).payments[0].actual_debit_sat, 151);
  assert.equal((service.agentActivity(card) as any).payments[0].actual_fee_sat, 1);
  assert.equal(after.remaining_sat, 49);
  await assert.rejects(() => service.preparePayment(card, { invoice: "lnsb49-no-fee-room" }), { code: "ALLOWANCE_EXCEEDED" });
});

test("expiry cancels uncommitted reservations and blocks new payment", async () => {
  const { service, db } = makeService();
  const created = await makeCard(service, "Short Lived", 200, 100);
  const card = service.authenticate(created.token, true);
  await service.preparePayment(card, { invoice: "lnsb50-expire" });
  db.db.prepare("UPDATE cards SET expires_at = ? WHERE id = ?").run(Math.floor(Date.now() / 1000) - 1, card.id);
  service.cleanupExpired();
  const view: any = service.agentMe(card).card;
  assert.equal(view.status, "EXPIRED");
  assert.equal(view.reserved_pending_sat, 0);
  assert.throws(() => service.authenticate(created.token, true), { code: "CARD_EXPIRED" });
});

test("revocation releases only uncommitted authority and rejects future work", async () => {
  const { service, mock } = makeService();
  mock.sendMode = "pending";
  const created = await makeCard(service, "Travel Agent", 300, 150);
  const card = service.authenticate(created.token, true);
  const dispatched: any = await service.preparePayment(card, { invoice: "lnsb50-pending" });
  await service.pay(card, dispatched.payment.id);
  const uncommitted: any = await service.preparePayment(card, { invoice: "lnsb40-never-sent" });
  await service.revokeCard(card.id);
  const detail: any = service.cardDetail(card.id);
  assert.equal(detail.card.status, "REVOKED");
  assert.equal(detail.card.reserved_pending_sat, 51);
  assert.equal(detail.payments.find((p: any) => p.id === uncommitted.payment.id).status, "CANCELLED");
  assert.throws(() => service.authenticate(created.token, true), { code: "CARD_REVOKED" });
  const overview: any = await service.overview();
  assert.equal(overview.treasury.delegated_sat, 0);
  assert.equal(overview.treasury.gateway_pending_sat, 51);
  assert.equal(overview.treasury.unallocated_sat, 9_949);
  await assert.rejects(
    () => makeCard(service, "Cannot Reuse Pending", 9_950, 100),
    { code: "TREASURY_ALLOWANCE_UNAVAILABLE" },
  );
});

test("explicit failed dispatch releases the reservation", async () => {
  const { service, mock } = makeService();
  mock.sendMode = "api-error";
  const created = await makeCard(service, "Failure Agent", 200, 100);
  const card = service.authenticate(created.token, true);
  const prepared: any = await service.preparePayment(card, { invoice: "lnsb50-fail" });
  await assert.rejects(() => service.pay(card, prepared.payment.id), /intent rejected/);
  const after: any = service.agentMe(card).card;
  assert.equal(after.reserved_pending_sat, 0);
  assert.equal(after.spent_sat, 0);
  assert.equal((service.agentActivity(card) as any).payments[0].status, "FAILED");
});

test("ambiguous Wavelength server failure retains the reservation", async () => {
  const { service, mock } = makeService();
  const created = await makeCard(service, "Unknown Dispatch", 200, 100);
  const card = service.authenticate(created.token, true);
  const prepared: any = await service.preparePayment(card, { invoice: "lnsb50-unknown" });
  mock.sendError = new WavelengthApiError("upstream unavailable", 503, 14);

  await assert.rejects(() => service.pay(card, prepared.payment.id), /upstream unavailable/);
  const after: any = service.agentMe(card).card;
  assert.equal(after.reserved_pending_sat, 51);
  assert.equal(after.spent_sat, 0);
  assert.equal((service.agentActivity(card) as any).payments[0].status, "PENDING_UNKNOWN");
});

test("durable reconciliation moves pending reservation to completed spend", async () => {
  const { service, mock } = makeService();
  mock.sendMode = "pending";
  const created = await makeCard(service, "Reconcile Agent", 200, 100);
  const card = service.authenticate(created.token, true);
  const prepared: any = await service.preparePayment(card, { invoice: "lnsb50-pending" });
  await service.pay(card, prepared.payment.id);
  assert.equal((service.agentMe(card).card as any).reserved_pending_sat, 51);
  mock.completePending();
  await service.reconcile();
  const after: any = service.agentMe(card).card;
  assert.equal(after.reserved_pending_sat, 0);
  assert.equal(after.spent_sat, 51);
});

test("concurrent preparations cannot reserve the same allowance twice", async () => {
  const { service, mock } = makeService();
  const created = await makeCard(service, "Race Agent", 100, 100);
  const card = service.authenticate(created.token, true);
  const results = await Promise.allSettled([
    service.preparePayment(card, { invoice: "lnsb60-one" }),
    service.preparePayment(card, { invoice: "lnsb60-two" }),
  ]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(results.filter((result) => result.status === "rejected").length, 1);
  assert.equal((service.agentMe(card).card as any).reserved_pending_sat, 61);
  assert.equal(mock.sendCalls, 0);
});

test("concurrent card creation cannot over-delegate the treasury", async () => {
  const { service, mock } = makeService();
  mock.walletBalance.confirmedSat = 100;
  const results = await Promise.allSettled([
    makeCard(service, "Allocation A", 60, 60),
    makeCard(service, "Allocation B", 60, 60),
  ]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(results.filter((result) => result.status === "rejected").length, 1);
  const overview: any = await service.overview();
  assert.equal(overview.treasury.delegated_sat, 60);
  assert.equal(overview.treasury.unallocated_sat, 40);
});

test("agent activity is isolated by card", async () => {
  const { service } = makeService();
  const agentA = await makeCard(service, "Agent A", 300, 100);
  const agentB = await makeCard(service, "Agent B", 300, 100);
  const cardA = service.authenticate(agentA.token, true);
  const cardB = service.authenticate(agentB.token, true);
  await service.preparePayment(cardA, { invoice: "lnsb50-a" });
  await service.preparePayment(cardB, { invoice: "lnsb40-b" });
  const aActivity: any = service.agentActivity(cardA);
  assert.equal(aActivity.payments.length, 1);
  assert.match(aActivity.payments[0].payment_hash, /-a$/);
  assert.equal(JSON.stringify(service.agentMe(cardA)).includes("treasury"), false);
  assert.equal(JSON.stringify(service.agentMe(cardA)).includes(agentB.card.id), false);
});
