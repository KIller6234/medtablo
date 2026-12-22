import { KB_CATEGORIES, type KbPublicArticle, type KbPublicSummary } from '@medtablo/shared';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { getArticle, listArticles } from '../../api/help.js';
import { useAsync } from '../../app/hooks/useAsync.js';
import { t, tf } from '../../i18n/uk.js';
import { KbBody } from '../../ui/KbBody.js';
import schedule from '../schedule/Schedule.module.css';
import styles from '../support/Support.module.css';
import widget from '../widget/Widget.module.css';

const WHEN = new Intl.DateTimeFormat('uk-UA', { timeZone: 'Europe/Kyiv', dateStyle: 'medium' });

/** "Допомога" (КК-7, ADR 0047): the published articles of the knowledge base; every role reads. */
export default function HelpTab() {
  const [query, setQuery] = useState('');
  const [slug, setSlug] = useState<string | null>(null);
  // The article the person came from: the focus returns to its link on the list.
  const [from, setFrom] = useState<string | null>(null);
  if (slug) {
    return (
      <Article
        slug={slug}
        onBack={() => {
          setFrom(slug);
          setSlug(null);
        }}
      />
    );
  }
  return (
    <List
      query={query}
      onSearch={setQuery}
      onOpen={setSlug}
      returnedFrom={from}
      onFocused={() => setFrom(null)}
    />
  );
}

/** The window title follows the view (the history of the browser is not used by the tabs). */
function useViewTitle(title: string): void {
  useEffect(() => {
    document.title = `${title} — ${t('shell.documentTitle')}`;
  }, [title]);
}

function List({
  query,
  onSearch,
  onOpen,
  returnedFrom,
  onFocused,
}: {
  query: string;
  onSearch: (q: string) => void;
  onOpen: (slug: string) => void;
  returnedFrom: string | null;
  onFocused: () => void;
}) {
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  useViewTitle(t('tabs.help'));
  const [draft, setDraft] = useState(query);
  const state = useAsync((signal) => listArticles(query, signal), [query]);

  function submit(e: FormEvent) {
    e.preventDefault();
    onSearch(draft.trim());
  }

  const items: KbPublicSummary[] = state.data ?? [];
  useEffect(() => {
    if (!returnedFrom || !state.data) return;
    const link = document.getElementById(`${id}-a-${returnedFrom}`);
    (link ?? heading.current)?.focus();
    onFocused();
  });
  const groups = KB_CATEGORIES.map((c) => ({
    category: c,
    items: items.filter((i) => i.category === c),
  })).filter((g) => g.items.length > 0);
  return (
    <>
      <h2 ref={heading} tabIndex={-1} className={styles.heading}>
        {t('help.listHeading')}
      </h2>
      <p className={schedule.muted}>{t('help.intro')}</p>
      <form role="search" className={widget.row} onSubmit={submit}>
        <div className={widget.field}>
          <label htmlFor={`${id}-q`}>{t('help.searchLabel')}</label>
          <input
            id={`${id}-q`}
            type="search"
            maxLength={100}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
        </div>
        <button type="submit" className={schedule.primary}>
          {t('help.searchButton')}
        </button>
        {query ? (
          <button
            type="button"
            className={schedule.btn}
            onClick={() => {
              setDraft('');
              onSearch('');
            }}
          >
            {t('help.clear')}
          </button>
        ) : null}
      </form>
      {/* Always in the page, so the result of a search is announced (a region that appears with its text is often missed). */}
      <p role="status" className={schedule.muted}>
        {query && state.data ? tf('help.results', { count: items.length }) : ''}
      </p>
      {state.error && !state.data ? (
        <div role="alert" className={schedule.alert}>
          <p>
            {t('help.loadError')}: {state.error}
          </p>
          <button type="button" className={schedule.btn} onClick={state.reload}>
            {t('appearance.retry')}
          </button>
        </div>
      ) : !state.data ? (
        <p role="status" className={schedule.muted}>
          {t('help.loading')}
        </p>
      ) : (
        <>
          {items.length === 0 ? (
            <p className={schedule.muted}>{query ? t('help.noResults') : t('help.empty')}</p>
          ) : (
            <div className={styles.groups}>
              {groups.map((g) => (
                <section key={g.category} className={styles.group}>
                  <h3>{t(`help.categories.${g.category}`)}</h3>
                  <ul className={styles.list}>
                    {g.items.map((a) => (
                      <li key={a.id}>
                        <button
                          id={`${id}-a-${a.slug}`}
                          type="button"
                          className={styles.articleLink}
                          onClick={() => onOpen(a.slug)}
                        >
                          {a.title}
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </>
      )}
    </>
  );
}

function Article({ slug, onBack }: { slug: string; onBack: () => void }) {
  const state = useAsync((signal) => getArticle(slug, signal), [slug]);
  const heading = useRef<HTMLHeadingElement>(null);
  const article: KbPublicArticle | undefined = state.data;
  useViewTitle(article ? `${article.title} — ${t('tabs.help')}` : t('tabs.help'));
  useEffect(() => {
    if (article) heading.current?.focus();
  }, [article?.id]);
  const back = (
    <div className={schedule.toolbar}>
      <button type="button" className={schedule.btn} onClick={onBack}>
        {t('help.back')}
      </button>
    </div>
  );
  if (!article) {
    return (
      <>
        {back}
        {state.error ? (
          <p role="alert" className={schedule.alert}>
            {t('help.articleError')}: {state.error}
          </p>
        ) : (
          <p role="status" className={schedule.muted}>
            {t('help.loading')}
          </p>
        )}
      </>
    );
  }
  return (
    <>
      {back}
      <article className={styles.article}>
        <h2 ref={heading} tabIndex={-1} className={styles.heading}>
          {article.title}
        </h2>
        <p className={schedule.muted}>
          {tf('help.updated', { when: WHEN.format(new Date(article.updatedAt)) })}
        </p>
        <KbBody text={article.body} />
      </article>
    </>
  );
}
