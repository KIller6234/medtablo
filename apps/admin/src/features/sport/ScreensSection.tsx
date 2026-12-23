import type { SportVenue } from '../../api/sport.js';
import { t, tf } from '../../i18n/uk.js';
import { ScreenBindingTable } from '../education/ScreenBindingTable.js';

export function ScreensSection({ venues, canEdit }: { venues: SportVenue[]; canEdit: boolean }) {
  return (
    <ScreenBindingTable
      product="sport"
      items={venues}
      canEdit={canEdit}
      texts={{
        title: t('sport.screens.title'),
        hint: t('sport.screens.hint'),
        loadFailed: t('sport.screens.loadFailed'),
        empty: t('sport.screens.empty'),
        screen: t('sport.screens.screen'),
        board: t('sport.screens.board'),
        target: t('sport.screens.venue'),
        all: t('sport.screens.all'),
        medical: t('sport.screens.medical'),
        own: t('sport.screens.sport'),
        other: t('sport.screens.otherBoard'),
        save: t('sport.screens.save'),
        saveFor: (name) => tf('sport.screens.saveFor', { name }),
        saved: (name) => tf('sport.screens.saved', { name }),
      }}
    />
  );
}
