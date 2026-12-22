// Foreign contacts in free text (phishing guard), shared by the mail texts (ADR 0044) and the board footer (ADR 0045).
// Kept free of zod so the player bundle does not pay for it.

/**
 * Free text is a way to put a foreign contact into a mail that comes from the platform (phishing):
 * no address, domain, e-mail or phone in it. The contact of the platform goes in through
 * {{supportContact}} only. Placeholders count as letters (`{{orgName}}.com` is a domain);
 * width forms are folded (NFKC) before looking.
 */
export const CONTACT: readonly [RegExp, string][] = [
  [/https?\s*:|:\s*\/\//, 'адреси сайтів (http://, https://)'],
  [/www\s*\./, 'адреси сайтів (www.)'],
  [/[\p{L}\p{N}-]\.\p{L}{2,}/u, 'назви сайтів (на кшталт name.com)'],
  [/@|＠/, 'адреси пошти (@)'],
  [/\p{Nd}(?:[\s\-().]*\p{Nd}){6,}/u, 'номери телефонів (7 і більше цифр)'],
];

/** True when the text carries a site, a domain, an e-mail address or a phone number (width forms folded). */
export function hasForeignContact(text: string): boolean {
  const folded = text.normalize('NFKC').toLowerCase();
  return CONTACT.some(([re]) => re.test(folded));
}
