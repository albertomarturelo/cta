import { SANTANDER } from './config.js';

/**
 * Login signals (`docs/bank-contract/santander.md`). Santander's login routes
 * client-side with no landing document, so the decisive signal is the page's
 * own `oauth2/token` answer (ADR santander-accounts-from-the-login-answer). The
 * two read codes ride on its own `session/v1/parameters` request, fired on
 * landing with no click (ADR santander-read-headers-source). cta watches both;
 * it sends neither.
 */

function parse(url: string): URL | undefined {
  try {
    return new URL(url);
  } catch {
    return undefined;
  }
}

/** The page's OAuth password-grant call; its answer carries the bearer and products. */
export function isTokenCall(method: string, url: string): boolean {
  const u = parse(url);
  return (
    method.toUpperCase() === 'POST' &&
    u !== undefined &&
    u.hostname === SANTANDER.tokenCall.host &&
    u.pathname === SANTANDER.tokenCall.path
  );
}

/** The page's own session-parameters call; cta reads only its two codes, nothing else. */
export function isSessionParamsCall(url: string): boolean {
  const u = parse(url);
  return (
    u !== undefined &&
    u.hostname === SANTANDER.sessionParamsCall.host &&
    u.pathname === SANTANDER.sessionParamsCall.path
  );
}
