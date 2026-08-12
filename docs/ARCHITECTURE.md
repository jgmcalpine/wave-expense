# Architecture

This is a local-first delegation gateway around one owner-controlled Wavelength wallet.

```text
Owner browser
   │ X-Owner-Token
   ▼
Owner API ───── dashboard / cards / X-ray / read-only exit plans
   │
   ├────────────────────────────────────────────┐
   │                                            │
Agent A ─ Bearer card token ─┐                  │
Agent B ─ Bearer card token ─┼─ Agent API       │
Agent C ─ Bearer card token ─┘  (own data only) │
                                   │            │
                                   ▼            │
                         CardService + SQLite   │
                         atomic reservations    │
                                   │            │
                                   └──────┬─────┘
                                          ▼
                              Wavelength REST API
                         PrepareSend → Send → List
                                          │
                                          ▼
                           owner-controlled `waved`
                               Ark-backed VTXOs
                                          │
                                          ▼
                          Wavelength-selected settlement
                                          │
                                          ▼
                               ordinary BOLT11 payee
```

## Trust and authority boundaries

- The owner browser has a separate local owner token and can see treasury/VTXO state.
- Each agent has a high-entropy opaque bearer token. SQLite stores only an HMAC-SHA256 token hash.
- The gateway process has the Wavelength administrative macaroon path because it must prepare and send treasury payments. It never returns that credential.
- Agent endpoints never call `Balance`, `List(VTXOS)`, `GetExitPlan`, `Exit`, or `SweepWallet` on behalf of an agent.
- No agent route accepts a card id. Authentication fixes the card scope before any query runs.
- Card policy permits only an amount-bearing BOLT11 request. Wavelength's quote selects the internal settlement rail; that choice is stored and shown only through owner/technical views.

## Payment state machine

```text
invoice
  │
  ▼
Wavelength discovery quote
  │ validate BOLT11 / determine complete economic commitment
  │ record internal settlement rail for owner X-ray
  ├─ credit or mixed commitment not fully modeled → reject, no reservation
  ▼
Wavelength quote with app-derived max_fee_sat
  │
  ▼
BEGIN IMMEDIATE
  conditional card reservation
COMMIT
  │
  ├─ revoke/expire before Send → CANCELLED, reservation released
  ▼
per-card dispatch lock
  active check → DISPATCHING → Wavelength Send
  │
  ├─ explicit pre-dispatch API failure → FAILED, release
  ├─ lost response → PENDING_UNKNOWN, retain reservation
  └─ accepted → PENDING
                  │
                  ▼
          durable List(ACTIVITY)
          ├─ COMPLETE: reservation → actual principal + fee spent
          └─ FAILED: reservation released
```

The SQLite conditional update is the payment concurrency boundary. Two requests may obtain quotes concurrently, but only an update whose remaining allowance covers the complete quoted debit can reserve. Card creation also uses a treasury-allocation mutex, and per-card dispatch and revocation share a mutex so revocation cannot race between the final active check and the `Send` call.

## Accounting meanings

- `allowance_sat`: maximum cumulative treasury debit granted to a card.
- `spent_sat`: completed principal plus actual Wavelength fee.
- `reserved_pending_sat`: complete quoted debit for prepared or dispatched non-terminal payments.
- `remaining_sat = allowance - spent - reserved`.
- `allowed_payment_types = ["lightning_invoice"]`: request policy. It is intentionally separate from Wavelength's internal settlement rail.
- `internal_settlement_rail`: the owner-visible Wavelength quote detail stored with a payment. It is not a card permission and is omitted from agent responses.
- Completed Lightning debit is the stored invoice principal plus durable `fee_sat`. Wavelength v0.1.1's signed activity `amount_sat` may already represent the negotiated swap outflow, so adding `fee_sat` to that row would double-count the fee.
- v1 accepts any complete non-credit invoice quote whose documented total commitment equals principal plus known fee. It rejects credit-dependent or mixed quotes until credit top-up, reusable balance, recovery, and authority attribution are modeled without guessing.
- Treasury “delegated” means active, uncommitted app authority. Pending reservations are shown separately, including those retained after revocation. Neither means Bitcoin or a VTXO moved to the agent.
- Revocation/expiry returns only uncommitted authority. Already-dispatched payments remain reserved until Wavelength reaches a durable terminal state.

## Network state

Signet and Mainnet use separate paths:

```text
data/signet/gateway
data/signet/wavelength
data/mainnet/gateway
data/mainnet/wavelength
```

The application defaults to Signet. Mainnet requires two app opt-ins, Wavelength's own opt-in, explicit backend endpoints, and an already-existing wallet identity.
