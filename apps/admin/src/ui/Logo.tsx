/** Hospital cross in a circle (as on the prototype board). Decorative: the name is next to it. */
export function Logo({ size = 36 }: { size?: number }) {
  return (
    <svg viewBox="0 0 40 40" width={size} height={size} aria-hidden="true" focusable="false">
      <circle cx="20" cy="20" r="19" fill="var(--acc)" />
      <path d="M16 8h8v8h8v8h-8v8h-8v-8H8v-8h8z" fill="#fff" />
    </svg>
  );
}
