// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { PublicUser } from '@medtablo/shared';
import { makeUser } from '../../test/helpers.js';
import AppearanceTab from './AppearanceTab.js';

let current: PublicUser = makeUser('owner');
const stub = vi.hoisted(() => (name: string) => ({ canEdit }: { canEdit: boolean }) => (
  <p>{`${name}:${canEdit ? 'edit' : 'read'}`}</p>
));
vi.mock('../../app/AuthProvider.js', () => ({ useAuth: () => ({ user: current }) }));
vi.mock('./OrganizationForm.js', () => ({ OrganizationForm: stub('org') }));
vi.mock('./AppearancePanel.js', () => ({ AppearancePanel: stub('theme') }));
vi.mock('./LogoPanel.js', () => ({ LogoPanel: stub('logo') }));
vi.mock('./BrandingPanel.js', () => ({ BrandingPanel: stub('branding') }));

describe('AppearanceTab roles', () => {
  it('the owner edits the logo and the branding', () => {
    current = makeUser('owner');
    render(<AppearanceTab />);
    expect(screen.getByText('logo:edit')).toBeTruthy();
    expect(screen.getByText('branding:edit')).toBeTruthy();
    expect(screen.getByText('org:edit')).toBeTruthy();
  });

  it.each(['admin', 'editor', 'viewer'] as const)(
    '%s sees the logo and the branding read-only',
    (role) => {
      current = makeUser(role);
      render(<AppearanceTab />);
      expect(screen.getByText('logo:read')).toBeTruthy();
      expect(screen.getByText('branding:read')).toBeTruthy();
      expect(screen.getByText(`org:${role === 'admin' ? 'edit' : 'read'}`)).toBeTruthy();
    },
  );
});
