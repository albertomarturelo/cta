import type { BrowserContext, Page, Request, Response } from 'playwright';

import { matchCuenta } from '../../accounts/match-cuenta.js';
import { SANTANDER } from '../../banks/santander/config.js';
import { extractLoginGrant } from '../../banks/santander/login-answer.js';
import { isSessionParamsCall, isTokenCall } from '../../banks/santander/login-flow.js';
import { parseReadConfig } from '../../banks/santander/properties.js';
import {
  balancesUrl,
  buildReadHeaders,
  commercialGroupForLabel,
  judgeApiAnswer,
  type PageCodes,
  parseMovimientos,
  parseSaldo,
  transactionsUrl,
} from '../../banks/santander/reads.js';
import { addDays, type IsoDate } from '../../dates/dates.js';
import type {
  Cartola,
  Cobertura,
  Cuenta,
  EstadoTarjetas,
  Movimiento,
  Saldo,
} from '../../domain/types.js';
import {
  BankBlocked,
  BankError,
  LoginCancelled,
  NotAuthenticated,
  NotYetSupported,
} from '../../errors/errors.js';
import { inRange, latestOnlyCoverage } from '../../movements/coverage.js';
import type {
  BankDriver,
  DateRange,
  HttpAnswer,
  HttpClient,
  LoginOutcome,
  ReadAuth,
  ReadGrant,
  TarjetasQuery,
} from '../../seams/seams.js';
import { launchVisible, loadChromium } from '../browser.js';
import { FetchHttpClient } from '../http-client.js';

const FIVE_MINUTES = 5 * 60_000;
// The page calls session/v1/parameters on landing; a bounded wait past the token
// so a changed flow closes the window in seconds instead of hanging.
const SESSION_WAIT = 20_000;
// transactions needs a date range; with no --desde cta asks for a recent window.
const DEFAULT_DAYS = 90;

interface Captured {
  readonly tokenJson: unknown;
  readonly codes: PageCodes;
}

