# Wavelength Agent Expense Cards

Wavelength gives software a self-custodial Bitcoin wallet with Lightning capability without requiring the user to manage channels or liquidity. This demo asks a narrower question: can one owner-controlled treasury safely hand temporary spending allowances to several software agents without handing them the wallet?

```text
Wavelength treasury
   │
   ├── Research Agent: 1,000 sats · max 300 · active
   ├── Coding Agent:     500 sats · max 100 · active
   └── Travel Agent:     250 sats · revoked
```

The answer demonstrated here is “yes, at the application layer.” Wavelength holds and spends the owner's Ark-backed Bitcoin. This gateway adds temporary bearer cards, atomic budgets, expiry, privacy, and revocation above it.

> A card allowance is not native VTXO delegation. The Bitcoin never moves into an agent wallet, and no individual card maps to an individual VTXO. Revocation returns unused **accounting authority** because those sats never left the treasury.

![Dashboard showing the treasury, delegated authority, and agent cards](docs/dashboard.jpg)

## What works

- Separate owner and agent API surfaces.
- Opaque `wvc_…` bearer tokens; only HMAC-SHA256 hashes are stored.
- Wavelength `PrepareSend → Send` flow with BOLT11 destination enforcement and complete economic-commitment verification.
- Wavelength's selected internal settlement rail is recorded for owner-only X-ray visibility, not treated as card policy.
- Explicit Wavelength fee cap derived from card policy.
- Atomic SQLite reservations with concurrent-spend protection.
- Durable reconciliation through Wavelength activity: pending is not treated as settlement.
- Immediate revocation/expiry for new work; honest treatment of already-dispatched payments.
- Agent privacy: no treasury balance, VTXOs, other cards, other activity, recovery, exit, or sweep.
- Owner-only X-ray mode with live Wavelength balance, VTXOs, latest payment, and read-only `GetExitPlan`.
- Signet default, distinct network state, and double Mainnet opt-in.
- No third-party npm dependencies; Node 24 supplies HTTP, crypto, tests, and SQLite.

## Completed live Signet proof

On 2026-08-11 the demo paid a fresh, route-hinted invoice from an ordinary Signet LND recipient through the public Wavelength operator:

```text
Card                         Live Lightning Agent
Invoice principal           1,000 sats
PrepareSend                  LIGHTNING · COMPLETE
Quoted / reserved debit     1,002 sats (1,000 + 2 fee)
Wavelength activity         COMPLETE · CONFIRMED
Recipient LND               SETTLED · 1,000 sats
Payment hash                313f050d46e83eb1c431dd995ffd22745c86a1e185ad172673060d3548673551
Card after reconciliation   1,002 spent · 998 remaining
Wallet balance              999,284 → 998,282 sats
Live VTXOs                  5 · 998,282 sats total
```

The complete evidence, including the policy and exit-preview runs, is in [Live Signet evidence](docs/LIVE_SIGNET_EVIDENCE.md).

The 1,000-sat settlement is the approved canonical v1 proof. The card policy is **Lightning invoice payments only**: agents may submit BOLT11, while Wavelength chooses the internal settlement path. A supplied 100-sat BOLT11 quote selected `CREDIT` with a dust-rounded 1,000-sat top-up. It remained rejected—not because `CREDIT` is a forbidden destination, but because v1 cannot yet prove how that commitment divides into spent versus recoverable/reusable value or how it should count against card authority. The observed public-operator behavior is documented as a current Signet deviation and accounting question.

## Prerequisites

