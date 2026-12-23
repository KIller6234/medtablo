// Dialogs of the partner's own cabinet: a new client, a trial for a client, the owner invitation.
import { useId, useState } from 'react';
import {
  createMyClient,
  grantMyClient,
  inviteMyClientOwner,
  myOptions,
  type MyOptions,
} from '../../api/partners.js';
import { t } from '../../i18n/uk.js';
import styles from '../clients/clients.module.css';
import { formatDay } from '../clients/format.js';
import { useLoad } from '../clients/hooks.js';
import { ActionDialog, Field } from '../clients/parts.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EDRPOU_RE = /^(\d{8}|\d{10})$/;

export function NewClientDialog({
  onClose,
  onDone,
}: {
  onClose: () => void;
  onDone: (id: string) => void;
}) {
  const options = useLoad('my-options', myOptions);
  const [name, setName] = useState('');
  const [edrpou, setEdrpou] = useState('');
  const [region, setRegion] = useState('');
  const [person, setPerson] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [checked, setChecked] = useState(false);
  const errors = {
    name: !name.trim() ? t('partners.error.name') : undefined,
    edrpou: edrpou.trim() && !EDRPOU_RE.test(edrpou.trim()) ? t('clients.error.edrpou') : undefined,
    region: region === '' ? t('clients.error.required') : undefined,
    email: email.trim() && !EMAIL_RE.test(email.trim()) ? t('partners.error.email') : undefined,
  };
  const show = (key: keyof typeof errors) => (checked ? errors[key] : undefined);
  return (
    <ActionDialog
      title={t('partners.my.newTitle')}
      submitLabel={t('partners.my.newSubmit')}
      onClose={onClose}
      onSubmit={(reason) => {
        setChecked(true);
        if (Object.values(errors).some(Boolean)) return false;
        return createMyClient({
          name: name.trim(),
          edrpou: edrpou.trim() || null,
          region: Number(region),
          contacts: {
            ...(person.trim() ? { person: person.trim() } : {}),
            ...(phone.trim() ? { phone: phone.trim() } : {}),
            ...(email.trim() ? { email: email.trim() } : {}),
          },
          reason,
        }).then((made) => onDone(made.id));
      }}
    >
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
      <Field label={t('partners.my.edrpou')} error={show('edrpou')}>
        {(a) => (
          <input
            {...a}
            inputMode="numeric"
            value={edrpou}
            onChange={(e) => setEdrpou(e.target.value)}
          />
        )}
      </Field>
      <Field required label={t('clients.list.region')} error={show('region')}>
        {(a) => (
          <select {...a} required value={region} onChange={(e) => setRegion(e.target.value)}>
            <option value="">—</option>
            {(options.data?.regions ?? []).map((r, i) => (
              <option key={r} value={i}>
                {r}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label={t('partners.my.person')}>
        {(a) => (
          <input
            {...a}
            maxLength={100}
            value={person}
            onChange={(e) => setPerson(e.target.value)}
          />
        )}
      </Field>
      <Field label={t('partners.my.phone')}>
        {(a) => (
          <input {...a} maxLength={40} value={phone} onChange={(e) => setPhone(e.target.value)} />
        )}
      </Field>
      <Field label={t('partners.my.email')} error={show('email')}>
        {(a) => (
          <input
            {...a}
            type="email"
            maxLength={254}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        )}
      </Field>
    </ActionDialog>
  );
}

/** A trial by plan. The options are loaded before this opens: one form, never an empty one. */
export function GrantDialog({
  id,
  options,
  onClose,
  onDone,
}: {
  id: string;
  options: MyOptions;
  onClose: () => void;
  onDone: () => void;
}) {
  const hint = useId();
  const [product, setProduct] = useState(options.products[0]?.code ?? '');
  const plans = options.plans.filter((p) => p.productCodes.includes(product));
  const [plan, setPlan] = useState(plans[0]?.id ?? '');
  const [startsOn, setStartsOn] = useState(options.today);
  const [endsOn, setEndsOn] = useState('');
  const [note, setNote] = useState('');
  const [checked, setChecked] = useState(false);
  const planOk = plans.some((p) => p.id === plan);
  const errors = {
    product: !product ? t('clients.error.required') : undefined,
    plan: !planOk ? t('partners.my.noPlan') : undefined,
    start: !startsOn || startsOn < options.today ? t('partners.my.errorStart') : undefined,
    end:
      !endsOn || endsOn < startsOn || endsOn > options.maxEnd
        ? t('partners.my.errorEnd').replace('{max}', formatDay(options.maxEnd))
        : undefined,
  };
  const show = (key: keyof typeof errors) => (checked ? errors[key] : undefined);
  return (
    <ActionDialog
      title={t('partners.my.grant')}
      submitLabel={t('partners.my.grantSubmit')}
      describedBy={hint}
      onClose={onClose}
      onSubmit={(reason) => {
        setChecked(true);
        if (Object.values(errors).some(Boolean)) return false;
        return grantMyClient(id, {
          productCode: product,
          planId: plan,
          status: 'trial',
          startsOn,
          endsOn,
          note: note.trim(),
          reason,
        }).then(onDone);
      }}
    >
      <p id={hint}>{t('partners.my.grantHint').replace('{days}', String(options.trialDays))}</p>
      <p className={styles.hint}>{t('partners.form.required')}</p>
      <Field required label={t('partners.my.product')} error={show('product')}>
        {(a) => (
          <select
            {...a}
            value={product}
            onChange={(e) => {
              setProduct(e.target.value);
              setPlan(options.plans.find((p) => p.productCodes.includes(e.target.value))?.id ?? '');
            }}
          >
            {options.products.map((p) => (
              <option key={p.code} value={p.code}>
                {p.name}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field required label={t('partners.my.plan')} error={show('plan')}>
        {(a) => (
          <select {...a} value={plan} onChange={(e) => setPlan(e.target.value)}>
            {plans.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} (
                {t('partners.my.limitsText')
                  .replace('{screens}', String(p.limits.screens))
                  .replace('{branches}', String(p.limits.branches))
                  .replace('{users}', String(p.limits.users))}
                )
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field required label={t('partners.my.startsOn')} error={show('start')}>
        {(a) => (
          <input
            {...a}
            type="date"
            min={options.today}
            value={startsOn}
            onChange={(e) => setStartsOn(e.target.value)}
          />
        )}
      </Field>
      <Field required label={t('partners.my.endsOn')} error={show('end')}>
        {(a) => (
          <input
            {...a}
            type="date"
            max={options.maxEnd}
            value={endsOn}
            onChange={(e) => setEndsOn(e.target.value)}
          />
        )}
      </Field>
      <Field label={t('partners.field.note')}>
        {(a) => (
          <textarea
            {...a}
            rows={2}
            maxLength={2000}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        )}
      </Field>
    </ActionDialog>
  );
}

export function InviteDialog({
  id,
  onClose,
  onDone,
}: {
  id: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const hint = useId();
  const [email, setEmail] = useState('');
  const [checked, setChecked] = useState(false);
  const error = checked && !EMAIL_RE.test(email.trim()) ? t('partners.error.email') : undefined;
  return (
    <ActionDialog
      title={t('partners.my.invite')}
      submitLabel={t('partners.my.inviteSubmit')}
      describedBy={hint}
      onClose={onClose}
      onSubmit={(reason) => {
        setChecked(true);
        if (!EMAIL_RE.test(email.trim())) return false;
        return inviteMyClientOwner(id, { email: email.trim(), reason }).then(onDone);
      }}
    >
      <p id={hint}>{t('partners.my.inviteHint')}</p>
      <p className={styles.hint}>{t('partners.form.required')}</p>
      <Field required label={t('partners.user.email')} error={error}>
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
    </ActionDialog>
  );
}
