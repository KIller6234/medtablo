// Development tool: `npm run sport-demo -w @medtablo/server -- --organization <id> --force-dev` fills an existing
// organization with a demo club (venues, sections, sessions) and gives it the product `sport`.
import { runDemoCli } from './sectors/demo-cli.js';
import { assertDemoTargetEmpty, DemoTargetRefusal, seedSportDemo } from './sport/demo-seed.js';

await runDemoCli({
  code: 'sport',
  assertEmpty: assertDemoTargetEmpty,
  isRefusal: (e) => e instanceof DemoTargetRefusal,
  seed: (db, id) => seedSportDemo(db, id),
  counts: (r) => ({ venues: r.venues, sections: r.sections, sessions: r.sessions }),
  created: (r) => `${r.venues} venues, ${r.sections} sections, ${r.sessions} sessions`,
  already: 'the organization already has venues, nothing changed',
});
