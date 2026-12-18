/**
 * Santander Chile's observed wire contract — the ONLY place its hostnames,
 * endpoints and markers live (CONVENTIONS). Every value is first-hand observed
 * and recorded in `docs/bank-contract/santander.md` (ADR-004). No bank client
 * ID is here: the rotating `x-santander-client-id` and the two codes are read
 * live at login, never pinned (ADR-018, ADR `santander-read-headers-source`).
 */
export const SANTANDER = {
  slug: 'santander',
  code: '037',
  name: 'Banco Santander Chile',

  // observed at https://mibanco.santander.cl/UI.Web.HB/Private_new/frame/#/public/login?redirect=false
  // on 2026-10-14 (the personas login the bank's own flow uses; Angular shell,
  // client-side routing — there is no landing document to wait for)
  loginEntryUrl:
    'https://mibanco.santander.cl/UI.Web.HB/Private_new/frame/#/public/login?redirect=false',

  // observed at this URL on 2026-10-14: the page's own OAuth password grant; its
  // 200 answer carries access_token and the CrucedeProducto product block. The
  // login ends here (ADR santander-accounts-from-the-login-answer). cta watches,
  // never sends it.
  tokenCall: {
    host: 'apideveloper.santander.cl',
    path: '/sancl/privado/party_authentication_restricted/party_auth_dss/v1/oauth2/token',
  },

  // observed on 2026-10-14: the Apigee gateway that answers the reads and the
  // session-parameters call; reads carry a Bearer and the allowlisted headers.
  openbankingHost: 'openbanking.santander.cl',

  // observed at https://openbanking.santander.cl/party_authentication/session/v1/parameters
  // on 2026-10-14: the page calls it automatically on landing (no click),
  // carrying authorization, x-client-code and x-organization-code. cta takes
  // the two codes from this request's headers (ADR santander-read-headers-source).
  sessionParamsCall: {
    host: 'openbanking.santander.cl',
    path: '/party_authentication/session/v1/parameters',
  },

  // observed at this URL on 2026-12-11, re-confirmed 2026-12-18 (public GET, no
  // cookie, no session): the accounts app's plain config,
  // `var propertiesGlobalCuentas = { … }` with unquoted keys and double-quoted
  // values. Holds the read config below.
  propertiesUrl:
    'https://mibanco.santander.cl/UI.Web.HB/Private_new/Saldos/assets/web/properties.js',

  // The global the accounts app's getApigeeHeaders() reads (contract, Read
  // headers from the public config), and the keys cta takes from it.
  propertiesGlobal: 'propertiesGlobalCuentas',
  configKeys: {
    // observed 2026-10-15/2026-12-11: 32-char client id → x-santander-client-id
    // (the config's value, which the bank accepts and which differs from the
    // page's — equality probe). Value never recorded.
    clientId: 'X_SANTANDER_CLIENT_ID',
    // 5-char schema id → x-schema-id
    schemaId: 'USUARIO_ALT',
    // 17-char span id → x-b3-spanid
    spanId: 'X_B3_SPAN_ID',
    // https://openbanking.santander.cl/<service>/v1/current-accounts (the long
    // <service> segment built into the config); reads append /balances, /transactions
    serviceBaseUrl: 'URL_CONSULTA_SALDO_API_GEE',
  },

  // observed on openbanking.santander.cl on 2026-10-14: current-accounts reads.
  reads: {
    balancesPath: '/balances',
    transactionsPath: '/transactions',
  },

  // The seven read headers the allowlist permits (ADR santander-reads-over-http).
  // Nothing else — no cookies, no browser headers, no bot-manager telemetry.
  readHeaderAllowlist: [
    'authorization',
    'x-santander-client-id',
    'x-schema-id',
    'x-b3-spanid',
    'x-client-code',
    'x-organization-code',
    'content-type',
  ],
  // The two codes cta captures from the page's session/v1/parameters request.
  pageHeaderNames: { clientCode: 'x-client-code', organizationCode: 'x-organization-code' },
  contentType: 'application/json',
  authScheme: 'Bearer',

  // observed 2026-10-15 (the accounts app's setValueProduct/getSaldo): the
  // product block is CrucedeProducto.MATRICES.MATRIZCAPTACIONES.e1[] / .e2[].
  // Per product, cta reads exactly these four fields and drops the rest
  // (ADR santander-accounts-from-the-login-answer): office+contract concatenate
  // into accountId, CODIGOMONEDA is the currency, AGRUPACIONCOMERCIAL the type.
  productBlock: {
    root: 'CrucedeProducto',
    matrices: 'MATRICES',
    captaciones: 'MATRIZCAPTACIONES',
    rows: ['e1', 'e2'] as const,
    fields: {
      office: 'OFICINACONTRATO',
      contract: 'NUMEROCONTRATO',
      currency: 'CODIGOMONEDA',
      group: 'AGRUPACIONCOMERCIAL',
    },
  },

  // observed 2026-10-15: the product types read through current-accounts, with
  // the Spanish label cta reports (the bank's glosa is not read — identity
  // minimization) and the commercialGroup the read body carries ('AHR' only for
  // savings, else ''). Every other AGRUPACIONCOMERCIAL (LCR, TCR, loans,
  // mortgages) is skipped by the extractor.
  accountProducts: {
    CCC: { label: 'Cuenta Corriente', commercialGroup: '' },
    CCM: { label: 'Cuenta Vista', commercialGroup: '' },
    AHR: { label: 'Cuenta de Ahorro', commercialGroup: 'AHR' },
  },
} as const;

export type SantanderAccountGroup = keyof typeof SANTANDER.accountProducts;
