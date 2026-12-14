import { useI18n } from '../i18n.js';
import { cabinetLoginUrl } from './cabinet-address.js';

/** "123456" -> "123 456": easier to read from 5 m and to type. */
export const groupCode = (code: string) => `${code.slice(0, 3)} ${code.slice(3)}`;

export function PairingScreen({ code, offline }: { code: string | null; offline: boolean }) {
  const { t } = useI18n();
  return (
    <main className="pair">
      <h1>{t('pairTitle')}</h1>
      {code ? (
        <p className="pair-code" role="img" aria-label={code.split('').join(' ')}>
          <span aria-hidden="true">{groupCode(code)}</span>
        </p>
      ) : (
        <p className="pair-wait" role="status">
          {t('loading')}
        </p>
      )}
      <p className="pair-step">{t('pairStep')}</p>
      <p className="pair-address" dir="ltr">
        {cabinetLoginUrl(window.location.origin, import.meta.env.VITE_CABINET_BASE_PATH)}
      </p>
      <p className="pair-state" role="status">
        {offline ? t('offline') : code ? t('pairWait') : ''}
      </p>
    </main>
  );
}
