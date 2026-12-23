// The dialogs of the partner card (ADR 0050). Every change asks for a reason (ActionDialog); the
// platform asks for a fresh authenticator code where the server says so (the request wrapper).
import { useEffect, useId, useState } from 'react';
import { accrualAmountKop, BASE_MAX_KOP } from '@medtablo/shared';
import { listClients } from '../../api/clients.js';
import {
  addPartnerUser,
  assignClient,
  createAccrual,
  createPartner,
  RATE_KINDS,
  updatePartner,
  type IssuedLink,
  type Partner,
  type PartnerCard,
  type RateKind,
} from '../../api/partners.js';
import { t } from '../../i18n/uk.js';
import { formatMoney, parseCount, parseMoney } from '../clients/format.js';
import styles from '../clients/clients.module.css';
import { useDebounced } from '../clients/hooks.js';
import { ActionDialog, Field } from '../clients/parts.js';
import { formatRate, parseRate } from './parts.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const rateInput = (bp: number) => String(bp / 100).replace('.', ',');

/** New partner (no `partner`) or its quota, scheme and contacts. */
export function PartnerFormDialog({
  partner,
  onClose,
  onDone,
}: {
  partner?: Partner;
  onClose: () => void;
  onDone: (id: string) => void;
}) {
  const hint = useId();
  const [name, setName] = useState(partner?.name ?? '');
  const [email, setEmail] = useState(partner?.contactEmail ?? '');
  const [note, setNote] = useState(partner?.note ?? '');
  const [clients, setClients] = useState(String(partner?.maxClients ?? 0));
  const [accesses, setAccesses] = useState(String(partner?.maxAccesses ?? 0));
  const [kind, setKind] = useState<RateKind>(partner?.rateKind ?? 'commission');
  const [rate, setRate] = useState(partner ? rateInput(partner.rateBp) : '0');
  const [checked, setChecked] = useState(false);

  const maxClients = parseCount(clients);
  const maxAccesses = parseCount(accesses);
  const rateBp = parseRate(rate);
  const errors = {
    name: !name.trim() ? t('partners.error.name') : undefined,
    email: email.trim() && !EMAIL_RE.test(email.trim()) ? t('partners.error.email') : undefined,
    clients: maxClients === null || maxClients > 100_000 ? t('partners.error.count') : undefined,
    accesses:
      maxAccesses === null || maxAccesses > 1_000_000 ? t('partners.error.count') : undefined,
    rate: rateBp === null ? t('partners.error.rate') : undefined,
  };
  const show = (key: keyof typeof errors) => (checked ? errors[key] : undefined);

  return (
    <ActionDialog
      title={partner ? t('partners.form.editTitle') : t('partners.form.createTitle')}
      submitLabel={partner ? t('partners.form.save') : t('partners.form.create')}
      describedBy={hint}
      onClose={onClose}
      onSubmit={(reason) => {
        setChecked(true);
        if (Object.values(errors).some(Boolean)) return false;
        const body = {
          name: name.trim(),
          contactEmail: email.trim(),
          note: note.trim(),
          maxClients: maxClients!,
          maxAccesses: maxAccesses!,
          rateKind: kind,
          rateBp: rateBp!,
          reason,
        };
        return partner
          ? updatePartner(partner.id, body).then(() => onDone(partner.id))
          : createPartner(body).then((made) => onDone(made.id));
      }}
    >
      <p id={hint}>{t('partners.form.hint')}</p>
      <p className={styles.hint}>{t('partners.form.required')}</p>
      <Field required label={t('partners.field.name')} error={show('name')}>
        {(a) => (
          <input
            {...a}
            maxLength={200}
            required
            autoComplete="off"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        )}
      </Field>
      <Field label={t('partners.field.contact')} error={show('email')}>
        {(a) => (
          <input
            {...a}
            type="email"
            maxLength={254}
            autoComplete="off"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        )}
      </Field>
      <Field label={t('partners.field.note')}>
        {(a) => (
          <textarea
            {...a}
            rows={2}
            maxLength={1000}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        )}
      </Field>
      <Field required label={t('partners.field.maxClients')} error={show('clients')}>
        {(a) => (
          <input
            {...a}
            inputMode="numeric"
            value={clients}
            onChange={(e) => setClients(e.target.value)}
          />
        )}
      </Field>
      <Field required label={t('partners.field.maxAccesses')} error={show('accesses')}>
        {(a) => (
          <input
            {...a}
            inputMode="numeric"
            value={accesses}
            onChange={(e) => setAccesses(e.target.value)}
          />
        )}
      </Field>
      <Field label={t('partners.field.rateKind')}>
        {(a) => (
          <select {...a} value={kind} onChange={(e) => setKind(e.target.value as RateKind)}>
            {RATE_KINDS.map((k) => (
              <option key={k} value={k}>
                {t(`partners.kind.${k}`)}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field
        required
        label={t('partners.field.rate')}
        error={show('rate')}
        hint={t('partners.field.rateHint')}
      >
        {(a) => (
          <input
            {...a}
            inputMode="decimal"
            value={rate}
            onChange={(e) => setRate(e.target.value)}
          />
        )}
      </Field>
    </ActionDialog>
  );
}

/** Gives a client to this partner: find by name or ЄДРПОУ, pick, confirm with a reason. */
export function AssignDialog({
  partner,
  onClose,
  onDone,
}: {
  partner: Partner;
  onClose: () => void;
  onDone: () => void;
}) {
  const hint = useId();
  const [text, setText] = useState('');
  const [found, setFound] = useState<{ id: string; name: string; partner: string | null }[]>([]);
  const [picked, setPicked] = useState('');
  const [searched, setSearched] = useState(false);
  const [checked, setChecked] = useState(false);
  const [message, setMessage] = useState('');

  async function find() {
    setMessage('');
    if (!text.trim()) return;
    try {
      const params = new URLSearchParams({ search: text.trim(), pageSize: '20' });
      const res = await listClients(params, new AbortController().signal);
      setFound(
        res.items.map((c) => ({ id: c.id, name: c.name, partner: c.partner?.name ?? null })),
      );
      setPicked(res.items[0]?.id ?? '');
      setSearched(true);
    } catch {
      setMessage(t('common.error'));
    }
  }

  return (
    <ActionDialog
      title={t('partners.assign.title').replace('{name}', partner.name)}
      submitLabel={t('partners.assign.submit')}
      describedBy={hint}
      onClose={onClose}
      onSubmit={(reason) => {
        setChecked(true);
        if (!picked) return false;
        return assignClient(picked, partner.id, reason).then(onDone);
      }}
    >
      <p id={hint}>{t('partners.assign.hint')}</p>
      <Field label={t('partners.assign.search')}>
        {(a) => (
          <input
            {...a}
            type="search"
            maxLength={100}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void find();
              }
            }}
          />
        )}
      </Field>
      <button type="button" className={styles.button} onClick={() => void find()}>
        {t('partners.assign.find')}
      </button>
      <p role="status">
        {message || (searched && found.length === 0 ? t('partners.assign.none') : '')}
      </p>
      {found.length > 0 ? (
        <Field
          label={t('partners.assign.pick')}
          error={checked && !picked ? t('partners.assign.pickError') : undefined}
        >
          {(a) => (
            <select {...a} value={picked} onChange={(e) => setPicked(e.target.value)}>
              {found.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.partner ? `${c.name} — ${c.partner}` : c.name}
                </option>
              ))}
            </select>
          )}
        </Field>
      ) : null}
    </ActionDialog>
  );
}

