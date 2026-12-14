// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AuthProvider } from '../../app/AuthProvider.js';
import { errBody, json, mockApi } from '../../test/helpers.js';
import { LoginPage } from './LoginPage.js';

function open() {
  mockApi({ 'GET /api/platform/auth/me': () => json(401, errBody('unauthorized', 'x')) });
  return render(
    <AuthProvider>
      <LoginPage notice={null} />
    </AuthProvider>,
  );
}

describe('superadmin sign-in page', () => {
  it('has a quiet link for clinics that leads to the cabinet sign-in', () => {
    open();
    const link = screen.getByRole('link', { name: 'Вхід для закладів' });
    expect(link.getAttribute('href')).toBe('/organization/login');
  });

  it('has no clinic branding: no logo image, no clinic name', () => {
    const { container } = open();
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Вхід для команди платформи' })).toBeTruthy();
  });
});
