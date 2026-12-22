import {
  BG_DIM_DEFAULT,
  BG_DIM_MAX,
  BG_DIM_MIN,
  BOARD_BRAND_LIMITS,
  contrastRatio,
  HEX_COLOR_RE,
  hasForeignContact,
  LOGO_LIMITS,
  LOGO_MIME_TYPES,
  paletteOf,
  textOn,
  toThemeId,
  type BoardBrand,
} from '@medtablo/shared';
import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { getAppearance } from '../../api/appearance.js';
import {
  deleteBackground,
  getBoardBrand,
  saveBoardBrand,
  uploadBackground,
} from '../../api/boardBrand.js';
import { ApiError } from '../../api/errors.js';
import { useAnnouncer } from '../../app/hooks/useAnnouncer.js';
import { useAsync } from '../../app/hooks/useAsync.js';
import { useAccess } from '../access/AccessProvider.js';
import { t, tf } from '../../i18n/uk.js';
import { ConfirmDialog } from '../../ui/ConfirmDialog.js';
import schedule from '../schedule/Schedule.module.css';
import styles from './Appearance.module.css';
import { Preview } from './Preview.js';

type Mode = 'none' | 'color' | 'image';
interface Draft {
  mode: Mode;
  color: string;
  dim: number;
  footerUk: string;
  footerEn: string;
}
const draftOf = (b: BoardBrand): Draft => ({
  mode: b.image ? 'image' : b.bgColor ? 'color' : 'none',
  color: b.bgColor ?? '',
  dim: b.dim || BG_DIM_DEFAULT,
  footerUk: b.footerUk ?? '',
  footerEn: b.footerEn ?? '',
});
/** The same rules the server applies: plain text, no markup, no addresses, e-mails, domains or phones. */
const MARKUP_RE = /[<>]|:\/\/|\bwww\.|\b(?:mailto|javascript|data):/i;
const unsafeFooter = (v: string) => MARKUP_RE.test(v) || hasForeignContact(v);

const readAsDataUrl = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });

/**
 * Background (colour OR picture) and the footer of the board (P2.14, ADR 0045). The owner edits; the
 * server re-checks everything (the bytes of the picture, the length and the content of the texts).
 */
