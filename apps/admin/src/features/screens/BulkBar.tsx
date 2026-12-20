import { useState } from 'react';
import type { Floor, ScreenGroup } from '@medtablo/shared';
import { groupScreens, moveScreens, unpairScreens } from '../../api/screens.js';
import { t, tf } from '../../i18n/uk.js';
import { ConfirmDialog } from '../../ui/ConfirmDialog.js';
import schedule from '../schedule/Schedule.module.css';
import { floorLabel } from './labels.js';
import { apiFailure, isGone } from './pairErrors.js';
import styles from './Screens.module.css';

interface Props {
  /** The selected screens that are on the list now. */
  ids: string[];
  floors: Floor[];
  allFloors: boolean;
  groups: ScreenGroup[];
  canUnpair: boolean;
  onClear: () => void;
  onStart: () => void;
  /** A screen or group is gone (404): the parent reloads and shows the message. */
  onStale: (message: string) => void;
  /** After a change: the message to announce. */
  onDone: (message: string) => void;
}

const ALL = 'all';
const NONE = 'none';

/** Actions on the selected screens. The server does all of them or none. */
export function BulkBar({ ids, floors, allFloors, groups, canUnpair, ...on }: Props) {
  const { onClear, onStart, onStale, onDone } = on;
  // "" = nothing chosen: a stray click must not move to "all floors" or drop the group.
  const [floor, setFloor] = useState('');
  const [group, setGroup] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);

  async function run(change: () => Promise<{ changed: number }>, done: (n: number) => string) {
    if (busy) return;
    setBusy(true);
    setError(null);
    onStart();
    try {
      const { changed } = await change();
      setConfirm(false);
      onDone(done(changed));
    } catch (e) {
      if (isGone(e)) {
        setConfirm(false);
        onStale(apiFailure(e).message);
      } else {
        setError(apiFailure(e).message);
      }
    }
    setBusy(false);
  }

  return (
    <div role="group" aria-label={t('screens.bulk.title')} className={styles.bulk}>
      <p className={styles.summary}>{tf('screens.bulk.count', { n: ids.length })}</p>
      <div className={styles.bulkItem}>
        <label>
          {t('screens.bulk.floor')}
          <select value={floor} onChange={(e) => setFloor(e.target.value)}>
            <option value="">{t('screens.bulk.chooseFloor')}</option>
            {allFloors ? <option value={ALL}>{t('screens.allFloors')}</option> : null}
            {floors.map((f) => (
              <option key={f.id} value={f.id}>
                {floorLabel(f)}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className={schedule.btn}
          aria-disabled={busy || !floor || undefined}
          onClick={() => {
            if (!floor) return;
            void run(
              () => moveScreens(ids, floor === ALL ? null : floor),
              (n) => tf('screens.bulk.moved', { n }),
            );
          }}
        >
          {t('screens.bulk.move')}
        </button>
      </div>
      <div className={styles.bulkItem}>
        <label>
          {t('screens.bulk.group')}
          <select value={group} onChange={(e) => setGroup(e.target.value)}>
            <option value="">{t('screens.bulk.chooseGroup')}</option>
            <option value={NONE}>{t('screens.groups.none')}</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className={schedule.btn}
          aria-disabled={busy || !group || undefined}
          onClick={() => {
            if (!group) return;
            void run(
              () => groupScreens(ids, group === NONE ? null : group),
              (n) => tf('screens.bulk.grouped', { n }),
            );
          }}
        >
          {t('screens.bulk.setGroup')}
        </button>
      </div>
      {canUnpair ? (
        <button
          type="button"
          className={schedule.btn}
          onClick={() => {
            setError(null);
            setConfirm(true);
          }}
        >
          {t('screens.bulk.unpair')}
        </button>
      ) : null}
      <button type="button" className={schedule.btn} onClick={onClear}>
        {t('screens.bulk.clear')}
      </button>
      {error && !confirm ? (
        <p role="alert" className={schedule.alert}>
          {error}
        </p>
      ) : null}
      {confirm ? (
        <ConfirmDialog
          title={tf('screens.bulk.unpairTitle', { n: ids.length })}
          text={t('screens.bulk.unpairText')}
          confirmLabel={t('screens.unpairYes')}
          error={error}
          busy={busy}
          onConfirm={() =>
            void run(
              () => unpairScreens(ids),
              (n) => tf('screens.bulk.unpaired', { n }),
            )
          }
          onCancel={() => setConfirm(false)}
        />
      ) : null}
    </div>
  );
}
