import type { PlayerDoctor } from '@medtablo/shared';
import type { CSSProperties, Ref } from 'react';
import { useI18n } from '../i18n.js';
import { badgeText } from '../queue/view.js';
import { longestWord, softHyphens } from './hyphen.js';

interface Props {
  rows: readonly PlayerDoctor[];
  /** Mon..Fri column of today in the clinic zone, null on weekends. */
  today: number | null;
  /** Show the floor column (a screen bound to all floors). */
  showFloor: boolean;
  /** Set on the hidden copy used to measure row heights. */
  measureRef?: Ref<HTMLTableElement>;
  /** Doctor id -> ticket being called to this doctor's cabinet right now (7.2). */
  tickets?: ReadonlyMap<string, string>;
}

const RANGE = /^\s*(\d{1,2}:\d{2})\s*[–—-]\s*(\d{1,2}:\d{2})\s*$/;

/** "08:00–14:00" as a deliberate stack: start over end, the dash in front of the end. Anything
 *  that is not a plain range (a free-text value) is shown as it is. The full range stays in the
 *  text for screen readers. */
function Hours({ value, silent }: { value: string; silent?: boolean }) {
  const m = RANGE.exec(value);
  // Free text in a narrow day column: breaks at a syllable.
  if (!m) return <span className="free">{softHyphens(value, 6)}</span>;
  return (
    <>
      <span className="rng" aria-hidden="true" data-start={m[1]} data-end={m[2]} />
      {!silent && <span className="sr-only">{`${m[1]}–${m[2]}`}</span>}
    </>
  );
}

/** Heading text length for the CSS that shrinks a long label to one line (see `.fit` in styles.css). */
const fit = (label: string, extra = 0) => ({ '--n': label.length + extra }) as CSSProperties;
/** The same for a body cell: its longest word decides how much the font may shrink. */
const fitWords = (text: string) => ({ '--n': longestWord(text) }) as CSSProperties;

export function ScheduleTable({ rows, today, showFloor, measureRef, tickets }: Props) {
  const { t, days, field } = useI18n();
  // The hidden measuring copy draws its text from data-t (CSS generated content): it wraps exactly
  // like real text, but the words are not in the DOM a second time (tests, screen readers, search).
  const T = (v: string) => (measureRef ? <span className="gen" data-t={v} /> : v);
  const cur = (j: number) => (j === today ? 'today' : undefined);
  return (
    <table
      className={`sched${measureRef ? ' measure' : ''}${showFloor ? ' has-floor' : ''}${
        // `tickets` covers every page, so the columns do not move when the page turns.
        tickets?.size ? ' has-calls' : ''
      }`}
      ref={measureRef}
      aria-hidden={measureRef ? true : undefined}
    >
      <thead>
        <tr>
          <th scope="col" className="c-spec fit" style={fit(t('doctor'))} title={t('doctor')}>
            {t('doctor')}
          </th>
          <th scope="col" className="c-name fit" style={fit(t('name'))} title={t('name')}>
            {t('name')}
          </th>
          <th scope="col" className="c-cab fit" style={fit(t('cab'))} title={t('cab')}>
            {t('cab')}
          </th>
          {showFloor && (
            <th
              scope="col"
              className="c-floor fit"
              style={fit(t('floorCol'))}
              title={t('floorCol')}
            >
              {t('floorCol')}
            </th>
          )}
          {days.map((d, j) => (
            <th
              key={d}
              scope="col"
              className={`c-day fit ${cur(j) ?? ''}`}
              style={fit(d, j === today ? 2 : 0)}
              title={d}
              aria-current={j === today ? 'date' : undefined}
            >
              {d}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((d) => {
          const spec = field(d.tr, 'spec', d.spec);
          const name = field(d.tr, 'name', d.name);
          const note = field(d.tr, 'note', d.note);
          return (
            <tr key={d.id} className={tickets?.has(d.id) ? 'called' : undefined}>
              <th scope="row" className="c-spec" {...spec.attrs} style={fitWords(spec.text)}>
                {T(softHyphens(spec.text))}
              </th>
              <td className="c-name" {...name.attrs} style={fitWords(name.text)}>
                {T(softHyphens(name.text))}
                {note.text && (
                  <div
                    className="note"
                    // Inside the name cell: its language is inherited, so say it only when it differs.
                    lang={note.lang === name.lang ? undefined : note.lang}
                    dir={note.lang === name.lang ? note.attrs.dir : 'auto'}
                  >
                    {T(note.text)}
                  </div>
                )}
              </td>
              <td className="c-cab">
                {T(d.cabinet)}
                {tickets?.has(d.id) && (
                  // Not colour alone: a plate with the ticket text under the number, and a rule on
                  // the row's left edge (`.called`).
                  <div className="qbadge" dir="auto">
                    {measureRef ? (
                      <span className="gen" data-t={badgeText(tickets.get(d.id)!)} />
                    ) : (
                      <>
                        <span className="sr-only">{t('calls')}: </span>
                        {badgeText(tickets.get(d.id)!)}
                      </>
                    )}
                  </div>
                )}
              </td>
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
          );
        })}
      </tbody>
    </table>
  );
}
