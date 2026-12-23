// The board of the product `education` (ADR 0051): "now / next" of a group, the day of a group or the
// table of all groups. A lazy chunk: nothing here is part of the main bundle of the player. Everything it
// shows is computed from the compact timetable of `state.edu` and the corrected clock, so it needs no
// network between two state refreshes and works from the offline cache.
import {
  eduText,
  playerEduSchema,
  groupDay,
  holidayOn,
  nextLessonDate,
  dayEntries,
  kyivMoment,
  timetableOf,
  type DayEntry,
  type EduBoardKey,
  type PlayerEdu,
  type PlayerState,
  type Timetable,
} from '@medtablo/shared';
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { PAGE_SECONDS } from '../config.js';
import { useI18n } from '../i18n.js';
import { Header } from '../board/Header.js';
import { BoardFooter } from '../board/Brand.js';
import { fixedCounts, pageSlice } from '../board/paginate.js';
import { usePage } from '../board/usePage.js';
import { dateText, CLINIC_TZ } from '../board/schedule.js';
import { Ticker, tickerSegments, useTickerActive } from '../ticker/Ticker.js';
import { footerOf } from '../board/brand.js';
import './edu.css';

const TICK_MS = 10_000;
const GROUP_ROWS = 8;

function useMoment(now: () => Date): number {
  const [ms, setMs] = useState(() => now().getTime());
  useEffect(() => {
    const tick = () => setMs(now().getTime());
    tick();
    const id = setInterval(tick, TICK_MS);
    return () => clearInterval(id);
  }, [now]);
  return ms;
}

type Texts = (key: EduBoardKey, n?: number) => string;

function Lesson({ e, big = false }: { e: DayEntry; big?: boolean }) {
  const { field } = useI18n();
  const subject = field(e.tr, 'subject', e.subject);
  const teacher = field(e.tr, 'teacher', e.teacher);
  return (
    <>
      <span className={big ? 'edu-subject edu-big' : 'edu-subject'} {...subject.attrs}>
        {subject.text}
      </span>
      {teacher.text ? (
        <>
          <span className="sr-only">, </span>
          <span className="edu-teacher" {...teacher.attrs}>
            {teacher.text}
          </span>
        </>
      ) : null}
    </>
  );
}

const range = (e: DayEntry, noBell: string) => (e.start && e.end ? `${e.start}–${e.end}` : noBell);

function Mark({ e, tx }: { e: DayEntry; tx: Texts }) {
  if (e.status === 'normal') return null;
  return (
    <span className={`edu-mark edu-mark-${e.status}`}>
      {e.status === 'cancelled' ? tx('cancelled') : tx('substituted')}
    </span>
  );
}

/** The card "Now" / "Next" of one group. */
function Card({
  kind,
  entry,
  tx,
  minutes,
  left,
  children,
}: {
  kind: 'now' | 'next';
  entry: DayEntry | null;
  tx: Texts;
  minutes?: number | null;
  left?: number | null;
  children?: React.ReactNode;
}) {
  const title = tx(kind);
  return (
    <section className={`edu-card edu-card-${kind}`} aria-label={title} data-testid={`edu-${kind}`}>
      <h2 className="edu-card-title">{title}</h2>
      {entry ? (
        <>
          <p className="edu-card-line">
            <Lesson e={entry} big={kind === 'now'} />
          </p>
          <p className="edu-card-meta">
            <span className="edu-time">{range(entry, tx('noBell'))}</span>
            {entry.room ? (
              <span className="edu-room">
                {tx('room')} {entry.room}
              </span>
            ) : null}
            <Mark e={entry} tx={tx} />
          </p>
          {entry.note ? <p className="edu-note">{entry.note}</p> : null}
          {kind === 'now' && left != null && minutes != null && entry.start && entry.end ? (
            <>
              <p className="edu-left">{tx('minutesLeft', left)}</p>
              <div className="edu-bar" aria-hidden="true">
                <div className="edu-bar-fill" style={{ width: `${progress(entry, minutes)}%` }} />
              </div>
            </>
          ) : null}
        </>
      ) : null}
      {children}
    </section>
  );
}

function progress(e: DayEntry, minutes: number): number {
  const [h1, m1] = (e.start ?? '0:0').split(':').map(Number);
  const [h2, m2] = (e.end ?? '0:0').split(':').map(Number);
  const from = (h1 ?? 0) * 60 + (m1 ?? 0);
  const to = (h2 ?? 0) * 60 + (m2 ?? 0);
  if (to <= from) return 0;
  return Math.max(0, Math.min(100, Math.round(((minutes - from) / (to - from)) * 100)));
}