- macOS or Linux with Node.js 24+, Go (the release currently requests Go 1.26 through Go's toolchain support), `curl`, `shasum`, and `make`.
- Test-only Signet coins and a Signet BOLT11 invoice for the live payment.

## First-time Signet setup

Build the official v0.1.1 daemon with the wallet API tags (the script verifies the release source checksum):

```bash
npm run wavelength:setup
```

In terminal 1, start the daemon for initialization:

```bash
.tools/wavelength/v0.1.1/source/bin/waved \
  --network signet \
  --datadir "$PWD/data/signet/wavelength" \
  --rpc.listenaddr localhost:11029 \
  --rpc.gateway.listenaddr localhost:11031
```

In terminal 2, initialize the disposable Signet wallet:

```bash
npm run wavelength:init
```

Recovery material and the generated password remain in ignored `data/signet/secrets/`. Back them up if the Signet identity matters to you; never paste them into chat.

Obtain a boarding address with the explicitly networked CLI, fund it from a Signet faucet, and wait for one confirmation plus an Ark round:

```bash
.tools/wavelength/v0.1.1/source/bin/wavecli \
  --datadir "$PWD/data/signet/wavelength" \
  --network signet \
  --rpcserver localhost:11029 \
  --json recv --onchain
```

## Launch the polished demo

After first-time setup, one command starts the Signet daemon, unlocks the local test wallet from its ignored password file, waits for the API, and launches the gateway:

```bash
npm run demo
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000). The dashboard asks for the local owner token from:

```text
data/signet/gateway/owner-token
```

The token stays in the browser tab's session storage. Do not give it to an agent.

## Run an agent

Create a card in the dashboard, save its one-time token, then:

```bash
AGENT_CARD_TOKEN='wvc_…' \
npm run demo-agent -- --invoice 'lntbs…'
```

The deterministic agent inspects its allowance, requests a Wavelength quote, dispatches the opaque preparation, waits for durable activity, and shows its updated private balance.

## API

Agent routes use `Authorization: Bearer wvc_…`:

```text
GET  /agent/me
POST /agent/prepare-payment
POST /agent/pay
GET  /agent/activity
```

Owner routes use a separate `X-Owner-Token` and include dashboard, card management, X-ray, and read-only exit planning. There is deliberately no agent route for balance, VTXOs, exits, sweeps, or arbitrary Wavelength RPC.

## Tests

```bash
npm test
```

The suite covers card creation, token authentication/hashing, per-payment and total allowance, expiry, revocation, privacy, pending accounting, failed release, durable reconciliation, concurrent spend, network separation, and Mainnet guards. Live Wavelength tests are kept separate because they require a funded Signet wallet and a fresh external invoice.

## Mainnet review switch

Mainnet is never selected by default. The wrapper refuses to create a Mainnet identity and starts only if an existing approved `wallet.db` is present:

```bash
WAVELENGTH_NETWORK=mainnet \
ALLOW_MAINNET=true \
WAVELENGTH_ALLOW_MAINNET=true \
WAVELENGTH_ARK_SERVER='host:port' \
WAVELENGTH_SWAP_SERVER='host:port' \
WAVELENGTH_ESPLORA_URL='https://…/api' \
WAVELENGTH_MAINNET_DATA_DIR='/path/to/existing/wavelength-state' \
bash scripts/start-mainnet-review.sh
```

Then launch the gateway with the same guards, a Mainnet-specific macaroon path, and `GATEWAY_DATA_DIR=data/mainnet/gateway`. The UI persistently displays **MAINNET / REAL FUNDS**. This project never initializes, replaces, or migrates that identity. No autonomous Mainnet payment is part of the demo.

## Documentation

- [Architecture and accounting](docs/ARCHITECTURE.md)
- [Threat model](docs/THREAT_MODEL.md)
- [Verified Wavelength API notes](docs/WAVELENGTH_NOTES.md)
- [Demo and validation script](docs/DEMO.md)
- [Live Signet evidence](docs/LIVE_SIGNET_EVIDENCE.md)

## Questions this demo surfaced

1. Should temporary, revocable delegation become a native VTXO/capability primitive?
2. Should Wavelength credentials support BOLT11-only requests, budget, time, activity-privacy, and no-exit scopes?
3. What should native revocation promise once a payment is already pending?
4. How little treasury state can a delegated agent learn?

These are exploration questions, not Lightning Labs proposals or endorsements.

## Known limitations

- Card rules are enforced by this gateway, not Wavelength cryptography.
- Compromise of a broadly authorized gateway can bypass card policy.
- The owner token is intentionally simple local-demo authentication.
- This is one process, one wallet, BOLT11-only agent payments, and local SQLite by design.
- Wavelength—not the card—chooses the internal settlement rail. v1 accepts a complete non-credit quote when the documented total commitment equals principal plus known fee, and records the choice for the owner. Credit-dependent quotes remain unsupported until their top-up, reusable balance, recovery, and card-authority semantics can be proven end to end.
- Private Lightning recipients need a usable BOLT11 route hint. The local recipient's first invoice omitted one and correctly failed route discovery; the settled proof invoice included its private-channel route hint.
- Wavelength is alpha software; pin the daemon version and re-check API docs on upgrade.

No hype, no hidden custody claim: the interesting result is that one self-custodial Ark-backed treasury can let narrow software clients pay ordinary Lightning invoices without giving those clients wallet control or requiring the owner to operate Lightning channels.
