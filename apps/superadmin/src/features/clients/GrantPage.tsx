// The grant form (ДП-2, СА-15, СА-16): product, plan, term, limits, options, branches, price.
import { useId, useRef, useState, type FormEvent } from 'react';
import {
  clientCard,
  formOptions,
  grantAccess,
  OPTIONS,
  type ClientCard,
  type FormOptions,
  type Kind,
  type Option,
} from '../../api/clients.js';
import { t } from '../../i18n/uk.js';
import styles from './clients.module.css';
import { formatMoney, parseCount, parseMoney } from './format.js';
import { errorText, useHeadingFocus, useLoad, usePageTitle } from './hooks.js';
import { Field, focusInvalid, LoadState } from './parts.js';

export function GrantPage({ id, focus }: { id: string; focus: boolean }) {
  const options = useLoad('options', formOptions);
  const card = useLoad(id, (signal) => clientCard(id, signal));
  const heading = useHeadingFocus(focus);
  usePageTitle(
    card.data ? `${t('clients.grant.title')}: ${card.data.client.name}` : t('clients.grant.title'),
  );

  return (
    <section className={styles.stack}>
      <a className={styles.back} href={`#/clients/${encodeURIComponent(id)}`}>
        {t('clients.backToClient')}
      </a>
      <h2 ref={heading} tabIndex={-1}>
        {t('clients.grant.title')}
        {card.data ? `: ${card.data.client.name}` : ''}
      </h2>
      {options.data && card.data ? (
        <GrantForm card={card.data} options={options.data} />
      ) : (
        <LoadState
          error={options.error ?? card.error}
          retry={() => {
            options.reload();
            card.reload();
          }}
        />
      )}
    </section>
  );
}

const LIMITS = ['screens', 'branches', 'users'] as const;

interface Values {
  productCode: string;
  planId: string;
  kind: Kind;
  status: 'trial' | 'active';
  startsOn: string;
  endsOn: string;
  screens: string;
  branches: string;
  users: string;
  options: Option[];
  allBranches: boolean;
  branchIds: string[];
  price: string;
  discount: string;
  note: string;
  reason: string;
  /** The limits (`limitsKey`) the operator confirmed although they are below what exists. */
  confirmed: string;
}
type Errors = Partial<Record<keyof Values, string>>;

type Limit = (typeof LIMITS)[number];
const limitsKey = (v: Values) => LIMITS.map((key) => v[key]).join('/');
const belowCurrent = (v: Values, current: Record<Limit, number>) =>
  LIMITS.filter((key) => {
    const limit = parseCount(v[key]);
    return limit !== null && limit < current[key];
  });

function check(v: Values, current: Record<Limit, number>): Errors {
  const errors: Errors = {};
  if (!v.productCode) errors.productCode = t('clients.error.required');
  if (!v.startsOn) errors.startsOn = t('clients.error.date');
  if (v.kind === 'subscription') {
    if (!v.endsOn) errors.endsOn = t('clients.error.date');
    else if (v.endsOn < v.startsOn) errors.endsOn = t('clients.error.dateOrder');
  }
  for (const key of LIMITS) {
    if (parseCount(v[key]) === null) errors[key] = t('clients.error.number');
  }
  if (!v.allBranches && v.branchIds.length === 0) errors.branchIds = t('clients.error.branches');
  if (parseMoney(v.price) === null) errors.price = t('clients.error.money');
  const discount = parseCount(v.discount || '0');
  if (discount === null || discount > 100) errors.discount = t('clients.error.discount');
  if (!v.reason.trim()) errors.reason = t('clients.error.reason');
  if (belowCurrent(v, current).length > 0 && v.confirmed !== limitsKey(v)) {
    errors.confirmed = t('clients.error.confirmBelow');
  }
  return errors;
}

