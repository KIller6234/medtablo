import { expect, it } from 'vitest';
import { hello } from './hello';

it('server imports shared as source', () => {
  expect(hello()).toContain('medtablo server');
});
