import { useEffect, useState } from 'react';
import { useI18n } from '../i18n.js';
import { CLINIC_TZ, dateText, timeText } from './schedule.js';

/** Own component and timer: a clock tick re-renders only this, not the whole table. */
export function Clock({ now }: { now: () => Date }) {
  const { locale } = useI18n();
  const [d, setD] = useState(now);
  useEffect(() => {
    const id = setInterval(() => setD(now()), 1000);
    return () => clearInterval(id);
  }, [now]);
  return (
    <div className="clock">
      <time className="clock-time" dateTime={d.toISOString()}>
        {timeText(d, CLINIC_TZ, locale)}
      </time>
      <div className="clock-date">{dateText(d, CLINIC_TZ, locale)}</div>
    </div>
  );
}
