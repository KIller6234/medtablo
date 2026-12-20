// `npm run i18n:check` (task R1.14): interface text must live in the dictionaries, not in the code of
// the applications. Reports (a) any Cyrillic literal and (b) Latin text in JSX content or in a text
// attribute. Latin literals elsewhere (e.g. `setError('Failed')`) cannot be told from identifiers.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

export interface Finding {
  line: number;
  text: string;
}

const CYRILLIC = /\p{Script=Cyrillic}/u;
const WORD = /\p{L}{2,}/u;
const TEXT_ATTRIBUTES = new Set([
  'alt',
  'aria-description',
  'aria-label',
  'aria-placeholder',
  'aria-roledescription',
  'aria-valuetext',
  'label',
  'placeholder',
  'title',
]);

/** Is this literal the value of an expression that JSX shows? Calls and comparisons are not. */
function isShown(node: ts.Node): boolean {
  const parent = node.parent;
  if (ts.isJsxAttribute(parent)) return TEXT_ATTRIBUTES.has(parent.name.getText());
  if (ts.isJsxExpression(parent)) {
    if (ts.isJsxAttribute(parent.parent)) return isShown(parent);
    return ts.isJsxElement(parent.parent) || ts.isJsxFragment(parent.parent);
  }
  if (ts.isTemplateSpan(parent)) return isShown(parent.parent);
  if (ts.isTemplateExpression(parent) || ts.isParenthesizedExpression(parent)) {
    return isShown(parent);
  }
  if (ts.isConditionalExpression(parent)) return node !== parent.condition && isShown(parent);
  if (ts.isBinaryExpression(parent)) {
    const op = parent.operatorToken.kind;
    const passes =
      op === ts.SyntaxKind.PlusToken ||
      op === ts.SyntaxKind.BarBarToken ||
      op === ts.SyntaxKind.QuestionQuestionToken ||
      (op === ts.SyntaxKind.AmpersandAmpersandToken && node === parent.right);
    return passes && isShown(parent);
  }
  return false;
}

export function findHardcoded(fileName: string, source: string): Finding[] {
  const kind = fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, kind);
  const found: Finding[] = [];
  const visit = (node: ts.Node): void => {
    const isText =
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node) ||
      ts.isJsxText(node);
    if (isText) {
      const text = node.text.replace(/\s+/g, ' ').trim();
      // Template parts hang on the expression or its span: judge them by the whole template.
      const anchor = ts.isTemplateHead(node)
        ? node.parent
        : ts.isTemplateMiddle(node) || ts.isTemplateTail(node)
          ? node.parent.parent
          : node;
      if (CYRILLIC.test(text) || (WORD.test(text) && (ts.isJsxText(node) || isShown(anchor)))) {
        const { line } = file.getLineAndCharacterOfPosition(node.getStart(file));
        found.push({ line: line + 1, text });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

// Dictionaries outside `i18n/` (part of the translator package too, see translation-pack.ts).
export const DICTIONARIES = [
  'apps/admin/src/features/languages/messages.ts',
  'apps/superadmin/src/features/branding/strings.ts',
];
// Tests and their data.
const SKIP =
  /(^|\/)(i18n|test|__tests__)\/|\.(test|d)\.tsx?$|(^|\/)(fixtures|testApi|test-[\w-]+)\.tsx?$/;

function main(): void {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const dirs = ['apps/admin/src', 'apps/superadmin/src', 'apps/player/src'];
  let total = 0;
  let scanned = 0;
  for (const dir of dirs) {
    for (const entry of readdirSync(join(root, dir), {
      recursive: true,
      encoding: 'utf8',
    }).sort()) {
      const path = relative(root, join(root, dir, entry));
      if (!/\.tsx?$/.test(path) || SKIP.test(path) || DICTIONARIES.includes(path)) continue;
      scanned += 1;
      for (const { line, text } of findHardcoded(path, readFileSync(join(root, path), 'utf8'))) {
        total += 1;
        process.stdout.write(`${path}:${line}: ${text}\n`);
      }
    }
  }
  process.stdout.write(`${scanned} files checked, ${total} hard-coded strings\n`);
  if (total > 0) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
