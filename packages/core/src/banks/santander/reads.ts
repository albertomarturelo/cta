import { toIsoDate } from '../../dates/dates.js';
import type { Cuenta, Movimiento, Saldo } from '../../domain/types.js';
import { BankBlocked, BankError, NotAuthenticated } from '../../errors/errors.js';
import { money, type Moneda } from '../../money/money.js';
import type { HttpAnswer } from '../../seams/seams.js';
import { SANTANDER } from './config.js';

/**
 * Pure reading of Santander's answers (`docs/bank-contract/santander.md`). The
 * raw shape never leaves this module (CONVENTIONS: normalize at the boundary),
 * and an unexpected shape is a `BankError`, never a guess.
 */

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export const unexpected = (what: string) =>
  new BankError(SANTANDER.slug, `El banco respondió con un formato inesperado (${what}).`);

/** `AGRUPACIONCOMERCIAL` → `commercialGroup`, via the product label cta stored (config). */
export function commercialGroupForLabel(tipo: string): string {
  for (const { label, commercialGroup } of Object.values(SANTANDER.accountProducts)) {
    if (label === tipo) return commercialGroup;
  }
  // The driver sets `tipo` from the same table; an unknown label is a bug, not bank data.
  throw unexpected(`tipo de cuenta '${tipo}'`);
}

/**
 * A Santander money string: integer digits, with a trailing minus for negatives
 * (`"9-"`, observed 2026-10-15). Only `CLP` is observed (whole pesos → minor
 * units directly); any other currency's integer scale is not yet observed, so it
 * fails closed rather than guess (ADR-004).
 */
function parseAmount(raw: unknown, moneda: Moneda, what: string): number {
  if (typeof raw !== 'string' || raw.trim() === '') throw unexpected(what);
  const negative = raw.endsWith('-');
  const digits = negative ? raw.slice(0, -1) : raw;
  if (!/^\d+$/.test(digits)) throw unexpected(what);
  if (moneda !== 'CLP') throw unexpected(`monto en ${moneda} (escala no observada)`);
  const n = Number(digits);
  if (!Number.isSafeInteger(n)) throw unexpected(what);
  return negative ? -n : n;
}

const signed = (raw: unknown, moneda: Moneda, what: string) =>
  money(moneda, parseAmount(raw, moneda, what));

/**
 * `balances` answer (contract, Formats): `{balance: {totalBalance,
 * availableBalance, currencyCode, …}}`. cta surfaces the available and the
 * accounting balance; the credit-line figures that ride on it are left out
 * (ADR santander-accounts-from-the-login-answer). The account's own currency is
 * trusted; a `currencyCode` that disagrees is an unexpected shape.
 */
export function parseSaldo(json: unknown, cuenta: Cuenta): Saldo {
  if (!isRecord(json) || !isRecord(json['balance'])) throw unexpected('saldo');
  const bal = json['balance'];
  const code = bal['currencyCode'];
  if (typeof code === 'string' && code !== '' && code !== cuenta.moneda) {
    throw unexpected('moneda del saldo');
  }
  return {
    banco: SANTANDER.slug,
    cuenta: cuenta.numero,
    disponible: signed(bal['availableBalance'], cuenta.moneda, 'saldo disponible'),
    contable: signed(bal['totalBalance'], cuenta.moneda, 'saldo contable'),
  };
}

/**
 * `transactions` answer (contract, Formats): `{movements: [{transactionDate
 * (yyyy-mm-dd), movementAmount, newBalance, observation, chargePaymentFlag,
 * …}]}`. The sign is taken from the amount's own trailing minus, not from the
 * unmapped `chargePaymentFlag`; `tipo` follows the sign (ADR-007).
 */
export function parseMovimientos(json: unknown, cuenta: Cuenta): Movimiento[] {
  if (!isRecord(json) || !Array.isArray(json['movements'])) throw unexpected('movimientos');
  return json['movements'].map((m) => {
    if (!isRecord(m)) throw unexpected('movimiento');
    const { transactionDate, movementAmount, newBalance, observation } = m;
    if (typeof transactionDate !== 'string') throw unexpected('movimiento');
    let fecha: string;
    try {
      fecha = toIsoDate(transactionDate);
    } catch {
      throw unexpected('fecha de movimiento');
    }
    const monto = signed(movementAmount, cuenta.moneda, 'monto de movimiento');
    const hasBalance = typeof newBalance === 'string' && newBalance.trim() !== '';
    return {
      banco: SANTANDER.slug,
      cuenta: cuenta.numero,
      fecha,
      descripcion: typeof observation === 'string' ? observation.trim() : '',
      monto,
      tipo: monto.monto < 0 ? 'cargo' : 'abono',
      ...(hasBalance ? { saldo: signed(newBalance, cuenta.moneda, 'saldo del movimiento') } : {}),
    };
  });
}

