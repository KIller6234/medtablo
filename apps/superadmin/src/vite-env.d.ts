/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Where the clinic cabinet lives on this origin (ADR 0027); default `/organization`. */
  readonly VITE_CABINET_BASE_PATH?: string;
  /** An extra origin the one-time cabinet link may point to (dev and e2e: the cabinet on its own port). */
  readonly VITE_CABINET_ORIGIN?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