function localDate(now: Date): IsoDate {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * The Santander driver (ADR-003), built from `docs/bank-contract/santander.md`.
 * readMode `http` (ADR santander-reads-over-http): the login watches until the
 * page's own `oauth2/token` answer and its `session/v1/parameters` request, then
 * reads `balances` and `transactions` over HTTP within the ~10-minute session
 * with the allowlisted headers only (ADR santander-read-headers-source).
 */
export class SantanderDriver implements BankDriver {
  readonly slug = SANTANDER.slug;
  readonly code = SANTANDER.code;
  readonly name = SANTANDER.name;
  // A JWT the bank issues to its own app; a Node client reads with it for ~10 min.
  readonly readMode = 'http' as const;

  private readonly http: HttpClient;

  constructor(
    private readonly options: {
      loginTimeoutMs?: number;
      http?: HttpClient;
      now?: () => Date;
    } = {},
  ) {
    this.http = options.http ?? new FetchHttpClient();
  }

  async login(): Promise<LoginOutcome> {
    const captured = await this.captureAtLogin();
    return { kind: 'grant', grant: await this.buildGrant(captured) };
  }

  /**
   * A visible browser at the bank's page; the user types everything (ADR-006).
   * cta clicks nothing: it watches for the page's own `oauth2/token` answer (the
   * decisive signal — Santander has no landing document) and for the
   * `session/v1/parameters` request the page fires on landing, then closes.
   */
  private async captureAtLogin(): Promise<Captured> {
    const browser = await launchVisible(await loadChromium());
    try {
      const context = await browser.newContext();
      const page = await context.newPage();
      const timeout = this.options.loginTimeoutMs ?? FIVE_MINUTES;
      // Santander routes client-side with no landing document, so the decisive
      // signal is the page's own oauth2/token answer. The FIRST answer at that
      // path decides: a 200 carries access_token and the products; any non-200
      // is the bank declining the grant, surfaced at once and never waited past
      // — accepting a later 200 would accept a retype in the same window, which
      // ADR-004/CONVENTIONS forbid ("never retry a login"). Listening is armed
      // before the first load so an answer that beats the landing still counts.
      let resolveToken!: (r: Response) => void;
      const tokenAnswer = new Promise<Response>((res) => {
        resolveToken = res;
      });
      let tokenSeen = false;
      context.on('response', (r: Response) => {
        if (tokenSeen || !isTokenCall(r.request().method(), r.url())) return;
        tokenSeen = true;
        resolveToken(r);
      });
      const sessionReq = context.waitForEvent('request', {
        predicate: (r: Request) => isSessionParamsCall(r.url()),
        timeout,
      });
      sessionReq.catch(() => undefined);
      const closed = this.whenClosed(context, page);
      const timedOut = new Promise<'timeout'>((res) => setTimeout(() => res('timeout'), timeout));

      await page.goto(SANTANDER.loginEntryUrl).catch(() => undefined);
      // The holder opens this window in the background; ask for the front, once.
      await page.bringToFront().catch(() => undefined);

      const settled = await Promise.race([
        tokenAnswer.then((r) => ({ kind: 'token' as const, r })),
        closed.then(() => ({ kind: 'closed' as const })),
        timedOut.then(() => ({ kind: 'timeout' as const })),
      ]);
      if (settled.kind !== 'token') {
        // No token call answered: the user closed the window or ran out of time.
        throw new LoginCancelled(this.slug, settled.kind === 'timeout' ? 'timeout' : 'closed');
      }
      // The first token answer decides. A non-200 is the bank declining the
      // grant: fail now with its status, one attempt only (ADR-004) — never wait
      // for a later 200, which would accept a retry in the same window.
      const status = settled.r.status();
      if (status !== 200) {
        const msg = `El banco respondió ${status} al entregar el token.`;
        throw status === 403 ? new BankBlocked(this.slug, msg) : new BankError(this.slug, msg);
      }
      const tokenJson = await settled.r.json().catch(() => undefined);

      const req = await Promise.race([
        sessionReq.catch(() => undefined),
        new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), SESSION_WAIT)),
      ]);
      if (req === undefined) {
        if (context.pages().length === 0) throw new LoginCancelled(this.slug, 'closed');
        throw new BankError(
          this.slug,
          'Iniciaste sesión, pero el banco no entregó los datos de lectura; pudo cambiar su inicio.',
        );
      }
      // allHeaders() is the complete set; headers() can omit some — the two read
      // codes must be read from the full set.
      const h = await req.allHeaders();
      return {
        tokenJson,
        codes: {
          clientCode: h[SANTANDER.pageHeaderNames.clientCode] ?? '',
          organizationCode: h[SANTANDER.pageHeaderNames.organizationCode] ?? '',
        },
      };
    } finally {
      await browser.close().catch(() => undefined);
    }
  }

  private whenClosed(context: BrowserContext, first: Page): Promise<'closed'> {
    return new Promise((resolve) => {
      const check = () => {
        if (context.pages().length === 0) resolve('closed');
      };
      first.on('close', check);
      context.on('page', (p: Page) => p.on('close', check));
      context.on('close', () => resolve('closed'));
    });
  }

  /**
   * Browser closed: the bearer and accounts from the token answer (identity
   * dropped, ADR santander-accounts-from-the-login-answer); three header values
   * and the service URL from the public config; the two codes from the page's
   * own request. No RUT anywhere (ADR-012).
   */
  async buildGrant(captured: Captured): Promise<ReadGrant> {
    const { accessToken, expiresAt, cuentas } = extractLoginGrant(captured.tokenJson);
    const config = parseReadConfig(await this.publicText(SANTANDER.propertiesUrl));
    const headers = buildReadHeaders(config, captured.codes, accessToken);
    return { banco: this.slug, headers, expiresAt, cuentas, readBaseUrl: config.serviceBaseUrl };
  }

  /** A public file of the bank's web: no header, no cookie, no token; never retried. */
  private async publicText(url: string): Promise<string> {
    let a: HttpAnswer;
    try {
      a = await this.http.get(url, {});
    } catch (err) {
      throw new BankError(
        this.slug,
        `No se pudo contactar al banco (${err instanceof Error ? err.name : 'Error'}).`,
      );
    }
    if (a.status === 403) {
      throw new BankBlocked(
        this.slug,
        `El banco detuvo la carga de su configuración (HTTP ${a.status}).`,
      );
    }
    if (a.status !== 200) {
      throw new BankError(this.slug, `La configuración del banco respondió ${a.status}.`);
    }
    return a.body;
  }

  async cuentas(auth: ReadAuth): Promise<readonly Cuenta[]> {
    return this.grantOf(auth).cuentas;
  }

  async saldos(auth: ReadAuth, cuenta?: string): Promise<readonly Saldo[]> {
    const grant = this.grantOf(auth);
    const base = this.readBase(grant);
    const saldos: Saldo[] = [];
    for (const c of this.targets(grant, cuenta)) {
      const json = await this.post(grant.headers, balancesUrl(base), {
        accountId: c.numero,
        currency: c.moneda,
        commercialGroup: commercialGroupForLabel(c.tipo),
      });
      saldos.push(parseSaldo(json, c));
    }
    return saldos;
  }

  /**
   * `transactions` takes a date range (contract): cta queries the requested
   * window, defaulting the ends when the user gave none, and reports coverage
   * (ADR-014). How far back the API reaches is not yet observed, so coverage is
   * only `completo` when the returned data spans past the requested start.
   */
  async movimientos(auth: ReadAuth, range: DateRange, cuenta?: string): Promise<Cartola> {
    const grant = this.grantOf(auth);
    const base = this.readBase(grant);
    const today = localDate(this.options.now?.() ?? new Date());
    const openingDate = range.desde ?? addDays(today, -DEFAULT_DAYS);
    const closingDate = range.hasta ?? today;
    const movimientos: Movimiento[] = [];
    const cobertura: Cobertura[] = [];
    for (const c of this.targets(grant, cuenta)) {
      const json = await this.post(grant.headers, transactionsUrl(base), {
        accountId: c.numero,
        currency: c.moneda,
        commercialGroup: commercialGroupForLabel(c.tipo),
        openingDate,
        closingDate,
      });
      const all = parseMovimientos(json, c);
      cobertura.push(latestOnlyCoverage(c.numero, all, range));
      movimientos.push(...all.filter((m) => inRange(m.fecha, range)));
    }
    return { movimientos, cobertura };
  }

  /** Credit cards (TCR) use their own service, not observed yet (ADR santander-reads-over-http). */
  async tarjetas(_auth: ReadAuth, _query: TarjetasQuery): Promise<EstadoTarjetas> {
    throw new NotYetSupported(
      this.slug,
      'tarjetas',
      'tarjetas de crédito (TCR) no observadas; ver docs/bank-contract/santander.md',
    );
  }

  private grantOf(auth: ReadAuth): ReadGrant {
    if (auth.kind !== 'grant') throw new NotAuthenticated(this.slug);
    return auth.grant;
  }

  private readBase(grant: ReadGrant): string {
    if (grant.readBaseUrl === undefined || grant.readBaseUrl === '') {
      throw new BankError(
        this.slug,
        'Esta sesión no tiene la URL de lectura. Ejecuta: cta login santander',
      );
    }
    return grant.readBaseUrl;
  }

  private targets(grant: ReadGrant, cuenta: string | undefined): Cuenta[] {
    if (cuenta === undefined) return [...grant.cuentas];
    const numero = matchCuenta(
      this.slug,
      grant.cuentas.map((c) => c.numero),
      cuenta,
    );
    return grant.cuentas.filter((c) => c.numero === numero);
  }

  private post(
    headers: Readonly<Record<string, string>>,
    url: string,
    body: unknown,
  ): Promise<unknown> {
    return this.send(() => this.http.post(url, headers, JSON.stringify(body)));
  }

  private async send(request: () => Promise<HttpAnswer>): Promise<unknown> {
    let answer: HttpAnswer;
    try {
      answer = await request();
    } catch (err) {
      const kind = err instanceof Error ? err.name : 'Error';
      throw new BankError(this.slug, `No se pudo contactar al banco (${kind}).`);
    }
    return judgeApiAnswer(answer);
  }
}
