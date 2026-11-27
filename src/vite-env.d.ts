/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_POSTGREST_URL?: string;
  readonly VITE_ADMINER_URL?: string;
  readonly VITE_SYNOLOGY_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
