/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Origin of spex-server when it is not proxied through the page's own origin. */
  readonly VITE_SPEX_SERVER_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
