# Itaú Chile (`itau`, code 039)

Last verified: 2026-12-11 (public pages only — plain HTTPS GETs, honest client, no session, no cookies; no login)

This is a **pending contract**: only the public surface was observed, with no
attended login. The login flow and the reads are not yet observed. Values here
are shapes; `<angle>` placeholders are never real data (contract README,
ADR-004/009).

## Readable under ADR-004?

**Unknown — needs an attended spike.** The public site sits behind an
Imperva/Incapsula edge that answers `403` to a plain non-browser client, so the
login app and its reads cannot be mapped without the account holder's own visible
browser. Whether the login completes without evading a control is decided by the
attended spike. A challenge the account holder resolves themselves in the visible
browser (a CAPTCHA they solve, a step they complete) is allowed under ADR-004 —
what ADR-004 forbids is cta solving the challenge, or spoofing, stealth or
proxies. The spike ends as "not readable under ADR-004", with the bank's words,
only if the bank blocks, or if a challenge would need cta itself to act.

## Public recon (2026-12-11, no session)

- `https://www.itau.cl` and `https://www.itau.cl/personas` answer `403 Forbidden`
  from an Imperva/Incapsula edge (`X-Iinfo` header; `visid_incap_*` /
  `incap_ses_*` cookies on `.itau.cl`) to a plain non-browser client.
- No login app, bundle or endpoint is reachable this way. cta does not spoof a
  browser user-agent to pass the edge (ADR-004); the account holder's real
  Chromium passes it as itself during the attended spike.

## Login

- Not yet observed (attended spike). Record: entry URL, flow steps, where
  credentials are typed, second factor at login and its kind, how success,
  failure and lock look.

## Session

- Not yet observed. Record what holds it (bearer vs cookies), observed lifetime,
  how an expired session shows up.

## Reads

### Accounts / balances
- Not yet observed. Record source (JSON endpoint vs rendered page), request and
  response shapes (synthetic), and whether a RUT is required in any request.

### Movements
- Not yet observed. Record source, date-range parameters, paging, response shape.

## Formats

- Not yet observed (money, dates, signs, account types as the bank renders them).

## Errors and blocks

- Not yet observed beyond the public `403` above. Record verbatim messages seen
  at login.

## Second factor on writes (for a future ADR-008 surface)

- Not observed (cta is read-only).