function GrantForm({ card, options }: { card: ClientCard; options: FormOptions }) {
  const [values, setValues] = useState<Values>({
    productCode: '',
    planId: '',
    kind: 'subscription',
    status: 'active',
    startsOn: options.today,
    endsOn: '',
    screens: '',
    branches: '',
    users: '',
    options: [],
    allBranches: true,
    branchIds: [],
    price: '',
    discount: '0',
    note: '',
    reason: '',
    confirmed: '',
  });
  const [errors, setErrors] = useState<Errors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const confirmErrorId = useId();
  const branchesErrorId = useId();
  const back = `#/clients/${encodeURIComponent(card.client.id)}`;
  const current: Record<Limit, number> = {
    screens: card.screens.filter((s) => s.paired).length,
    branches: card.branches.length,
    users: card.users.length,
  };
  const below = belowCurrent(values, current);
  const confirmed = values.confirmed === limitsKey(values);
  const confirmError = below.length > 0 && !confirmed ? errors.confirmed : undefined;

  const set = <K extends keyof Values>(key: K, value: Values[K]) =>
    setValues((v) => ({ ...v, [key]: value }));
  const bind = (
    key: 'startsOn' | 'endsOn' | 'price' | 'discount' | 'note' | 'reason' | (typeof LIMITS)[number],
  ) => ({
    value: values[key],
    onChange: (e: { target: { value: string } }) => set(key, e.target.value),
  });
  const toggle = <T,>(list: T[], item: T, on: boolean) =>
    on ? [...list, item] : list.filter((x) => x !== item);

  const plans = options.plans.filter((p) => p.productCodes.includes(values.productCode));
  /** A plan fills the fields; the operator may still change every one of them. */
  function choosePlan(planId: string) {
    const plan = plans.find((p) => p.id === planId);
    setValues((v) => ({
      ...v,
      planId,
      ...(plan
        ? {
            screens: String(plan.limits.screens),
            branches: String(plan.limits.branches),
            users: String(plan.limits.users),
            options: plan.defaultOptions,
            price: String(plan.priceKop / 100).replace('.', ','),
          }
        : {}),
    }));
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    const found = check(values, current);
    setErrors(found);
    setFailure(null);
    if (Object.keys(found).length > 0) return focusInvalid(form.current);
    setPending(true);
    try {
      await grantAccess(card.client.id, {
        productCode: values.productCode,
        planId: values.planId || null,
        kind: values.kind,
        status: values.kind === 'no_subscription' ? 'active' : values.status,
        startsOn: values.startsOn,
        endsOn: values.kind === 'no_subscription' ? null : values.endsOn,
        limits: {
          screens: Number(values.screens),
          branches: Number(values.branches),
          users: Number(values.users),
        },
        options: OPTIONS.filter((o) => values.options.includes(o)),
        branchIds: values.allBranches ? [] : values.branchIds,
        priceKop: parseMoney(values.price)!,
        discountPct: Number(values.discount || '0'),
        note: values.note.trim(),
        reason: values.reason.trim(),
      });
      window.location.hash = back;
    } catch (err) {
      setFailure(errorText(err));
      setPending(false);
    }
  }

  return (
    <form ref={form} className={styles.form} onSubmit={(e) => void submit(e)} noValidate>
      <Field label={t('clients.access.product')} error={errors.productCode}>
        {(a) => (
          <select
            {...a}
            required
            value={values.productCode}
            onChange={(e) => setValues((v) => ({ ...v, productCode: e.target.value, planId: '' }))}
          >
            <option value="">{t('clients.grant.chooseProduct')}</option>
            {options.products
              .filter((p) => p.status === 'on_sale')
              .map((p) => (
                <option key={p.code} value={p.code}>
                  {p.name}
                </option>
              ))}
          </select>
        )}
      </Field>
      <Field label={t('clients.access.plan')}>
        {(a) => (
          <select {...a} value={values.planId} onChange={(e) => choosePlan(e.target.value)}>
            <option value="">{t('clients.access.noPlan')}</option>
            {plans.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} — {formatMoney(p.priceKop)}{' '}
                {t(
                  p.priceKind === 'per_screen' ? 'clients.grant.perScreen' : 'clients.grant.perOrg',
                )}{' '}
                {t(`clients.grant.${p.period}`)}
              </option>
            ))}
          </select>
        )}
      </Field>

      <fieldset>
        <legend>{t('clients.grant.kind')}</legend>
        {(['subscription', 'no_subscription'] as const).map((kind) => (
          <label key={kind} className={styles.check}>
            <input
              type="radio"
              name="kind"
              checked={values.kind === kind}
              onChange={() => set('kind', kind)}
            />
            {t(
              kind === 'subscription'
                ? 'clients.grant.subscription'
                : 'clients.grant.noSubscription',
            )}
          </label>
        ))}
      </fieldset>
      {values.kind === 'subscription' ? (
        <fieldset>
          <legend>{t('clients.grant.initial')}</legend>
          {(['active', 'trial'] as const).map((status) => (
            <label key={status} className={styles.check}>
              <input
                type="radio"
                name="status"
                checked={values.status === status}
                onChange={() => set('status', status)}
              />
              {t(`clients.status.${status}`)}
            </label>
          ))}
        </fieldset>
      ) : null}
      <div className={styles.columns}>
        <Field label={t('clients.grant.startsOn')} error={errors.startsOn}>
          {(a) => <input {...a} {...bind('startsOn')} type="date" required />}
        </Field>
        {values.kind === 'subscription' ? (
          <Field label={t('clients.grant.endsOn')} error={errors.endsOn}>
            {(a) => <input {...a} {...bind('endsOn')} type="date" min={values.startsOn} required />}
          </Field>
        ) : null}
      </div>

      <fieldset>
        <legend>{t('clients.grant.limits')}</legend>
        <p className={styles.hint}>
          {t('clients.grant.current')} {t('clients.grant.currentScreens')} {current.screens},{' '}
          {t('clients.grant.currentBranches')} {current.branches}, {t('clients.grant.currentUsers')}{' '}
          {current.users}.
        </p>
        <div className={styles.columns}>
          {LIMITS.map((key) => (
            <Field key={key} label={t(`clients.limit.${key}`)} error={errors[key]}>
              {(a) => <input {...a} {...bind(key)} inputMode="numeric" maxLength={6} required />}
            </Field>
          ))}
        </div>
        {/* Always in the page, so that a screen reader hears the warning when it appears. */}
        <div role="status">
          {below.length > 0 ? (
            <>
              <p className={styles.error}>{t('clients.grant.below')}</p>
              <ul>
                {below.map((key) => (
                  <li key={key}>
                    {t(`clients.limit.${key}`)}: {t('clients.grant.belowLimit')}{' '}
                    {Number(values[key])}, {t('clients.grant.belowNow')} {current[key]}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </div>
        {below.length > 0 ? (
          <label className={styles.check}>
            <input
              type="checkbox"
              checked={confirmed}
              aria-invalid={confirmError ? true : undefined}
              aria-describedby={confirmError ? confirmErrorId : undefined}
              onChange={(e) => set('confirmed', e.target.checked ? limitsKey(values) : '')}
            />
            {t('clients.grant.confirmBelow')}
          </label>
        ) : null}
        {confirmError ? (
          <p id={confirmErrorId} role="alert" className={styles.error}>
            {confirmError}
          </p>
        ) : null}
      </fieldset>

      <fieldset>
        <legend>{t('clients.grant.options')}</legend>
        {OPTIONS.map((option) => (
          <label key={option} className={styles.check}>
            <input
              type="checkbox"
              checked={values.options.includes(option)}
              onChange={(e) => set('options', toggle(values.options, option, e.target.checked))}
            />
            {t(`clients.option.${option}`)}
          </label>
        ))}
      </fieldset>

      <fieldset>
        <legend>{t('clients.grant.branches')}</legend>
        <label className={styles.check}>
          <input
            type="radio"
            name="branches"
            checked={values.allBranches}
            onChange={() => set('allBranches', true)}
          />
          {t('clients.grant.allBranches')}
        </label>
        <label className={styles.check}>
          <input
            type="radio"
            name="branches"
            checked={!values.allBranches}
            disabled={card.branches.length === 0}
            aria-invalid={errors.branchIds ? true : undefined}
            aria-describedby={errors.branchIds ? branchesErrorId : undefined}
            onChange={() => set('allBranches', false)}
          />
          {t('clients.grant.someBranches')}
        </label>
        {card.branches.length === 0 ? (
          <p className={styles.hint}>{t('clients.grant.noBranches')}</p>
        ) : null}
        {values.allBranches ? null : (
          <div className={styles.indent}>
            {card.branches.map((b) => (
              <label key={b.id} className={styles.check}>
                <input
                  type="checkbox"
                  checked={values.branchIds.includes(b.id)}
                  onChange={(e) =>
                    set('branchIds', toggle(values.branchIds, b.id, e.target.checked))
                  }
                />
                {b.name}
              </label>
            ))}
          </div>
        )}
        {errors.branchIds ? (
          <p id={branchesErrorId} role="alert" className={styles.error}>
            {errors.branchIds}
          </p>
        ) : null}
      </fieldset>

      <div className={styles.columns}>
        <Field label={t('clients.grant.price')} error={errors.price}>
          {(a) => <input {...a} {...bind('price')} inputMode="decimal" maxLength={14} />}
        </Field>
        <Field label={t('clients.grant.discount')} error={errors.discount}>
          {(a) => <input {...a} {...bind('discount')} inputMode="numeric" maxLength={3} />}
        </Field>
      </div>
      <Field label={t('clients.grant.note')}>
        {(a) => <textarea {...a} {...bind('note')} rows={3} maxLength={2000} />}
      </Field>
      <Field label={t('clients.field.reason')} error={errors.reason}>
        {(a) => <textarea {...a} {...bind('reason')} rows={2} maxLength={500} required />}
      </Field>
      {failure ? (
        <p role="alert" className={styles.error}>
          {failure}
        </p>
      ) : null}
      <div className={styles.row}>
        <button type="submit" className={styles.primary} aria-disabled={pending}>
          {pending ? t('clients.dialog.pending') : t('clients.grant.submit')}
        </button>
        <a className={styles.button} href={back}>
          {t('clients.dialog.cancel')}
        </a>
      </div>
    </form>
  );
}
