import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { exchangeCode, refreshTokens, revokeToken } from "../oauth.js";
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

describe("revokeToken", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function sentForm(): URLSearchParams {
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    return init.body as URLSearchParams;
  }

  it("posts the token and the client credentials to /oauth/revoke", async () => {
    // Quire answers 200 with an empty body, even for an unknown token.
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 200 }));

    await expect(
      revokeToken({
        apiServer: "https://quire.io/",
        clientId: "client",
        clientSecret: "secret",
        token: "refresh",
        tokenTypeHint: "refresh_token",
      }),
    ).resolves.toBeUndefined();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://quire.io/oauth/revoke");
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({
      "Content-Type": "application/x-www-form-urlencoded",
    });
    expect(Object.fromEntries(sentForm())).toEqual({
      token: "refresh",
      client_id: "client",
      client_secret: "secret",
      token_type_hint: "refresh_token",
    });
  });

  it("leaves out client_secret and token_type_hint when not given", async () => {
    // A public (PKCE) client revokes its access token with client_id alone.
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 200 }));

    await revokeToken({
      apiServer: "https://quire.io",
      clientId: "client",
      token: "access",
    });

    expect(Object.fromEntries(sentForm())).toEqual({
      token: "access",
      client_id: "client",
    });
  });

  it("throws with the OAuth error code on a 401", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: "invalid_client",
          error_description:
            "The 'client_id' and 'client_secret' must authorize the app.",
        }),
        { status: 401, headers: { "content-type": "application/json" } },
      ),
    );

    await expect(
      revokeToken({
        apiServer: "https://quire.io",
        clientId: "client",
        clientSecret: "wrong",
        token: "refresh",
      }),
    ).rejects.toThrow("Quire token revocation failed: 401 invalid_client");
  });

  it("throws with the status alone when the body isn't an OAuth error", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response("<!DOCTYPE html><html>...</html>", {
        status: 403,
        headers: { "content-type": "text/html" },
      }),
    );

    const err = await revokeToken({
      apiServer: "https://quire.io",
      clientId: "client",
      clientSecret: "secret",
      token: "refresh",
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe("Quire token revocation failed: 403");
  });

  it("passes the signal to fetch", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 200 }));
    const controller = new AbortController();

    await revokeToken({
      apiServer: "https://quire.io",
      clientId: "client",
      token: "access",
      signal: controller.signal,
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.signal).toBe(controller.signal);
  });

  it("rejects with the signal's reason when the signal aborts", async () => {
    // Like Node's fetch: pending until the signal aborts, then rejecting with
    // its reason.
    fetchMock.mockImplementationOnce(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal!.addEventListener("abort", () =>
            reject(init.signal!.reason),
          );
        }),
    );
    const controller = new AbortController();
    // What AbortSignal.timeout() aborts with.
    const reason = new DOMException(
      "The operation was aborted due to timeout",
      "TimeoutError",
    );

    const revoking = revokeToken({
      apiServer: "https://quire.io",
      clientId: "client",
      token: "access",
      signal: controller.signal,
    });
    controller.abort(reason);

    await expect(revoking).rejects.toBe(reason);
  });
});

describe("exchangeCode / refreshTokens signal", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn().mockImplementation(async () =>
      new Response(
        JSON.stringify({ access_token: "a", refresh_token: "r", expires_in: 3600 }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const exchangeOptions = {
    apiServer: "https://quire.io",
    clientId: "client",
    code: "code",
    redirectUri: "https://example.com/callback",
  };

  it("passes the signal to fetch", async () => {
    const { signal } = new AbortController();

    await exchangeCode({ ...exchangeOptions, signal });
    await refreshTokens({ ...options, signal });

    for (const [, init] of fetchMock.mock.calls as [string, RequestInit][]) {
      expect(init.signal).toBe(signal);
    }
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("refreshTokens rejects with the reason when aborted while reading an error body", async () => {
    const controller = new AbortController();
    const reason = new DOMException("timed out", "TimeoutError");
    fetchMock.mockImplementation(async () =>
      new Response(
        new ReadableStream({
          pull(stream) {
            controller.abort(reason);
            stream.error(reason);
          },
        }),
        { status: 400, headers: { "content-type": "application/json" } },
      ),
    );

    await expect(
      refreshTokens({ ...options, signal: controller.signal }),
    ).rejects.toBe(reason);
  });

  it("rejects with the signal's reason, not a QuireTokenRefreshError", async () => {
    fetchMock.mockImplementation(async (_url: string, init: RequestInit) => {
      init.signal!.throwIfAborted();
    });
    const reason = new DOMException("timed out", "TimeoutError");
    const signal = AbortSignal.abort(reason);

    await expect(exchangeCode({ ...exchangeOptions, signal })).rejects.toBe(reason);
    await expect(refreshTokens({ ...options, signal })).rejects.toBe(reason);
  });
});
