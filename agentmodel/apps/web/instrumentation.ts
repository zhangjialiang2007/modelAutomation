/**
 * Intentionally minimal.
 *
 * Previously this file imported `@/lib/opc/schedulerClient` (Node `crypto`).
 * On Linux `next dev`, that made webpack throw UnhandledSchemeError /
 * "Can't resolve 'crypto'", which poisoned the whole app (health/accept → 500/404)
 * and left OPC tasks stuck with "Worker accept HTTP 500".
 *
 * Scheduler register + heartbeat now starts from
 * `scripts/dual-server.mjs` → `bootstrap-scheduler-worker.mjs`.
 */
export async function register() {
  /* no-op: see dual-server bootstrap */
}
