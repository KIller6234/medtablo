# ADR 0032: QueueProvider, the seam between the queue poller and a clinic's queue system (SuoQ adapter)

Date: 2026-12-15. Status: accepted (task R1.13, already in the code: `apps/server/src/queue/provider.ts`). Amends ADR 0014 (which describes the
transport and the polling, and treats the upstream as "one URL with configurable field paths").

## Decision

- The poller (`queue/service.ts`) knows only `interface QueueProvider { id; fetchCalls(): Promise<QueueProviderResult> }`. The result is
  `ok` (normalised calls, raw count, skipped count, field names seen, HTTP status) or `error` (a classified `QueueFetchError`). It never
  throws and carries kinds and numbers only: no key, no upstream text (ADR 0014 item 7).
- `SuoqProvider` is the only implementation: a Bearer GET of one URL, JSON read by the configured field paths (`extractCalls` in
  `packages/shared/src/queue`). It is built by a `QueueProviderFactory(source)` from the saved settings and the decrypted key; the key lives
  for one request.
- Transport safety (SSRF, size, time, no redirects, no decompression) stays in `fetcher.ts`/`ssrf.ts`; schedule, backoff, the 240 requests per
  minute budget and the board cache stay in the poller. A new queue system adds a sibling provider (or changes this one) and touches neither.
- `Settings.queue` has NO provider field yet (every clinic is SuoQ-shaped). The field, a versioned encrypted key and the time of the last
  success are R2.5, done only if the customer's API collection (`docs/integrations/suoq/`) shows a need.

## Consequences

The module is ready for a second vendor without a rewrite. Until R2.5, choosing a provider per clinic is impossible; the factory is injected,
so tests use a fake. State stays in memory per process (ADR 0014 risks unchanged).
