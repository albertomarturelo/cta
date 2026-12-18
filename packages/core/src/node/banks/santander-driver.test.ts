import { describe, expect, it } from 'vitest';

import { BankBlocked, BankError, NotAuthenticated, NotYetSupported } from '../../errors/errors.js';
import type { HttpAnswer, HttpClient, ReadGrant } from '../../seams/seams.js';
import { defaultDrivers } from '../../node.js';
import { SantanderDriver } from './santander-driver.js';

// Synthetic grant and answers (contract shapes, invented values).
const grant: ReadGrant = {
  banco: 'santander',
  headers: { authorization: 'Bearer synthetic', 'x-client-code': 'CC01' },
  expiresAt: 1_900_000_000,
  cuentas: [
    { banco: 'santander', numero: '00123456789', tipo: 'Cuenta Corriente', moneda: 'CLP' },
    { banco: 'santander', numero: '0099111', tipo: 'Cuenta de Ahorro', moneda: 'CLP' },
  ],
  readBaseUrl: 'https://openbanking.santander.cl/svc/v1/current-accounts',
};
const auth = { kind: 'grant' as const, grant };

class FakeHttp implements HttpClient {
  readonly sent: { url: string; headers: Readonly<Record<string, string>>; body: unknown }[] = [];
  constructor(private readonly answer: (url: string, body: unknown) => HttpAnswer) {}
  async get(url: string, headers: Readonly<Record<string, string>>) {
    this.sent.push({ url, headers, body: undefined });
    return this.answer(url, undefined);
  }
  async post(url: string, headers: Readonly<Record<string, string>>, body: string) {
    const parsed: unknown = JSON.parse(body);
    this.sent.push({ url, headers, body: parsed });
    return this.answer(url, parsed);
  }
}

const ok = (body: unknown): HttpAnswer => ({
  status: 200,
  contentType: 'application/json',
  body: JSON.stringify(body),
});
const balance = (available: string, total: string) =>
  ok({ balance: { availableBalance: available, totalBalance: total, currencyCode: 'CLP' } });

describe('SantanderDriver registration (draft, #43)', () => {
  it('is out of the default registry until the CTA_SANTANDER_DRAFT=1 opt-in', () => {
    expect(defaultDrivers({}).map((d) => d.slug)).not.toContain('santander');
    expect(defaultDrivers({ CTA_SANTANDER_DRAFT: '0' }).map((d) => d.slug)).not.toContain(
      'santander',
    );
    expect(defaultDrivers({ CTA_SANTANDER_DRAFT: '1' }).map((d) => d.slug)).toEqual([
      'bci',
      'santander',
    ]);
  });
});

describe('SantanderDriver reads', () => {
  it('identifies itself and reads over HTTP (ADR-015)', () => {
    const d = new SantanderDriver();
    expect([d.slug, d.code, d.readMode]).toEqual(['santander', '037', 'http']);
  });

  it('lists the accounts captured at login, with no request', async () => {
    const http = new FakeHttp(() => ok({}));
    const d = new SantanderDriver({ http });
    expect((await d.cuentas(auth)).map((c) => c.numero)).toEqual(['00123456789', '0099111']);
    expect(http.sent).toEqual([]);
  });

  it('reads each balance with the grant headers and the account read body', async () => {
    const http = new FakeHttp((_url, body) => {
      const id = (body as { accountId: string }).accountId;
      return id === '00123456789' ? balance('950000', '1000000') : balance('50000', '50000');
    });
    const d = new SantanderDriver({ http });
    const out = await d.saldos(auth);
    expect(out.map((s) => [s.cuenta, s.disponible.monto])).toEqual([
      ['00123456789', 950000],
      ['0099111', 50000],
    ]);
    expect(http.sent[0]?.url).toBe(
      'https://openbanking.santander.cl/svc/v1/current-accounts/balances',
    );
    expect(http.sent[0]?.headers).toEqual(grant.headers);
    // commercialGroup is '' for a current account, 'AHR' for savings.
    expect(http.sent[0]?.body).toEqual({
      accountId: '00123456789',
      currency: 'CLP',
      commercialGroup: '',
    });
    expect(http.sent[1]?.body).toEqual({
      accountId: '0099111',
      currency: 'CLP',
      commercialGroup: 'AHR',
    });
  });

  it('reads one account by its last 4 digits', async () => {
    const http = new FakeHttp(() => balance('1', '1'));
    const out = await new SantanderDriver({ http }).saldos(auth, '6789');
    expect(out.map((s) => s.cuenta)).toEqual(['00123456789']);
    expect(http.sent).toHaveLength(1);
  });

  it('queries transactions with the requested range and reports coverage', async () => {
    const http = new FakeHttp(() =>
      ok({
        movements: [
          {
            transactionDate: '2026-11-20',
            movementAmount: '25000-',
            newBalance: '1000000',
            observation: 'LUZ',
          },
          { transactionDate: '2026-11-10', movementAmount: '50000', observation: 'SUELDO' },
        ],
      }),
    );
    const d = new SantanderDriver({ http });
    const out = await d.movimientos(auth, { desde: '2026-11-15', hasta: '2026-11-30' }, '6789');
    expect(http.sent[0]?.url).toBe(
      'https://openbanking.santander.cl/svc/v1/current-accounts/transactions',
    );
    expect(http.sent[0]?.body).toEqual({
      accountId: '00123456789',
      currency: 'CLP',
      commercialGroup: '',
      openingDate: '2026-11-15',
      closingDate: '2026-11-30',
    });
    // Filtered to the requested range; coverage complete (reached before the start).
    expect(out.movimientos.map((m) => m.fecha)).toEqual(['2026-11-20']);
    expect(out.cobertura[0]).toMatchObject({ cuenta: '00123456789', completo: true });
  });

  it('defaults the window when no range is given, reaching back DEFAULT_DAYS from today', async () => {
    const seen: Record<string, string> = {};
    const http = new FakeHttp((_url, body) => {
      const b = body as { openingDate: string; closingDate: string };
      seen['openingDate'] = b.openingDate;
      seen['closingDate'] = b.closingDate;
      return ok({ movements: [] });
    });
    const d = new SantanderDriver({ http, now: () => new Date('2026-12-11T12:00:00Z') });
    const out = await d.movimientos(auth, {}, '6789');
    expect(seen['closingDate']).toBe('2026-12-11');
    expect(seen['openingDate']).toBe('2026-09-12'); // 90 days before
    expect(out.cobertura[0]).toMatchObject({ completo: false });
  });

  it('answers NotYetSupported for tarjetas (TCR not observed)', async () => {
    const d = new SantanderDriver({ http: new FakeHttp(() => ok({})) });
    await expect(d.tarjetas(auth, {})).rejects.toBeInstanceOf(NotYetSupported);
  });

  it('treats stored cookies and a missing read base as no session', async () => {
    const d = new SantanderDriver({ http: new FakeHttp(() => ok({})) });
    const cookies = {
      kind: 'cookies' as const,
      session: { banco: 'santander', cookies: [], savedAt: 'x' },
    };
    await expect(d.saldos(cookies)).rejects.toBeInstanceOf(NotAuthenticated);
    const { readBaseUrl: _omit, ...grantWithoutBase } = grant;
    const noBase = { kind: 'grant' as const, grant: grantWithoutBase };
    await expect(d.saldos(noBase)).rejects.toBeInstanceOf(BankError);
  });

  it('stops at the first expired or blocked answer, never retrying', async () => {
    const expired = new FakeHttp(() => ({
      status: 401,
      contentType: 'application/json',
      body: '{}',
    }));
    await expect(new SantanderDriver({ http: expired }).saldos(auth)).rejects.toBeInstanceOf(
      NotAuthenticated,
    );
    expect(expired.sent).toHaveLength(1);
    const blocked = new FakeHttp(() => ({
      status: 403,
      contentType: 'text/html',
      body: '<html/>',
    }));
    await expect(new SantanderDriver({ http: blocked }).saldos(auth)).rejects.toBeInstanceOf(
      BankBlocked,
    );
    expect(blocked.sent).toHaveLength(1);
  });

  it('reports a network failure as a bank error, once', async () => {
    let calls = 0;
    const down: HttpClient = {
      get: () => Promise.reject(new TypeError('unused')),
      post: () => {
        calls += 1;
        return Promise.reject(new TypeError('fetch failed'));
      },
    };
    await expect(new SantanderDriver({ http: down }).saldos(auth)).rejects.toThrow(
      'No se pudo contactar al banco (TypeError).',
    );
    expect(calls).toBe(1);
  });
});

