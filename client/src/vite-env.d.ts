/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** API base path or URL. Default "/api/v1" (same origin; Vercel rewrites /api to the backend). */
  readonly VITE_API_BASE_URL?: string;
}
