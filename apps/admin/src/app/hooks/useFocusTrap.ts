import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE =
  'button, input, [href], select, textarea, [tabindex]:not([tabindex="-1"]), [role="region"][tabindex]';

interface Options {
  /** True while a nested dialog owns the keyboard: Tab and Esc are ignored here. */
  paused?: boolean;
  /** Esc pressed while enabled. */
  onEscape?: () => void;
  /** Element to focus first; defaults to the container itself (it has tabIndex -1). */
  initialFocus?: RefObject<HTMLElement | null>;
  /** Give the focus back to the element that had it before the dialog opened. */
  restoreFocus?: boolean;
}

/** Makes everything outside the dialog's branch of the DOM `inert`; returns the undo function. */
function inertBackground(dialog: HTMLElement): () => void {
  const changed: HTMLElement[] = [];
  let node: HTMLElement | null = dialog;
  while (node && node !== document.body) {
    const parent: HTMLElement | null = node.parentElement;
    if (!parent) break;
    for (const sibling of Array.from(parent.children)) {
      if (sibling === node || !(sibling instanceof HTMLElement)) continue;
      if (sibling.tagName === 'SCRIPT' || sibling.hasAttribute('inert')) continue;
      sibling.setAttribute('inert', '');
      changed.push(sibling);
    }
    node = parent;
  }
  return () => changed.forEach((el) => el.removeAttribute('inert'));
}

/**
 * Modal behaviour shared by the dialogs: initial focus, Tab / Shift+Tab kept inside (also when
 * the focus sits on the dialog container itself), Esc, the page behind made `inert` where
 * supported, focus returned to the opener on close.
 */
export function useFocusTrap(ref: RefObject<HTMLElement | null>, options: Options = {}): void {
  const opts = useRef(options);
  opts.current = options;

  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    const opener = document.activeElement as HTMLElement | null;
    (opts.current.initialFocus?.current ?? root).focus();
    const undoInert = inertBackground(root);

    // On the document, so Esc and the Tab trap work wherever the focus happens to be.
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (opts.current.paused) return;
      if (e.key === 'Escape') {
        e.stopPropagation();
        opts.current.onEscape?.();
        return;
      }
      if (e.key !== 'Tab') return;
      const items = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (el) => !el.hasAttribute('disabled'),
      );
      const first = items[0];
      const last = items[items.length - 1];
      if (!first || !last) {
        e.preventDefault();
        return;
      }
      const active = document.activeElement;
      // The container itself counts as "outside the list": Tab -> first, Shift+Tab -> last.
      if (!root.contains(active) || active === root) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      undoInert();
      if (opts.current.restoreFocus !== false && opener?.isConnected) opener.focus();
    };
  }, [ref]);
}