describe('SantanderDriver buildGrant (the login past the browser)', () => {
  const b64url = (o: unknown) =>
    btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const token = ['h', b64url({ exp: 1_900_000_000 }), 's'].join('.');
  const tokenJson = {
    access_token: token,
    CrucedeProducto: {
      ESCALARES: { nombre: 'NOMBRE APELLIDO' },
      MATRICES: {
        MATRIZCAPTACIONES: {
          e1: [
            {
              OFICINACONTRATO: '0012',
              NUMEROCONTRATO: '3456789',
              CODIGOMONEDA: 'CLP',
              AGRUPACIONCOMERCIAL: 'CCC',
            },
          ],
        },
      },
    },
  };
  const propsJs =
    'var propertiesGlobalCuentas = {' +
    'USUARIO_ALT: "SCHEM",' +
    'X_SANTANDER_CLIENT_ID: "synthetic-client-id",' +
    'X_B3_SPAN_ID: "synthetic-span",' +
    'URL_CONSULTA_SALDO_API_GEE: "https://openbanking.santander.cl/svc/v1/current-accounts"' +
    '};';

  it('builds the grant from the token answer, the public config and the page codes', async () => {
    const http = new FakeHttp((url) =>
      url.includes('properties.js')
        ? { status: 200, contentType: 'text/javascript', body: propsJs }
        : ok({}),
    );
    const d = new SantanderDriver({ http });
    const g = await d.buildGrant({
      tokenJson,
      codes: { clientCode: 'CC01', organizationCode: 'ORG02' },
    });
    expect(g.expiresAt).toBe(1_900_000_000);
    expect(g.cuentas.map((c) => c.numero)).toEqual(['00123456789']);
    expect(g.readBaseUrl).toBe('https://openbanking.santander.cl/svc/v1/current-accounts');
    expect(g.headers).toEqual({
      authorization: `Bearer ${token}`,
      'x-santander-client-id': 'synthetic-client-id',
      'x-schema-id': 'SCHEM',
      'x-b3-spanid': 'synthetic-span',
      'x-client-code': 'CC01',
      'x-organization-code': 'ORG02',
      'content-type': 'application/json',
    });
    // The public config is fetched bare (no cookie, no token).
    expect(http.sent.find((r) => r.url.includes('properties.js'))?.headers).toEqual({});
    // No identity from the token answer leaks into the grant.
    expect(JSON.stringify(g)).not.toMatch(/NOMBRE APELLIDO/);
  });

  it('fails the login when the public config cannot be read', async () => {
    const blocked = new FakeHttp(() => ({ status: 403, contentType: 'text/html', body: '' }));
    await expect(
      new SantanderDriver({ http: blocked }).buildGrant({
        tokenJson,
        codes: { clientCode: 'CC', organizationCode: 'ORG' },
      }),
    ).rejects.toBeInstanceOf(BankBlocked);
  });
});
