import { useRef, useState, type FormEvent } from 'react';
import { createClient, formOptions } from '../../api/clients.js';
import { t } from '../../i18n/uk.js';
import styles from './clients.module.css';
import { SLUG_RE } from './format.js';
import { errorText, useHeadingFocus, useLoad, usePageTitle } from './hooks.js';
import { Field, focusInvalid, LoadState } from './parts.js';

const EMPTY = {
  name: '',
  slug: '',
  edrpou: '',
  region: '',
  person: '',
  phone: '',
  email: '',
  reason: '',
};
type Values = typeof EMPTY;

function check(v: Values): Partial<Record<keyof Values, string>> {
  const errors: Partial<Record<keyof Values, string>> = {};
  if (!v.name.trim()) errors.name = t('clients.error.required');
  if (v.edrpou.trim() && !/^(\d{8}|\d{10})$/.test(v.edrpou.trim())) {
    errors.edrpou = t('clients.error.edrpou');
  }
  if (v.slug.trim() && !SLUG_RE.test(v.slug.trim())) errors.slug = t('clients.card.slugHint');
  if (!v.region) errors.region = t('clients.error.required');
  if (!v.reason.trim()) errors.reason = t('clients.error.reason');
  return errors;
}

export function NewClientPage({ focus }: { focus: boolean }) {
  const options = useLoad('options', formOptions);
  const [values, setValues] = useState<Values>(EMPTY);
  const [errors, setErrors] = useState<ReturnType<typeof check>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const heading = useHeadingFocus(focus);
  usePageTitle(t('clients.create.title'));

  const bind = (key: keyof Values) => ({
    value: values[key],
    onChange: (e: { target: { value: string } }) =>
      setValues((v) => ({ ...v, [key]: e.target.value })),
  });

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    const found = check(values);
    setErrors(found);
    setFailure(null);
    if (Object.keys(found).length > 0) return focusInvalid(form.current);
    setPending(true);
    try {
      const { id } = await createClient({
        name: values.name.trim(),
        edrpou: values.edrpou.trim() || null,
        region: Number(values.region),
        ...(values.slug.trim() ? { slug: values.slug.trim() } : {}),
        contacts: {
          person: values.person.trim(),
          phone: values.phone.trim(),
          email: values.email.trim(),
        },
        reason: values.reason.trim(),
      });
      window.location.hash = `#/clients/${encodeURIComponent(id)}`;
    } catch (err) {
      setFailure(errorText(err));
      setPending(false);
    }
  }

  return (
    <section className={styles.stack}>
      <a className={styles.back} href="#/clients">
        {t('clients.back')}
      </a>
      <h2 ref={heading} tabIndex={-1}>
        {t('clients.create.title')}
      </h2>
      {!options.data ? (
        <LoadState error={options.error} retry={options.reload} />
      ) : (
        <form ref={form} className={styles.form} onSubmit={(e) => void submit(e)} noValidate>
          <Field label={t('clients.field.name')} error={errors.name}>
            {(a) => <input {...a} {...bind('name')} maxLength={120} required />}
          </Field>
          <Field
            label={t('clients.card.slug')}
            error={errors.slug}
            hint={t('clients.create.slugHint')}
          >
            {(a) => <input {...a} {...bind('slug')} maxLength={63} spellCheck={false} />}
          </Field>
          <Field
            label={t('clients.field.edrpou')}
            error={errors.edrpou}
            hint={t('clients.create.edrpouHint')}
          >
            {(a) => <input {...a} {...bind('edrpou')} inputMode="numeric" maxLength={10} />}
          </Field>
          <Field label={t('clients.field.region')} error={errors.region}>
            {(a) => (
              <select {...a} {...bind('region')} required>
                <option value="">{t('clients.create.chooseRegion')}</option>
                {options.data!.regions.map((name, i) => (
                  <option key={name} value={i}>
                    {name}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label={t('clients.field.person')}>
            {(a) => <input {...a} {...bind('person')} maxLength={100} />}
          </Field>
          <Field label={t('clients.field.phone')}>
            {(a) => <input {...a} {...bind('phone')} type="tel" maxLength={40} />}
          </Field>
          <Field label={t('clients.field.email')}>
            {(a) => <input {...a} {...bind('email')} type="email" maxLength={254} />}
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
              {pending ? t('clients.dialog.pending') : t('clients.create.submit')}
            </button>
            <a className={styles.button} href="#/clients">
              {t('clients.dialog.cancel')}
            </a>
          </div>
        </form>
      )}
    </section>
  );
}
