// СА-17 on the client card: the name, the colour and the logo of the clinic's sign-in page. Loaded
// on demand; every change goes through the dialog that asks for the reason.
import { useState } from 'react';
import styles from '../clients/clients.module.css';
import { useLoad } from '../clients/hooks.js';
import { ActionDialog, Field, LoadState } from '../clients/parts.js';
import { ACCEPT, getBranding, MAX_BYTES, saveBranding, saveLogo, type Branding } from './api.js';
import { s } from './strings.js';

interface Props {
  clientId: string;
  /** The card shows «saved» and reloads its history. */
  onDone: () => void;
}

export function BrandingSection(props: Props) {
  const [shown, setShown] = useState(false);
  return (
    <>
      <h3>{s.title}</h3>
      {shown ? (
        <Loaded {...props} />
      ) : (
        <div className={styles.row}>
          <button type="button" className={styles.button} onClick={() => setShown(true)}>
            {s.show}
          </button>
        </div>
      )}
    </>
  );
}

function Loaded({ clientId, onDone }: Props) {
  const branding = useLoad(clientId, (signal) => getBranding(clientId, signal));
  const [open, setOpen] = useState<'fields' | 'logo' | null>(null);
  const data = branding.data;
  if (!data) return <LoadState error={branding.error} retry={branding.reload} />;
  const close = () => setOpen(null);
  const done = () => {
    branding.reload();
    onDone();
  };
  return (
    <>
      <dl className={styles.facts}>
        <dt>{s.name}</dt>
        <dd>{data.displayName ?? s.none}</dd>
        <dt>{s.color}</dt>
        <dd>{data.brandColor ?? s.none}</dd>
        <dt>{s.logo}</dt>
        <dd>
          {data.logo ? (
            <img src={data.logo.url} alt={s.logoAlt} style={{ maxWidth: 160, maxHeight: 64 }} />
          ) : (
            s.none
          )}
        </dd>
      </dl>
      <div className={styles.row}>
        <button type="button" className={styles.button} onClick={() => setOpen('fields')}>
          {s.editFields}
        </button>
        <button type="button" className={styles.button} onClick={() => setOpen('logo')}>
          {s.editLogo}
        </button>
      </div>
      {open === 'fields' ? (
        <FieldsDialog clientId={clientId} current={data} onDone={done} onClose={close} />
      ) : null}
      {open === 'logo' ? (
        <LogoDialog clientId={clientId} current={data} onDone={done} onClose={close} />
      ) : null}
    </>
  );
}

type DialogProps = Props & { current: Branding; onClose: () => void };

function FieldsDialog({ clientId, current, onDone, onClose }: DialogProps) {
  const [name, setName] = useState(current.displayName ?? '');
  const [color, setColor] = useState(current.brandColor ?? '');
  const [wrong, setWrong] = useState(false);
  return (
    <ActionDialog
      title={s.editFields}
      onClose={onClose}
      onSubmit={(reason) => {
        const value = color.trim();
        const bad = value !== '' && !/^#[0-9a-fA-F]{6}$/.test(value);
        setWrong(bad);
        if (bad) return false;
        return saveBranding(clientId, {
          displayName: name.trim() || null,
          brandColor: value || null,
          reason,
        }).then(onDone);
      }}
    >
      <Field label={s.name} hint={s.nameHint}>
        {(attrs) => (
          <input
            {...attrs}
            maxLength={120}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        )}
      </Field>
      <Field label={s.color} hint={s.colorHint} error={wrong ? s.colorInvalid : undefined}>
        {(attrs) => (
          <input
            {...attrs}
            maxLength={7}
            value={color}
            onChange={(e) => setColor(e.target.value)}
          />
        )}
      </Field>
    </ActionDialog>
  );
}

const toBase64 = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^[^,]*,/, ''));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

function LogoDialog({ clientId, current, onDone, onClose }: DialogProps) {
  const [file, setFile] = useState<File | null>(null);
  const [remove, setRemove] = useState(false);
  const [wrong, setWrong] = useState(false);
  return (
    <ActionDialog
      title={s.editLogo}
      onClose={onClose}
      onSubmit={(reason) => {
        // A quick answer only: the server decides from the bytes.
        const usable =
          file !== null &&
          file.size <= MAX_BYTES &&
          (file.type === '' || ACCEPT.includes(file.type));
        setWrong(!remove && !usable);
        if (!remove && !usable) return false;
        return (remove ? Promise.resolve(null) : toBase64(file!))
          .then((data) => saveLogo(clientId, { data, reason }))
          .then(onDone);
      }}
    >
      <Field label={s.file} hint={s.fileHint} error={wrong ? s.badFile : undefined}>
        {(attrs) => (
          <input
            {...attrs}
            type="file"
            accept={ACCEPT.join(',')}
            disabled={remove}
            onChange={(e) => {
              setWrong(false);
              setFile(e.target.files?.[0] ?? null);
            }}
          />
        )}
      </Field>
      {current.logo ? (
        <label>
          <input type="checkbox" checked={remove} onChange={(e) => setRemove(e.target.checked)} />{' '}
          {s.remove}
        </label>
      ) : null}
    </ActionDialog>
  );
}
