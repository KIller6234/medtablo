import { useCallback, useState } from 'react';
import { AuthProvider, useAuth } from './AuthProvider.js';
import { Shell } from './Shell.js';
import { ImpersonatePage } from '../features/impersonation/ImpersonatePage.js';
import { SupportBanner } from '../features/impersonation/SupportBanner.js';
import { LoginPage } from '../features/login/LoginPage.js';
import { t } from '../i18n/uk.js';
import { isImpersonatePath } from '../lib/clinicAddress.js';

const BASE = import.meta.env.BASE_URL;

function Gate() {
  const { status, user, freshLogin, impersonation, refresh } = useAuth();
  // A support ticket in the address is traded for a session before anything else is shown.
  const [exchanging, setExchanging] = useState(() =>
    isImpersonatePath(window.location.pathname, BASE),
  );
  const done = useCallback(() => {
    setExchanging(false);
    refresh();
  }, [refresh]);

  if (exchanging) return <ImpersonatePage home={BASE} onDone={done} />;
  if (status === 'loading') return <p role="status">{t('app.loading')}</p>;
  if (status === 'authenticated' && user)
    return (
      <>
        {impersonation ? <SupportBanner /> : null}
        <Shell user={user} focusTitleOnMount={freshLogin} />
      </>
    );
  return <LoginPage />;
}

export function App() {
  return (
    <AuthProvider>
      <Gate />
    </AuthProvider>
  );
}
