import type { CultureVenue } from '../../api/culture.js';
import { t, tf } from '../../i18n/uk.js';
import { ScreenBindingTable } from '../education/ScreenBindingTable.js';

export function ScreensSection({ venues, canEdit }: { venues: CultureVenue[]; canEdit: boolean }) {
  return (
    <ScreenBindingTable
      product="culture"
      items={venues}
      canEdit={canEdit}
      texts={{
        title: t('culture.screens.title'),
        hint: t('culture.screens.hint'),
        loadFailed: t('culture.screens.loadFailed'),
        empty: t('culture.screens.empty'),
        screen: t('culture.screens.screen'),
        board: t('culture.screens.board'),
        target: t('culture.screens.venue'),
        all: t('culture.screens.all'),
        medical: t('culture.screens.medical'),
        own: t('culture.screens.culture'),
        other: t('culture.screens.otherBoard'),
        save: t('culture.screens.save'),
        saveFor: (name) => tf('culture.screens.saveFor', { name }),
        saved: (name) => tf('culture.screens.saved', { name }),
      }}
    />
  );
}
