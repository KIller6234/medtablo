import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import type { Doctor } from '@medtablo/shared';
import {
  emptyForm,
  formFromDoctor,
  parseForm,
  type DoctorForm,
  type FieldErrors,
  type FieldKey,
  type ParsedForm,
} from './form.js';

interface Options {
  doctor: Doctor | undefined;
  defaultFloorId: string;
  /** Resolves with a user-facing error message, or null on success. */
  onSubmit: (parsed: Extract<ParsedForm, { ok: true }>) => Promise<string | null>;
  onCancel: () => void;
}

/** State, validation and keyboard handling of one doctor's edit panel. */
export function useDoctorEditForm({ doctor, defaultFloorId, onSubmit, onCancel }: Options) {
  const [form, setForm] = useState<DoctorForm>(() =>
    doctor ? formFromDoctor(doctor) : emptyForm(defaultFloorId),
  );
  const [errors, setErrors] = useState<FieldErrors>({});
  const [serverError, setServerError] = useState<string | null>(null);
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

  const set = <K extends keyof DoctorForm>(key: K, value: DoctorForm[K]) =>
    setForm((f) => ({ ...f, [key]: value }));
  const setHours = (index: number, value: string) =>
    setForm((f) => ({ ...f, hours: f.hours.map((h, j) => (j === index ? value : h)) }));

  async function submit() {
    if (saving) return;
    setServerError(null);
    const parsed = parseForm(form, doctor);
    if (!parsed.ok) {
      focusInvalid.current = true;
      setErrors(parsed.errors);
      return;
    }
    setErrors({});
    setSaving(true);
    const message = await onSubmit(parsed);
    // On success the parent unmounts the panel; only a failure keeps it open.
    if (message) {
      setSaving(false);
      setServerError(message);
    }
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      if (!saving) onCancel();
    } else if (e.key === 'Enter' && e.target instanceof HTMLInputElement) {
      e.preventDefault();
      void submit();
    }
  }

  const messages = [...new Set(Object.values(errors))];
  if (serverError) messages.push(serverError);
  const fieldId = (key: FieldKey | 'isOff') => `${baseId}${key}`;

  return { form, errors, messages, saving, panelRef, set, setHours, submit, onKeyDown, fieldId };
}
