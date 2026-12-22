// СА-12 (ADR 0048): the settings of the platform. Both roles read; only the owner changes (the
// server decides, `canEdit` only hides the controls). A secret is never shown: the page says "set /
// not set" and opens an empty field to replace it.
import {
  MAIL_TARGET_KEYS,
  PLATFORM_SETTINGS,
  SETTING_GROUPS,
  validateSettingValue,
  type SettingGroup,
  type SettingKey,
} from '@medtablo/shared';
import { useId, useRef, useState, type FormEvent } from 'react';
import {
  clearSetting,
  getSettings,
  saveOpen,
  saveSecret,
  sendTestMail,
  type SettingItem,
  type SettingsData,
} from '../../api/settings.js';
import { settings as s } from '../../i18n/settings.js';
import styles from '../clients/clients.module.css';
import { formatInstant } from '../clients/format.js';
import { errorText, useLoad } from '../clients/hooks.js';
import { ActionDialog, Field, focusInvalid, LoadState } from '../clients/parts.js';
import own from './settings.module.css';

type Dialog =
  | { kind: 'secret'; item: SettingItem }
  | { kind: 'clear'; item: SettingItem }
  | { kind: 'open'; group: SettingGroup; values: Record<string, string | null> };

export function SettingsPage() {
  const load = useLoad('settings', getSettings);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [notice, setNotice] = useState('');
  const [testing, setTesting] = useState(false);
  const data = load.data;

  if (!data) return <LoadState error={load.error} retry={load.reload} />;

  const done = (message: string) => {
    setNotice(message);
    load.reload();
  };

  async function testMail() {
    setTesting(true);
    setNotice('');
    try {
      const res = await sendTestMail();
      setNotice(
        res.delivery === 'sent'
          ? s.mail.sent
          : res.delivery === 'not_configured'
            ? s.mail.notConfigured
            : `${s.mail.failed} ${res.code ?? ''}`.trim(),
      );
    } catch (err) {
      setNotice(errorText(err));
    } finally {
      setTesting(false);
    }
  }

  return (
    <section className={styles.stack}>
      <h2>{s.title}</h2>
      <p>{s.intro}</p>
      {!data.canEdit ? <p className={styles.hint}>{s.readOnly}</p> : null}
      {!data.secretsAvailable ? (
        <p role="alert" className={styles.error}>
          {s.keyMissing}
        </p>
      ) : null}
      <div role="status" aria-live="polite" className={own.live}>
        {notice ? <p className={styles.notice}>{notice}</p> : null}
      </div>
      {SETTING_GROUPS.map((group) => (
        <GroupPanel
          key={group}
          group={group}
          data={data}
          testing={testing}
          onTest={() => void testMail()}
          onSave={(values) => setDialog({ kind: 'open', group, values })}
          onSecret={(item) => setDialog({ kind: 'secret', item })}
          onClear={(item) => setDialog({ kind: 'clear', item })}
        />
      ))}
      {dialog?.kind === 'open' ? (
        <ActionDialog
          title={`${s.saveTitle}: ${s.group[dialog.group]}`}
          submitLabel={s.save}
          onSubmit={async (reason) => {
            await saveOpen(dialog.values, reason);
            done(s.saved);
          }}
          onClose={() => setDialog(null)}
        >
          <p>
            {Object.keys(dialog.values)
              .map((k) => s.label[k as SettingKey])
              .join(', ')}
          </p>
          {Object.keys(dialog.values).some((k) => MAIL_TARGET_KEYS.includes(k as SettingKey)) &&
          data.items.some((i) => i.key === 'mail.password' && i.set) ? (
            <p role="alert" className={styles.error}>
              {s.mailTargetWarning}
            </p>
          ) : null}
        </ActionDialog>
      ) : null}
      {dialog?.kind === 'secret' ? (
        <SecretDialog
          item={dialog.item}
          onDone={() => done(s.secret.saved)}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === 'clear' ? (
        <ActionDialog
          title={`${s.secret.clearTitle}: ${s.label[dialog.item.key as SettingKey]}`}
          submitLabel={s.secret.clear}
          danger
          onSubmit={async (reason) => {
            await clearSetting(dialog.item.key, reason);
            done(s.secret.cleared);
          }}
          onClose={() => setDialog(null)}
        >
          <p>{s.secret.clearText}</p>
        </ActionDialog>
      ) : null}
    </section>
  );
}

function GroupPanel({
  group,
  data,
  testing,
  onTest,
  onSave,
  onSecret,
  onClear,
}: {
  group: SettingGroup;
  data: SettingsData;
  testing: boolean;
  onTest: () => void;
  onSave: (values: Record<string, string | null>) => void;
  onSecret: (item: SettingItem) => void;
  onClear: (item: SettingItem) => void;
}) {
  const headingId = useId();
  const items = PLATFORM_SETTINGS.filter((d) => d.group === group).map((d) =>
    data.items.find((i) => i.key === d.key)!,
  );
  const open = items.filter((i) => !i.secret);
  const secrets = items.filter((i) => i.secret);
  // A remount after a save puts the saved values back as the starting point.
  const signature = open.map((i) => `${i.key}=${i.value ?? ''}`).join('|');
  return (
    <section className={styles.panel} aria-labelledby={headingId}>
      <h3 id={headingId}>{s.group[group]}</h3>
      <p className={styles.hint}>{s.groupHint[group]}</p>
      {group === 'mail' && data.mailStatus.state === 'failed' ? (
        <p role="alert" className={styles.error}>
          {s.mailFailed} {data.mailStatus.code ?? ''}
        </p>
      ) : null}
      {group === 'mail' && data.mailStatus.state === 'platform' ? (
        <p className={styles.hint}>{s.mailActive}</p>
      ) : null}
      {open.length > 0 ? (
        <OpenForm
          key={signature}
          items={open}
          canEdit={data.canEdit}
          onSave={onSave}
          extra={
            group === 'mail' && data.canEdit ? (
              <div className={styles.row}>
                <button
                  type="button"
                  className={styles.button}
                  aria-disabled={testing}
                  onClick={() => {
                    if (!testing) onTest();
                  }}
                >
                  {testing ? s.mail.pending : s.mail.test}
                </button>
                <span className={styles.hint}>{s.mail.testHint}</span>
              </div>
            ) : null
          }
        />
      ) : null}
      {secrets.length > 0 ? (
        <ul className={own.secrets}>
          {secrets.map((item) => (
            <SecretRow
              key={item.key}
              item={item}
              canEdit={data.canEdit}
              canSave={data.secretsAvailable}
              onChange={() => onSecret(item)}
              onClear={() => onClear(item)}
            />
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function OpenForm({
  items,
  canEdit,
  onSave,
  extra,
}: {
  items: SettingItem[];
  canEdit: boolean;
  onSave: (values: Record<string, string | null>) => void;
  extra: React.ReactNode;
}) {
  const form = useRef<HTMLFormElement>(null);
  const [draft, setDraft] = useState<Record<string, string>>(() =>
    Object.fromEntries(items.map((i) => [i.key, i.value ?? ''])),
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState('');

  function submit(e: FormEvent) {
    e.preventDefault();
    const next: Record<string, string> = {};
    const values: Record<string, string | null> = {};
    for (const item of items) {
      const text = (draft[item.key] ?? '').trim();
      const before = item.value ?? '';
      if (text === '') {
        if (before !== '') values[item.key] = null;
        continue;
      }
      const check = validateSettingValue(item.key, text);
      if (!check.ok) {
        next[item.key] = check.error;
      } else if (check.value !== before) {
        values[item.key] = check.value;
      }
    }
    setErrors(next);
    if (Object.keys(next).length > 0) {
      setMessage(s.fixErrors);
      return focusInvalid(form.current);
    }
    if (Object.keys(values).length === 0) {
      setMessage(s.noChanges);
      return;
    }
    setMessage('');
    onSave(values);
  }

  return (
    <form ref={form} onSubmit={submit} noValidate className={styles.form}>
      {items.map((item) => (
        <Field
          key={item.key}
          label={s.label[item.key as SettingKey]}
          error={errors[item.key]}
          {...(s.hint[item.key as SettingKey] ? { hint: s.hint[item.key as SettingKey]! } : {})}
        >
          {(attrs) => (
            <input
              {...attrs}
              type="text"
              autoComplete="off"
              spellCheck={false}
              maxLength={1024}
              readOnly={!canEdit}
              value={draft[item.key] ?? ''}
              onChange={(e) => setDraft((d) => ({ ...d, [item.key]: e.target.value }))}
            />
          )}
        </Field>
      ))}
      {message ? (
        <p role="alert" className={styles.error}>
          {message}
        </p>
      ) : null}
      {canEdit ? (
        <div className={styles.row}>
          <button type="submit" className={styles.primary}>
            {s.saveGroup}
          </button>
        </div>
      ) : null}
      {extra}
    </form>
  );
}

function SecretRow({
  item,
  canEdit,
  canSave,
  onChange,
  onClear,
}: {
  item: SettingItem;
  canEdit: boolean;
  canSave: boolean;
  onChange: () => void;
  onClear: () => void;
}) {
  const label = s.label[item.key as SettingKey];
  const statusId = useId();
  return (
    <li className={own.secret}>
      <div className={own.secretMain}>
        <strong id={statusId + '-name'}>{label}</strong>
        <span className={styles.badge} data-status={item.set ? 'active' : 'closed'}>
          {item.set ? (item.unreadable ? s.secret.unreadable : s.secret.set) : s.secret.unset}
        </span>
        {!item.set && item.envSet ? <span className={styles.hint}>{s.secret.fromEnv}</span> : null}
        {item.set && item.updatedAt ? (
          <span className={styles.hint}>
            {s.secret.updated} {formatInstant(item.updatedAt)}
            {item.updatedBy ? `, ${s.secret.by} ${item.updatedBy}` : ''}
          </span>
        ) : null}
      </div>
      {canEdit ? (
        <div className={styles.row}>
          <button
            type="button"
            className={styles.button}
            aria-label={`${s.secret.change}: ${label}`}
            disabled={!canSave}
            onClick={onChange}
          >
            {s.secret.change}
          </button>
          {item.set ? (
            <button
              type="button"
              className={styles.button}
              aria-label={`${s.secret.clear}: ${label}`}
              onClick={onClear}
            >
              {s.secret.clear}
            </button>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function SecretDialog({
  item,
  onDone,
  onClose,
}: {
  item: SettingItem;
  onDone: () => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const key = item.key as SettingKey;
  return (
    <ActionDialog
      title={`${s.secret.changeTitle}: ${s.label[key]}`}
      submitLabel={s.save}
      onSubmit={(reason) => {
        if (value === '') {
          setError(s.secret.empty);
          return false;
        }
        const check = validateSettingValue(key, value);
        if (!check.ok) {
          setError(check.error);
          return false;
        }
        setError('');
        return saveSecret(key, value, reason).then(onDone);
      }}
      onClose={onClose}
    >
      <Field label={s.secret.newValue} error={error || undefined} hint={s.secret.newHint}>
        {(attrs) => (
          <input
            {...attrs}
            type="password"
            autoComplete="new-password"
            spellCheck={false}
            maxLength={1024}
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
        )}
      </Field>
    </ActionDialog>
  );
}
