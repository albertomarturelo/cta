# Santander read headers: three from the public config, two from the page's own session call

## Status

Proposed — 2026-12-11. Amends ADR `santander-accounts-from-the-login-answer`
(and, through it, `santander-reads-over-http`): it replaces "a pure parser reads
`Saldos/assets/web/properties.js` **and the accounts app's bundle** for the
allowlisted header values" with the split below. The token capture, the
four-field product extraction, the RUT rule and the read scope are unchanged.
Becomes Accepted only when the attended spike records the evidence in the gate.

## Context

ADR `santander-accounts-from-the-login-answer` sources every read header from
the app's public files: `x-schema-id` (`USUARIO_ALT`), `x-santander-client-id`
(`X_SANTANDER_CLIENT_ID`), `x-b3-spanid` (`X_B3_SPAN_ID`) and the service URL
(`URL_CONSULTA_SALDO_API_GEE`) from the plain `properties.js`, and
`x-client-code` / `x-organization-code` as "string literals in the app's
bundle". Building the driver surfaced that the last two are not reachable the
way ADR-018 reaches BCI's.

Observed 2026-12-11 (public GETs, no cookies, no session; the files ADR-018
reads):

- `https://mibanco.santander.cl/UI.Web.HB/Private_new/Saldos/assets/web/properties.js`
  is `var propertiesGlobalCuentas = { … }` with unquoted keys and double-quoted
  values. It holds `USUARIO_ALT`, `X_SANTANDER_CLIENT_ID`, `X_B3_SPAN_ID`,
  `URL_CONSULTA_SALDO_API_GEE` (host `openbanking.santander.cl`, the long
  `<service>` segment, `/v1/current-accounts`) and `URL_SESSION_PARAMETERS`. It
  does **not** hold `x-client-code` or `x-organization-code` (all keys were
  enumerated; values never recorded).
- The Saldos app's reachable bundles — `index.html` → `main.<hash>.js`,
  `remoteEntrySaldos.js`, `common.<hash>.js` and the Saldos-remote chunks in its
  `.u` map — do not contain the two header literals or `getApigeeHeaders`. That
  code lives in the exposed module's chunk graph, several of whose chunks are
  provided by the **host shell** (Module Federation), at a base path and under a
  chunk map the Saldos `remoteEntry` does not pin. Chasing it would mean fetching
  the host shell's runtime and an open set of chunks at every login — fragile,
  and more bank traffic than ADR-018's two-file hop.

The contract already records (2026-10-14) that the bank's page, on landing and
with **no click**, calls `openbanking.santander.cl/party_authentication/session/v1/parameters`
carrying exactly `authorization`, `x-client-code` and `x-organization-code`.
That is ADR-015's original form — a header the page sends by itself — and it
touches no account data.

## Decision

The driver builds the read header set from two sources, both captured during the
one attended login, neither requiring a click after the user's typing:

- **From the plain public config** (`properties.js`, fetched with a public GET,
  no cookie, no token — ADR-018), by key: `x-santander-client-id` =
  `X_SANTANDER_CLIENT_ID` (the config's value, which the bank accepts and which
  differs from the page's — equality probe), `x-schema-id` = `USUARIO_ALT`,
  `x-b3-spanid` = `X_B3_SPAN_ID`, and the service base URL =
  `URL_CONSULTA_SALDO_API_GEE`. A missing key fails the login naming the file.
- **From the page's own `session/v1/parameters` request** (fired automatically
  on landing, ADR-015 page-grant form): `x-client-code` and `x-organization-code`
  only, read from that request's headers by name. Nothing else of that request,
  and no account data, is read. If the request does not come within a bounded
  wait after the token, the login fails at once naming the step.
- `content-type` is the constant `application/json`; `authorization` is
  `Bearer <access_token>` from the token answer (ADR-015: only `exp` decoded).
- **Header allowlist unchanged** (ADR `santander-reads-over-http`): exactly
  `authorization`, `x-santander-client-id`, `x-schema-id`, `x-b3-spanid`,
  `x-client-code`, `x-organization-code`, `content-type`. No cookies, no browser
  headers, no bot-manager telemetry.
- **No hard-coding.** The two codes are captured live, never written to the repo
  (they are not read from a file, and not stored: an HTTP-mode driver persists
  nothing — ADR-015). No bank client ID lands in the repo (ADR-018).

## Evidence gate

Accepted only when the attended spike records, with dates, in
`bank-contract/santander.md`:

1. that `session/v1/parameters` fires on landing with **no click**, carrying
   `x-client-code` and `x-organization-code`;
2. that `balances` and `transactions` answer `200` from Node with the seven
   allowlisted headers assembled from the config and that call (as the
   2026-10-15 equality probe showed, now with the two codes sourced this way);
3. the `accountId` = `OFICINACONTRATO` + `NUMEROCONTRATO` concatenation compared
   on the wire (the item ADR `santander-accounts-from-the-login-answer` already
   left to the first live login).

Until then the driver exists with its pure parts tested on synthetic data; it is
not declared live.

## Alternatives Considered

1. **Parse the two codes from the host shell's bundle.** Rejected: it requires
   resolving a second Module Federation runtime and an open set of chunks at
   every login — fragile and more bank traffic, for two values the page already
   hands over on landing.
2. **Hard-code `x-client-code` / `x-organization-code` with an observation
   date.** Rejected: ADR-018 keeps the bank's identifiers out of the public repo
   and prefers today's value over a pinned one.
3. **Capture all read headers from the page's own requests.** Rejected:
   `x-santander-client-id` must be the config's, not the page's (they differ and
   the bank accepts the config's — equality probe); the openbanking reads that
   carry the full set need a click, which the login must not do.
4. **No Santander driver.** Rejected: the contract and the accepted ADRs show a
   viable path; this only refines where two of seven headers come from.

## Consequences

- The login captures the token answer and one automatic page request, and
  fetches one public file. No click after the user's typing; reads never open a
  browser.
- If the bank stops firing `session/v1/parameters` on landing, or drops those
  two headers from it, the login fails naming the step and a new observation
  decides (ADR-004).
- CONVENTIONS ("A driver declares its `readMode`… `http`… headers from the
  bundle") gains this per-bank note when the ADR is Accepted.
