// `./node` subpath: the Node composition root that surfaces import (ADR-003).
export { readPackageVersion } from './node/package-version.js';
export { FileSessionStore, defaultCtaHome } from './node/file-session-store.js';
export { JsonlAuditSink } from './node/jsonl-audit-sink.js';
export { SystemClock } from './node/system-clock.js';
export { startHolderServer } from './node/holder/server.js';
export type { HolderServer, HolderServerOptions } from './node/holder/server.js';
export { createRemoteTasks } from './node/holder/client.js';
export { createHolderTasks, spawnHolder } from './node/holder/launch.js';
export type { HolderTasksOptions } from './node/holder/launch.js';
export {
  defaultHolderSocket,
  HolderAlreadyRunning,
  HolderBadRequest,
  HolderError,
  HolderUnavailable,
  HOLDER_METHODS,
} from './node/holder/protocol.js';

import type { BankDriver } from './seams/seams.js';
import { BciDriver } from './node/banks/bci-driver.js';
import { SantanderDriver } from './node/banks/santander-driver.js';
import { DemoDriver } from './node/banks/demo-driver.js';

export { BciDriver } from './node/banks/bci-driver.js';
export { SantanderDriver } from './node/banks/santander-driver.js';
export { DemoDriver } from './node/banks/demo-driver.js';

/**
 * The drivers a real run uses, in registry order (append-only). Santander is a
 * draft driver, never verified against the bank (#43): it joins only behind the
 * explicit `CTA_SANTANDER_DRAFT=1` opt-in, never the default registry, until its
 * evidence gate (an attended login that issues a token) is met — so a
 * never-verified driver never ships in the package nor answers `cta login
 * --banco santander` unasked. The fictitious `demo` bank joins only when the
 * process sees `CTA_DEMO=1` (ADR-019). A holder inherits both from the surface
 * that spawns it.
 */
export function defaultDrivers(
  env: Readonly<Record<string, string | undefined>> = process.env,
): readonly BankDriver[] {
  const drivers: BankDriver[] = [new BciDriver()];
  if (env['CTA_SANTANDER_DRAFT'] === '1') drivers.push(new SantanderDriver());
  if (env['CTA_DEMO'] === '1') drivers.push(new DemoDriver());
  return drivers;
}
