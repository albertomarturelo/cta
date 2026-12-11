import { describe, expect, it } from 'vitest';

import type { Cuenta } from '../../domain/types.js';
import { BankBlocked, BankError, NotAuthenticated } from '../../errors/errors.js';
import { money } from '../../money/money.js';
import {
  balancesUrl,
  buildReadHeaders,
  commercialGroupForLabel,
  grantExpiry,
  judgeApiAnswer,
  parseMovimientos,
  parseSaldo,
  transactionsUrl,
} from './reads.js';

const cuenta = (over: Partial<Cuenta> = {}): Cuenta => ({
  banco: 'santander',
  numero: '00123456789',
  tipo: 'Cuenta Corriente',
  moneda: 'CLP',
  ...over,
});

describe('santander/reads parseSaldo', () => {
  const base = {
    balance: { totalBalance: '1100790', availableBalance: '1085790', currencyCode: 'CLP' },
  };

  it('reads available and accounting balance in whole pesos', () => {
    expect(parseSaldo(base, cuenta())).toEqual({
      banco: 'santander',
      cuenta: '00123456789',
      disponible: money('CLP', 1085790),
      contable: money('CLP', 1100790),
    });
  });

  it('rejects an empty or non-digit amount, and a currency that disagrees', () => {
    expect(() =>
      parseSaldo({ balance: { ...base.balance, availableBalance: '' } }, cuenta()),
    ).toThrow(BankError);
    expect(() =>
      parseSaldo({ balance: { ...base.balance, totalBalance: '1.000' } }, cuenta()),
    ).toThrow(BankError);
    expect(() =>
      parseSaldo({ balance: { ...base.balance, currencyCode: 'USD' } }, cuenta()),
    ).toThrow(BankError);
    expect(() => parseSaldo({ saldo: 1 }, cuenta())).toThrow(BankError);
  });

  it('refuses a currency whose integer scale is not observed', () => {
    const usd = {
      balance: { totalBalance: '1000', availableBalance: '1000', currencyCode: 'USD' },
    };
    expect(() => parseSaldo(usd, cuenta({ moneda: 'USD' }))).toThrow(BankError);
  });
});

describe('santander/reads parseMovimientos', () => {
  it('signs from the trailing minus and sets tipo from the sign', () => {
    const json = {
      movements: [
        {
          transactionDate: '2026-11-20',
          movementAmount: '46660-',
          newBalance: '1100790',
          observation: ' PAGO LUZ ',
        },
        { transactionDate: '2026-11-19', movementAmount: '213680', observation: 'ABONO SUELDO' },
      ],
    };
    const movs = parseMovimientos(json, cuenta());
    expect(movs[0]).toEqual({
      banco: 'santander',
      cuenta: '00123456789',
      fecha: '2026-11-20',
      descripcion: 'PAGO LUZ',
      monto: money('CLP', -46660),
      tipo: 'cargo',
      saldo: money('CLP', 1100790),
    });
    expect(movs[1]).toMatchObject({ monto: money('CLP', 213680), tipo: 'abono' });
    expect(movs[1]).not.toHaveProperty('saldo');
  });

  it('rejects an unexpected shape instead of guessing', () => {
    expect(() =>
      parseMovimientos({ movements: [{ transactionDate: 1, movementAmount: '1' }] }, cuenta()),
    ).toThrow(BankError);
    expect(() =>
      parseMovimientos(
        { movements: [{ transactionDate: '2026-11-20', movementAmount: 'x' }] },
        cuenta(),
      ),
    ).toThrow(BankError);
    expect(() => parseMovimientos({ rows: [] }, cuenta())).toThrow(BankError);
  });
});

describe('santander/reads headers and helpers', () => {
  const b64url = (o: unknown) =>
    btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const bearer = (claims: unknown) => ['Bearer h', b64url(claims), 's'].join('.');

  it('reads only exp from the bearer', () => {
    expect(grantExpiry(bearer({ exp: 1_900_000_000, otro: 'x' }))).toBe(1_900_000_000);
    expect(() => grantExpiry(bearer({ otro: 'x' }))).toThrow(BankError);
    expect(() => grantExpiry('opaque')).toThrow(BankError);
  });

  it('assembles exactly the seven allowlisted headers', () => {
    const token = ['h', b64url({ exp: 1 }), 's'].join('.');
    const headers = buildReadHeaders(
      { clientId: 'CID32', schemaId: 'GHOBP', spanId: 'SPAN17' },
      { clientCode: 'CC01', organizationCode: 'ORG02' },
      token,
    );
    expect(Object.keys(headers).sort()).toEqual(
      [
        'authorization',
        'content-type',
        'x-b3-spanid',
        'x-client-code',
        'x-organization-code',
        'x-santander-client-id',
        'x-schema-id',
      ].sort(),
    );
    expect(headers['authorization']).toBe(`Bearer ${token}`);
    expect(headers['content-type']).toBe('application/json');
  });

  it('fails closed on a code of an unexpected shape', () => {
    const token = ['h', b64url({ exp: 1 }), 's'].join('.');
    const cfg = { clientId: 'CID', schemaId: 'S', spanId: 'SP' };
    expect(() =>
      buildReadHeaders(cfg, { clientCode: 'has space', organizationCode: 'ORG' }, token),
    ).toThrow(BankError);
    expect(() => buildReadHeaders(cfg, { clientCode: 'CC', organizationCode: '' }, token)).toThrow(
      BankError,
    );
  });

  it('maps the account group label to its commercial group', () => {
    expect(commercialGroupForLabel('Cuenta Corriente')).toBe('');
    expect(commercialGroupForLabel('Cuenta Vista')).toBe('');
    expect(commercialGroupForLabel('Cuenta de Ahorro')).toBe('AHR');
    expect(() => commercialGroupForLabel('otra')).toThrow(BankError);
  });

  it('builds the read URLs from the service base', () => {
    const base = 'https://openbanking.santander.cl/svc/v1/current-accounts';
    expect(balancesUrl(base)).toBe(`${base}/balances`);
    expect(transactionsUrl(base)).toBe(`${base}/transactions`);
    expect(balancesUrl(`${base}/`)).toBe(`${base}/balances`);
  });
});

describe('santander/reads judgeApiAnswer', () => {
  const json = (status: number, body: unknown) => ({
    status,
    contentType: 'application/json;charset=UTF-8',
    body: JSON.stringify(body),
  });
  const page = (status: number, html: string) => ({ status, contentType: 'text/html', body: html });

  it('returns the JSON of a 200', () => {
    expect(judgeApiAnswer(json(200, { balance: {} }))).toEqual({ balance: {} });
  });

  it('maps 401 to NotAuthenticated and 403 or a non-JSON 200 to a block', () => {
    expect(() => judgeApiAnswer(json(401, { error: 'invalid_token' }))).toThrow(NotAuthenticated);
    expect(() => judgeApiAnswer(json(403, { error: 'forbidden' }))).toThrow(BankBlocked);
    expect(() =>
      judgeApiAnswer(page(200, '<html><title> Acceso denegado </title></html>')),
    ).toThrow(BankBlocked);
  });

  it('surfaces the bank message on another status', () => {
    const e = (() => {
      try {
        judgeApiAnswer(json(500, { message: 'Servicio no disponible' }));
      } catch (err) {
        return err;
      }
      return undefined;
    })();
    expect(e).toBeInstanceOf(BankError);
    expect((e as BankError).message).toBe('Servicio no disponible');
  });
});