function DayList({
  entries,
  nowNumber,
  tx,
}: {
  entries: readonly DayEntry[];
  nowNumber: number | null;
  tx: Texts;
}) {
  return (
    <ol className="edu-list" data-testid="edu-list">
      {entries.map((e, i) => (
        <li
          key={`${e.number}-${i}`}
          aria-current={e.number === nowNumber && e.status !== 'cancelled' ? 'true' : undefined}
          className={[
            'edu-li',
            e.number === nowNumber && e.status !== 'cancelled' ? 'is-now' : '',
            e.status === 'cancelled' ? 'is-cancelled' : '',
            e.status === 'substituted' ? 'is-subst' : '',
          ]
            .filter(Boolean)
            .join(' ')}
        >
          <span className="edu-no">
            {e.number === nowNumber && e.status !== 'cancelled' ? (
              <span className="edu-now-badge">
                <span aria-hidden="true">▶ </span>
                {tx('now')}
              </span>
            ) : (
              e.number
            )}
          </span>
          <span className="edu-li-time">{range(e, '')}</span>
          <span className="edu-li-main">
            <Lesson e={e} />
          </span>
          {e.room ? <span className="edu-li-room">{e.room}</span> : <span />}
          <Mark e={e} tx={tx} />
        </li>
      ))}
    </ol>
  );
}

function GroupView({
  tt,
  groupId,
  ms,
  tx,
  locale,
}: {
  tt: Timetable;
  groupId: string;
  ms: number;
  tx: Texts;
  locale: string;
}) {
  const day = groupDay(tt, groupId, ms);
  const moment = kyivMoment(ms);
  if (day.holiday) {
    return <HolidayMessage tt={tt} date={day.date} tx={tx} />;
  }
  // After the last lesson of the day (or on a day without lessons) the list shows the next school day.
  const upcoming =
    day.entries.length === 0 || day.now.state === 'after'
      ? nextLessonDate(tt, groupId, day.date)
      : null;
  const listDate = upcoming ?? day.date;
  const listEntries = upcoming ? dayEntries(tt, groupId, upcoming) : day.entries;
  const noBellsAtAll = day.entries.length > 0 && day.now.state === 'none';
  const status =
    day.entries.length === 0
      ? tx('noLessons')
      : day.now.state === 'after'
        ? tx('lessonsOver')
        : day.now.state === 'before'
          ? tx('notStarted')
          : day.now.state === 'break'
            ? tx('breakNow')
            : null;
  return (
    <div className="edu-day" data-testid="edu-group-view">
      <div className="edu-left-col">
        {noBellsAtAll ? null : (
          <>
            <Card
              kind="now"
              entry={day.now.current}
              tx={tx}
              minutes={moment.minutes}
              left={day.now.state === 'during' ? day.now.minutesLeft : null}
            >
              {status ? <p className="edu-status">{status}</p> : null}
              {day.now.state === 'break' && day.now.minutesLeft != null ? (
                <p className="edu-left">{tx('startsIn', day.now.minutesLeft)}</p>
              ) : null}
            </Card>
            <Card kind="next" entry={day.now.next} tx={tx}>
              {day.now.next === null ? (
                <p className="edu-status">
                  <span aria-hidden="true">—</span>
                  <span className="sr-only">{tx('noNext')}</span>
                </p>
              ) : null}
            </Card>
          </>
        )}
      </div>
      <div className="edu-right-col">
        <h2 className="edu-list-title">
          {upcoming
            ? `${tx('tomorrow')}: ${dateText(new Date(`${listDate}T12:00:00Z`), CLINIC_TZ, locale)}`
            : tx('today')}
        </h2>
        {listEntries.length > 0 ? (
          <DayList
            entries={listEntries}
            nowNumber={upcoming ? null : (day.now.current?.number ?? null)}
            tx={tx}
          />
        ) : (
          <p className="edu-status">{tx('noLessons')}</p>
        )}
      </div>
    </div>
  );
}

function HolidayMessage({ tt, date, tx }: { tt: Timetable; date: string; tx: Texts }) {
  const { field } = useI18n();
  const h = tt.holidays.find((x) => x.dateFrom <= date && date <= x.dateTo);
  const title = h ? field(h.tr, 'title', h.title) : null;
  return (
    <div className="edu-holiday" role="status" data-testid="edu-holiday">
      <p className="edu-holiday-title" {...(title?.attrs ?? {})}>
        {title?.text}
      </p>
      <p className="edu-holiday-sub">{tx('holiday')}</p>
    </div>
  );
}

