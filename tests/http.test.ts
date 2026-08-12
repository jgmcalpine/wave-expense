import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { createAppServer } from "../server/http.ts";
import { makeCard, makeService, testConfig } from "./helpers.ts";

test("agent HTTP surface exposes only its card while owner routes require separate auth", async (t) => {
  const { service, db } = makeService();
  const agentA = await makeCard(service, "HTTP Agent A", 300, 100);
  const agentB = await makeCard(service, "HTTP Agent B", 300, 100);
  const server = createAppServer(service, testConfig(), path.resolve("web"));
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => { server.close(); db.close(); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("test server did not bind");
  const root = `http://127.0.0.1:${address.port}`;

  const meResponse = await fetch(`${root}/agent/me`, { headers: { authorization: `Bearer ${agentA.token}` } });
  assert.equal(meResponse.status, 200);
  const me = await meResponse.json();
  assert.equal(me.card.id, agentA.card.id);
  assert.equal(JSON.stringify(me).includes(agentB.card.id), false);
  assert.equal("treasury" in me, false);
  assert.equal("token_hash" in me.card, false);

  const ownerDenied = await fetch(`${root}/api/admin/overview`, { headers: { authorization: `Bearer ${agentA.token}` } });
  assert.equal(ownerDenied.status, 401);
  const ownerAllowed = await fetch(`${root}/api/admin/overview`, { headers: { "x-owner-token": "test-owner-token-that-is-long-enough" } });
  assert.equal(ownerAllowed.status, 200);
  const overview = await ownerAllowed.json();
  assert.equal(overview.cards.length, 2);
});
