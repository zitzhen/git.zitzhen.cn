import type { SessionData } from "./session";

export interface Env {
  ASSETS?: Fetcher;
  UPLOADS?: R2Bucket;
  GITHUB_OWNER?: string;
  SITE_NAME?: string;
  R2_PUBLIC_ORIGIN?: string;
  R2_REPO_IMAGE_CACHE?: string | boolean;
  R2_REPO_IMAGE_CACHE_PREFIX?: string;
  R2_REPO_IMAGE_CACHE_MAX_BYTES?: string | number;
  R2_REPO_IMAGE_CACHE_REVALIDATE_SECONDS?: string | number;
  R2_REPO_IMAGE_CACHE_GH_ASSETS?: string | boolean;
  APP_ORIGIN?: string;
  GITHUB_APP_CLIENT_ID?: string;
  GITHUB_APP_CLIENT_SECRET?: string;
  GITHUB_PUBLIC_READ_TOKEN?: string;
  SESSION_SECRET?: string;
}

export interface AppVariables {
  session: SessionData | null;
}

export type AppEnv = {
  Bindings: Env;
  Variables: AppVariables;
};
