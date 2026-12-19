import {
  embedUpdateSchema,
  clampEmbedSize,
  EMBED_LIMITS,
  EMBED_SIZE,
  EMBED_PLACEMENTS,
  normalizeAllowEntry,
  PSL_RULES,
  validateEmbed,
  type EmbedErrorCode,
  type EmbedPlacement,
  type EmbedSettings as Embed,
} from '@medtablo/shared';
import { useEffect, useId, useState, type FormEvent } from 'react';
import { ApiError } from '../../api/errors.js';
import { getEmbed, probeEmbed, saveEmbed } from '../../api/embed.js';
import { useAnnouncer } from '../../app/hooks/useAnnouncer.js';
import { useAsync } from '../../app/hooks/useAsync.js';
import { t, type MessageKey } from '../../i18n/uk.js';
import schedule from '../schedule/Schedule.module.css';
import styles from './Embed.module.css';

const PLACEMENT_LABEL: Record<EmbedPlacement, MessageKey> = {
  right: 'embed.placementRight',
  bottom: 'embed.placementBottom',
};
const STATE_LABEL = {
  ok: 'embed.stateOk',
  blocked: 'embed.stateBlocked',
  unreachable: 'embed.stateUnreachable',
  redirect_off_list: 'embed.stateRedirectOffList',
  inconclusive: 'embed.stateInconclusive',
} as const satisfies Record<NonNullable<Embed['probe']>['state'], MessageKey>;

/** The technical reason of the probe in words (the board never shows it). */
function reasonText(reason: string): string {
  const http = /^http_(\d{3})$/.exec(reason);
  if (http) return `${t('embed.reasonHttp')} ${http[1]}`;
  switch (reason) {
    case 'x-frame-options':
      return t('embed.reasonXFrame');
    case 'frame-ancestors':
      return t('embed.reasonAncestors');
    case 'timeout':
      return t('embed.reasonTimeout');
    case 'network':
      return t('embed.reasonNetwork');
    case 'blocked_address':
      return t('embed.reasonBlockedAddress');
    case 'too_many_redirects':
      return t('embed.reasonRedirects');
    default:
      return t('embed.reasonOther');
  }
}

const errText = (code: EmbedErrorCode): string => t(`embed.err.${code}`);
const linesOf = (text: string): string[] =>
  text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '');

interface Draft {
  enabled: boolean;
  url: string;
  placement: EmbedPlacement;
  sizePct: string;
  allowText: string;
}
const draftOf = (e: Embed): Draft => ({
  enabled: e.enabled,
  url: e.url,
  placement: e.placement,
  sizePct: String(e.sizePct),
  allowText: e.allow.join('\n'),
});

/** Typing pause after which the errors of the list are read out (not on every key). */
const ANNOUNCE_AFTER_MS = 800;

/** Screen reader only: the visible list changes on every key, so it is not a live region itself. */
function AllowErrors({ lines }: { lines: string[] }) {
  const text = lines.join('. ');
  const [said, setSaid] = useState('');
  useEffect(() => {
    const id = setTimeout(() => setSaid(text), ANNOUNCE_AFTER_MS);
    return () => clearTimeout(id);
  }, [text]);
  return (
    <p className="sr-only" aria-live="polite" data-allow-errors>
      {said}
    </p>
  );
}

/**
 * "Сторінка сайту на табло" (ADR 0029): one https page of the clinic's own site next to the schedule.
 * Only an admin edits (the server refuses everyone else); the same shared rules run here as on the server
 * and on the board, so a refusal is explained before anything is sent.
 */
