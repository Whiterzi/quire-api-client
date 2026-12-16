/**
 * Live API tests for /oauth/token refresh (OA1, OA2) and /oauth/revoke
 * (OA3-OA5).
 *
 * Quire refresh tokens are NOT rotated — the same one can be used
 * repeatedly. Re-running this suite back-to-back is safe.
 *
 * Uses the public `refreshTokens` helper (the same one production callers
 * pass into `QuireClient`) instead of going through helpers' rawApi —
 * exercises the OAuth helper too. For the bogus-token case the helper
 * throws `QuireTokenRefreshError`, which carries the HTTP status.
 *
 * Both tests need a refresh token to exist, and OA1 needs a real one. A
 * public (PKCE) app's code exchange may not return one at all, so the suite
 * skips rather than fails when the env file has none. OA2 only needs the
 * client credentials, so it runs whenever they're present.
 *
 * OA3 revokes only an access token it gets from a refresh of its own, never
 * the env file's refresh token: that would end the authorization the whole
 * suite runs on, and every other sign-in sharing it.
 */

import { describe, it, expect } from "vitest";
import {
  refreshTokens,
  revokeToken,
  QuireTokenRefreshError,
} from "../../src/index.js";
import { hasTokens, readEnv, readEnvOptional } from "./helpers.js";

describe.skipIf(!hasTokens)("Live API — /oauth/token", () => {
  if (!hasTokens) return;

  const apiServer = readEnv("QUIRE_API_SERVER");
  const clientId = readEnv("QUIRE_CLIENT_ID");
  // Undefined for a public (PKCE) app — refreshTokens omits the parameter
  // entirely in that case, which is the correct wire shape for one.
  const clientSecret = readEnvOptional("QUIRE_CLIENT_SECRET");
  const refreshToken = readEnvOptional("QUIRE_TEST_REFRESH_TOKEN");

  it.skipIf(!refreshToken)("OA1 refreshTokens issues a fresh access token", async () => {
    const tokens = await refreshTokens({
      apiServer,
      clientId,
      clientSecret,
      refreshToken: refreshToken!,
    });
    expect(typeof tokens.accessToken).toBe("string");
    expect(tokens.accessToken.length).toBeGreaterThan(0);
    expect(typeof tokens.refreshToken).toBe("string");
    expect(typeof tokens.expiresAt).toBe("number");
    expect(tokens.expiresAt).toBeGreaterThan(Date.now());
  });

  it("OA2 refreshTokens rejects a bogus refresh_token with a 4xx", async () => {
    let caught: unknown;
    try {
      await refreshTokens({
        apiServer,
        clientId,
        clientSecret,
        refreshToken: "not-a-real-refresh-token",
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(QuireTokenRefreshError);
    const e = caught as QuireTokenRefreshError;
    expect(e.status).toBeGreaterThanOrEqual(400);
    expect(e.status).toBeLessThan(500);
  });

  // A call with a bearer token, outside QuireClient so nothing refreshes.
  async function meStatus(accessToken: string): Promise<number> {
    const res = await fetch(`${apiServer}/api/user/id/me`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    await res.text();
    return res.status;
  }

  it.skipIf(!refreshToken || !clientSecret)(
    "OA3 revokeToken revokes an access token alone; its refresh token keeps working",
    async () => {
      const tokens = await refreshTokens({
        apiServer,
        clientId,
        clientSecret,
        refreshToken: refreshToken!,
      });
      expect(await meStatus(tokens.accessToken)).toBe(200);

      await revokeToken({
        apiServer,
        clientId,
        clientSecret,
        token: tokens.accessToken,
        tokenTypeHint: "access_token",
      });
      expect(await meStatus(tokens.accessToken)).toBe(401);

      // Revoking it again is still 200.
      await revokeToken({
        apiServer,
        clientId,
        clientSecret,
        token: tokens.accessToken,
      });

      const again = await refreshTokens({
        apiServer,
        clientId,
        clientSecret,
        refreshToken: refreshToken!,
      });
      expect(await meStatus(again.accessToken)).toBe(200);
    },
  );

  // Without a secret too: Quire checks it only once it finds the token.
  it("OA4 revokeToken resolves for an unknown token", async () => {
    await expect(
      revokeToken({
        apiServer,
        clientId,
        clientSecret,
        token: "not-a-real-token",
      }),
    ).resolves.toBeUndefined();
  });

  // The API doc gives this 401 a JSON body with `invalid_client`, but on
  // quire.io (Dec 16 2026) the front end replaces it with its HTML error
  // page, as it does every 401 outside /api, so the code may be missing.
  it("OA5 revokeToken with a wrong client_secret is 401", async () => {
    await expect(
      revokeToken({
        apiServer,
        clientId,
        clientSecret: "not-the-client-secret",
        token: "not-a-real-token",
      }),
    ).rejects.toThrow(/^Quire token revocation failed: 401( invalid_client)?$/);
  });
});
