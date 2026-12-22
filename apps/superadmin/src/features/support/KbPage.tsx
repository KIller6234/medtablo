// СА-8: the knowledge base. The owner and the manager write; clinics read the published articles in
// the "Допомога" tab of the cabinet (ADR 0047). The text is plain text with a tiny markup, never HTML.
import {
  KB_CATEGORIES,
  KB_LIMITS,
  KB_SLUG_RE,
  type KbArticleInput,
  type KbCategory,
  type KbPlatformArticle,
} from '@medtablo/shared';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { deleteArticle, listArticles, saveArticle } from '../../api/support.js';
import { t } from '../../i18n/uk.js';
import { KbBody } from '../../ui/KbBody.js';
import styles from '../clients/clients.module.css';
import { formatInstant } from '../clients/format.js';
import { errorText, useLoad } from '../clients/hooks.js';
import { Field, focusInvalid, LoadState, TableBox } from '../clients/parts.js';
import own from './support.module.css';

type Editing = { kind: 'new' } | { kind: 'edit'; article: KbPlatformArticle };

export function KbPage() {
  const list = useLoad('kb', listArticles);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [removing, setRemoving] = useState<KbPlatformArticle | null>(null);
  const [notice, setNotice] = useState('');
  const [cameFrom, setCameFrom] = useState<string | null>(null);
  const noticeRef = useRef<HTMLParagraphElement>(null);
  const uid = useId();
  useEffect(() => {
    if (notice) noticeRef.current?.focus();
  }, [notice]);

  // Back from the editor without saving: the focus returns to the button that opened it.
  useEffect(() => {
    if (editing || !cameFrom) return;
    document.getElementById(`${uid}-${cameFrom}`)?.focus();
    setCameFrom(null);
  });

  if (editing) {
    return (
      <ArticleForm
        key={editing.kind === 'edit' ? editing.article.id : 'new'}
        editing={editing}
        onCancel={() => {
          setCameFrom(editing.kind === 'edit' ? `edit-${editing.article.id}` : 'new');
          setEditing(null);
        }}
        onSaved={() => {
          setEditing(null);
          setNotice(t('kb.form.saved'));
          list.reload();
        }}
      />
    );
  }
  return (
    <section className={styles.stack}>
      <p className={styles.hint}>{t('kb.intro')}</p>
      <div className={styles.row}>
        <button
          id={`${uid}-new`}
          type="button"
          className={styles.primary}
          onClick={() => {
            setNotice('');
            setEditing({ kind: 'new' });
          }}
        >
          {t('kb.newButton')}
        </button>
      </div>
      {notice ? (
        <p ref={noticeRef} tabIndex={-1} role="status" className={styles.hint}>
          {notice}
        </p>
      ) : null}
      {list.data ? (
        list.data.length === 0 ? (
          <p className={styles.empty}>{t('kb.empty')}</p>
        ) : (
          <TableBox label={t('kb.title')} cards>
            <thead>
              <tr>
                {(['title', 'category', 'state', 'updated', 'actions'] as const).map((key) => (
                  <th key={key} scope="col">
                    {t(`kb.column.${key}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {list.data.map((a) => (
                <tr key={a.id}>
                  <th scope="row">{a.title}</th>
                  <td>{t(`kb.categories.${a.category}`)}</td>
                  <td>
                    <span className={styles.badge} data-status={a.published ? 'active' : 'closed'}>
                      {t(a.published ? 'kb.state.published' : 'kb.state.draft')}
                    </span>
                  </td>
                  <td>{formatInstant(a.updatedAt)}</td>
                  <td>
                    <div className={styles.row}>
                      <button
                        id={`${uid}-edit-${a.id}`}
                        type="button"
                        className={styles.button}
                        aria-label={t('kb.editLabel').replace('{title}', () => a.title)}
                        onClick={() => {
                          setNotice('');
                          setEditing({ kind: 'edit', article: a });
                        }}
                      >
                        {t('kb.edit')}
                      </button>
                      <button
                        type="button"
                        className={styles.button}
                        aria-label={t('kb.removeLabel').replace('{title}', () => a.title)}
                        onClick={() => {
                          setNotice('');
                          setRemoving(a);
                        }}
                      >
                        {t('kb.remove')}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </TableBox>
        )
      ) : (
        <LoadState error={list.error} retry={list.reload} />
      )}
      {removing ? (
        <RemoveDialog
          article={removing}
          onClose={() => setRemoving(null)}
          onDone={() => {
            setNotice(t('kb.delete.done').replace('{title}', () => removing.title));
            list.reload();
          }}
        />
      ) : null}
    </section>
  );
}

function RemoveDialog({
  article,
  onClose,
  onDone,
}: {
  article: KbPlatformArticle;
  onClose: () => void;
  onDone: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef(document.activeElement);
  const cancel = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const bodyId = useId();
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const dialog = ref.current!;
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    // A deletion cannot be undone: the safe button has the focus when the question opens.
    cancel.current?.focus();
    const previous = opener.current;
    return () => {
      if (typeof dialog.close === 'function') dialog.close();
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, []);
  async function confirm() {
    if (busy) return;
    setBusy(true);
    setFailure('');
    try {
      await deleteArticle(article.id);
      onDone();
      onClose();
    } catch (err) {
      setFailure(errorText(err));
      setBusy(false);
    }
  }
  return (
    <dialog
      ref={ref}
      className={styles.dialog}
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className={styles.stack}>
        <h3 id={titleId}>{t('kb.delete.title')}</h3>
        <p id={bodyId}>{t('kb.delete.body').replace('{title}', () => article.title)}</p>
        {failure ? (
          <p role="alert" className={styles.error}>
            {failure}
          </p>
        ) : null}
        <div className={styles.row}>
          <button
            type="button"
            className={styles.danger}
            aria-disabled={busy}
            onClick={() => void confirm()}
          >
            {t('kb.delete.confirm')}
          </button>
          <button ref={cancel} type="button" className={styles.button} onClick={onClose}>
            {t('kb.delete.cancel')}
          </button>
        </div>
      </div>
    </dialog>
  );
}

function ArticleForm({
  editing,
  onCancel,
  onSaved,
}: {
  editing: Editing;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const from = editing.kind === 'edit' ? editing.article : null;
  const form = useRef<HTMLFormElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [slug, setSlug] = useState(from?.slug ?? '');
  const [category, setCategory] = useState<KbCategory>(from?.category ?? 'screens');
  const [title, setTitle] = useState(from?.title ?? '');
  const [body, setBody] = useState(from?.body ?? '');
  const [titleEn, setTitleEn] = useState(from?.titleEn ?? '');
  const [bodyEn, setBodyEn] = useState(from?.bodyEn ?? '');
  const [sortOrder, setSortOrder] = useState(String(from?.sortOrder ?? 100));
  const [published, setPublished] = useState(from?.published ?? false);
  const [errors, setErrors] = useState<
    Partial<Record<'slug' | 'title' | 'body' | 'order', string>>
  >({});
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => heading.current?.focus(), []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const order = Number(sortOrder);
    const next: typeof errors = {};
    if (!KB_SLUG_RE.test(slug) || slug.length > KB_LIMITS.slug.max)
      next.slug = t('kb.form.slugInvalid');
    if (!title.trim() || title.length > KB_LIMITS.title.max) next.title = t('kb.form.titleInvalid');
    if (!body.trim() || body.length > KB_LIMITS.body.max) next.body = t('kb.form.bodyInvalid');
    if (!/^\d{1,4}$/.test(sortOrder.trim()) || order > KB_LIMITS.sortOrder.max) {
      next.order = t('kb.form.orderInvalid');
    }
    setErrors(next);
    setFailure('');
    if (Object.keys(next).length > 0) return focusInvalid(form.current);
    const input: KbArticleInput = {
      slug,
      category,
      title: title.trim(),
      body,
      titleEn: titleEn.trim() ? titleEn.trim() : null,
      bodyEn: bodyEn.trim() ? bodyEn : null,
      published,
      sortOrder: order,
    };
    setBusy(true);
    try {
      await saveArticle(from?.id ?? null, input);
      onSaved();
    } catch (err) {
      setFailure(errorText(err));
      setBusy(false);
    }
  }

  return (
    <form
      ref={form}
      className={`${styles.form} ${own.wide}`}
      onSubmit={(e) => void submit(e)}
      noValidate
    >
      <h2 ref={heading} tabIndex={-1} className={own.heading}>
        {from ? t('kb.form.editTitle').replace('{title}', () => from.title) : t('kb.form.newTitle')}
      </h2>
      <div className={styles.columns}>
        <Field label={t('kb.form.slug')} hint={t('kb.form.slugHint')} error={errors.slug}>
          {(attrs) => (
            <input
              {...attrs}
              value={slug}
              maxLength={KB_LIMITS.slug.max}
              onChange={(e) => setSlug(e.target.value)}
            />
          )}
        </Field>
        <Field label={t('kb.form.category')}>
          {(attrs) => (
            <select
              {...attrs}
              value={category}
              onChange={(e) => setCategory(e.target.value as KbCategory)}
            >
              {KB_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {t(`kb.categories.${c}`)}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label={t('kb.form.sortOrder')} error={errors.order}>
          {(attrs) => (
            <input
              {...attrs}
              inputMode="numeric"
              value={sortOrder}
              onChange={(e) => setSortOrder(e.target.value)}
            />
          )}
        </Field>
      </div>
      <Field label={t('kb.form.title')} error={errors.title}>
        {(attrs) => (
          <input
            {...attrs}
            value={title}
            maxLength={KB_LIMITS.title.max}
            onChange={(e) => setTitle(e.target.value)}
          />
        )}
      </Field>
      <Field label={t('kb.form.body')} hint={t('kb.form.bodyHint')} error={errors.body}>
        {(attrs) => (
          <textarea
            {...attrs}
            className={own.body}
            rows={12}
            maxLength={KB_LIMITS.body.max}
            value={body}
            onChange={(e) => setBody(e.target.value)}
          />
        )}
      </Field>
      <section aria-label={t('kb.form.preview')}>
        <h3>{t('kb.form.preview')}</h3>
        <div className={own.preview}>
          <KbBody text={body} headingBase={4} />
        </div>
      </section>
      <Field label={t('kb.form.titleEn')}>
        {(attrs) => (
          <input
            {...attrs}
            value={titleEn}
            maxLength={KB_LIMITS.title.max}
            onChange={(e) => setTitleEn(e.target.value)}
          />
        )}
      </Field>
      <Field label={t('kb.form.bodyEn')}>
        {(attrs) => (
          <textarea
            {...attrs}
            className={own.body}
            rows={6}
            maxLength={KB_LIMITS.body.max}
            value={bodyEn}
            onChange={(e) => setBodyEn(e.target.value)}
          />
        )}
      </Field>
      <label className={styles.check}>
        <input
          type="checkbox"
          checked={published}
          onChange={(e) => setPublished(e.target.checked)}
        />
        {t('kb.form.published')}
      </label>
      {failure ? (
        <p role="alert" className={styles.error}>
          {failure}
        </p>
      ) : null}
      <div className={styles.row}>
        <button type="submit" className={styles.primary} aria-disabled={busy}>
          {busy ? t('kb.form.saving') : t('kb.form.save')}
        </button>
        <button type="button" className={styles.button} onClick={onCancel}>
          {t('kb.form.cancel')}
        </button>
      </div>
    </form>
  );
}
