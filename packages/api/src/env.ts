export interface Env {
  SOURCE_COMMIT?: string;
  SOURCE_DIRTY?: boolean;
  DB: D1Database;
  EVALUATOR: Fetcher;
  ENVIRONMENT: string;
  GITHUB_CLIENT_ID: string;
  GITHUB_CLIENT_SECRET: string;
  JWT_SECRET: string;
  WEB_APP_URL: string; // Frontend origin for redirects (e.g. http://localhost:3000)
  EVALUATOR_URL?: string; // Local dev: direct HTTP fallback (e.g. http://localhost:8788)
  OPENAI_API_KEY: string;
  OPENAI_MODEL?: string;
  GEMINI_API_KEY: string;
  GEMINI_MODEL?: string;
  ADMIN_API_KEY: string;
  GITHUB_BASE_URL?: string;
  GITHUB_API_BASE_URL?: string;
}
