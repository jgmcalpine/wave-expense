# Wavelength integration notes

Verified against official Wavelength documentation and release `v0.1.1` (commit `2e89c92` for the signed packaged build), current on 2026-08-11.

Official references:

- [Daemon API overview](https://wavelength.lightning.engineering/api/)
- [Build and connect to `waved`](https://wavelength.lightning.engineering/api/get-started/)
- [REST conventions](https://wavelength.lightning.engineering/api/rest/)
- [`PrepareSend`](https://wavelength.lightning.engineering/api/wallet/prepare-send/)
- [`Send`](https://wavelength.lightning.engineering/api/wallet/send/)
- [`Balance`](https://wavelength.lightning.engineering/api/wallet/balance/)
- [`List`](https://wavelength.lightning.engineering/api/wallet/list/)
- [`GetExitPlan`](https://wavelength.lightning.engineering/api/wallet/get-exit-plan/)
- [Lightning payments are swaps](https://wavelength.lightning.engineering/concepts/lightning-payments-are-swaps/)
- [Balances and VTXOs](https://wavelength.lightning.engineering/concepts/balances-and-vtxos/)
- [Networks and configuration](https://wavelength.lightning.engineering/concepts/networks-and-config/)

## API surface used

| RPC | REST route | Demo use |
|---|---|---|
| `Status` | `POST /v1/wallet/status` | Owner-only daemon health |
| `Balance` | `POST /v1/wallet/balance` | Treasury accounting capacity and X-ray |
| `PrepareSend` | `POST /v1/wallet/prepare-send` | Invoice parsing, rail, fee, total-outflow quote, single-use intent |
| `Send` | `POST /v1/wallet/send` | Dispatch only after atomic app reservation |
| `List(ACTIVITY)` | `POST /v1/wallet/list` | Durable payment reconciliation |
| `List(VTXOS)` | `POST /v1/wallet/list` | Owner-only X-ray inventory |
| `GetExitPlan` | `POST /v1/wallet/exit-plan` | Owner-only read-only sovereignty preview |

The REST gateway uses snake_case proto names, encodes 64-bit integers as JSON strings, and returns `google.rpc.Status` errors. The adapter normalizes those details at one boundary.

## Important build finding

The signed v0.1.1 packaged `waved` binary is a default build and intentionally omits the wallet service. It returned:

```text
daemon was not built with -tags wavewalletrpc
```

The working daemon was built from the same verified release source with the documented command:

```bash
make build-wavewalletrpc
```

This enables both `wavewalletrpc` and `swapruntime`. `scripts/setup-wavelength.sh` reproduces that build and verifies the official source archive SHA-256 before compiling.

## Signet defaults observed

- Ark operator: `signet.wavelength.lightning.finance:443` (daemon default).
- Wallet backend: `lwwallet`.
- Public Signet configuration connected without private backend credentials.
- Wallet state, TLS material, macaroons, swap database, and wallet database remain under `data/signet/wavelength/data/signet`.
- `wavecli` itself defaults its `--network` flag to Mainnet, so every command in this repository passes `--network signet` explicitly.

## Small-payment and credit behavior observed

The public Signet operator observed on 2026-08-11 quoted an ordinary external 100-sat BOLT11 invoice as:

```text
rail: CREDIT
quote status: COMPLETE
credit top-up: 1,000 sats
warning: credit shortfall requires 1000 sat top-up
```

This matches the v0.1.1 API distinction: `LIGHTNING` means settlement over the real Lightning network, while `CREDIT` is drawn from server-side credit and `MIXED` combines credit with the normal vHTLC path. `CreditPreview.credit_topup_sat` is dust-rounded separately from normal quoted outflow.

The card policy governs destination type: the agent may submit only an amount-bearing BOLT11 invoice. `PrepareSendResponse.rail` is Wavelength's internal settlement choice, not a card permission. The gateway records it for owner/X-ray visibility and omits it from agent responses.

For currently modeled quote economics, any complete non-credit invoice quote can be reserved when its documented total commitment equals principal plus known fee; the internal rail name is not an allowlist. The observed `CREDIT` quote cannot: its zero normal outflow and separate 1,000-sat top-up do not by themselves prove what is spent, what remains reusable/recoverable, or how either portion should count against card authority. `CREDIT`, `MIXED`, and any quote carrying a credit commitment therefore fail closed under `UNPROVEN_CREDIT_ECONOMICS`. A fresh 1,000-sat route-hinted invoice quoted `LIGHTNING · COMPLETE` with a 2-sat fee and settled successfully. The 1,000-sat boundary is an observed operator policy, not a Wavelength protocol constant.

The live activity row for that payment reported signed `amount_sat = -1002` and `fee_sat = 2`. For v0.1.1 Lightning sends, the activity amount is already the negotiated swap outflow. Card reconciliation therefore uses the immutable invoice principal plus durable fee (`1000 + 2`) and does not add the fee to the signed activity amount a second time.

## Honest protocol description

Wavelength holds owner keys locally and represents spendable Ark balance as VTXOs. For a Lightning send, Wavelength funds a virtual HTLC on Ark and the swap server pays the BOLT11 invoice on Lightning. The wallet user does not open or manage Lightning channels, but the swap path still depends on operator/swap-server availability and liquidity.

This application does not claim that a card owns, controls, or maps to any VTXO.

## Mainnet

Official presets currently cover public test networks; Mainnet requires explicit endpoints, `allowMainnet`, and an approved identity allowlist. The demo adds a second opt-in (`ALLOW_MAINNET=true`) and refuses to start its Mainnet wrapper unless an existing `wallet.db` is already present. No Mainnet wallet or payment was created during development.

## Questions surfaced

1. Could Wavelength/Ark expose a temporary, revocable capability over particular VTXOs?
2. Could a native credential be BOLT11-request-only, amount-limited, time-limited, own-activity-only, and incapable of exit/sweep while Wavelength retains settlement-path choice?
3. How should a credit top-up be split between spent value and reusable/recoverable treasury value, and how should each portion consume delegated card authority?
4. Should a native revocation primitive distinguish prepared, accepted, and durably settled operations?
5. What minimum wallet state should delegated spenders learn?

These are prototype questions, not Lightning Labs commitments or endorsements.
