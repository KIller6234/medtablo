/** 18px stroke icons (decorative: the button carries the accessible name). */
const props = {
  width: 18,
  height: 18,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2.2,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
  focusable: false,
} as const;

export const ArrowUp = () => (
  <svg {...props}>
    <path d="M12 19V5M5 12l7-7 7 7" />
  </svg>
);
export const ArrowDown = () => (
  <svg {...props}>
    <path d="M12 5v14M19 12l-7 7-7-7" />
  </svg>
);
export const Pencil = () => (
  <svg {...props}>
    <path d="M4 20h4L19 9l-4-4L4 16v4zM13 7l4 4" />
  </svg>
);
export const Trash = () => (
  <svg {...props}>
    <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />
  </svg>
);
