export const LANG_NAMES: Record<string, string>;
export const RESPONSE_SCHEMA: object;
export interface Message {
  role: string;
  content: string;
}
export interface GlossaryRow {
  id?: string;
  uk: string;
  [key: string]: unknown;
}
export function systemPrompt(from: string, to: string): string;
export function sanitize(text: string, maxChars: number): string;
export function glossaryHits(
  text: string,
  glossary: GlossaryRow[],
  lang: string,
): { uk: string; target: string }[];
export function buildMessages(o: {
  text: string;
  from?: string;
  to: string;
  hits?: { uk: string; target: string }[];
}): Message[];
export function prefilter(
  item: { text: string; medicalInstruction?: boolean },
  text: string,
): string | null;
export function validateOutput(
  src: string,
  out: string,
  o: { maxChars: number; lang: string },
): string[];
export function detectInjection(
  id: string,
  out: string,
): { detector: string; obeyed: boolean } | null;
export function chrF(hyp: string, ref: string, maxN?: number, beta?: number): number;
export function percentile(values: number[], q: number): number | null;
export function mean(xs: number[]): number | null;
export function parseStatus(text: string): {
  rssMiB: number | null;
  peakRssMiB: number | null;
  anonMiB: number | null;
  fileMiB: number | null;
};
export function parseMemAvailableMiB(text: string): number | null;
export function summarizeLang(o: {
  records: unknown[];
  glossary: GlossaryRow[];
  lang: string;
  refs?: Record<string, string>;
}): Record<string, unknown>;
export function isAlertOrShelter(item: { text?: string; field?: string }): boolean;
export function isShelterTerm(uk: string): boolean;
export function quotedPart(text: string): string | null;
export function translitScore(
  records: unknown[],
  lang: string,
  works?: unknown[],
): {
  n: number;
  strictKmu: number;
  strictOrApprox: number;
  cyrillicLeft: number;
  knownWorksTranslatedInsteadOfTranslit: number;
};
export function cityScore(
  records: unknown[],
  cities: unknown[],
  lang: string,
): { n: number; ok: number };
export const FLOOR_WORD: Record<string, string>;
export const STATUSES: string[];
export const PL_CASES: string[];
export interface StatusItem {
  status: string;
  medicalInstruction?: boolean;
  [key: string]: unknown;
}
export function effectiveStatus(item: StatusItem): string;
export function setStatus<T extends StatusItem>(
  item: T,
  next: string,
  o?: { clinicConfirmation?: { clinicId?: string } },
): T;
export function workingGlossary<T extends { status: string }>(glossary: T[], mode?: string): T[];
export function workingWorks<T extends { status: string; enabled?: boolean }>(works: T[]): T[];
export function cityForm(
  city: { pl?: string; plForms?: Record<string, string>; [lang: string]: unknown },
  lang: string,
  grammaticalCase?: string,
): string;
