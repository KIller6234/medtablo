import { useI18n } from '../i18n.js';

/**
 * «Натисніть будь-де, щоб увімкнути звук»: shown while the browser blocks sound (task 8.2). The
 * speaker-off icon is an inline SVG (an emoji can render as a missing glyph on a TV browser); the
 * text carries the meaning, the icon is decoration.
 */
export function SoundMark() {
  const { t } = useI18n();
  return (
    <div className="sound-mark" role="status" aria-live="polite">
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d="M3 9v6h4l5 4V5L7 9H3z" fill="currentColor" />
        <path d="M16 9l5 6M21 9l-5 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      </svg>
      <span>{t('soundLocked')}</span>
    </div>
  );
}
