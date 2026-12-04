/**
 * Ukrainian -> Latin transliteration of personal names, Resolution of the Cabinet of Ministers of
 * Ukraine No. 55 of 27.01.2010 (the passport system). Pure, no dependencies, tiny: the admin uses
 * it; the player must NOT import it (keeps the board bundle small).
 *
 * Rules:
 *  - letter table; the soft sign and apostrophes (' U+2019 U+02BC) next to Cyrillic letters are dropped;
 *  - є, ї, й, ю, я are ye, yi, y, yu, ya at the START of a word, ie, i, i, iu, ia elsewhere
 *    (a word starts after anything that is not a letter or an in-word apostrophe: space, hyphen,
 *    digit, dot; so every part of a hyphenated name starts a word);
 *  - "зг" is "zgh" (so that it is not read as "zh");
 *  - case follows the source letter: an upper-case letter gives a capital first letter of its
 *    Latin output ("Щ" -> "Shch"); a word of two or more letters that are all upper-case stays
 *    all upper-case ("ЩЕРБИНА" -> "SHCHERBYNA");
 *  - text that is not Ukrainian Cyrillic (Latin, digits, punctuation, whitespace, an apostrophe
 *    that touches no Cyrillic letter, as in "O'Brien") is left as is. The result is NFC.
 *
 * Not in the Ukrainian alphabet, so outside the resolution; mapped sensibly (documented choice):
 * ё -> yo, ы -> y, э -> e, ъ -> dropped (like the soft sign), ў -> u. Any other Cyrillic letter
 * (Serbian, Kazakh, ...) passes through unchanged.
 */

const TABLE: Readonly<Record<string, string>> = {
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'h',
  ґ: 'g',
  д: 'd',
  е: 'e',
  є: 'ie',
  ж: 'zh',
  з: 'z',
  и: 'y',
  і: 'i',
  ї: 'i',
  й: 'i',
  к: 'k',
  л: 'l',
  м: 'm',
  н: 'n',
  о: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  у: 'u',
  ф: 'f',
  х: 'kh',
  ц: 'ts',
  ч: 'ch',
  ш: 'sh',
  щ: 'shch',
  ь: '',
  ю: 'iu',
  я: 'ia',
  // outside the Ukrainian alphabet
  ё: 'yo',
  ы: 'y',
  э: 'e',
  ъ: '',
  ў: 'u',
};

/** Spelling at the start of a word. */
const INITIAL: Readonly<Record<string, string>> = { є: 'ye', ї: 'yi', й: 'y', ю: 'yu', я: 'ya' };

/** A run of Cyrillic letters; apostrophes touching it belong to it (they are dropped). */
const WORD =
  /['\u2019\u02BC]*[\u0400-\u04FF]+(?:['\u2019\u02BC]+[\u0400-\u04FF]+)*['\u2019\u02BC]*/g;
const APOSTROPHE = /['’ʼ]/;

const isUpper = (ch: string): boolean => ch !== ch.toLowerCase();
const hasCase = (ch: string): boolean => ch !== ch.toLowerCase() || ch !== ch.toUpperCase();

function word(w: string): string {
  const letters = [...w].filter((ch) => !APOSTROPHE.test(ch));
  const cased = letters.filter(hasCase);
  const allCaps = cased.length >= 2 && cased.every(isUpper);
  let out = '';
  let prev = ''; // previous letter, lower-case, apostrophes skipped
  for (const ch of letters) {
    const low = ch.toLowerCase();
    let latin: string;
    if (low === 'г' && prev === 'з') latin = 'gh';
    else if (prev === '' && INITIAL[low] !== undefined) latin = INITIAL[low];
    else latin = TABLE[low] ?? ch;
    if (TABLE[low] === undefined) {
      out += ch; // unknown Cyrillic letter: untouched
    } else if (isUpper(ch)) {
      out += allCaps ? latin.toUpperCase() : latin.charAt(0).toUpperCase() + latin.slice(1);
    } else {
      out += latin;
    }
    prev = low;
  }
  return out;
}

/** Transliterates every Ukrainian word of `text`; everything else is kept. Never throws. */
export function translit(text: string): string {
  return String(text).normalize('NFC').replace(WORD, word);
}

/**
 * A full name ready to store as a translation: transliterated, runs of whitespace collapsed to one
 * space, trimmed. Empty in, empty out.
 */
export function transliterateName(name: string): string {
  return translit(name).replace(/\s+/g, ' ').trim();
}