export function EmbedSettings({
  canEdit,
  own = [window.location.hostname],
}: {
  canEdit: boolean;
  /** Test seam: hostnames the server will refuse as our own (default: the host of this cabinet). */
  own?: readonly string[];
}) {
  const state = useAsync((signal) => getEmbed(signal), []);
  const { message, announce } = useAnnouncer();
  const [saved, setSaved] = useState<Embed | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Which field the last refusal belongs to (its text is tied to the field, not only to the bottom alert). */
  const [fieldError, setFieldError] = useState<{
    field: 'url' | 'size' | 'allow';
    text: string;
  } | null>(null);
  const headingId = useId();
  const unchangedId = useId();

  useEffect(() => {
    if (state.data) {
      setSaved(state.data);
      setDraft((d) => d ?? draftOf(state.data!));
    }
  }, [state.data]);

  const panel = (children: React.ReactNode) => (
    <section className={schedule.panel} aria-labelledby={headingId}>
      <h2 id={headingId}>{t('embed.title')}</h2>
      {children}
    </section>
  );
  if (state.error && !state.data) {
    return panel(
      <div role="alert" className={schedule.alert}>
        <p>
          {t('embed.loadError')}: {state.error}
        </p>
        <button type="button" className={schedule.btn} onClick={() => void state.reload()}>
          {t('appearance.retry')}
        </button>
      </div>,
    );
  }
  if (!draft || !saved) {
    return panel(
      <p role="status" className={schedule.muted}>
        {t('embed.loading')}
      </p>,
    );
  }

  const lines = linesOf(draft.allowText);
  const parsed = lines.map((raw) => ({ raw, r: normalizeAllowEntry(raw, own, PSL_RULES) }));
  const entries = parsed.flatMap((p) => (p.r.ok ? [p.r.entry] : []));
  const savedKey = JSON.stringify([
    saved.enabled,
    saved.url,
    saved.placement,
    saved.sizePct,
    saved.allow,
  ]);
  const draftKey = JSON.stringify([
    draft.enabled,
    draft.url.trim(),
    draft.placement,
    Number(draft.sizePct),
    lines.length === parsed.length && parsed.every((p) => p.r.ok) ? entries : lines,
  ]);
  const dirty = savedKey !== draftKey;

  // The host of the typed address, to offer it for the list.
  let typedHost: string | null = null;
  try {
    const u = new URL(draft.url.trim());
    if (u.protocol === 'https:') typedHost = u.hostname.replace(/\.$/, '');
  } catch {
    typedHost = null;
  }
  const hostListed = typedHost !== null && entries.includes(typedHost);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!canEdit || busy || !dirty || !draft) return;
    const body = embedUpdateSchema.safeParse({
      enabled: draft.enabled,
      url: draft.url,
      placement: draft.placement,
      sizePct: Number(draft.sizePct),
      allow: lines,
    });
    const range = EMBED_SIZE[draft.placement];
    const sizeText = t(draft.placement === 'right' ? 'embed.sizeErrRight' : 'embed.sizeErrBottom');
    const sizeNum = Number(draft.sizePct);
    if (
      draft.sizePct.trim() === '' ||
      !Number.isInteger(sizeNum) ||
      sizeNum < range.min ||
      sizeNum > range.max
    ) {
      setFieldError({ field: 'size', text: sizeText });
      setError(`${t('embed.saveError')}: ${sizeText}`);
      return;
    }
    if (!body.success) {
      setFieldError(null);
      setError(`${t('embed.saveError')}: ${t('embed.err.bad_block')}`);
      return;
    }
    const checked = validateEmbed(body.data, own, PSL_RULES);
    if (!checked.ok) {
      const first = checked.issues[0]!;
      const where = first.path.startsWith('allow.')
        ? `${t('embed.allowLine')} ${Number(first.path.slice(6)) + 1}: `
        : '';
      const field = first.path.startsWith('allow')
        ? 'allow'
        : first.path === 'sizePct'
          ? 'size'
          : 'url';
      setFieldError({ field, text: `${where}${errText(first.code)}` });
      setError(`${t('embed.saveError')}: ${where}${errText(first.code)}`);
      return;
    }
    setBusy(true);
    setError(null);
    setFieldError(null);
    try {
      const next = await saveEmbed(checked.value);
      setSaved(next);
      setDraft(draftOf(next));
      announce(t('embed.saved'));
    } catch (err) {
      setError(
        `${t('embed.saveError')}: ${err instanceof ApiError ? err.message : t('common.error')}`,
      );
    } finally {
      setBusy(false);
    }
  }

  async function check() {
    if (!canEdit || checking || dirty || saved?.url === '') return;
    setChecking(true);
    setError(null);
    try {
      const next = await probeEmbed();
      setSaved(next);
      announce(t('embed.probeDone'));
    } catch (err) {
      setError(
        `${t('embed.probeError')}: ${err instanceof ApiError ? err.message : t('common.error')}`,
      );
    } finally {
      setChecking(false);
    }
  }

  const probe = saved.probe;
  const set = (patch: Partial<Draft>) => {
    setDraft({ ...draft, ...patch });
    setFieldError(null);
  };
  const sizeHintKey = draft.placement === 'right' ? 'embed.sizeHintRight' : 'embed.sizeHintBottom';
  const fieldErr = (f: 'url' | 'size' | 'allow') =>
    fieldError?.field === f ? fieldError.text : null;
  return (
    <section className={`${schedule.panel} ${styles.form}`} aria-labelledby={headingId}>
      <h2 id={headingId}>{t('embed.title')}</h2>
      <p className={schedule.muted}>{t('embed.intro')}</p>
      <p className={styles.warn}>{t('embed.publicWarning')}</p>
      {!canEdit ? (
        <p className={schedule.muted} role="note">
          {t('embed.readOnly')}
        </p>
      ) : null}
      <form onSubmit={(e) => void submit(e)} noValidate>
        <fieldset disabled={!canEdit} className={styles.fields} aria-labelledby={headingId}>
          <label className={styles.check}>
            <input
              type="checkbox"
              checked={draft.enabled}
              onChange={(e) => set({ enabled: e.target.checked })}
            />
            <span>{t('embed.enabled')}</span>
          </label>
          <div className={styles.field}>
            <label htmlFor={`${headingId}-url`}>{t('embed.urlLabel')}</label>
            <input
              id={`${headingId}-url`}
              type="text"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              maxLength={EMBED_LIMITS.url}
              value={draft.url}
              aria-describedby={`${headingId}-urlhint${fieldErr('url') ? ` ${headingId}-urlerr` : ''}`}
              aria-invalid={fieldErr('url') ? true : undefined}
              onChange={(e) => set({ url: e.target.value })}
            />
            <p id={`${headingId}-urlhint`} className={styles.hint}>
              {t('embed.urlHint')}
            </p>
            {fieldErr('url') ? (
              <p id={`${headingId}-urlerr`} className={styles.bad}>
                {fieldErr('url')}
              </p>
            ) : null}
          </div>
          <div className={styles.row}>
            <div className={styles.field}>
              <label htmlFor={`${headingId}-place`}>{t('embed.placementLabel')}</label>
              <select
                id={`${headingId}-place`}
                value={draft.placement}
                onChange={(e) => {
                  const placement = e.target.value as EmbedPlacement;
                  const n = Number(draft.sizePct);
                  set({
                    placement,
                    sizePct: Number.isFinite(n)
                      ? String(clampEmbedSize(placement, n))
                      : draft.sizePct,
                  });
                }}
              >
                {EMBED_PLACEMENTS.map((p) => (
                  <option key={p} value={p}>
                    {t(PLACEMENT_LABEL[p])}
                  </option>
                ))}
              </select>
            </div>
            <div className={`${styles.field} ${styles.size}`}>
              <label htmlFor={`${headingId}-size`}>{t('embed.sizeLabel')}</label>
              <input
                id={`${headingId}-size`}
                type="number"
                min={EMBED_SIZE[draft.placement].min}
                max={EMBED_SIZE[draft.placement].max}
                step={1}
                value={draft.sizePct}
                aria-describedby={`${headingId}-sizehint${fieldErr('size') ? ` ${headingId}-sizeerr` : ''}`}
                aria-invalid={fieldErr('size') ? true : undefined}
                onChange={(e) => set({ sizePct: e.target.value })}
              />
            </div>
          </div>
          <p id={`${headingId}-sizehint`} className={styles.hint}>
            {t(sizeHintKey)}
          </p>
          {fieldErr('size') ? (
            <p id={`${headingId}-sizeerr`} className={styles.bad}>
              {fieldErr('size')}
            </p>
          ) : null}
          <div className={styles.field}>
            <label htmlFor={`${headingId}-allow`}>{t('embed.allowLabel')}</label>
            <textarea
              id={`${headingId}-allow`}
              rows={4}
              autoComplete="off"
              spellCheck={false}
              value={draft.allowText}
              aria-describedby={`${headingId}-allowhint${fieldErr('allow') ? ` ${headingId}-allowerr` : ''}`}
              aria-invalid={fieldErr('allow') ? true : undefined}
              onChange={(e) => set({ allowText: e.target.value })}
            />
            <p id={`${headingId}-allowhint`} className={styles.hint}>
              {t('embed.allowHint')}
            </p>
            {fieldErr('allow') ? (
              <p id={`${headingId}-allowerr`} className={styles.bad}>
                {fieldErr('allow')}
              </p>
            ) : null}
          </div>
          {typedHost && !hostListed && canEdit ? (
            <div>
              <button
                type="button"
                className={schedule.btn}
                onClick={() => set({ allowText: [...lines, typedHost].join('\n') })}
              >
                {t('embed.addHost')}
              </button>
            </div>
          ) : null}
          {parsed.length > 0 ? (
            <ul className={styles.parsed} aria-label={t('embed.allowParsed')}>
              {parsed.map((p, i) => (
                <li key={`${i}-${p.raw}`} className={p.r.ok ? undefined : styles.bad}>
                  {p.r.ok ? (
                    p.r.unicode === p.r.entry ? (
                      <span className={styles.code}>{p.r.entry}</span>
                    ) : (
                      <>
                        <span lang="und">{p.r.unicode}</span>{' '}
                        <span className={styles.code}>({p.r.entry})</span>
                      </>
                    )
                  ) : (
                    `${t('embed.allowLine')} ${i + 1}: ${errText(p.r.code)}`
                  )}
                </li>
              ))}
            </ul>
          ) : null}
        </fieldset>
        {canEdit ? (
          <div className={schedule.editFooter}>
            <button
              type="submit"
              className={schedule.primary}
              aria-disabled={!dirty || busy}
              aria-describedby={!dirty && !busy ? unchangedId : undefined}
              data-save-embed
            >
              {busy ? t('embed.saving') : t('embed.save')}
            </button>
            {!dirty && !busy ? (
              <span id={unchangedId} className={schedule.muted}>
                {t('embed.unchanged')}
              </span>
            ) : null}
          </div>
        ) : null}
      </form>
      <div className={styles.group} role="group" aria-labelledby={`${headingId}-probe`}>
        <h3 id={`${headingId}-probe`} className={styles.groupTitle}>
          {t('embed.probeTitle')}
        </h3>
        <p className={styles.hint}>{t('embed.probeHint')}</p>
        <p className={styles.hint}>{t('embed.probeAfterChange')}</p>
        {probe ? (
          <>
            <p
              className={`${styles.state} ${probe.state === 'ok' ? styles.stateOk : styles.stateBad}`}
            >
              {t(STATE_LABEL[probe.state])}
            </p>
            <p className={styles.hint}>
              {t('embed.probeAt')}: {new Date(probe.at).toLocaleString('uk-UA')}
              {probe.reason ? ` · ${t('embed.reason')}: ${reasonText(probe.reason)}` : ''}
            </p>
          </>
        ) : (
          <p className={styles.hint}>{t('embed.probeNever')}</p>
        )}
        {canEdit ? (
          <div>
            <button
              type="button"
              className={schedule.btn}
              disabled={checking || dirty || saved.url === ''}
              onClick={() => void check()}
            >
              {checking ? t('embed.probing') : t('embed.probeButton')}
            </button>
            {saved.url === '' ? (
              <p className={styles.hint}>{t('embed.probeNeedUrl')}</p>
            ) : dirty ? (
              <p className={styles.hint}>{t('embed.probeSaveFirst')}</p>
            ) : null}
          </div>
        ) : null}
      </div>
      <AllowErrors
        lines={parsed.flatMap((p, i) =>
          p.r.ok ? [] : [`${t('embed.allowLine')} ${i + 1}: ${errText(p.r.code)}`],
        )}
      />
      <p role="status" className={message ? schedule.status : 'sr-only'}>
        {message}
      </p>
      {error ? (
        <p role="alert" className={schedule.error}>
          {error}
        </p>
      ) : null}
    </section>
  );
}
