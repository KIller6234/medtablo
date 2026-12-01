// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ConfirmDialog } from './ConfirmDialog.js';

const setup = (over: Partial<Parameters<typeof ConfirmDialog>[0]> = {}) => {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  render(
    <div>
      <button type="button">outside</button>
      <ConfirmDialog
        title="Видалити?"
        text="Текст"
        confirmLabel="Так"
        onConfirm={onConfirm}
        onCancel={onCancel}
        {...over}
      />
    </div>,
  );
  return { onConfirm, onCancel };
};

describe('ConfirmDialog', () => {
  it('cancel label defaults to the common one and can be overridden', () => {
    setup();
    expect(screen.getByRole('button', { name: 'Скасувати' })).toBeTruthy();
  });

  it('uses cancelLabel when given', () => {
    setup({ cancelLabel: 'Ні' });
    expect(screen.getByRole('button', { name: 'Ні' })).toBeTruthy();
  });

  it('Escape works from anywhere on the document', async () => {
    const { onCancel } = setup();
    screen.getByRole('button', { name: 'outside' }).focus();
    await userEvent.keyboard('{Escape}');
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('busy: buttons are aria-disabled (still focusable), clicks and Escape do nothing', async () => {
    const { onConfirm, onCancel } = setup({ busy: true });
    const ok = screen.getByRole('button', { name: 'Так' });
    const cancel = screen.getByRole('button', { name: 'Скасувати' });
    expect(ok.getAttribute('aria-disabled')).toBe('true');
    expect((ok as HTMLButtonElement).disabled).toBe(false);
    expect(document.activeElement).toBe(cancel); // focus is not lost
    await userEvent.click(ok);
    await userEvent.click(cancel);
    await userEvent.keyboard('{Escape}');
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(cancel);
  });

  it('Tab cycles inside the dialog, also from outside it', async () => {
    setup();
    const ok = screen.getByRole('button', { name: 'Так' });
    const cancel = screen.getByRole('button', { name: 'Скасувати' });
    await userEvent.tab();
    expect(document.activeElement).toBe(ok);
    await userEvent.tab();
    expect(document.activeElement).toBe(cancel);
    screen.getByRole('button', { name: 'outside' }).focus();
    await userEvent.tab();
    expect(document.activeElement).toBe(cancel);
  });
});
