import type { Role } from '@medtablo/shared';
import { languageCodeParamSchema } from '@medtablo/shared';
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { getTranslations, listLanguages } from '../../api/languages.js';
import { useAsync } from '../../app/hooks/useAsync.js';
import { t } from '../../i18n/uk.js';
import schedule from '../schedule/Schedule.module.css';
import { DoctorsEditor, type DoctorToolbarApi } from './DoctorsEditor.js';
import { EditorTabs } from './EditorTabs.js';
import { FloorsEditor } from './FloorsEditor.js';
import { useLeaveGuard } from './leaveGuard.js';
import { lt, ltf } from './messages.js';
import { StringsEditor } from './StringsEditor.js';
import { TranslitButton } from './TranslitButton.js';
import styles from './Editor.module.css';

type TabId = 'strings' | 'doctors' | 'floors';

interface Props {
  code: string;
  role: Role;
  /** Extra buttons beside the doctors filters; default: the transliteration button (4.4). */
  toolbarExtras?: (api: DoctorToolbarApi) => ReactNode;
}

/** Editing rights per tab, mirroring the server (ADR 0011): strings admin; doctors/floors admin + editor. */
export const rightsOf = (role: Role) => ({
  strings: role === 'admin',
  entities: role === 'admin' || role === 'editor',
  organization: role === 'admin',
});

function TranslationsPanel({
  tab,
  code,
  role,
  onDirty,
  toolbarExtras,
}: {
  tab: 'doctors' | 'floors';
  code: string;
  role: Role;
  onDirty: (n: number) => void;
  toolbarExtras: Props['toolbarExtras'];
}) {
  const res = useAsync((signal) => getTranslations(code, signal), [code]);
  const rights = rightsOf(role);
  if (res.error && !res.data) {
    return (
      <div role="alert" className={schedule.alert}>
        <p>
          {lt('entity.loadError')}: {res.error}
        </p>
        <button type="button" className={schedule.btn} onClick={() => void res.reload()}>
          {lt('rotation.retry')}
        </button>
      </div>
    );
  }
  if (!res.data) {
    return (
      <p role="status" className={schedule.muted}>
        {lt('entity.loading')}
      </p>
    );
  }
  return tab === 'doctors' ? (
    <DoctorsEditor
      code={code}
      canEdit={rights.entities}
      view={res.data}
      setView={(update) => res.setData((prev) => (prev ? update(prev) : prev))}
      reload={res.reload}
      onDirty={onDirty}
      {...(toolbarExtras ? { toolbarExtras } : {})}
    />
  ) : (
    <FloorsEditor
      code={code}
      canEdit={rights.entities}
      canEditOrg={rights.organization}
      view={res.data}
      setView={(update) => res.setData((prev) => (prev ? update(prev) : prev))}
      reload={res.reload}
      onDirty={onDirty}
    />
  );
}

const transliterationTool = (api: DoctorToolbarApi) => <TranslitButton {...api} />;

const pageTitle = (head: string) =>
  `${head} — ${t('tabs.languages')} — ${t('shell.documentTitle')}`;

/**
 * One language: ARIA tabs for the interface strings, the doctors, the floors and the organization.
 * Mount it with `key={code}`: another language is a fresh editor (tab, drafts, focus).
 */
export function LanguageEditor({ code, role, toolbarExtras }: Props) {
  const list = useAsync((signal) => listLanguages(signal), []);
  const [tab, setTab] = useState<TabId>('strings');
  const [dirty, setDirty] = useState(0);
  const { confirmLeave, dialog } = useLeaveGuard(dirty > 0);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const headingId = useId();
  const selectId = useId();
  const onDirty = useCallback((n: number) => setDirty(n), []);

  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  const rights = rightsOf(role);
  const valid = languageCodeParamSchema.safeParse(code).success;
  const item = list.data?.find((l) => l.code === code);
  const missingLang = !valid || (list.data !== undefined && !item);

  useEffect(() => {
    if (item) document.title = pageTitle(ltf('editor.titlePlain', { name: item.name, code }));
    else if (missingLang) document.title = pageTitle(lt('editor.notFoundTitle'));
  }, [item, missingLang, code]);
  // Back on the list the shell's title is right again (it does not re-run for the same tab).
  useEffect(
    () => () => void (document.title = `${t('tabs.languages')} — ${t('shell.documentTitle')}`),
    [],
  );

  const shell = (children: ReactNode) => (
    <section className={schedule.panel} aria-labelledby={headingId}>
      <div className={styles.header}>
        <a className={styles.back} href="#/languages">
          {lt('editor.back')}
        </a>
        <h2 id={headingId} ref={headingRef} tabIndex={-1}>
          {item ? (
            <>
              {lt('editor.titlePrefix')} <span lang={code}>{item.name}</span> ({code})
            </>
          ) : (
            lt('editor.titleLoading')
          )}
        </h2>
        {item && list.data ? (
          <div className={`${styles.filterField} ${styles.switchLang}`}>
            <label htmlFor={selectId}>{lt('editor.switch')}</label>
            <select
              id={selectId}
              value={code}
              onChange={(e) => {
                window.location.hash = `#/languages/${encodeURIComponent(e.target.value)}`;
              }}
            >
              {list.data
                .filter((l) => l.code !== 'uk')
                .map((l) => (
                  <option key={l.code} value={l.code} lang={l.code}>
                    {l.name} ({l.code})
                  </option>
                ))}
            </select>
          </div>
        ) : null}
      </div>
      {children}
      {dialog}
    </section>
  );

  if (missingLang) {
    return shell(
      <p role="alert" className={schedule.error}>
        {lt('editor.notFound')}
      </p>,
    );
  }
  if (code === 'uk') return shell(<p className={styles.notice}>{lt('editor.ukFixed')}</p>);
  if (list.error && !list.data) {
    return shell(
      <div role="alert" className={schedule.alert}>
        <p>
          {lt('list.loadError')}: {list.error}
        </p>
        <button type="button" className={schedule.btn} onClick={() => void list.reload()}>
          {lt('rotation.retry')}
        </button>
      </div>,
    );
  }
  if (!list.data) {
    return shell(
      <p role="status" className={schedule.muted}>
        {lt('list.loading')}
      </p>,
    );
  }

  const tabs = [
    { id: 'strings' as const, label: lt('editor.tabStrings') },
    { id: 'doctors' as const, label: lt('editor.tabDoctors') },
    { id: 'floors' as const, label: lt('editor.tabFloors') },
  ];

  return shell(
    <EditorTabs
      label={lt('editor.tabsLabel')}
      tabs={tabs}
      selected={tab}
      idPrefix={`lang-${code}`}
      onSelect={(next) => {
        if (next !== tab) confirmLeave(() => setTab(next));
      }}
    >
      {tab === 'strings' ? (
        <StringsEditor code={code} canEdit={rights.strings} onDirty={onDirty} />
      ) : (
        <TranslationsPanel
          tab={tab}
          code={code}
          role={role}
          onDirty={onDirty}
          toolbarExtras={toolbarExtras ?? transliterationTool}
        />
      )}
    </EditorTabs>,
  );
}
