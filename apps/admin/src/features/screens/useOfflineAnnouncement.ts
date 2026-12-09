import { useEffect, useRef, useState } from 'react';
import type { Screen } from '@medtablo/shared';
import { tf } from '../../i18n/uk.js';
import { offlineIds } from './labels.js';

/** Count line shown to everyone: "Онлайн: 1 з 3" (+ the offline names when there are any). */
export function summaryText(items: Screen[]): string {
  const paired = items.filter((s) => s.paired);
  const online = paired.filter((s) => s.status === 'online').length;
  const names = paired.filter((s) => s.status === 'offline').map((s) => s.name);
  return names.length === 0
    ? tf('screens.summary', { online, total: paired.length })
    : tf('screens.summaryOffline', { online, total: paired.length, names: names.join(', ') });
}

/**
 * Text for a polite live region that changes ONLY when a screen goes offline or comes back, so a
 * poll every 20 s that brings nothing new is silent. The first load is not announced (the user
 * is looking at the list). A screen that merely disappeared from the list (disconnected here or
 * by someone else) is not "back online": that has its own announcement, and this one must not
 * talk over it.
 */
export function useOfflineAnnouncement(items: Screen[] | undefined): string {
  const [text, setText] = useState('');
  const last = useRef<string[] | null>(null);
  const latest = useRef(items);
  latest.current = items;
  const key = items ? offlineIds(items).join(',') : null;

  useEffect(() => {
    const items = latest.current;
    if (!items || key === null) return;
    const now = offlineIds(items);
    const before = last.current;
    last.current = now;
    if (before === null || before.join(',') === key) return;
    const present = new Set(items.map((s) => s.id));
    const wentOffline = now.some((id) => !before.includes(id));
    const cameBack = before.some((id) => !now.includes(id) && present.has(id));
    if (!wentOffline && !cameBack) return;
    setText(summaryText(items));
  }, [key]);

  return text;
}
