import {
  WIDGET_THEMES,
  widgetSnippets,
  type WidgetSettings,
  type WidgetTheme,
} from '@medtablo/shared';
import { useId, useState } from 'react';
import { t, type MessageKey } from '../../i18n/uk.js';
import schedule from '../schedule/Schedule.module.css';
import { Heading } from './Heading.js';
import styles from './Widget.module.css';

const THEME_LABEL: Record<WidgetTheme, MessageKey> = {
  light: 'widget.themeLight',
  dark: 'widget.themeDark',
  contrast: 'widget.themeContrast',
};

/** The code the clinic copies to its site. Text only: no live frame in the cabinet (CSP). */
export function Generator({
  settings,
  origin,
  announce,
  level,
}: {
  settings: WidgetSettings;
  origin: string;
  announce: (text: string) => void;
  level: 2 | 3;
}) {
  const id = useId();
  const [keyId, setKeyId] = useState('');
  const [zone, setZone] = useState('all');
  const [lang, setLang] = useState('uk');
  const [theme, setTheme] = useState<WidgetTheme>('light');
  const key = settings.keys.find((k) => k.id === keyId) ?? settings.keys[0];
  if (!key) return null;
  const floors = settings.floors.filter(
    (f) => key.branchId === null || f.branchId === key.branchId,
  );
  // A floor of another branch cannot stay chosen after a change of the key.
  const shown = floors.some((f) => String(f.number) === zone) ? zone : 'all';
  const snippets = widgetSnippets({ origin, key: key.publicKey, zone: shown, lang, theme });

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      announce(t('widget.copied'));
    } catch {
      announce(t('widget.copyFailed'));
    }
  };
  const select = (
    name: string,
    label: MessageKey,
    value: string,
    onChange: (v: string) => void,
    options: [string, string][],
  ) => (
    <div className={styles.field}>
      <label htmlFor={`${id}-${name}`}>{t(label)}</label>
      <select id={`${id}-${name}`} value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </select>
    </div>
  );
  const block = (name: string, label: MessageKey, copyLabel: MessageKey, code: string) => (
    <div className={styles.field}>
      <label htmlFor={`${id}-${name}`}>{t(label)}</label>
      <textarea id={`${id}-${name}`} className={styles.code} rows={4} readOnly value={code} />
      <div>
        <button type="button" className={schedule.btn} onClick={() => void copy(code)}>
          {t(copyLabel)}
        </button>
      </div>
    </div>
  );

  return (
    <section className={`${schedule.panel} ${styles.form}`} aria-labelledby={`${id}-title`}>
      <Heading level={level} id={`${id}-title`}>
        {t('widget.codeTitle')}
      </Heading>
      <div className={styles.row}>
        {settings.keys.length > 1
          ? select(
              'key',
              'widget.key',
              key.id,
              setKeyId,
              settings.keys.map((k) => [k.id, k.label || `…${k.publicKey.slice(-4)}`]),
            )
          : null}
        {select('zone', 'widget.zone', shown, setZone, [
          ['all', t('widget.allFloors')],
          ...floors.map((f): [string, string] => [
            String(f.number),
            f.name ? `${f.number} · ${f.name}` : String(f.number),
          ]),
        ])}
        {select(
          'lang',
          'widget.lang',
          lang,
          setLang,
          settings.languages.map((l) => [l.code, l.name]),
        )}
        {select(
          'theme',
          'widget.theme',
          theme,
          (v) => setTheme(v as WidgetTheme),
          WIDGET_THEMES.map((v) => [v, t(THEME_LABEL[v])]),
        )}
      </div>
      {block('script', 'widget.scriptCode', 'widget.copyScript', snippets.script)}
      {block('iframe', 'widget.iframeCode', 'widget.copyIframe', snippets.iframe)}
    </section>
  );
}
