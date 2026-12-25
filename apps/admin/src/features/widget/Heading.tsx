import type { ReactNode } from 'react';

export type HeadingLevel = 2 | 3;

/** A heading of the given level; embedded pages shift their levels down by one. */
export function Heading({
  level,
  id,
  children,
}: {
  level: 2 | 3 | 4;
  id?: string;
  children: ReactNode;
}) {
  if (level === 2) return <h2 id={id}>{children}</h2>;
  if (level === 3) return <h3 id={id}>{children}</h3>;
  return <h4 id={id}>{children}</h4>;
}

/** The level one step deeper than a section heading. */
export const deeper = (level: HeadingLevel): 3 | 4 => (level === 2 ? 3 : 4);
