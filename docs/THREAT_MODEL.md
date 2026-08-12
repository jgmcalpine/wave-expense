# Threat model

This demo explores delegated agent spending. It is not a production financial product or a hardened multi-tenant security boundary.

## Protected from an agent

- Owner seed and recovery material.
- Wallet password.
- Wavelength administrative macaroon.
- Treasury total balance and VTXO inventory.
- Other cards and other agents' activity.
- Owner activity outside the card gateway.
- Unilateral exit, cooperative exit, and backing-wallet sweep functions.

The agent receives only a high-entropy card bearer token. It calls `/agent/me`, `/agent/prepare-payment`, `/agent/pay`, and `/agent/activity`. Tokens are never accepted in URLs and authorization headers are never logged.

## Enforced by this application in v1

- Authorized allowance, including payment fees.
- Per-payment maximum debit, including payment fees.
- Lightning invoice payments only: the agent may submit BOLT11, not on-chain addresses, Ark destinations, exits, or sweeps.
- Fail-closed rejection when Wavelength's complete immediate treasury commitment cannot be proven against the card budget.
- Expiry and immediate rejection after expiry.
- Revocation and immediate rejection of new work.
- Per-card activity visibility.
- Atomic pending reservation accounting.
- Release on a durable failure or an explicit pre-dispatch rejection.

## Not cryptographically enforced by Wavelength in v1

- App-level card budgets.
- A card-to-VTXO mapping.
- Revocable VTXO delegation.
- Per-agent Wavelength credentials.

The Bitcoin remains in the owner-controlled Wavelength wallet. A 1,000-sat card is a 1,000-sat authorization in this SQLite gateway, not a cryptographic transfer of a 1,000-sat VTXO.

Wavelength's internal settlement rail is not a card permission. It may select Lightning, same-Ark machinery, credit, or another supported mechanism for a BOLT11 request. This v1 records the choice for the owner and dispatches only the currently modeled internal paths whose complete treasury exposure can be bounded. Credit-dependent paths remain fail-closed.

## Important consequence

If the delegation gateway is compromised while it holds broad Wavelength spending authority, its card boundaries can be bypassed. The database and policy engine constrain honest gateway execution; they do not constrain an attacker who has taken over the gateway process and its Wavelength credential.

## Pending payments and revocation

A Wavelength `Send` is asynchronous. Revocation blocks all new dispatches and cancels prepared-but-uncommitted payments. It cannot truthfully cancel a payment already accepted by Wavelength. Such a payment stays visible, its reservation remains, and the reconciler follows Wavelength's durable activity until `COMPLETE` or `FAILED`.

## Other v1 limitations

- The owner control plane uses a local bearer token, not user accounts or hardware-backed authentication.
- Tokens are not remotely rotatable; revoke a card and create another.
- SQLite protects one gateway process. Multi-process or distributed deployment would need a database/locking design appropriate to that topology.
- Rate limiting and hostile-internet deployment hardening are intentionally out of scope. Bind the demo to loopback.
- A bearer token can be replayed by anyone who steals it until the card expires or is revoked.
