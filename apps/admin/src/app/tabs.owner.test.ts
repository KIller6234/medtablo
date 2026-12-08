import { describe, expect, it } from 'vitest';
import { rightsOf } from '../features/languages/LanguageEditor.js';
import { tabsFor } from './tabs.js';

describe('the clinic owner', () => {
  it('sees and edits what an administrator does', () => {
    expect(tabsFor('owner').map((t) => t.id)).toEqual(tabsFor('admin').map((t) => t.id));
    expect(rightsOf('owner')).toEqual(rightsOf('admin'));
  });
});
