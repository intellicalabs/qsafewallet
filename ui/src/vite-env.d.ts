/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_ACCOUNT?: string;
  readonly VITE_RPC_URL?: string;
  readonly VITE_MIRROR_URL?: string;
  readonly VITE_SEPOLIA_RPC_URL?: string;
  readonly VITE_ENS_NAME?: string;
  readonly VITE_AUDIT_TOPIC_ID?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
