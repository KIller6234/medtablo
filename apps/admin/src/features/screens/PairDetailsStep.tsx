import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { SCREEN_LIMITS, type Floor } from '@medtablo/shared';
import { t, tf } from '../../i18n/uk.js';
import { clientText, floorLabel } from './labels.js';
import type { usePairFlow } from './usePairFlow.js';
import styles from './PairDialog.module.css';

const ageText = (sec: number) =>
  sec < 60 ? t('screens.pair.ageNow') : tf('screens.pair.ageMinutes', { n: Math.floor(sec / 60) });

interface Props {
  f: ReturnType<typeof usePairFlow>;
  floors: Floor[] | undefined;
  /** `false` for an account limited to branches (КК-6). */
  allFloors: boolean;
  floorsError: string | null;
  /** Id of the failure text: the confirm button points at it (aria-describedby). */
  reasonId: string;
  onReloadFloors: () => void;
  nameRef: RefObject<HTMLInputElement>;
}

function WarnIcon() {
  return (
    <svg
      className={styles.warnIcon}
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M12 3l10 18H2z" />
      <path d="M12 10v5M12 18.5v.1" />
    </svg>
  );
}

/** Step 2 of the connect dialog: what the server knows about the request, then a name and a floor. */
export function PairDetailsStep({
  f,
  floors,
  allFloors,
  floorsError,
  reasonId,
  onReloadFloors,
  nameRef,
}: Props) {
  const nameId = useId();
  const floorId = useId();
  const noteId = useId();
  const selectRef = useRef<HTMLSelectElement>(null);
  const retried = useRef(false);
  const [loadedNote, setLoadedNote] = useState('');
  // The retry button disappears once the floors are there: the focus must not fall out of the
  // dialog (to <body>), so it goes to the floor select and the result is announced.
  useEffect(() => {
    if (!retried.current || floors === undefined) return;
    retried.current = false;
    setLoadedNote(t('screens.pair.floorsLoaded'));
    selectRef.current?.focus();
  }, [floors]);
  const otherNetwork = f.preview !== null && !f.preview.sameNetwork;
  const nameDescribedBy = [
    f.nameErr ? `${nameId}-err` : `${nameId}-hint`,
    otherNetwork ? noteId : '',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <>
      {f.preview ? (
        <div className={styles.found}>
          <p className={styles.foundTitle}>{t('screens.pair.found')}</p>
          <p>{tf('screens.pair.foundAge', { age: ageText(f.preview.ageSec) })}</p>
          <p>
            {tf('screens.pair.device', {
              client: clientText(f.preview.client),
              v: f.preview.playerVersion,
            })}
          </p>
          {f.preview.sameNetwork ? <p>{t('screens.pair.sameNetwork')}</p> : null}
        </div>
      ) : null}
      {otherNetwork ? (
        // Only a hint: behind a proxy every caller may look "other" (never a security check).
        <div id={noteId} role="note" className={styles.warning}>
          <WarnIcon />
          <p>
            <strong>{t('screens.pair.attention')}.</strong> {t('screens.pair.otherNetwork')}
          </p>
        </div>
      ) : null}
      <div className={styles.field}>
        <label htmlFor={nameId}>{t('screens.pair.nameLabel')}</label>
        <input
          id={nameId}
          ref={nameRef}
          value={f.name}
          maxLength={SCREEN_LIMITS.nameMax}
          autoComplete="off"
          onChange={(e) => f.setName(e.target.value)}
          aria-invalid={f.nameErr ? true : undefined}
          aria-describedby={nameDescribedBy}
        />
        {f.nameErr ? (
          <p id={`${nameId}-err`} role="alert" className={styles.error}>
            {f.nameErr}
          </p>
        ) : (
          <p id={`${nameId}-hint`} className={styles.hint}>
            {t('screens.pair.nameHint')}
          </p>
        )}
      </div>
      <div className={styles.field}>
        <label htmlFor={floorId}>{t('screens.pair.floorLabel')}</label>
        <select
          id={floorId}
          ref={selectRef}
          value={f.floorId}
          disabled={!f.floorsReady}
          onChange={(e) => f.setFloorId(e.target.value)}
          aria-invalid={f.floorErr ? true : undefined}
          aria-describedby={f.floorErr ? `${floorId}-err` : `${floorId}-hint`}
        >
          {floors === undefined ? (
            <option value="">
              {floorsError ? t('screens.pair.floorsUnavailable') : t('screens.pair.floorsLoading')}
            </option>
          ) : (
            <>
              {floors.map((fl) => (
                <option key={fl.id} value={fl.id}>
                  {floorLabel(fl)}
                </option>
              ))}
              {allFloors ? <option value="">{t('screens.allFloors')}</option> : null}
            </>
          )}
        </select>
        {f.floorErr ? (
          <p id={`${floorId}-err`} role="alert" className={styles.error}>
            {f.floorErr}
          </p>
        ) : null}
        {floorsError && floors === undefined ? (
          <div role="alert" className={styles.error}>
            <p id={reasonId}>{t('screens.pair.floorsError')}</p>
            <button
              type="button"
              className={styles.secondary}
              data-reload-floors
              onClick={() => {
                retried.current = true;
                onReloadFloors();
              }}
            >
              {t('screens.retry')}
            </button>
          </div>
        ) : null}
        <p role="status" className="sr-only">
          {loadedNote}
        </p>
        <p id={`${floorId}-hint`} className={styles.hint}>
          {floors?.length === 0
            ? t(allFloors ? 'screens.pair.noFloors' : 'screens.floorRequired')
            : allFloors && f.floorsReady && f.floorId === ''
              ? `${t('screens.allFloors')}: ${t('screens.allFloorsHint')}`
              : ''}
        </p>
      </div>
    </>
  );
}
