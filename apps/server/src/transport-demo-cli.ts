// Development tool: `npm run transport-demo -w @medtablo/server -- --organization <id> --force-dev` fills an
// existing, empty organization with a demo station (stops, routes, departures) and gives it the product `transport`.
import {
  assertDemoTargetEmpty,
  DemoTargetRefusal,
  seedTransportDemo,
} from './transport/demo-seed.js';
import { runDemoCli } from './sectors/demo-cli.js';

await runDemoCli({
  code: 'transport',
  assertEmpty: assertDemoTargetEmpty,
  isRefusal: (e) => e instanceof DemoTargetRefusal,
  seed: (db, id) => seedTransportDemo(db, id),
  counts: (r) => ({ stops: r.stops, routes: r.routes, departures: r.departures }),
  created: (r) => `${r.stops} stops, ${r.routes} routes, ${r.departures} departures`,
  already: 'the organization already has stops, nothing changed',
});
