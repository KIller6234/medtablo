// @vitest-environment jsdom
// SPEC 6.6.3: the editor runs test alerts, the alert settings stay with the admin.
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Role } from '@medtablo/shared';
import AlertsTab from './AlertsTab.js';

const canEdit = { form: false, test: false };
let role: Role = 'editor';
vi.mock('../../app/AuthProvider.js', () => ({ useAuth: () => ({ user: { role } }) }));
vi.mock('./AlertSettingsForm.js', () => ({
  AlertSettingsForm: (p: { canEdit: boolean }) => {
    canEdit.form = p.canEdit;
    return null;
  },
}));
vi.mock('./AlertStatusPanel.js', () => ({ AlertStatusPanel: () => null }));
vi.mock('./AlertTestPanel.js', () => ({
  AlertTestPanel: (p: { canEdit: boolean }) => {
    canEdit.test = p.canEdit;
    return <p>panel</p>;
  },
}));

afterEach(() => vi.clearAllMocks());

describe('AlertsTab roles', () => {
  it.each([
    ['admin', true, true],
    ['editor', false, true],
    ['viewer', false, false],
  ] as const)('%s: settings %s, test %s', (who, form, test) => {
    role = who;
    render(<AlertsTab />);
    expect(screen.getByText('panel')).toBeTruthy();
    expect(canEdit).toEqual({ form, test });
  });
});
