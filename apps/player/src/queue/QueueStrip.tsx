import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n.js';
import { callKey } from './useFreshCalls.js';
import type { QueueView } from './view.js';

/**
 * «Запрошуємо: талон → кабінет» (7.2): a strip under the header. Tickets and cabinets are opaque
 * text from another system: rendered as text only (`<bdi>` isolates their direction), never
 * interpreted. `fresh` = calls that just appeared (one calm highlight, see `.qchip.fresh`).
 * The strip has a height cap (`.qstrip`, 22 % of the stage): when the calls do not fit, the last
 * ones are dropped and counted in «ще N» (measured after layout, before the paint).
 */
export function QueueStrip({ view, fresh }: { view: QueueView; fresh: ReadonlySet<string> }) {
  const { t, code } = useI18n();
  const id = useId();
  const box = useRef<HTMLElement>(null);
  const [fit, setFit] = useState(view.shown.length);
  const sig = view.shown.map(callKey).join('\n');
  // New calls or another language (other label width): try the whole list again.
  useEffect(() => setFit(view.shown.length), [sig, code]);
  useLayoutEffect(() => {
    const el = box.current;
    if (el && fit > 1 && el.scrollHeight > el.clientHeight + 1) setFit(fit - 1);
  });
  const n = Math.min(fit, view.shown.length);
  const more = view.more + (view.shown.length - n);
  return (
    <section className="qstrip" aria-labelledby={id} ref={box}>
      <h2 className="qlabel" id={id}>
        {t('calls')}
      </h2>
      <ul className="qlist">
        {view.shown.slice(0, n).map((c) => (
          <li key={callKey(c)} className={fresh.has(callKey(c)) ? 'qchip fresh' : 'qchip'}>
            <bdi className="qtk">{c.ticket}</bdi>
            <span className="qarr" aria-hidden="true">
              →
            </span>
            <span className="sr-only">{t('callTo')}</span>
            <bdi className="qcab">{c.cabinet}</bdi>
          </li>
        ))}
        {more > 0 && <li className="qmore">{t('callsMore', { n: more })}</li>}
      </ul>
    </section>
  );
}
