// Development tool: `npm run education-demo -w @medtablo/server -- --organization <id> --force-dev [--mode higher]`
// fills an EMPTY organization with a demo school (groups, bells, timetable) or, with `--mode higher`, a demo
// university (two corpuses, pairs of two bells), and gives it the product `education`.
import {
  assertDemoTargetEmpty,
  DemoTargetRefusal,
  seedEducationDemo,
} from './education/demo-seed.js';
import { runDemoCli } from './sectors/demo-cli.js';

await runDemoCli({
  code: 'education',
  assertEmpty: assertDemoTargetEmpty,
  isRefusal: (e) => e instanceof DemoTargetRefusal,
  option: { name: 'mode', values: ['school', 'higher'] },
  seed: (db, id, mode) =>
    seedEducationDemo(db, id, new Date(), mode === 'higher' ? 'higher' : 'school'),
  counts: (r) => ({ groups: r.groups, lessons: r.lessons }),
  created: (r) =>
    `${r.groups} groups, ${r.lessons} lessons${r.mode === 'higher' ? ' (university)' : ''}`,
  already: 'the organization already has groups, nothing changed',
});
