// Same renderer as the cabinet (apps/admin/src/ui/KbBody.tsx): kept as two small copies because the shared package has no React.
// The text of a help article (ADR 0047): the blocks of parseKb() become React elements. There is no
// HTML anywhere, so a typed tag is shown as text; a link is https only and opens in a new tab.
import { parseKb, type KbBlock, type KbInline } from '@medtablo/shared';
import { Fragment } from 'react';
import { t } from '../i18n/uk.js';
import styles from './KbBody.module.css';

const hostOf = (href: string): string => {
  try {
    return new URL(href).hostname;
  } catch {
    return '';
  }
};

function Inline({ parts }: { parts: KbInline[] }) {
  return (
    <>
      {parts.map((p, i) => {
        if (p.type === 'bold') return <strong key={i}>{p.text}</strong>;
        if (p.type === 'link') {
          return (
            <Fragment key={i}>
              <a href={p.href} target="_blank" rel="noopener noreferrer">
                {p.text}
                <span className={styles.srOnly}> {t('kb.newTab')}</span>
              </a>
              {/* The visible address: an article of the team must not hide where a link leads. */}
              <span> ({hostOf(p.href)})</span>
            </Fragment>
          );
        }
        return <Fragment key={i}>{p.text}</Fragment>;
      })}
    </>
  );
}

const HEADINGS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const;

function Block({ block, base }: { block: KbBlock; base: number }) {
  if (block.type === 'heading') {
    // `base` is the level of a `##` heading: right below the title above the text.
    const Tag = HEADINGS[Math.min(5, base - 1 + (block.level - 2))]!;
    return (
      <Tag>
        <Inline parts={block.inlines} />
      </Tag>
    );
  }
  if (block.type === 'list') {
    const Tag = block.ordered ? 'ol' : 'ul';
    return (
      <Tag>
        {block.items.map((item, i) => (
          <li key={i}>
            <Inline parts={item} />
          </li>
        ))}
      </Tag>
    );
  }
  return (
    <p>
      <Inline parts={block.inlines} />
    </p>
  );
}

export function KbBody({ text, headingBase = 3 }: { text: string; headingBase?: number }) {
  return (
    <>
      {parseKb(text).map((block, i) => (
        <Block key={i} block={block} base={headingBase} />
      ))}
    </>
  );
}
