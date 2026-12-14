import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { refreshTokens } from "../oauth.js";
import { QuireTokenRefreshError } from "../errors.js";

const options = {
  apiServer: "https://quire.io",
  clientId: "client",
  clientSecret: "secret",
  refreshToken: "refresh",
};

describe("refreshTokens", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function refreshError(): Promise<QuireTokenRefreshError> {
    const err = await refreshTokens(options).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(QuireTokenRefreshError);
    return err as QuireTokenRefreshError;
  }

  it("carries Quire's OAuth error code from a JSON body", async () => {
    // What Quire's /oauth/token answers for a revoked or unknown refresh token.
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: "invalid_grant",
          error_description: "The 'refresh_token' provided was invalid.",
        }),
        { status: 400, headers: { "content-type": "application/json" } },
      ),
    );

    const err = await refreshError();
    expect(err.status).toBe(400);
    expect(err.oauthError).toBe("invalid_grant");
    expect(err.message).toBe("Quire token refresh failed: 400 invalid_grant");
  });

  it("leaves oauthError undefined when the body isn't an OAuth error", async () => {
    // The front end's HTML error page, served while the caller's IP is blocked.
    fetchMock.mockResolvedValueOnce(
      new Response("<!DOCTYPE html><html>...</html>", {
        status: 403,
        headers: { "content-type": "text/html" },
      }),
    );

    const err = await refreshError();
    expect(err.status).toBe(403);
    expect(err.oauthError).toBeUndefined();
    expect(err.message).toBe("Quire token refresh failed: 403");
  });
});
