/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Cabinet base path for the address on the pairing screen (default "/organization"); set by deploy.sh. */
  readonly VITE_CABINET_BASE_PATH?: string;
  /** Superadmin base path (default "/admin"); read by the service worker plugin (process.env at build). */
  readonly VITE_SUPERADMIN_BASE_PATH?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
