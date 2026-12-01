import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import type { Floor } from '@medtablo/shared';
import {
  emptyForm,
  formFromFloor,
  parseForm,
  type FieldErrors,
  type FieldKey,
  type FloorForm,
  type ParsedForm,
} from './form.js';

/** Failure of a save: a message, and the field it belongs to when the server says so. */
export interface SaveFailure {
  message: string;
  field?: FieldKey;
}

interface Options {
  floor: Floor | undefined;
  /** Resolves with a failure, or null on success. */
  onSubmit: (parsed: Extract<ParsedForm, { ok: true }>) => Promise<SaveFailure | null>;
  onCancel: () => void;
}

/** State, validation and keyboard handling of one floor's edit panel. */
export function useFloorEditForm({ floor, onSubmit, onCancel }: Options) {
  const [form, setForm] = useState<FloorForm>(() => (floor ? formFromFloor(floor) : emptyForm()));
  const [errors, setErrors] = useState<FieldErrors>({});
  /** Server failure that belongs to no field: shown as the summary alert. */
  const [serverMessage, setServerMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const focusInvalid = useRef(false);
  const baseId = useId();

  useEffect(() => {
    panelRef.current?.querySelector<HTMLElement>('[data-first]')?.focus();
  }, []);

  // After a failed validation the first invalid field gets the focus (DOM order).
  useEffect(() => {
    if (!focusInvalid.current) return;
    focusInvalid.current = false;
    panelRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [errors]);

  const set = (key: FieldKey, value: string) => {
    setForm((f) => ({ ...f, [key]: value }));
  };

  async function submit() {
    if (saving) return;
    const parsed = parseForm(form, floor);
    if (!parsed.ok) {
      focusInvalid.current = true;
      setServerMessage(null);
      setErrors(parsed.errors);
      return;
    }
    setErrors({});
    setServerMessage(null);
    setSaving(true);
    const failure = await onSubmit(parsed);
    // On success the parent unmounts the panel; only a failure keeps it open.
    if (failure) {
      setSaving(false);
      if (failure.field) {
        focusInvalid.current = true;
        setErrors({ [failure.field]: failure.message });
      } else {
        setServerMessage(failure.message);
      }
    }
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      if (!saving) onCancel();
    } else if (e.key === 'Enter') {
      const multiline = e.target instanceof HTMLTextAreaElement;
      if (e.target instanceof HTMLInputElement || (multiline && (e.ctrlKey || e.metaKey))) {
        e.preventDefault();
        void submit();
      }
    }
  }

  // One message sits next to its field (aria-describedby + focus) and is not repeated in a
  // summary; the summary alert is for failures without a field and for two or more errors.
  const fieldMessages = [...new Set(Object.values(errors))];
  const messages = serverMessage ? [serverMessage] : fieldMessages.length >= 2 ? fieldMessages : [];
  const fieldId = (key: FieldKey) => `${baseId}${key}`;
  return { form, errors, messages, saving, panelRef, set, submit, onKeyDown, fieldId };
}
