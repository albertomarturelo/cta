import { describe, expect, it } from 'vitest';

import { BankError } from '../../errors/errors.js';
import { extractLoginGrant } from './login-answer.js';

const b64url = (o: unknown) =>
  btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const token = ['h', b64url({ exp: 1_900_000_000 }), 's'].join('.');

const product = (over: Record<string, unknown>) => ({
  OFICINACONTRATO: '0012',
  NUMEROCONTRATO: '3456789',
  CODIGOMONEDA: 'CLP',
  AGRUPACIONCOMERCIAL: 'CCC',
  // identity and amounts the extractor must never read:
  NUMEROPAN: '0000000000000000',
  GLOSACORTA: 'nombre del titular ejemplo',
  MONTODISPONIBLE: '999999',
  ...over,
});

const answer = (rows: Record<string, unknown>) => ({
  access_token: token,
  refresh_token: 'should-not-be-read',
  CrucedeProducto: {
    ESCALARES: { nombre: 'NOMBRE APELLIDO', documento: '0-0' },
    MATRICES: { MATRIZCAPTACIONES: rows },
  },
});

describe('santander/login-answer extractLoginGrant', () => {
  it('takes the bearer and the four product fields, dropping the rest', () => {
    const grant = extractLoginGrant(
      answer({
        e1: [
          product({}),
          product({ OFICINACONTRATO: '0099', NUMEROCONTRATO: '111', AGRUPACIONCOMERCIAL: 'CCM' }),
          product({ OFICINACONTRATO: '0077', NUMEROCONTRATO: '222', AGRUPACIONCOMERCIAL: 'AHR' }),
        ],
      }),
    );
    expect(grant.accessToken).toBe(token);
    expect(grant.expiresAt).toBe(1_900_000_000);
    expect(grant.cuentas).toEqual([
      { banco: 'santander', numero: '00123456789', tipo: 'Cuenta Corriente', moneda: 'CLP' },
      { banco: 'santander', numero: '0099111', tipo: 'Cuenta Vista', moneda: 'CLP' },
      { banco: 'santander', numero: '0077222', tipo: 'Cuenta de Ahorro', moneda: 'CLP' },
    ]);
    // No identity or amount field leaks into the account objects.
    for (const c of grant.cuentas)
      expect(Object.keys(c).sort()).toEqual(['banco', 'moneda', 'numero', 'tipo']);
  });

  it('skips non-current-account groups and currencies it cannot represent', () => {
    const grant = extractLoginGrant(
      answer({
        e1: [
          product({ AGRUPACIONCOMERCIAL: 'LCR' }),
          product({ AGRUPACIONCOMERCIAL: 'TCR' }),
          product({ AGRUPACIONCOMERCIAL: 'HIP' }),
          product({ CODIGOMONEDA: 'EUR' }),
        ],
        e2: [product({ OFICINACONTRATO: '0001', NUMEROCONTRATO: '9', AGRUPACIONCOMERCIAL: 'CCC' })],
      }),
    );
    expect(grant.cuentas).toEqual([
      { banco: 'santander', numero: '00019', tipo: 'Cuenta Corriente', moneda: 'CLP' },
    ]);
  });

  it('fails on a missing token, a missing product block, or a bad account number', () => {
    expect(() => extractLoginGrant({ CrucedeProducto: {} })).toThrow(BankError);
    expect(() => extractLoginGrant({ access_token: 'opaque', CrucedeProducto: {} })).toThrow(
      BankError,
    );
    expect(() =>
      extractLoginGrant({ access_token: token, CrucedeProducto: { MATRICES: {} } }),
    ).toThrow(BankError);
    expect(() => extractLoginGrant(answer({ e1: [product({ NUMEROCONTRATO: 'abc' })] }))).toThrow(
      BankError,
    );
  });

  it('accepts an empty product list (no current accounts)', () => {
    expect(extractLoginGrant(answer({ e1: [] })).cuentas).toEqual([]);
  });
});
