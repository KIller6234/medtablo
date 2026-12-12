import { makeI18n } from '../i18n.js';

// Neutral text of both built-in languages (no organization data, no schedule, no rotation): the
// catalogues in packages/shared/locales are the only place the words live.
const UK = makeI18n('uk');
const EN = makeI18n('en');

/** What the board of a CLOSED client shows instead of the schedule (ДП-4). */
export function ClosedScreen() {
  return (
    <main className="closed" aria-labelledby="closed-title">
      <h1 id="closed-title" className="closed-title">
        {UK.t('closedTitle')}
      </h1>
      <p className="closed-text">{UK.t('closedText')}</p>
      <p className="closed-text closed-en" lang="en">
        {EN.t('closedText')}
      </p>
    </main>
  );
}
