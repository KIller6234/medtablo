import type { PlayerDoctor } from '@medtablo/shared';
import { uk } from '../i18n.js';

interface Props {
  rows: readonly PlayerDoctor[];
  /** Mon..Fri column of today in the clinic zone, null on weekends. */
  today: number | null;
  perPage: number;
  /** Show the floor column (a screen bound to all floors; zone logic is task 3.2). */
  showFloor: boolean;
}

export function ScheduleTable({ rows, today, perPage, showFloor }: Props) {
  const cur = (j: number) => (j === today ? 'today' : undefined);
  return (
    <table className="sched" style={{ ['--rows' as string]: perPage }}>
      <thead>
        <tr>
          <th scope="col" className="c-spec">
            {uk.doctor}
          </th>
          <th scope="col" className="c-name">
            {uk.name}
          </th>
          <th scope="col" className="c-cab">
            {uk.cabinet}
          </th>
          {showFloor && (
            <th scope="col" className="c-floor">
              {uk.floorCol}
            </th>
          )}
          {uk.days.map((d, j) => (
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
              {d.spec}
            </th>
            <td className="c-name">
              {d.name}
              {d.note && <div className="note">{d.note}</div>}
            </td>
            <td className="c-cab">{d.cabinet}</td>
            {showFloor && <td className="c-floor">{d.floorNumber ?? '—'}</td>}
            {d.isOff ? (
              <td className="off" colSpan={uk.days.length}>
                {uk.none}
              </td>
            ) : (
              uk.days.map((day, j) => (
                <td key={day} className={`c-day ${cur(j) ?? ''}`}>
                  {d.hours[j] ? d.hours[j] : '—'}
                </td>
              ))
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
