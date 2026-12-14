/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Cabinet base path for the address on the pairing screen (default "/organization"); set by deploy.sh. */
  readonly VITE_CABINET_BASE_PATH?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
