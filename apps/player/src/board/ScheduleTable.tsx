import type { PlayerDoctor } from '@medtablo/shared';
import type { Ref } from 'react';
import { useI18n } from '../i18n.js';

interface Props {
  rows: readonly PlayerDoctor[];
  /** Mon..Fri column of today in the clinic zone, null on weekends. */
  today: number | null;
  /** Show the floor column (a screen bound to all floors). */
  showFloor: boolean;
  /** Set on the hidden copy used to measure row heights. */
  measureRef?: Ref<HTMLTableElement>;
}

const RANGE = /^\s*(\d{1,2}:\d{2})\s*[–—-]\s*(\d{1,2}:\d{2})\s*$/;

/** "08:00–14:00" as a deliberate stack: start over end, the dash in front of the end. Anything
 *  that is not a plain range (a free-text value) is shown as it is. The full range stays in the
 *  text for screen readers. */
function Hours({ value, silent }: { value: string; silent?: boolean }) {
  const m = RANGE.exec(value);
  if (!m) return <>{value}</>;
  return (
    <>
      <span className="rng" aria-hidden="true" data-start={m[1]} data-end={m[2]} />
      {!silent && <span className="sr-only">{`${m[1]}–${m[2]}`}</span>}
    </>
  );
}

export function ScheduleTable({ rows, today, showFloor, measureRef }: Props) {
  const { t, days } = useI18n();
  // The hidden measuring copy draws its text from data-t (CSS generated content): it wraps exactly
  // like real text, but the words are not in the DOM a second time (tests, screen readers, search).
  const T = (v: string) => (measureRef ? <span className="gen" data-t={v} /> : v);
  const cur = (j: number) => (j === today ? 'today' : undefined);
  return (
    <table
      className={`sched${measureRef ? ' measure' : ''}${showFloor ? ' has-floor' : ''}`}
      ref={measureRef}
      aria-hidden={measureRef ? true : undefined}
    >
      <thead>
        <tr>
          <th scope="col" className="c-spec">
            {t('doctor')}
          </th>
          <th scope="col" className="c-name">
            {t('name')}
          </th>
          <th scope="col" className="c-cab">
            {t('cab')}
          </th>
          {showFloor && (
            <th scope="col" className="c-floor">
              {t('floorCol')}
            </th>
          )}
          {days.map((d, j) => (
            <th
              key={d}
              scope="col"
              className={`c-day ${cur(j) ?? ''}`}
              aria-current={j === today ? 'date' : undefined}
            >
              {d}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((d) => (
          <tr key={d.id}>
            <th scope="row" className="c-spec">
              {T(d.spec)}
            </th>
            <td className="c-name">
              {T(d.name)}
              {d.note && <div className="note">{T(d.note)}</div>}
            </td>
            <td className="c-cab">{T(d.cabinet)}</td>
            {showFloor && <td className="c-floor">{T(String(d.floorNumber ?? '—'))}</td>}
            {d.isOff ? (
              <td className="off" colSpan={days.length}>
                {T(t('none'))}
              </td>
            ) : (
              days.map((day, j) => (
                <td key={day} className={`c-day ${cur(j) ?? ''}`}>
                  {d.hours[j] ? (
                    <Hours value={d.hours[j]} silent={!!measureRef} />
                  ) : (
                    <>
                      <span aria-hidden="true">{T('—')}</span>
                      {!measureRef && <span className="sr-only">{t('noHours')}</span>}
                    </>
                  )}
                </td>
              ))
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
