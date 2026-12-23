/**
 * Quire OAuth helpers.
 *
 * Parametrized so the same functions cover both confidential clients
 * (server-side, send `clientSecret`) and public PKCE clients (CLI /
 * installed apps, send `codeVerifier` and omit `clientSecret`). Pure
 * `fetch` calls — no env reads, no module-level state.
 */

import { QuireTokenRefreshError } from "./errors.js";
import type { QuireTokens } from "./types.js";

export interface ExchangeCodeOptions {
  /** Quire host, e.g. `https://quire.io`. No trailing slash. */
  apiServer: string;
  /** OAuth client_id. */
  clientId: string;
  /**
   * OAuth client_secret. Required for confidential clients; omit for
   * public PKCE clients (and pass `codeVerifier` instead).
   */
  clientSecret?: string;
  /** The `code` from the authorization redirect. */
  code: string;
  /** Must match the redirect_uri used in the authorization request. */
  redirectUri: string;
  /**
   * PKCE code_verifier (RFC 7636). Required for public clients; the
   * `code_challenge` sent in the authorize step is `base64url(sha256(code_verifier))`.
   */
  codeVerifier?: string;
  /** Optional. Passed to `fetch`, as `RevokeTokenOptions.signal`. */
  signal?: AbortSignal;
}

export interface RefreshTokensOptions {
  apiServer: string;
  clientId: string;
  clientSecret?: string;
  refreshToken: string;
  /** Optional. Passed to `fetch`, as `RevokeTokenOptions.signal`. */
  signal?: AbortSignal;
}

export interface RevokeTokenOptions {
  /** Quire host, e.g. `https://quire.io`. No trailing slash. */
  apiServer: string;
  /** OAuth client_id. */
  clientId: string;
  /**
   * OAuth client_secret. Required, except for an access token issued with
   * PKCE, which a public client revokes with its `clientId` alone. A
   * refresh token always needs it.
   */
  clientSecret?: string;
  /** The refresh token or the access token to revoke. */
  token: string;
  /**
   * Optional (RFC 7009 `token_type_hint`). Quire tells the type from the
   * token itself.
   */
  tokenTypeHint?: "refresh_token" | "access_token";
  /**
   * Optional. Passed to `fetch`, to give up on the request, e.g. after a
   * timeout. An aborted signal rejects the call with the signal's reason:
   * a `TimeoutError` from `AbortSignal.timeout(10_000)`, say.
   */
  signal?: AbortSignal;
}

/**
 * Exchange an authorization code for Quire access + refresh tokens.
 * Throws on a non-2xx response (with the body included in the message
 * for diagnostics).
 */
export async function exchangeCode(
  options: ExchangeCodeOptions,
): Promise<QuireTokens> {
  const params: Record<string, string> = {
    grant_type: "authorization_code",
    code: options.code,
    client_id: options.clientId,
    redirect_uri: options.redirectUri,
  };
  if (options.clientSecret !== undefined) {
    params.client_secret = options.clientSecret;
  }
  if (options.codeVerifier !== undefined) {
    params.code_verifier = options.codeVerifier;
  }

  const res = await fetch(
    `${options.apiServer.replace(/\/+$/, "")}/oauth/token`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(params),
      signal: options.signal,
    },
  );

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Quire token exchange failed: ${res.status} ${body}`);
  }

  return parseTokenResponse(res);
}

/**
 * Refresh a Quire access token using a refresh token. Throws
 * `QuireTokenRefreshError` on failure, with the HTTP status and the OAuth
 * `error` code when Quire's body has one, so callers can tell a dead grant
 * (`invalid_grant`) from everything else.
 */
export async function refreshTokens(
  options: RefreshTokensOptions,
): Promise<QuireTokens> {
  const params: Record<string, string> = {
    grant_type: "refresh_token",
    refresh_token: options.refreshToken,
    client_id: options.clientId,
  };
  if (options.clientSecret !== undefined) {
    params.client_secret = options.clientSecret;
  }

  const res = await fetch(
    `${options.apiServer.replace(/\/+$/, "")}/oauth/token`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(params),
      signal: options.signal,
    },
  );

  if (!res.ok) {
    const oauthError = await readOAuthError(res);
    // readOAuthError swallows an abort while it reads the body.
    options.signal?.throwIfAborted();
    throw new QuireTokenRefreshError(res.status, oauthError);
  }

  return parseTokenResponse(res);
}

/**
 * Revoke a refresh token or an access token your app was given
 * (`POST /oauth/revoke`, RFC 7009; Dec 16 2026 server release), e.g. when
 * the user signs out of your app.
 *
 * - A refresh token: the authorization it carries is revoked, with every
 *   organization and project it covers. The access tokens issued from it
 *   stop working too, and the app gets the `token-revocation` webhook event.
 * - An access token: only that one. The refresh token keeps working.
 *
 * A user who authorizes the app again gets the same refresh token (unless
 * the app's scopes changed in between), so every sign-in of that user to the
 * app, such as one per Slack workspace, shares it: revoking it signs out
 * all of them.
 *
 * Resolves once revoked. Quire answers `200` for an unknown or already
 * revoked token too, and for another app's, which it leaves alone. Throws
 * on a non-2xx response: `401` when `clientId` and `clientSecret` don't
 * match, or when the secret is missing for anything but an access token
 * issued with PKCE. The message carries the OAuth error code
 * (`invalid_client`) when the body is Quire's JSON; on quire.io the front end
 * serves its HTML error page for that 401 instead (Dec 16 2026). Rejects
 * with `signal`'s reason once it aborts.
 */
export async function revokeToken(options: RevokeTokenOptions): Promise<void> {
  const params: Record<string, string> = {
    token: options.token,
    client_id: options.clientId,
  };
  if (options.tokenTypeHint !== undefined) {
    params.token_type_hint = options.tokenTypeHint;
  }
  if (options.clientSecret !== undefined) {
    params.client_secret = options.clientSecret;
  }

  const res = await fetch(
    `${options.apiServer.replace(/\/+$/, "")}/oauth/revoke`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(params),
      signal: options.signal,
    },
  );

  if (!res.ok) {
    const error = await readOAuthError(res);
    throw new Error(
      `Quire token revocation failed: ${res.status}${error ? ` ${error}` : ""}`,
    );
  }
  await res.text(); // 200 with an empty body
}

// The RFC 6749 §5.2 `error` code of a failed token request, or undefined
// when the body isn't an OAuth error (e.g. an HTML page from the front end).
async function readOAuthError(res: Response): Promise<string | undefined> {
  try {
    const data: unknown = JSON.parse(await res.text());
    const error = (data as { error?: unknown } | null)?.error;
    return typeof error === "string" ? error : undefined;
  } catch {
    return undefined;
  }
}

async function parseTokenResponse(res: Response): Promise<QuireTokens> {
  const data = (await res.json()) as {
    access_token: string;
    refresh_token: string;
    expires_in: number;
  };
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: Date.now() + data.expires_in * 1000,
  };
}
