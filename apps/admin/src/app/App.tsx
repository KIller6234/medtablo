import { AuthProvider, useAuth } from './AuthProvider.js';
import { Shell } from './Shell.js';
import { LoginPage } from '../features/login/LoginPage.js';
import { t } from '../i18n/uk.js';

function Gate() {
  const { status, user, freshLogin } = useAuth();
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
