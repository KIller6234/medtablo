// Development tool: `npm run culture-demo -w @medtablo/server -- --organization <id> --force-dev` fills an existing
// organization with a demo venue (halls, events, shows) and gives it the product `culture`.
import { assertDemoTargetEmpty, DemoTargetRefusal, seedCultureDemo } from './culture/demo-seed.js';
import { runDemoCli } from './sectors/demo-cli.js';

await runDemoCli({
  code: 'culture',
  assertEmpty: assertDemoTargetEmpty,
  isRefusal: (e) => e instanceof DemoTargetRefusal,
  seed: (db, id) => seedCultureDemo(db, id),
  counts: (r) => ({ venues: r.venues, events: r.events, shows: r.shows }),
  created: (r) => `${r.venues} halls, ${r.events} events, ${r.shows} shows`,
  already: 'the organization already has halls, nothing changed',
});
