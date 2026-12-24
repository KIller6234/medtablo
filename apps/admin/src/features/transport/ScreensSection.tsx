import type { TransportStop } from '../../api/transport.js';
import { t, tf } from '../../i18n/uk.js';
import { ScreenBindingTable } from '../education/ScreenBindingTable.js';

export function ScreensSection({ stops, canEdit }: { stops: TransportStop[]; canEdit: boolean }) {
  return (
    <ScreenBindingTable
      product="transport"
      items={stops}
      canEdit={canEdit}
      texts={{
        title: t('transport.screens.title'),
        hint: t('transport.screens.hint'),
        loadFailed: t('transport.screens.loadFailed'),
        empty: t('transport.screens.empty'),
        screen: t('transport.screens.screen'),
        board: t('transport.screens.board'),
        target: t('transport.screens.stop'),
        all: t('transport.screens.all'),
        medical: t('transport.screens.medical'),
        own: t('transport.screens.transport'),
        other: t('transport.screens.otherBoard'),
        save: t('transport.screens.save'),
        saveFor: (name) => tf('transport.screens.saveFor', { name }),
        saved: (name) => tf('transport.screens.saved', { name }),
      }}
    />
  );
}