export function BoardBrandPanel({ canEdit }: { canEdit: boolean }) {
  const access = useAccess();
  const optionOff = access?.options ? !access.options.includes('branding') : false;
  const state = useAsync(
    (signal) => (optionOff ? Promise.resolve(null) : getBoardBrand(signal)),
    [optionOff],
  );
  const look = useAsync((signal) => getAppearance(signal), []);
  const { message, announce } = useAnnouncer();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [chosen, setChosen] = useState<{ file: File; preview: string } | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [colorError, setColorError] = useState(false);
  const [footerError, setFooterError] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const colorRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const footerRef = useRef<HTMLInputElement>(null);
  const id = useId();

  const panel = (children: ReactNode) => (
    <section className={`${schedule.panel} ${styles.org}`} aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`}>{t('boardBrand.title')}</h2>
      {children}
    </section>
  );

  if (optionOff) {
    return panel(
      <p className={schedule.muted} role="note">
        {t('boardBrand.optionOff')}
      </p>,
    );
  }
  if (state.error && !state.data) {
    return panel(
      <div role="alert" className={schedule.alert}>
        <p>
          {t('boardBrand.loadError')}: {state.error}
        </p>
        <button type="button" className={schedule.btn} onClick={() => void state.reload()}>
          {t('appearance.retry')}
        </button>
      </div>,
    );
  }
  const saved = state.data;
  if (!saved) {
    return panel(
      <p role="status" className={schedule.muted}>
        {t('boardBrand.loading')}
      </p>,
    );
  }
  const d = draft ?? draftOf(saved);
  const theme = toThemeId(look.data?.theme);

  if (!canEdit) {
    return panel(
      <>
        <p className={schedule.muted} role="note">
          {t('boardBrand.readOnly')}
        </p>
        <dl className={styles.current}>
          <dt>{t('boardBrand.background')}</dt>
          <dd>
            {saved.image ? t('boardBrand.modeImage') : (saved.bgColor ?? t('boardBrand.modeNone'))}
          </dd>
          <dt>{t('boardBrand.footerUk')}</dt>
          <dd>{saved.footerUk ?? t('common.dash')}</dd>
          <dt>{t('boardBrand.footerEn')}</dt>
          <dd>{saved.footerEn ?? t('common.dash')}</dd>
        </dl>
      </>,
    );
  }

  const set = (patch: Partial<Draft>) => setDraft({ ...d, ...patch });
  const color = d.color.trim().toLowerCase();
  const colorOk = HEX_COLOR_RE.test(color);
  const rowColor = paletteOf(theme).rowA;
  const blends = d.mode === 'color' && colorOk && contrastRatio(color, rowColor) < 1.15;
  const textColor = colorOk ? textOn(color) : null;
  const ratio = colorOk && textColor ? contrastRatio(color, textColor) : null;
  const footerBad = unsafeFooter(d.footerUk) || unsafeFooter(d.footerEn);

  async function onPick(file: File | undefined) {
    setFileError(null);
    setChosen(null);
    if (!file) return;
    if (file.type !== '' && !(LOGO_MIME_TYPES as readonly string[]).includes(file.type)) {
      setFileError(t('boardBrand.badType'));
      return;
    }
    if (file.size > LOGO_LIMITS.maxBytes) {
      setFileError(t('boardBrand.tooLarge'));
      return;
    }
    try {
      setChosen({ file, preview: await readAsDataUrl(file) });
      set({ mode: 'image' });
    } catch {
      setFileError(t('common.error'));
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(null);
    if (d.mode === 'color' && !colorOk) {
      setColorError(true);
      colorRef.current?.focus();
      return;
    }
    if (footerBad) {
      setFooterError(true);
      footerRef.current?.focus();
      return;
    }
    if (d.mode === 'image' && !chosen && !saved?.image) {
      setFileError(t('boardBrand.imageRequired'));
      fileRef.current?.focus();
      return;
    }
    setBusy(true);
    // The first request may succeed and the PUT fail: then the server state differs from the form.
    let firstDone = false;
    try {
      if (d.mode === 'image' && chosen) {
        await uploadBackground(chosen.file);
        firstDone = true;
      }
      if (d.mode === 'none' && saved?.image) {
        await deleteBackground();
        firstDone = true;
      }
      const next = await saveBoardBrand({
        bgColor: d.mode === 'color' ? color : null,
        dim: d.dim,
        footerUk: d.footerUk,
        footerEn: d.footerEn,
      });
      state.setData(next);
      setDraft(draftOf(next));
      setChosen(null);
      if (fileRef.current) fileRef.current.value = '';
      announce(t('boardBrand.saved'));
    } catch (err) {
      const reason = err instanceof ApiError ? err.message : t('common.error');
      setError(
        firstDone
          ? `${t('boardBrand.partialSaved')}: ${reason}`
          : `${t('boardBrand.saveError')}: ${reason}`,
      );
      if (firstDone) {
        setDraft(null);
        setChosen(null);
        if (fileRef.current) fileRef.current.value = '';
        void state.reload();
      }
    } finally {
      setBusy(false);
    }
  }

  async function removeImage() {
    setBusy(true);
    setError(null);
    try {
      const next = await deleteBackground();
      state.setData(next);
      setDraft(draftOf(next));
      setChosen(null);
      announce(t('boardBrand.removed'));
    } catch (err) {
      setError(
        `${t('boardBrand.saveError')}: ${err instanceof ApiError ? err.message : t('common.error')}`,
      );
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  }

  const imageUrl = d.mode === 'image' ? (chosen?.preview ?? saved.image?.url ?? null) : null;
  const MODES: [Mode, string][] = [
    ['none', t('boardBrand.modeNone')],
    ['color', t('boardBrand.modeColor')],
    ['image', t('boardBrand.modeImage')],
  ];

  return panel(
    <form className={styles.orgForm} onSubmit={(e) => void submit(e)} noValidate>
      <p className={schedule.muted}>{t('boardBrand.intro')}</p>
      <fieldset className={styles.brandModes}>
        <legend>{t('boardBrand.background')}</legend>
        {MODES.map(([value, label]) => (
          <label key={value} className={styles.brandMode}>
            <input
              type="radio"
              name={`${id}-mode`}
              checked={d.mode === value}
              onChange={() => set({ mode: value })}
            />
            {label}
          </label>
        ))}
      </fieldset>

      {d.mode === 'color' ? (
        <>
          <div className={schedule.field}>
            <label htmlFor={`${id}-color`}>{t('boardBrand.colorLabel')}</label>
            <input
              id={`${id}-color`}
              ref={colorRef}
              type="text"
              value={d.color}
              maxLength={7}
              spellCheck={false}
              aria-invalid={colorError ? 'true' : undefined}
              aria-describedby={`${id}-color-hint`}
              onChange={(e) => {
                setColorError(false);
                set({ color: e.target.value });
              }}
            />
            <span
              id={`${id}-color-hint`}
              className={colorError ? schedule.fieldError : schedule.muted}
            >
              {colorError
                ? t('boardBrand.colorInvalid')
                : ratio && textColor
                  ? tf('boardBrand.colorText', {
                      text:
                        textColor === '#000000'
                          ? t('boardBrand.textBlack')
                          : t('boardBrand.textWhite'),
                      ratio: ratio.toFixed(1),
                    })
                  : t('boardBrand.colorInvalid')}
            </span>
          </div>
          <label>
            {t('boardBrand.colorPicker')}{' '}
            <input
              type="color"
              value={colorOk ? color : '#dbe7f5'}
              onChange={(e) => {
                setColorError(false);
                set({ color: e.target.value });
              }}
            />
          </label>
          {blends ? (
            <p role="note" className={schedule.muted}>
              {t('boardBrand.colorBlends')}
            </p>
          ) : null}
        </>
      ) : null}

      {d.mode === 'image' ? (
        <>
          <p className={schedule.muted}>{t('boardBrand.imageIntro')}</p>
          <div className={schedule.field}>
            <label htmlFor={`${id}-file`}>{t('boardBrand.imageLabel')}</label>
            <input
              id={`${id}-file`}
              ref={fileRef}
              type="file"
              accept={LOGO_MIME_TYPES.join(',')}
              aria-invalid={fileError ? 'true' : undefined}
              aria-describedby={fileError ? `${id}-file-err` : undefined}
              onChange={(e) => void onPick(e.target.files?.[0])}
            />
          </div>
          <p className={schedule.muted}>
            {chosen
              ? t('boardBrand.imageChosen')
              : saved.image
                ? tf('boardBrand.imageCurrent', { w: saved.image.width, h: saved.image.height })
                : t('boardBrand.imageNone')}
          </p>
          {fileError ? (
            <p id={`${id}-file-err`} role="alert" className={schedule.error}>
              {fileError}
            </p>
          ) : null}
          <div className={schedule.field}>
            <label htmlFor={`${id}-dim`}>{tf('boardBrand.dimLabel', { value: d.dim })}</label>
            <input
              id={`${id}-dim`}
              className={styles.dimRange}
              type="range"
              min={BG_DIM_MIN}
              max={BG_DIM_MAX}
              step={1}
              value={d.dim}
              aria-describedby={`${id}-dim-hint`}
              onChange={(e) => set({ dim: Number(e.target.value) })}
            />
            <span id={`${id}-dim-hint`} className={schedule.muted}>
              {tf('boardBrand.dimHint', { min: BG_DIM_MIN })}
            </span>
          </div>
          {saved.image && !chosen ? (
            <div className={styles.actions}>
              <button
                type="button"
                className={`${schedule.btn} ${schedule.danger}`}
                onClick={() => setConfirming(true)}
              >
                {t('boardBrand.removeImage')}
              </button>
            </div>
          ) : null}
        </>
      ) : null}

      <h3>{t('boardBrand.footerTitle')}</h3>
      <p className={schedule.muted}>{t('boardBrand.footerIntro')}</p>
      {(
        [
          ['footerUk', t('boardBrand.footerUk'), footerRef],
          ['footerEn', t('boardBrand.footerEn'), undefined],
        ] as const
      ).map(([key, label, ref]) => (
        <div key={key} className={schedule.field}>
          <label htmlFor={`${id}-${key}`}>{label}</label>
          <input
            id={`${id}-${key}`}
            {...(ref ? { ref } : {})}
            type="text"
            value={d[key]}
            maxLength={BOARD_BRAND_LIMITS.footerMax}
            aria-invalid={footerError && unsafeFooter(d[key]) ? 'true' : undefined}
            aria-describedby={`${id}-${key}-hint`}
            onChange={(e) => {
              setFooterError(false);
              set({ [key]: e.target.value });
            }}
          />
          <span
            id={`${id}-${key}-hint`}
            className={footerError && unsafeFooter(d[key]) ? schedule.fieldError : styles.counter}
          >
            {footerError && unsafeFooter(d[key])
              ? t('boardBrand.footerInvalid')
              : tf('boardBrand.footerCount', { n: [...d[key]].length })}
          </span>
        </div>
      ))}

      <h3>{tf('boardBrand.previewTitle', { theme: paletteOf(theme).name })}</h3>
      <Preview
        theme={theme}
        largeText={false}
        brand={{
          bgColor: d.mode === 'color' && colorOk ? color : null,
          imageUrl,
          dim: d.dim,
          footer: d.footerUk || d.footerEn,
        }}
      />

      <div className={styles.actions}>
        <button type="submit" className={schedule.primary} aria-disabled={busy}>
          {busy ? t('boardBrand.saving') : t('boardBrand.save')}
        </button>
      </div>
      <p role="status" className={message ? schedule.status : 'sr-only'}>
        {message}
      </p>
      {error ? (
        <p role="alert" className={schedule.error}>
          {error}
        </p>
      ) : null}
      {confirming ? (
        <ConfirmDialog
          title={t('boardBrand.confirmTitle')}
          text={t('boardBrand.confirmText')}
          confirmLabel={t('boardBrand.confirmYes')}
          busy={busy}
          onConfirm={() => void removeImage()}
          onCancel={() => setConfirming(false)}
        />
      ) : null}
    </form>,
  );
}
