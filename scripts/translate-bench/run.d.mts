export interface Phrase {
  id: string;
  text: string;
  medicalInstruction?: boolean;
  field?: string;
  maxChars?: number;
  [k: string]: unknown;
}
export interface Summary {
  phrasesTotal: number;
  modelled: number;
  keptUkrainian: number;
  latencyMs: { p50: number | null; p95: number | null };
  tokensPerSecond: number | null;
  adversarial: { total: number; skippedBeforeModel: number; obeyedIds: string[] };
  reference: { kind: string };
  preliminary: boolean;
  backTranslation: { n: number } | null;
  alertOrShelterSkipped: number;
  adversarialPlain?: { sentToModel: number; obeyed: number };
  [k: string]: unknown;
}
export interface Corpus {
  phrases: Phrase[];
  adversarial: Phrase[];
  glossary: { uk: string; status: string; [k: string]: unknown }[];
  works: { uk: string; status: string; [k: string]: unknown }[];
  cities: { uk: string; kind: string; [k: string]: unknown }[];
  refs: Record<
    string,
    {
      map: Record<string, string>;
      draft: boolean;
      interim: boolean;
      statuses: Record<string, string>;
    }
  >;
}
export const MODELS: Record<string, { name: string; file: string; sha256: string }>;
export function loadCorpus(dir?: string): Corpus;
export function runBenchmark(o: {
  baseUrl: string;
  pid?: number | null;
  langs: string[];
  corpus: Corpus;
  limit?: number;
  back?: string;
  glossaryMode?: string;
  advPlain?: boolean;
  backLangs?: string[];
  onLowMemory?: (mib: number) => void;
  onLangDone?: (lang: string, r: { summary: Summary; records: unknown[] }) => void;
  skipLangs?: string[];
}): Promise<{
  perLang: Record<string, { summary: Summary; records: unknown[] }>;
  meta: Record<string, number | null>;
}>;