export function UserDialog({
  partner,
  onClose,
  onIssued,
}: {
  partner: Partner;
  onClose: () => void;
  onIssued: (link: IssuedLink) => void;
}) {
  const hint = useId();
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [checked, setChecked] = useState(false);
  const emailError =
    checked && !EMAIL_RE.test(email.trim()) ? t('partners.error.email') : undefined;
  const nameError = checked && !name.trim() ? t('partners.error.name') : undefined;
  return (
    <ActionDialog
      title={t('partners.user.addTitle').replace('{name}', partner.name)}
      submitLabel={t('partners.user.addSubmit')}
      describedBy={hint}
      onClose={onClose}
      onSubmit={(reason) => {
        setChecked(true);
        if (!EMAIL_RE.test(email.trim()) || !name.trim()) return false;
        return addPartnerUser(partner.id, { email: email.trim(), name: name.trim(), reason }).then(
          onIssued,
        );
      }}
    >
      <p id={hint}>{t('partners.user.addHint')}</p>
      <Field required label={t('partners.user.email')} error={emailError}>
        {(a) => (
          <input
            {...a}
            type="email"
            maxLength={254}
            autoComplete="off"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        )}
      </Field>
      <Field required label={t('partners.user.name')} error={nameError}>
        {(a) => (
          <input
            {...a}
            maxLength={100}
            autoComplete="off"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        )}
      </Field>
    </ActionDialog>
  );
}

