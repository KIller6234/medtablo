import { t } from '../i18n/uk.js';
import { LoginPage } from '../features/login/LoginPage.js';
import { AuthProvider, useAuth } from './AuthProvider.js';
import { Shell } from './Shell.js';
import styles from './Shell.module.css';

function Gate() {
  const { session, retry } = useAuth();
  switch (session.status) {
    case 'loading':
      return (
        <p role="status" className={styles.standalone}>
          {t('app.loading')}
        </p>
      );
    case 'unreachable':
      return (
        <main className={styles.standalone}>
          <p role="alert">{session.message}</p>
          <button type="button" className={styles.button} onClick={retry}>
            {t('app.retry')}
          </button>
        </main>
      );
    case 'authenticated':
      return <Shell user={session.user} focusTitleOnMount={session.freshLogin} />;
    case 'anonymous':
      return <LoginPage notice={session.notice} />;
  }
}

export function App() {
  return (
    <AuthProvider>
      <Gate />
    </AuthProvider>
  );
}