function AllGroupsView({
  edu,
  tt,
  ms,
  tx,
  pagerSlot,
  rows,
  seconds,
}: {
  edu: PlayerEdu;
  tt: Timetable;
  ms: number;
  tx: Texts;
  pagerSlot: HTMLElement | null | undefined;
  rows: number;
  seconds: number;
}) {
  const { field, t } = useI18n();
  const date = kyivMoment(ms).date;
  const total = edu.groups.length;
  const counts = useMemo(() => fixedCounts(total, rows), [total, rows]);
  const page = usePage(seconds, counts);
  const pages = Math.max(1, counts.length);
  // Only the rows of the visible page are worked out (a school of 200 groups shows 8 at a time).
  const shownIds = pageSlice(
    Array.from({ length: total }, (_, i) => i),
    counts,
    page,
  );
  const holiday = holidayOn(tt, date);
  const shown = holiday
    ? []
    : shownIds.map((i) => ({ g: edu.groups[i]!, id: String(i), day: groupDay(tt, String(i), ms) }));
  const pager = <footer className="pager">{t('page', { p: (page % pages) + 1, n: pages })}</footer>;
  if (total === 0) return <p className="edu-status">{tx('noGroups')}</p>;
  if (holiday) return <HolidayMessage tt={tt} date={date} tx={tx} />;
  const cell = (e: DayEntry | null) =>
    e ? (
      <>
        <Lesson e={e} />
        <span className="edu-cell-meta">
          {e.start ?? ''}
          {e.room ? ` · ${tx('room')} ${e.room}` : ''}
        </span>
        <Mark e={e} tx={tx} />
      </>
    ) : (
      <span className="edu-dash">—</span>
    );
  return (
    <>
      <table className="edu-table" data-testid="edu-all">
        <caption className="sr-only">{tx('allGroups')}</caption>
        <thead>
          <tr>
            <th scope="col">{tx('group')}</th>
            <th scope="col">{tx('now')}</th>
            <th scope="col">{tx('next')}</th>
          </tr>
        </thead>
        <tbody>
          {shown.map(({ g, id, day }) => {
            const name = field(g.tr, 'name', g.name);
            const empty = day.entries.length === 0;
            return (
              <tr key={id}>
                <th scope="row" className="edu-group" {...name.attrs}>
                  {name.text}
                </th>
                <td>
                  {empty ? (
                    <span className="edu-dash">{tx('noLessons')}</span>
                  ) : day.now.state === 'break' ? (
                    <span className="edu-dash">{tx('breakNow')}</span>
                  ) : (
                    cell(day.now.current)
                  )}
                </td>
                <td>{cell(day.now.next)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {pagerSlot ? createPortal(pager, pagerSlot) : pager}
    </>
  );
}

export default function EduBoard({
  state,
  now = () => new Date(),
  pagerSlot,
}: {
  state: PlayerState;
  now?: () => Date;
  pagerSlot?: HTMLElement | null;
}) {
  const { code, locale, field } = useI18n();
  const parsed = useMemo(() => playerEduSchema.safeParse(state.edu), [state.edu]);
  const edu = parsed.success ? parsed.data : null;
  const tt = useMemo(() => (edu ? timetableOf(edu) : null), [edu]);
  const ms = useMoment(now);
  const tx: Texts = useMemo(() => (key, n) => eduText(code, key, n), [code]);
  const clock = useMemo(() => now, [now]);
  const own = edu && edu.own !== null ? edu.groups[edu.own] : undefined;
  const missing = state.edu === undefined || state.edu === null;
  const place = !edu
    ? tx(missing ? 'noAccess' : 'noData')
    : own
      ? field(own.tr, 'name', own.name).text
      : tx('allGroups');
  const tickerOn = useTickerActive(state.ticker, clock);
  const ticker =
    tickerOn && state.ticker && tickerSegments(state.ticker, state.langRotation.langs).length > 0
      ? state.ticker
      : null;
  const footerOn = footerOf(state.organization.board, code) !== null;
  const textLang = code === 'en' ? 'en' : 'uk';
  return (
    <div
      className={['board', 'edu', ticker ? 'has-ticker' : '', footerOn ? 'has-foot' : '']
        .filter(Boolean)
        .join(' ')}
      lang={code === textLang ? undefined : textLang}
    >
      <Header state={state} now={clock} place={place} subtitleFallback={tx('timetable')} />
      <div className="bmid">
        <main className="bbody edu-body">
          {!edu || !tt ? (
            <p className="edu-status" role="status">
              {tx(missing ? 'noAccess' : 'noData')}
            </p>
          ) : edu.own !== null ? (
            <GroupView tt={tt} groupId={String(edu.own)} ms={ms} tx={tx} locale={locale} />
          ) : (
            <AllGroupsView
              edu={edu}
              tt={tt}
              ms={ms}
              tx={tx}
              pagerSlot={pagerSlot}
              rows={state.boardView?.rowsPerPage ?? GROUP_ROWS}
              seconds={state.boardView?.pageSeconds ?? PAGE_SECONDS}
            />
          )}
        </main>
      </div>
      {ticker ? <Ticker ticker={ticker} langs={state.langRotation.langs} /> : null}
      <BoardFooter board={state.organization.board} />
    </div>
  );
}
