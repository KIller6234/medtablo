import { useCallback, useState } from 'react';
import { AuthProvider, useAuth } from './AuthProvider.js';
import { Shell } from './Shell.js';
import { ImpersonatePage } from '../features/impersonation/ImpersonatePage.js';
import { LoginPage } from '../features/login/LoginPage.js';
import { t } from '../i18n/uk.js';
import { InvitePage } from '../features/recovery/InvitePage.js';
import { ResetPasswordPage } from '../features/recovery/ResetPasswordPage.js';
import { VerifyEmailPage } from '../features/auth/VerifyEmailPage.js';
import {
  isImpersonatePath,
  isInvitePath,
  isResetPath,
  isVerifyEmailPath,
} from '../lib/clinicAddress.js';

function Gate() {
  // Read per render, not at module load, so a test can stub `BASE_URL` (the build's base is `/organization/`, ADR 0027).
  const BASE = import.meta.env.BASE_URL;
  const { status, user, freshLogin, refresh } = useAuth();
  // A support ticket in the address is traded for a session before anything else is shown.
  const [exchanging, setExchanging] = useState(() =>
    isImpersonatePath(window.location.pathname, BASE),
  );
  const done = useCallback(() => {
    setExchanging(false);
    refresh();
  }, [refresh]);

  // The pages of mailed links need no session: whoever is signed in on this device still sees them.
  if (isInvitePath(window.location.pathname, BASE)) return <InvitePage home={BASE} />;
  if (isResetPath(window.location.pathname, BASE)) return <ResetPasswordPage home={BASE} />;
  if (isVerifyEmailPath(window.location.pathname, BASE)) return <VerifyEmailPage home={BASE} />;
  if (exchanging) return <ImpersonatePage home={BASE} onDone={done} />;
  if (status === 'loading') return <p role="status">{t('app.loading')}</p>;
  if (status === 'authenticated' && user)
    return <Shell user={user} focusTitleOnMount={freshLogin} />;
  return <LoginPage />;
}

export function App() {
  return (
    <AuthProvider>
      <Gate />
    </AuthProvider>
  );
}
