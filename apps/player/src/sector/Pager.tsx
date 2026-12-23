import { createPortal } from 'react-dom';
import { useI18n } from '../i18n.js';

/** "Page 2 of 5" in the pager slot of the shell; nothing when everything fits on one page. */
export function SectorPager({
  page,
  pages,
  slot,
}: {
  page: number;
  pages: number;
  slot: HTMLElement | null | undefined;
}) {
  const { t } = useI18n();
  if (pages <= 1) return null;
  const pager = <footer className="pager">{t('page', { p: (page % pages) + 1, n: pages })}</footer>;
  return slot ? createPortal(pager, slot) : pager;
}
