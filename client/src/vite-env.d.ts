/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** URL del portal del ERP (RRHH), donde se inicia sesión. Ver client/.env.example */
  readonly VITE_RRHH_PORTAL_URL?: string;
  /** URL pública/embed de Power BI (HTTPS de app.powerbi.com o app.fabric.microsoft.com). Opcional. */
  readonly VITE_POWERBI_EMBED_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
