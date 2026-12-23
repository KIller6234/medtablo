import type { EduGroup } from '../../api/education.js';
import { t, tf } from '../../i18n/uk.js';
import { ScreenBindingTable } from './ScreenBindingTable.js';

export function ScreensSection({ groups, canEdit }: { groups: EduGroup[]; canEdit: boolean }) {
  return (
    <ScreenBindingTable
      product="education"
      items={groups}
      canEdit={canEdit}
      texts={{
        title: t('education.screens.title'),
        hint: t('education.screens.hint'),
        loadFailed: t('education.screens.loadFailed'),
        empty: t('education.screens.empty'),
        screen: t('education.screens.screen'),
        board: t('education.screens.board'),
        target: t('education.screens.group'),
        all: t('education.screens.all'),
        medical: t('education.screens.medical'),
        own: t('education.screens.education'),
        other: t('sport.screens.sport'),
        save: t('education.screens.save'),
        saveFor: (name) => tf('education.screens.saveFor', { name }),
        saved: (name) => tf('education.screens.saved', { name }),
      }}
    />
  );
}
