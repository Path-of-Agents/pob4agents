// SPDX-License-Identifier: GPL-3.0-only
import type { AuthMiddleware } from "../auth.js";
import type { ExtraHttpRouteHandler } from "../http/server.js";
import type { ResolveCimdClientOptions } from "./cimd.js";
import type { OAuthServerConfig } from "./config.js";
import { createOAuthBearerMiddleware } from "./middleware.js";
import { createOAuthRouteHandler } from "./routes.js";
import { OAuthStore } from "./store.js";
import {
  createGitHubUpstreamProvider,
  createGoogleUpstreamProvider,
  type UpstreamOAuthProvider,
  type UpstreamProviderEndpointOverrides,
  type UpstreamProviderName,
} from "./upstream.js";

export interface CreateOAuthRuntimeOptions {
  readonly dataDir: string;
  readonly oauthConfig: OAuthServerConfig;
  readonly dbPath?: string | undefined;
  readonly githubOverrides?: UpstreamProviderEndpointOverrides | undefined;
  readonly googleOverrides?: UpstreamProviderEndpointOverrides | undefined;
  readonly cimdOptions?: Omit<ResolveCimdClientOptions, "store"> | undefined;
  readonly nowProvider?: (() => number) | undefined;
}

export interface OAuthRuntime {
  readonly store: OAuthStore;
  readonly authenticateRequest: AuthMiddleware;
  readonly extraRoutes: ExtraHttpRouteHandler;
  readonly providers: ReadonlyMap<UpstreamProviderName, UpstreamOAuthProvider>;
  close(): void;
}

/**
 * Assemble the complete Slice 3 OAuth 2.1 runtime (`OAuthStore` + Bearer middleware +
 * RFC 9728 / 8414 / 7591 / CIMD / GitHub & Google routes) ready to plug directly into
 * `startMcpHttpServer`.
 */
export function createOAuthRuntime(options: CreateOAuthRuntimeOptions): OAuthRuntime {
  const { oauthConfig } = options;
  const store = new OAuthStore({
    dataDir: options.dataDir,
    dbPath: options.dbPath,
    maxDcrClients: oauthConfig.maxDcrClients,
  });

  const providers = new Map<UpstreamProviderName, UpstreamOAuthProvider>();
  if (oauthConfig.github !== undefined) {
    providers.set(
      "github",
      createGitHubUpstreamProvider(oauthConfig.github, options.githubOverrides),
    );
  }
  if (oauthConfig.google !== undefined) {
    providers.set(
      "google",
      createGoogleUpstreamProvider(oauthConfig.google, options.googleOverrides),
    );
  }

  const authenticateRequest = createOAuthBearerMiddleware(oauthConfig, store, options.nowProvider);
  const extraRoutes = createOAuthRouteHandler({
    config: oauthConfig,
    store,
    providers,
    cimdOptions: options.cimdOptions,
    nowProvider: options.nowProvider,
  });

  return {
    store,
    authenticateRequest,
    extraRoutes,
    providers,
    close(): void {
      store.close();
    },
  };
}
