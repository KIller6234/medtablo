// A tiny, safe markup for the knowledge base (ADR 0047). The text becomes a list of blocks; a
// component renders them as React elements, so nothing here (or there) ever produces HTML.
//   # Title / ## Title      heading (level 2)      ### Title   heading (level 3)
//   - item / * item          bulleted list          1. item     numbered list
//   **bold**                 bold                   [text](https://address)   link
// A link with any other scheme (javascript:, data:, http:) is shown as plain text.
export type KbInline =
  | { type: 'text'; text: string }
  | { type: 'bold'; text: string }
  | { type: 'link'; text: string; href: string };

export type KbBlock =
  | { type: 'heading'; level: 2 | 3; inlines: KbInline[] }
  | { type: 'paragraph'; inlines: KbInline[] }
  | { type: 'list'; ordered: boolean; items: KbInline[][] };

const LINK_MAX = 500;
const TOKEN = /\*\*([^*\n]+?)\*\*|\[([^\]\n]+)\]\(([^)\s]+)\)/g;

/** The address of a link, or null: https only, no credentials, bounded length. */
export function safeHttpsUrl(raw: string): string | null {
  if (raw.length > LINK_MAX) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password || !url.hostname) return null;
    return url.href;
  } catch {
    return null;
  }
}

export function parseInline(text: string): KbInline[] {
  const out: KbInline[] = [];
  let last = 0;
  const push = (value: string) => {
    if (!value) return;
    const prev = out[out.length - 1];
    if (prev?.type === 'text') prev.text += value;
    else out.push({ type: 'text', text: value });
  };
  for (const m of text.matchAll(TOKEN)) {
    push(text.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[1] !== undefined) {
      out.push({ type: 'bold', text: m[1] });
    } else {
      const href = safeHttpsUrl(m[3] ?? '');
      if (href) out.push({ type: 'link', text: m[2] ?? '', href });
      else push(m[0]);
    }
  }
  push(text.slice(last));
  return out;
}

const HEADING = /^(#{1,6})\s+(.+)$/;
const BULLET = /^[-*]\s+(.+)$/;
const NUMBERED = /^\d{1,3}[.)]\s+(.+)$/;

export function parseKb(source: string): KbBlock[] {
  const blocks: KbBlock[] = [];
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length > 0) {
      blocks.push({ type: 'paragraph', inlines: parseInline(paragraph.join(' ')) });
      paragraph = [];
    }
  };
  for (const raw of source.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim();
    if (!line) {
      flush();
      continue;
    }
    const heading = HEADING.exec(line);
    const bullet = BULLET.exec(line);
    const numbered = NUMBERED.exec(line);
    if (heading) {
      flush();
      blocks.push({
        type: 'heading',
        level: (heading[1] ?? '').length >= 3 ? 3 : 2,
        inlines: parseInline(heading[2] ?? ''),
      });
    } else if (bullet || numbered) {
      flush();
      const ordered = numbered !== null && bullet === null;
      const item = parseInline((bullet ?? numbered)?.[1] ?? '');
      const last = blocks[blocks.length - 1];
      if (last?.type === 'list' && last.ordered === ordered) last.items.push(item);
      else blocks.push({ type: 'list', ordered, items: [item] });
    } else {
      paragraph.push(line);
    }
  }
  flush();
  return blocks;
}
