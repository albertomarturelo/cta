import { SANTANDER } from './config.js';
import { unexpected } from './reads.js';

/**
 * Pure reading of the accounts app's plain public config
 * (`Saldos/assets/web/properties.js`, ADR-018, ADR santander-read-headers-source):
 * `var propertiesGlobalCuentas = { KEY: "value", … }`, unquoted keys and
 * double-quoted values (observed 2026-12-11, re-confirmed 2026-12-18; single
 * quotes are accepted too). cta takes four values by key;
 * a missing or malformed key fails the login naming it, never a guess. No value
 * is recorded in the repo: this parses the file fetched fresh at login.
 */

export interface SantanderReadConfig {
  readonly clientId: string;
  readonly schemaId: string;
  readonly spanId: string;
  readonly serviceBaseUrl: string;
}

/**
 * Line and block comments removed, honouring string literals so a `//` inside a
 * URL value (`https://…`) stays. The public config carries `// …` notes between
 * keys (observed 2026-12-11); each becomes one space to keep token boundaries.
 */
function stripComments(src: string): string {
  let out = '';
  let quote: string | undefined;
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (quote) {
      out += c;
      if (c === '\\') out += src[++i] ?? '';
      else if (c === quote) quote = undefined;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      quote = c;
      out += c;
    } else if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      out += ' ';
      if (i < src.length) out += '\n';
    } else if (c === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i++;
      out += ' ';
    } else {
      out += c;
    }
  }
  return out;
}

/** The `{…}` that starts at `open`, honouring string literals. */
function balanced(src: string, open: number): string {
  let depth = 0;
  let quote: string | undefined;
  for (let i = open; i < src.length; i++) {
    const c = src[i]!;
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = undefined;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return src.slice(open, i + 1);
  }
  throw unexpected('config de la app (objeto)');
}

/** The object literal assigned to the config global, as source text. */
function configObject(js: string): string {
  const name = SANTANDER.propertiesGlobal;
  const assign = new RegExp(`${name}\\s*=\\s*\\{`).exec(js);
  if (!assign) throw unexpected('config de la app');
  return balanced(js, assign.index + assign[0].length - 1);
}

/** A key's single- or double-quoted value, or undefined; keys are unquoted identifiers. */
function stringValue(obj: string, key: string): string | undefined {
  const m = new RegExp(`(?:^|[,{]\\s*)${key}\\s*:\\s*(['"])((?:\\\\.|(?!\\1)[^\\\\])*)\\1`).exec(
    obj,
  );
  return m?.[2];
}

// An id value is a short token (no spaces); the service value is a URL.
const ID = /^[\w.\-:]{1,120}$/;

export function parseReadConfig(rawJs: string): SantanderReadConfig {
  const obj = configObject(stripComments(rawJs));
  const keys = SANTANDER.configKeys;
  const id = (key: string) => {
    const v = stringValue(obj, key);
    if (v === undefined || !ID.test(v)) throw unexpected(`config: ${key}`);
    return v;
  };
  const serviceBaseUrl = stringValue(obj, keys.serviceBaseUrl);
  let url: URL;
  try {
    url = new URL(serviceBaseUrl ?? '');
  } catch {
    throw unexpected(`config: ${keys.serviceBaseUrl}`);
  }
  if (url.protocol !== 'https:' || url.hostname !== SANTANDER.openbankingHost) {
    throw unexpected(`config: ${keys.serviceBaseUrl}`);
  }
  // The reads append /balances and /transactions to the current-accounts base.
  if (!/\/v1\/current-accounts\/?$/.test(url.pathname)) {
    throw unexpected(`config: ${keys.serviceBaseUrl}`);
  }
  return {
    clientId: id(keys.clientId),
    schemaId: id(keys.schemaId),
    spanId: id(keys.spanId),
    serviceBaseUrl: `${url.origin}${url.pathname.replace(/\/+$/, '')}`,
  };
}
