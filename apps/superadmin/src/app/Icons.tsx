import type { ReactNode } from 'react';
import type { Section } from './sections.js';

const PATHS: Record<Section['id'], ReactNode> = {
  dashboard: (
    <>
      <rect x="3" y="3" width="7" height="9" rx="1" />
      <rect x="14" y="3" width="7" height="5" rx="1" />
      <rect x="14" y="12" width="7" height="9" rx="1" />
      <rect x="3" y="16" width="7" height="5" rx="1" />
    </>
  ),
  clients: (
    <>
      <path d="M3 21V7l7-4 7 4v14" />
      <path d="M17 11h4v10" />
      <path d="M7 9h2M7 13h2M7 17h2M12 9h2M12 13h2M12 17h2" />
    </>
  ),
  products: (
    <>
      <path d="M12 3 3 7.5 12 12l9-4.5L12 3Z" />
      <path d="M3 7.5v9L12 21l9-4.5v-9" />
      <path d="M12 12v9" />
    </>
  ),
  schemas: (
    <>
      <rect x="4" y="3" width="16" height="18" rx="2" />
      <path d="M8 8h8M8 12h8M8 16h5" />
    </>
  ),
  screens: (
    <>
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M8 20h8M12 16v4" />
    </>
  ),
  support: (
    <>
      <path d="M4 5h16v11H9l-5 4V5Z" />
      <path d="M8 9h8M8 12h5" />
    </>
  ),
  kb: (
    <>
      <path d="M5 4h10a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3V4Z" />
      <path d="M5 17a3 3 0 0 1 3-3h10" />
    </>
  ),
  apk: (
    <>
      <path d="M12 3v12" />
      <path d="m7 10 5 5 5-5" />
      <path d="M4 20h16" />
    </>
  ),
  settings: (
    <>
      <path d="M4 7h10M18 7h2M4 17h2M10 17h10" />
      <circle cx="16" cy="7" r="2" />
      <circle cx="8" cy="17" r="2" />
    </>
  ),
  team: (
    <>
      <circle cx="9" cy="8" r="3" />
      <path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6" />
      <path d="M16 5.5a3 3 0 0 1 0 5M18 14.5c1.8.9 3 2.9 3 5.5" />
    </>
  ),
  monitoring: (
    <>
      <path d="M3 12h4l3-8 4 16 3-8h4" />
    </>
  ),
  partners: (
    <>
      <path d="M3 12l4-4 4 3 4-3 6 6-5 5-5-3-3 2-5-6Z" />
      <path d="M7 8 3 12M17 8l4 4" />
    </>
  ),
  'my-clients': (
    <>
      <path d="M3 21V7l7-4 7 4v14" />
      <path d="M7 9h2M7 13h2M7 17h2M12 9h2M12 13h2M12 17h2" />
    </>
  ),
  'my-sales': (
    <>
      <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />
    </>
  ),
  journal: (
    <>
      <path d="M6 3h9l3 3v15H6V3Z" />
      <path d="M9 10h6M9 14h6M9 18h4" />
    </>
  ),
};

/** Decorative: the text next to it is the name. Inline, no icon library. */
export function SectionIcon({ id }: { id: Section['id'] }) {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[id]}
    </svg>
  );
}

export function MenuIcon({ open }: { open: boolean }) {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      aria-hidden="true"
      focusable="false"
    >
      {open ? <path d="M6 6l12 12M18 6 6 18" /> : <path d="M4 7h16M4 12h16M4 17h16" />}
    </svg>
  );
}
