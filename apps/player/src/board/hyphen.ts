/**
 * Long words in the narrow schedule columns ("Гастроентеролог", "Dermatovenerologist"). The cell
 * first shrinks its font a little (`--n` = the longest word, see styles.css); if the word still does
 * not fit, it may break only at a syllable, with a visible hyphen (a soft hyphen). Browsers have no
 * dependable Ukrainian dictionary for `hyphens: auto`, and `overflow-wrap: anywhere` cut words mid-syllable.
 */
// Letter classes of the algorithm, not board text, so written as code points (player sources hold no
// Cyrillic literals): the vowels а е є и і ї о у ю я ы э ё, Latin ones, and the soft sign ь.
const VOWEL =
  /[\u0430\u0435\u0454\u0438\u0456\u0457\u043e\u0443\u044e\u044f\u044b\u044d\u0451aeiouy\u00e4\u00f6\u00fc]/i;
const SOFT_SIGN = /\u044c/i;
const WORD = /\p{L}+/gu;

/** Break points of one word: V-CV and VC-C, at least 3 letters on each side. */
function breakWord(w: string): string {
  const v = (i: number) => VOWEL.test(w[i]!);
  let out = '';
  let from = 0;
  for (let i = 3; i <= w.length - 3; i++) {
    if (v(i) || SOFT_SIGN.test(w[i]!)) continue;
    if (v(i - 1) ? v(i + 1) : v(i - 2)) {
      out += `${w.slice(from, i)}\u00ad`;
      from = i;
    }
  }
  return out + w.slice(from);
}

export const softHyphens = (text: string, min = 14): string =>
  text.replace(WORD, (w) => (w.length < min ? w : breakWord(w)));

/** Letters of the longest unbreakable part (a space or a hyphen already allows a break). */
export const longestWord = (text: string): number =>
  Math.max(...text.split(/[\s-]+/).map((w) => w.length));
