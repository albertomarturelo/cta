import { describe, expect, it } from 'vitest';

import { BankError } from '../../errors/errors.js';
import { parseReadConfig } from './properties.js';

// A synthetic copy of the public config's shape (values invented; no real ids).
const propsJs = (over: Partial<Record<string, string>> = {}) => {
  const v = {
    USUARIO_ALT: 'SCHEM',
    X_SANTANDER_CLIENT_ID: 'synthetic-client-id-value',
    X_B3_SPAN_ID: 'synthetic-span-id',
    URL_CONSULTA_SALDO_API_GEE: 'https://openbanking.santander.cl/svc-segment/v1/current-accounts',
    ...over,
  };
  // The public file uses unquoted keys and double-quoted values (observed
  // 2026-12-18). A decoy global and an ignored key prove the parser picks the
  // right object and skips the rest; all values here are invented.
  return `
/* a decoy global the parser must not pick */
var pInfra = { old: "https://example.invalid/old" };
var propertiesGlobalCuentas = {
  production: true,
  USUARIO_ALT: "${v.USUARIO_ALT}",
  IGNORED_DECOY: "ignored",
  X_SANTANDER_CLIENT_ID: "${v.X_SANTANDER_CLIENT_ID}",
  X_B3_SPAN_ID: "${v.X_B3_SPAN_ID}",
  URL_CONSULTA_SALDO_API_GEE: "${v.URL_CONSULTA_SALDO_API_GEE}",
  USE_APIGEE: false
};
`;
};

describe('santander/properties parseReadConfig', () => {
  it('reads the three ids and the service base', () => {
    expect(parseReadConfig(propsJs())).toEqual({
      clientId: 'synthetic-client-id-value',
      schemaId: 'SCHEM',
      spanId: 'synthetic-span-id',
      serviceBaseUrl: 'https://openbanking.santander.cl/svc-segment/v1/current-accounts',
    });
  });

  it('ignores // comments between keys without eating the https:// in a value', () => {
    const js = `var propertiesGlobalCuentas = {
      USUARIO_ALT: 'SCHEM',
      // APIGEE CONFIGURATION
      X_SANTANDER_CLIENT_ID: 'synthetic-client-id-value',
      X_B3_SPAN_ID: 'synthetic-span-id', /* inline */
      URL_CONSULTA_SALDO_API_GEE: 'https://openbanking.santander.cl/svc/v1/current-accounts'
    };`;
    expect(parseReadConfig(js)).toEqual({
      clientId: 'synthetic-client-id-value',
      schemaId: 'SCHEM',
      spanId: 'synthetic-span-id',
      serviceBaseUrl: 'https://openbanking.santander.cl/svc/v1/current-accounts',
    });
  });

  it('accepts single-quoted values too', () => {
    const js = `var propertiesGlobalCuentas = {
      USUARIO_ALT: 'SCHEM',
      X_SANTANDER_CLIENT_ID: 'synthetic-client-id-value',
      X_B3_SPAN_ID: 'synthetic-span-id',
      URL_CONSULTA_SALDO_API_GEE: 'https://openbanking.santander.cl/svc/v1/current-accounts'
    };`;
    expect(parseReadConfig(js).schemaId).toBe('SCHEM');
  });

  it('strips a trailing slash on the service base', () => {
    const js = propsJs({
      URL_CONSULTA_SALDO_API_GEE: 'https://openbanking.santander.cl/svc/v1/current-accounts/',
    });
    expect(parseReadConfig(js).serviceBaseUrl).toBe(
      'https://openbanking.santander.cl/svc/v1/current-accounts',
    );
  });

  it('fails closed on a missing key', () => {
    expect(() => parseReadConfig(propsJs({ USUARIO_ALT: '' }))).toThrow(BankError);
    expect(() => parseReadConfig('var other = { X: "y" };')).toThrow(BankError);
  });

  it('refuses a service URL on the wrong host or path', () => {
    expect(() =>
      parseReadConfig(
        propsJs({ URL_CONSULTA_SALDO_API_GEE: 'https://evil.example.com/v1/current-accounts' }),
      ),
    ).toThrow(BankError);
    expect(() =>
      parseReadConfig(
        propsJs({ URL_CONSULTA_SALDO_API_GEE: 'https://openbanking.santander.cl/svc/v1/other' }),
      ),
    ).toThrow(BankError);
    expect(() =>
      parseReadConfig(
        propsJs({
          URL_CONSULTA_SALDO_API_GEE: 'http://openbanking.santander.cl/svc/v1/current-accounts',
        }),
      ),
    ).toThrow(BankError);
  });
});
