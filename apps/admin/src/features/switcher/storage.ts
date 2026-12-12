import type { Selection } from './api.js';

const key = (userId: string) => `medtablo.switcher.${userId}`;

/**
 * Per tab (sessionStorage), so a choice does not outlive the signed-in session; and per user.
 * Only a hint: the storage may be blocked, edited or stale, so it is parsed defensively. */
export function loadSelection(userId: string): { productCode?: string; branchId?: string } {
  try {
    const raw: unknown = JSON.parse(window.sessionStorage.getItem(key(userId)) ?? 'null');
    if (typeof raw !== 'object' || raw === null) return {};
    const { productCode, branchId } = raw as Record<string, unknown>;
    return {
      ...(typeof productCode === 'string' && productCode.length <= 64 ? { productCode } : {}),
      ...(typeof branchId === 'string' && branchId.length <= 64 ? { branchId } : {}),
    };
  } catch {
    return {};
  }
}

export function saveSelection(userId: string, selection: Selection): void {
  try {
    window.sessionStorage.setItem(key(userId), JSON.stringify(selection));
  } catch {
    // Blocked storage: the choice lives until the page is closed.
  }
}
