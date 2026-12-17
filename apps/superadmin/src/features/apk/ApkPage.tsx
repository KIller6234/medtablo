// СА-6: Android OTA releases. Both roles read; only the owner publishes, changes and revokes (the
// server decides, `canEdit` only hides the controls).
import { useRef, useState, type FormEvent } from 'react';
import {
  changeRelease,
  listReleases,
  revokeRelease,
  uploadRelease,
  type Release,
} from '../../api/apk.js';
import { apk } from '../../i18n/apk.js';
import styles from '../clients/clients.module.css';
import { formatInstant } from '../clients/format.js';
import { errorText, useLoad } from '../clients/hooks.js';
import { ActionDialog, Field, focusInvalid, LoadState, TableBox } from '../clients/parts.js';

const megabytes = new Intl.NumberFormat('uk-UA', {
  maximumFractionDigits: 1,
  minimumFractionDigits: 1,
});
const sizeText = (bytes: number) => `${megabytes.format(bytes / 1_048_576)} ${apk.mb}`;

type Action = { kind: 'revoke' | 'change'; release: Release };

export function ApkPage() {
  const data = useLoad('releases', listReleases);
  const [action, setAction] = useState<Action | null>(null);

  if (!data.data) return <LoadState error={data.error} retry={data.reload} />;
  const { canEdit, enabled, items } = data.data;

  return (
    <section className={styles.stack}>
      <h2>{apk.title}</h2>
      {!enabled ? <p className={styles.notice}>{apk.storageOff}</p> : null}
      {canEdit && enabled ? (
        <PublishForm
          latest={Math.max(0, ...items.map((r) => r.versionCode))}
          empty={items.length === 0}
          onDone={data.reload}
        />
      ) : null}
      {items.length === 0 ? (
        <p className={styles.empty}>{apk.empty}</p>
      ) : (
        <TableBox label={apk.title}>
          <thead>
            <tr>
              {(Object.keys(apk.column) as (keyof typeof apk.column)[])
                .filter((k) => canEdit || k !== 'actions')
                .map((k) => (
                  <th key={k} scope="col">
                    {apk.column[k]}
                  </th>
                ))}
            </tr>
          </thead>
          <tbody>
            {items.map((r) => (
              <tr key={r.id}>
                <th scope="row">{r.versionName}</th>
                <td>{r.versionCode}</td>
                <td className={styles.nowrap}>{sizeText(r.sizeBytes)}</td>
                <td>
                  <code className={styles.code} title={r.sha256}>
                    {r.sha256.slice(0, 12)}…
                  </code>
                </td>
                <td>{r.rolloutPercent}%</td>
                <td>{r.mandatory ? apk.yes : apk.no}</td>
                <td className={styles.nowrap}>{formatInstant(r.publishedAt)}</td>
                <td>
                  <span className={styles.badge} data-status={r.revokedAt ? 'suspended' : 'active'}>
                    {r.revokedAt ? apk.status.revoked : apk.status.active}
                  </span>
                </td>
                {canEdit ? (
                  <td className={styles.nowrap}>
                    {r.revokedAt ? null : (
                      <div className={styles.row}>
                        <button
                          type="button"
                          className={styles.button}
                          aria-label={`${apk.change.button} ${r.versionName}`}
                          onClick={() => setAction({ kind: 'change', release: r })}
                        >
                          {apk.change.button}
                        </button>
                        <button
                          type="button"
                          className={styles.button}
                          aria-label={`${apk.revoke.button} ${r.versionName}`}
                          onClick={() => setAction({ kind: 'revoke', release: r })}
                        >
                          {apk.revoke.button}
                        </button>
                      </div>
                    )}
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </TableBox>
      )}
      {action?.kind === 'revoke' ? (
        <ActionDialog
          title={`${apk.revoke.title} ${action.release.versionName}`}
          submitLabel={apk.revoke.button}
          onSubmit={async (reason) => {
            await revokeRelease(action.release.id, reason);
            data.reload();
          }}
          onClose={() => setAction(null)}
        >
          <p>{apk.revoke.text}</p>
        </ActionDialog>
      ) : null}
      {action?.kind === 'change' ? (
        <ChangeDialog
          release={action.release}
          onDone={data.reload}
          onClose={() => setAction(null)}
        />
      ) : null}
    </section>
  );
}

function ChangeDialog({
  release,
  onDone,
  onClose,
}: {
  release: Release;
  onDone: () => void;
  onClose: () => void;
}) {
  const [rollout, setRollout] = useState(String(release.rolloutPercent));
  const [mandatory, setMandatory] = useState(release.mandatory);
  const [bad, setBad] = useState(false);
  return (
    <ActionDialog
      title={`${apk.change.title} ${release.versionName}`}
      onSubmit={(reason) => {
        const n = Number(rollout);
        const valid = rollout.trim() !== '' && Number.isInteger(n) && n >= 0 && n <= 100;
        setBad(!valid);
        if (!valid) return false;
        return changeRelease(release.id, { mandatory, rolloutPercent: n, reason }).then(onDone);
      }}
      onClose={onClose}
    >
      <Field label={apk.change.rollout} error={bad ? apk.change.badRollout : undefined}>
        {(attrs) => (
          <input
            {...attrs}
            inputMode="numeric"
            value={rollout}
            onChange={(e) => setRollout(e.target.value)}
          />
        )}
      </Field>
      <label className={styles.check}>
        <input
          type="checkbox"
          checked={mandatory}
          onChange={(e) => setMandatory(e.target.checked)}
        />
        {apk.change.mandatory}
      </label>
    </ActionDialog>
  );
}

/** A code this far above the last one is almost surely a typo, and it can never be undone. */
const JUMP_LIMIT = 1_000_000;
/** The build uses yyMMddHH, so the first release is below this. */
const FIRST_LIMIT = 99_999_999;

function PublishForm({
  latest,
  empty,
  onDone,
}: {
  latest: number;
  empty: boolean;
  onDone: () => void;
}) {
  const form = useRef<HTMLFormElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [versionName, setVersionName] = useState('');
  const [versionCode, setVersionCode] = useState('');
  const [rollout, setRollout] = useState('100');
  const [mandatory, setMandatory] = useState(false);
  const [notes, setNotes] = useState('');
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<
    Partial<Record<'file' | 'fields' | 'code' | 'reason', string>>
  >({});
  const [failure, setFailure] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [pending, setPending] = useState(false);
  const [bigConfirmed, setBigConfirmed] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    setFailure(null);
    setDone(false);
    const code = Number(versionCode);
    const percent = Number(rollout);
    const next: typeof errors = {};
    if (!file) next.file = apk.publish.noFile;
    if (
      !/^[0-9A-Za-z][0-9A-Za-z._+-]{0,31}$/.test(versionName.trim()) ||
      !Number.isInteger(code) ||
      code < 1 ||
      !Number.isInteger(percent) ||
      percent < 0 ||
      percent > 100
    ) {
      next.fields = apk.publish.badFields;
    }
    const jump = Number.isInteger(code) && code > (empty ? FIRST_LIMIT : latest + JUMP_LIMIT);
    if (jump && !bigConfirmed) next.code = apk.publish.bigJump;
    if (!reason.trim()) next.reason = apk.publish.noReason;
    setErrors(next);
    if (Object.keys(next).length > 0 || !file) return focusInvalid(form.current);
    setPending(true);
    try {
      await uploadRelease(file, {
        versionName: versionName.trim(),
        versionCode: code,
        mandatory,
        rolloutPercent: percent,
        notes: notes.trim(),
        reason: reason.trim(),
      });
      form.current?.reset();
      setFile(null);
      setVersionName('');
      setVersionCode('');
      setRollout('100');
      setMandatory(false);
      setNotes('');
      setReason('');
      setBigConfirmed(false);
      setDone(true);
      onDone();
    } catch (err) {
      setFailure(errorText(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      ref={form}
      aria-label={apk.publish.title}
      className={styles.panel}
      noValidate
      onSubmit={(e) => void submit(e)}
    >
      <h3>{apk.publish.title}</h3>
      <Field label={apk.publish.file} hint={apk.publish.fileHint} error={errors.file}>
        {(attrs) => (
          <div className={styles.fileRow}>
            {/* The native control stays for the keyboard and screen readers; the label is its button. */}
            <input
              {...attrs}
              type="file"
              className={styles.fileInput}
              accept=".apk,application/vnd.android.package-archive"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
            <label htmlFor={attrs.id} className={`${styles.button} ${styles.fileButton}`}>
              {apk.publish.choose}
            </label>
            <span role="status" className={file ? styles.fileName : styles.muted}>
              {file ? `${file.name} (${sizeText(file.size)})` : apk.publish.noneChosen}
            </span>
          </div>
        )}
      </Field>
      <div className={styles.columns}>
        <Field label={apk.publish.versionName} error={errors.fields}>
          {(attrs) => (
            <input
              {...attrs}
              maxLength={32}
              value={versionName}
              onChange={(e) => setVersionName(e.target.value)}
            />
          )}
        </Field>
        <Field
          label={apk.publish.versionCode}
          error={errors.code}
          hint={empty ? undefined : `${apk.publish.lastCode} ${latest}`}
        >
          {(attrs) => (
            <input
              {...attrs}
              inputMode="numeric"
              value={versionCode}
              onChange={(e) => setVersionCode(e.target.value)}
            />
          )}
        </Field>
        <Field label={apk.publish.rollout}>
          {(attrs) => (
            <input
              {...attrs}
              inputMode="numeric"
              value={rollout}
              onChange={(e) => setRollout(e.target.value)}
            />
          )}
        </Field>
      </div>
      {errors.code ? (
        <label className={styles.check}>
          <input
            type="checkbox"
            checked={bigConfirmed}
            onChange={(e) => setBigConfirmed(e.target.checked)}
          />
          {apk.publish.bigConfirm}
        </label>
      ) : null}
      <label className={styles.check}>
        <input
          type="checkbox"
          checked={mandatory}
          onChange={(e) => setMandatory(e.target.checked)}
        />
        {apk.publish.mandatory}
      </label>
      <Field label={apk.publish.notes}>
        {(attrs) => (
          <textarea
            {...attrs}
            rows={2}
            maxLength={500}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
        )}
      </Field>
      <Field label={apk.publish.reason} error={errors.reason}>
        {(attrs) => (
          <textarea
            {...attrs}
            rows={2}
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        )}
      </Field>
      {failure ? (
        <p role="alert" className={styles.error}>
          {failure}
        </p>
      ) : null}
      {/* Always in the page, so that the first publication is announced too. */}
      <p role="status" className={done ? styles.notice : styles.visuallyHidden}>
        {done ? apk.publish.done : ''}
      </p>
      <div className={styles.row}>
        <button type="submit" className={styles.primary} aria-disabled={pending}>
          {pending ? apk.publish.pending : apk.publish.submit}
        </button>
      </div>
    </form>
  );
}
