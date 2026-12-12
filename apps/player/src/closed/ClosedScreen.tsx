import type { SupportContact } from '@medtablo/shared';
import { makeI18n, type I18n } from '../i18n.js';

// Neutral text of both built-in languages (no organization data, no schedule, no rotation): the
// catalogues in packages/shared/locales are the only place the words live.
const UK = makeI18n('uk');
const EN = makeI18n('en');

const SEPARATOR = ' · ';

/** The line that says who to ask: the configured contact of the platform, else its administrator. */
function contactLine(
  i18n: I18n,
  support: SupportContact | undefined,
): { text: string; set: boolean } {
  const parts = [support?.email, support?.phone].filter((v): v is string => Boolean(v));
  return parts.length > 0
    ? { text: i18n.t('closedContact', { contact: parts.join(SEPARATOR) }), set: true }
    : { text: i18n.t('closedNoContact'), set: false };
}

/** What the board of a CLOSED client shows instead of the schedule (ДП-4, R1.2). */
export function ClosedScreen({ support }: { support?: SupportContact | undefined }) {
  const uk = contactLine(UK, support);
  const en = contactLine(EN, support);
  return (
    <main className="closed" aria-labelledby="closed-title">
      <h1 id="closed-title" className="closed-title">
        {UK.t('closedTitle')}
      </h1>
      <p className="closed-text">{UK.t('closedText')}</p>
      <p className={uk.set ? 'closed-text closed-contact' : 'closed-text'}>{uk.text}</p>
      <p className="closed-text closed-en" lang="en">
        {EN.t('closedText')}
      </p>
      <p
        className={en.set ? 'closed-text closed-en closed-contact' : 'closed-text closed-en'}
        lang="en"
      >
        {en.text}
      </p>
    </main>
  );
}
