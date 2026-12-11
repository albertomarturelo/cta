import type { Cuenta } from '../../domain/types.js';
import { isMoneda } from '../../money/money.js';
import { SANTANDER, type SantanderAccountGroup } from './config.js';
import { grantExpiry, isRecord, unexpected } from './reads.js';

/**
 * Reads the login's `oauth2/token` answer (ADR santander-accounts-from-the-login-answer):
 * the bearer and, per product, exactly four fields. The answer also carries the
 * customer's identity (names, document number, segment) and amounts; those are
 * never read by name, so they never reach driver code, a log or an error. The
 * parsed object is dropped by the caller after this returns.
 */

export interface SantanderLoginGrant {
  readonly accessToken: string;
  readonly expiresAt: number;
  readonly cuentas: readonly Cuenta[];
}

const isAccountGroup = (g: string): g is SantanderAccountGroup =>
  Object.hasOwn(SANTANDER.accountProducts, g);

// Account identifiers are digit strings; office + contract concatenate into the id.
const DIGITS = /^\d{1,30}$/;

/** Walks an allowlisted path; a missing step fails the login naming it (never a guess). */
function at(obj: unknown, ...keys: string[]): unknown {
  let cur: unknown = obj;
  for (const k of keys) {
    if (!isRecord(cur)) throw unexpected(`respuesta de inicio de sesión (${keys.join('.')})`);
    cur = cur[k];
  }
  return cur;
}

export function extractLoginGrant(json: unknown): SantanderLoginGrant {
  const accessToken = isRecord(json) ? json['access_token'] : undefined;
  if (typeof accessToken !== 'string' || accessToken.split('.').length !== 3) {
    throw unexpected('token de acceso');
  }
  const pb = SANTANDER.productBlock;
  const captaciones = at(json, pb.root, pb.matrices, pb.captaciones);
  if (!isRecord(captaciones)) throw unexpected('bloque de productos');

  const cuentas: Cuenta[] = [];
  let anyRow = false;
  for (const row of pb.rows) {
    const list = captaciones[row];
    if (list === undefined) continue;
    if (!Array.isArray(list)) throw unexpected(`productos (${row})`);
    anyRow = true;
    for (const p of list) {
      if (!isRecord(p)) throw unexpected('producto');
      const f = pb.fields;
      const group = p[f.group];
      // Only the three current-account product types; every other is skipped.
      if (typeof group !== 'string' || !isAccountGroup(group)) continue;
      const office = p[f.office];
      const contract = p[f.contract];
      const currency = p[f.currency];
      if (
        typeof office !== 'string' ||
        typeof contract !== 'string' ||
        !DIGITS.test(office) ||
        !DIGITS.test(contract)
      ) {
        throw unexpected('número de cuenta');
      }
      // A product currency cta cannot represent (not CLP/USD) is skipped, not guessed.
      if (typeof currency !== 'string' || !isMoneda(currency)) continue;
      cuentas.push({
        banco: SANTANDER.slug,
        numero: `${office}${contract}`,
        tipo: SANTANDER.accountProducts[group].label,
        moneda: currency,
      });
    }
  }
  if (!anyRow) throw unexpected('bloque de productos (filas)');
  return { accessToken, expiresAt: grantExpiry(accessToken), cuentas };
}
