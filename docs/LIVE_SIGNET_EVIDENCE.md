# Live Signet evidence

This is the non-secret evidence from the completed local run on 2026-08-11 PDT. Runtime wallets, macaroons, passwords, recovery material, raw card tokens, and invoice preimages remain under ignored `data/signet/` paths and are not reproduced here.

## Runtime and funding

- Wavelength release: `v0.1.1`, built from the checksum-verified official source with `make build-wavewalletrpc`.
- Network: Signet. Mainnet was neither initialized nor contacted.
- Daemon endpoints: loopback-only gRPC `127.0.0.1:11029` and REST `127.0.0.1:11031`.
- Gateway: loopback-only `127.0.0.1:3000`.
- Funded Ark wallet before payment: 999,284 spendable sats.
- Final wallet state: 998,282 confirmed sats, zero pending in/out, zero available/reserved credit, 5 live VTXOs totaling 998,282 sats.

## Real Lightning settlement

The local Signet LND recipient had two active private channels. Its first 1,000-sat invoice had no route hint, and Wavelength correctly reported that it could not find a path. A fresh invoice created with the recipient's private-channel route hint was then used.

```text
Card id                       ac26700b-92c8-417a-a50a-ac5991d3add1
Card                          Live Lightning Agent
Allowance / max debit         2,000 / 1,200 sats
Payment hash                  313f050d46e83eb1c431dd995ffd22745c86a1e185ad172673060d3548673551
Invoice principal             1,000 sats
PrepareSend rail/status       LIGHTNING / COMPLETE
Quoted fee / total debit      2 / 1,002 sats
Gateway terminal status       COMPLETE
Wavelength terminal status    COMPLETE / CONFIRMED
Wavelength signed amount/fee  -1,002 / 2 sats
Recipient terminal state      SETTLED
Recipient amount paid         1,000 sats
Completed                     2026-08-11 20:12:56 PDT
Card after reconciliation     1,002 spent / 998 remaining
```

`List(ACTIVITY)` returned the same payment hash durably. The recipient's `lookupinvoice` returned `state=SETTLED`, `settled=true`, `amt_paid_sat=1000`, and `settle_index=11`.

## Approved public-operator deviation and open accounting question

The supplied 100-sat Signet invoice was valid and unexpired. The current public operator quoted it as `CREDIT · COMPLETE`, with a 1,000-sat dust-rounded credit top-up. The card policy allows the BOLT11 request; it does not constrain Wavelength's internal rail. The gateway nevertheless rejected the quote before `Send` because the available quote fields did not prove what portion of the top-up was spent, what remained recoverable/reusable, or how those portions should count against card authority.

The approved canonical live proof uses 1,000 sats, the lowest amount observed to quote through the normal `LIGHTNING` path. This public-operator minimum/route behavior is documented as a current Signet deviation, not a protocol constant. Supporting the credit path safely remains an accounting/delegation question rather than a destination-policy question.

After the semantic correction, a fresh route-hinted 100-sat BOLT11 was prepared against the live daemon again. The gateway returned HTTP 409 / `UNPROVEN_CREDIT_ECONOMICS`, Wavelength created no new activity, and the recipient invoice remained `OPEN`. The live agent response exposed `allowed_payment_types=["lightning_invoice"]` and no internal rail; owner X-ray retained `internal_settlement_rail=LIGHTNING` for the canonical completed payment.

## Live policy proofs

- **Per-payment maximum:** `Research Agent` had allowance 1,000 and max debit 300. A valid 1,000-sat invoice returned `PER_PAYMENT_LIMIT_EXCEEDED`; the latest Wavelength activity id remained unchanged and the LND invoice stayed `OPEN`.
- **Remaining allowance:** after the settled 1,002-sat debit, `Live Lightning Agent` had 998 sats remaining. A valid 1,000-sat invoice returned `ALLOWANCE_EXCEEDED`; activity remained unchanged and the invoice stayed `OPEN`.
- **Revocation:** owner revoked `Research Agent`; its private view showed `REVOKED`. A subsequent valid invoice returned `CARD_REVOKED`; activity remained unchanged and the invoice stayed `OPEN`.
- **Expiry:** `Ephemeral Agent` used a one-second lifetime. Its private view showed `EXPIRED`, and a subsequent prepare returned `CARD_EXPIRED`; activity remained unchanged and the invoice stayed `OPEN`.
- **Isolation:** the live and research bearer tokens each returned a top-level `{card}` object for only their own card. Neither response contained `treasury` or `cards` collections.
- **Concurrency:** the automated test races two 61-sat preparations against 100 sats and proves exactly one reservation succeeds.

## Owner-only sovereignty preview

The owner selected live VTXO `00bf76fe73a9a4acc5e64077e1be0f849ba05588fe1965adf81d3213c79b2f11:1` and called read-only `GetExitPlan`. Wavelength returned one plan at 6 sat/vbyte with `can_start=false` and a recommended funding shortfall of 10,074 sats. No exit, sweep, or on-chain mutation was initiated. No agent route exposes this RPC.

## Automated validation

`npm test` passes 18/18 tests covering card creation, token auth/hash storage, BOLT11-only destination policy, owner-only internal-rail visibility, fail-closed credit economics, policy limits, expiry, revocation, pending accounting, explicit and ambiguous failure handling, durable fee reconciliation, HTTP privacy, concurrent spend, concurrent card allocation, network separation, and Mainnet guards.
