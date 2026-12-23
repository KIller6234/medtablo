// Which dialog of the partner card is open, and what it does on success.
import { useId } from 'react';
import {
  deletePartner,
  resetPartnerUser,
  restorePartner,
  setPartnerUserEnabled,
  settleAccrual,
  suspendPartner,
  type IssuedLink,
  type Partner,
  type PartnerCard,
  type PartnerUser,
} from '../../api/partners.js';
import { t } from '../../i18n/uk.js';
import { ActionDialog } from '../clients/parts.js';
import { AccrualDialog, AssignDialog, PartnerFormDialog, UserDialog } from './dialogs.js';

export type Acting =
  | { kind: 'edit' }
  | { kind: 'suspend' }
  | { kind: 'restore' }
  | { kind: 'delete' }
  | { kind: 'assign' }
  | { kind: 'addUser' }
  | { kind: 'user'; action: 'disable' | 'enable' | 'reset'; user: PartnerUser }
  | { kind: 'accrue' }
  | { kind: 'settle'; to: 'paid' | 'cancel'; id: string };

type Panel = 'clients' | 'users' | 'accruals';

export function CardDialogs({
  acting,
  partner,
  clients,
  onClose,
  onIssued,
  finish,
}: {
  acting: Acting;
  partner: Partner;
  clients: PartnerCard['clients'];
  onClose: () => void;
  onIssued: (link: IssuedLink) => void;
  finish: (message: string, panel: Panel) => () => void;
}) {
  const hint = useId();
  const simple = (
    title: string,
    submit: string,
    text: string,
    send: (reason: string) => Promise<unknown>,
    message: string,
    panel: Panel,
    danger = false,
  ) => (
    <ActionDialog
      title={title}
      submitLabel={submit}
      describedBy={hint}
      danger={danger}
      onClose={onClose}
      onSubmit={(reason) =>
        send(reason).then(() => {
          if (acting.kind === 'delete') {
            window.location.hash = '#/partners';
            return;
          }
          finish(message, panel)();
        })
      }
    >
      <p id={hint}>{text}</p>
    </ActionDialog>
  );
  const name = partner.name;
  switch (acting.kind) {
    case 'edit':
      return (
        <PartnerFormDialog
          partner={partner}
          onClose={onClose}
          onDone={finish(t('partners.done.saved'), 'clients')}
        />
      );
    case 'assign':
      return (
        <AssignDialog
          partner={partner}
          onClose={onClose}
          onDone={finish(t('partners.done.assigned'), 'clients')}
        />
      );
    case 'addUser':
      return (
        <UserDialog
          partner={partner}
          onClose={onClose}
          onIssued={(link) => {
            onIssued(link);
            finish(t('partners.done.invited'), 'users')();
          }}
        />
      );
    case 'accrue':
      return (
        <AccrualDialog
          partner={partner}
          clients={clients}
          onClose={onClose}
          onDone={finish(t('partners.done.accrued'), 'accruals')}
        />
      );
    case 'suspend':
      return simple(
        t('partners.suspend.title').replace('{name}', name),
        t('partners.card.suspend'),
        t('partners.suspend.hint'),
        (r) => suspendPartner(partner.id, r),
        t('partners.done.suspended'),
        'users',
        true,
      );
    case 'restore':
      return simple(
        t('partners.restore.title').replace('{name}', name),
        t('partners.card.restore'),
        t('partners.restore.hint'),
        (r) => restorePartner(partner.id, r),
        t('partners.done.restored'),
        'users',
      );
    case 'delete':
      return simple(
        t('partners.delete.title').replace('{name}', name),
        t('partners.card.delete'),
        t('partners.delete.hint'),
        (r) => deletePartner(partner.id, r),
        '',
        'clients',
        true,
      );
    case 'settle':
      return simple(
        t(acting.to === 'paid' ? 'partners.paid.title' : 'partners.cancel.title'),
        t(acting.to === 'paid' ? 'partners.accrual.markPaid' : 'partners.accrual.cancel'),
        t(acting.to === 'paid' ? 'partners.paid.hint' : 'partners.cancel.hint'),
        (r) => settleAccrual(partner.id, acting.id, acting.to, r),
        t(acting.to === 'paid' ? 'partners.done.paid' : 'partners.done.cancelled'),
        'accruals',
        acting.to === 'cancel',
      );
    case 'user': {
      const { action, user } = acting;
      const send = (r: string): Promise<unknown> =>
        action === 'reset'
          ? resetPartnerUser(partner.id, user.id, r).then(onIssued)
          : setPartnerUserEnabled(partner.id, user.id, action === 'enable', r);
      return simple(
        `${t(`partners.user.${action}`)}: ${user.email}`,
        t(`partners.user.${action}`),
        t(`partners.user.${action}Hint`),
        send,
        t('partners.done.user'),
        'users',
        action !== 'enable',
      );
    }
  }
}