/** A manual accrual: the base in hryvnias; the server computes the amount, the dialog only previews it. */
export function AccrualDialog({
  partner,
  clients,
  onClose,
  onDone,
}: {
  partner: Partner;
  clients: PartnerCard['clients'];
  onClose: () => void;
  onDone: () => void;
}) {
  const hint = useId();
  const [clientId, setClientId] = useState(clients[0]?.id ?? '');
  const [base, setBase] = useState('');
  const [day, setDay] = useState('');
  const [checked, setChecked] = useState(false);
  const kop = parseMoney(base);
  const baseOk = kop !== null && kop >= 1 && kop <= BASE_MAX_KOP;
  const preview = baseOk ? accrualAmountKop(kop, partner.rateBp) : null;
  // The live region follows the typing only after a pause: read once, not at every key.
  const quiet = useDebounced(preview, 600);
  useEffect(() => {
    if (!clientId && clients[0]) setClientId(clients[0].id);
  }, [clientId, clients]);

  return (
    <ActionDialog
      title={t('partners.accrual.addTitle').replace('{name}', partner.name)}
      submitLabel={t('partners.accrual.addSubmit')}
      describedBy={hint}
      onClose={onClose}
      onSubmit={(reason) => {
        setChecked(true);
        if (!clientId || !baseOk) return false;
        return createAccrual(partner.id, {
          clientId,
          entitlementId: null,
          baseKop: kop,
          ...(day ? { accruedOn: day } : {}),
          reason,
        }).then(onDone);
      }}
    >
      <p id={hint}>{t('partners.accrual.addHint').replace('{rate}', formatRate(partner.rateBp))}</p>
      <Field
        label={t('partners.accrual.client')}
        error={checked && !clientId ? t('partners.accrual.noClient') : undefined}
      >
        {(a) => (
          <select {...a} value={clientId} onChange={(e) => setClientId(e.target.value)}>
            {clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field
        required
        label={t('partners.accrual.baseHryvnia')}
        error={checked && !baseOk ? t('partners.accrual.baseError') : undefined}
      >
        {(a) => (
          <input
            {...a}
            inputMode="decimal"
            autoComplete="off"
            value={base}
            onChange={(e) => setBase(e.target.value)}
          />
        )}
      </Field>
      <p role="status">
        {quiet === null
          ? ''
          : t('partners.accrual.preview').replace('{amount}', formatMoney(quiet))}
      </p>
      <Field label={t('partners.accrual.dayOptional')}>
        {(a) => <input {...a} type="date" value={day} onChange={(e) => setDay(e.target.value)} />}
      </Field>
    </ActionDialog>
  );
}

/** The seller of one client, from the client card: a partner of the list, or nobody. */
export function ClientPartnerDialog({
  client,
  current,
  partners,
  onClose,
  onDone,
}: {
  client: { id: string; name: string };
  current: string | null;
  partners: { id: string; name: string; status: string }[];
  onClose: () => void;
  onDone: () => void;
}) {
  const hint = useId();
  const [partnerId, setPartnerId] = useState(current ?? '');
  return (
    <ActionDialog
      title={t('partners.client.title').replace('{name}', client.name)}
      submitLabel={t('partners.assign.submit')}
      describedBy={hint}
      onClose={onClose}
      onSubmit={(reason) => {
        if (partnerId === (current ?? '')) return false;
        return assignClient(client.id, partnerId || null, reason).then(onDone);
      }}
    >
      <p id={hint}>{t('partners.client.hint')}</p>
      <Field label={t('partners.field.partner')}>
        {(a) => (
          <select {...a} value={partnerId} onChange={(e) => setPartnerId(e.target.value)}>
            <option value="">{t('clients.list.noPartner')}</option>
            {partners.map((p) => (
              <option key={p.id} value={p.id} disabled={p.status !== 'active' && p.id !== current}>
                {p.name}
                {p.status === 'active' ? '' : ` (${t('partners.status.suspended')})`}
              </option>
            ))}
          </select>
        )}
      </Field>
    </ActionDialog>
  );
}
