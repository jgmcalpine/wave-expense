# Demo and validation guide

## 45–90 second presentation

1. Open the dashboard and point to the persistent **SIGNET** badge and live Wavelength treasury balance.
2. Create **Live Lightning Agent** with a 2,000-sat allowance, 1,200-sat maximum debit, and 30-minute expiry.
3. Copy the raw card token from the one-time reveal.
4. Run the deterministic agent against a fresh, route-hinted **1,000-sat Signet BOLT11 invoice**. This is the current canonical live proof.
5. Show `AUTHORIZED`, the complete Wavelength quote, dispatch, durable completion, and reduced allowance.
6. Use **Research Agent** (1,000 allowance / 300 max) to attempt that invoice. Show `PER_PAYMENT_LIMIT_EXCEEDED` before `Send`.
7. Revoke Research Agent. Attempt the valid BOLT11 again and show `CARD_REVOKED` with no dispatch.
8. Open **Under the hood**: BOLT11 request → Wavelength-selected internal `LIGHTNING` rail → independently settled Lightning recipient, with no wallet-user-managed channels.
9. Show the read-only exit preview and the explicit note that cards do not map to VTXOs.
10. End on “Could these app-level cards eventually become native VTXO capabilities?”

## Agent command

Use an environment variable because command-line arguments may be visible to other local processes:

```bash
AGENT_CARD_TOKEN='wvc_…' \
npm run demo-agent -- --invoice 'lntbs…'
```

The agent receives no owner token or Wavelength credential.

## Approved current public-Signet deviation

The completed and approved canonical v1 proof uses a 1,000-sat BOLT11 invoice. Wavelength v0.1.1 quoted a supplied 100-sat BOLT11 invoice as `CREDIT` and reported a 1,000-sat dust-rounded credit top-up. The requested destination type was valid, but the gateway rejected that quote before dispatch because it cannot yet prove:

- what portion of the top-up is immediately spent;
- what portion remains recoverable or reusable treasury value;
- how the reusable value is represented in durable activity and balance;
- how the complete commitment should count against this card's authority.

Card policy governs the request—Lightning invoice payments only—not Wavelength's internal rail. The gateway may accept any complete non-credit BOLT11 quote whose documented total commitment equals principal plus known fee, and records Wavelength's internal choice only for owner technical visibility. Credit-dependent quotes fail closed under `UNPROVEN_CREDIT_ECONOMICS` until the accounting above is implemented. Re-check `PrepareSend` when operator policy changes; 1,000 sats is not a protocol constant.

## Policy scenarios

### Over-limit

Use a card with a 300-sat maximum debit and an invoice whose principal plus fee is greater than 300 sats. Expected:

```text
REJECTED · PER_PAYMENT_LIMIT_EXCEEDED
```

The unit test also asserts `sendCalls === 0`.

### Remaining allowance

Spend until less than the invoice plus fee remains, then prepare another payment. Expected `ALLOWANCE_EXCEEDED`, with no dispatch.

### Revocation

Revoke in the owner card detail, then run the agent again. Expected `CARD_REVOKED`. A payment already accepted by Wavelength remains pending and visible; a prepared-only reservation is cancelled and released.

### Expiry

Create a short-lived card, wait, then prepare. Expected `CARD_EXPIRED`; unused authority is excluded from delegated treasury accounting.

### Isolation

Run `/agent/me` and `/agent/activity` with two different card tokens. Each response contains only its authenticated card. Owner balance, VTXOs, other card ids, and other activity never appear.

### Concurrency

```bash
npm test -- --test-name-pattern='concurrent preparations'
```

Two simultaneous 61-sat debits race for a 100-sat allowance. Exactly one reservation succeeds.

## Test layers

- `npm run test:unit`: policy/database/network tests with a fake Wavelength boundary.
- `npm run test:integration`: loopback HTTP authorization and privacy test.
- `npm test`: all automated tests.
- Live Signet: real `waved`, public Signet operator, real VTXO inventory, and a real external BOLT11 recipient.

The completed payment and rejection evidence is recorded in [LIVE_SIGNET_EVIDENCE.md](LIVE_SIGNET_EVIDENCE.md).