/**
 * Unix seconds of the bearer's `exp` — the ONLY claim cta reads (ADR-015): the
 * others carry the customer's identifiers and are never decoded into anything.
 */
export function grantExpiry(token: string): number {
  const payload = token.split('.')[1];
  let exp: unknown;
  try {
    // atob, not Buffer: this module stays free of Node APIs (ADR-003).
    const b64 = (payload ?? '').replace(/-/g, '+').replace(/_/g, '/');
    exp = (JSON.parse(atob(b64.padEnd(Math.ceil(b64.length / 4) * 4, '='))) as { exp?: unknown })
      .exp;
  } catch {
    throw unexpected('autorización de la app');
  }
  if (typeof exp !== 'number' || !Number.isFinite(exp))
    throw unexpected('vencimiento de la sesión');
  return exp;
}

const titleOf = (html: string) =>
  /<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1]?.replace(/\s+/g, ' ').trim() || undefined;

const messageOf = (json: unknown): string | undefined => {
  if (!isRecord(json)) return undefined;
  for (const key of ['error_description', 'mensaje', 'message', 'detail']) {
    const v = json[key];
    if (typeof v === 'string' && v.trim() !== '') return v.trim();
  }
  return undefined;
};

/**
 * Judges an API answer to an HTTP-mode read (ADR-015): the JSON on `200`; `401`
 * → `NotAuthenticated` (the bank revokes the bearer at `exp`, ~10 min); a `403`
 * or a non-JSON `200` (a bot-manager or login wall) → `BankBlocked`; anything
 * else → `BankError`. Decided by content as well as status; never retried
 * (ADR-004). What a read answers past `exp` is not yet observed (contract).
 */
export function judgeApiAnswer(a: HttpAnswer): unknown {
  const isJson = /\bjson\b/i.test(a.contentType);
  if (a.status === 401) throw new NotAuthenticated(SANTANDER.slug);
  if (a.status === 403 || (a.status === 200 && !isJson)) {
    throw new BankBlocked(
      SANTANDER.slug,
      titleOf(a.body) ?? `El banco detuvo la lectura (HTTP ${a.status}, sin datos).`,
    );
  }
  let json: unknown;
  try {
    json = JSON.parse(a.body);
  } catch {
    throw unexpected('respuesta no legible');
  }
  if (a.status !== 200) {
    throw new BankError(SANTANDER.slug, messageOf(json) ?? `El banco respondió ${a.status}.`);
  }
  return json;
}

/** The two codes cta captures from the page's own `session/v1/parameters` request. */
export interface PageCodes {
  readonly clientCode: string;
  readonly organizationCode: string;
}

// Codes are short tokens (no spaces); a value of an unexpected shape fails closed.
const CODE = /^[\w.\-:]{1,80}$/;

/**
 * The seven allowlisted read headers (ADR santander-reads-over-http), assembled
 * from the public config, the page's two codes and the bearer. No cookies, no
 * browser headers; the order and names match what the app sends.
 */
export function buildReadHeaders(
  config: { clientId: string; schemaId: string; spanId: string },
  codes: PageCodes,
  token: string,
): Record<string, string> {
  if (!CODE.test(codes.clientCode)) throw unexpected('header x-client-code');
  if (!CODE.test(codes.organizationCode)) throw unexpected('header x-organization-code');
  return {
    authorization: `${SANTANDER.authScheme} ${token}`,
    'x-santander-client-id': config.clientId,
    'x-schema-id': config.schemaId,
    'x-b3-spanid': config.spanId,
    'x-client-code': codes.clientCode,
    'x-organization-code': codes.organizationCode,
    'content-type': SANTANDER.contentType,
  };
}

/** The read URLs built from the service base in the public config. */
export const balancesUrl = (base: string) =>
  base.replace(/\/+$/, '') + SANTANDER.reads.balancesPath;
export const transactionsUrl = (base: string) =>
  base.replace(/\/+$/, '') + SANTANDER.reads.transactionsPath;
