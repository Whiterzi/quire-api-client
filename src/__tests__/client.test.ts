import { describe, it, expect, expectTypeOf, vi, beforeEach, afterEach } from "vitest";
import { QuireClient } from "../client.js";
import {
  QuireApiError,
  QuireAuthRevokedError,
  QuireTokenRefreshError,
} from "../errors.js";
import type {
  QuireChat,
  QuireCompactRef,
  QuireCompactTaskItem,
  QuireTask,
} from "../types.js";

const FAR_FUTURE = Date.now() + 60 * 60 * 1000;
const NEAR_EXPIRY = Date.now() + 60 * 1000; // inside the 5-min refresh window

function mkTokens(expiresAt = FAR_FUTURE) {
  return {
    accessToken: "old-access",
    refreshToken: "old-refresh",
    expiresAt,
  };
}

function htmlResponse(status: number): Response {
  return new Response("<!DOCTYPE html><html>...</html>", {
    status,
    headers: { "content-type": "text/html" },
  });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const apiServer = "https://quire.io";

describe("QuireClient auth handling", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let onAuthRevoked: ReturnType<typeof vi.fn>;
  let onTokenRefresh: ReturnType<typeof vi.fn>;
  let refreshTokens: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    onAuthRevoked = vi.fn().mockResolvedValue(undefined);
    onTokenRefresh = vi.fn().mockResolvedValue(undefined);
    refreshTokens = vi.fn();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function mkClient(tokens = mkTokens()) {
    return new QuireClient({
      tokens,
      apiServer,
      refreshTokens,
      onTokenRefresh,
      onAuthRevoked,
    });
  }

  it("returns the response body on a normal 200", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ oid: "u1" }));

    await expect(mkClient().getMe()).resolves.toEqual({ oid: "u1" });
    expect(onAuthRevoked).not.toHaveBeenCalled();
    expect(refreshTokens).not.toHaveBeenCalled();
  });

  it("retries once on 401 after a successful refresh and keeps going", async () => {
    fetchMock
      .mockResolvedValueOnce(htmlResponse(401))
      .mockResolvedValueOnce(jsonResponse({ oid: "u1" }));
    refreshTokens.mockResolvedValueOnce({
      accessToken: "new-access",
      refreshToken: "new-refresh",
      expiresAt: FAR_FUTURE,
    });

    await expect(mkClient().getMe()).resolves.toEqual({ oid: "u1" });

    expect(refreshTokens).toHaveBeenCalledTimes(1);
    expect(refreshTokens).toHaveBeenCalledWith("old-refresh");
    expect(onTokenRefresh).toHaveBeenCalledTimes(1);
    expect(onAuthRevoked).not.toHaveBeenCalled();
    // The retry must use the newly-refreshed access token, not the stale one.
    const retryHeaders = (fetchMock.mock.calls[1]![1] as RequestInit).headers as Record<string, string>;
    expect(retryHeaders.Authorization).toBe("Bearer new-access");
  });

  it("revokes + throws QuireAuthRevokedError when refresh says invalid_grant", async () => {
    fetchMock.mockResolvedValueOnce(htmlResponse(401));
    refreshTokens.mockRejectedValueOnce(new QuireTokenRefreshError(400, "invalid_grant"));

    await expect(mkClient().getMe()).rejects.toBeInstanceOf(QuireAuthRevokedError);

    expect(onAuthRevoked).toHaveBeenCalledTimes(1);
    expect(onTokenRefresh).not.toHaveBeenCalled();
    // Only the original request fires — no retry after the refresh fails.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("revokes when the retry still 401s even though refresh claimed success", async () => {
    fetchMock
      .mockResolvedValueOnce(htmlResponse(401))
      .mockResolvedValueOnce(htmlResponse(401));
    refreshTokens.mockResolvedValueOnce({
      accessToken: "new-access",
      refreshToken: "new-refresh",
      expiresAt: FAR_FUTURE,
    });

    await expect(mkClient().getMe()).rejects.toBeInstanceOf(QuireAuthRevokedError);

    expect(onAuthRevoked).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("revokes on a near-expiry preemptive refresh invalid_grant without hitting the API", async () => {
    refreshTokens.mockRejectedValueOnce(new QuireTokenRefreshError(400, "invalid_grant"));

    await expect(mkClient(mkTokens(NEAR_EXPIRY)).getMe()).rejects.toBeInstanceOf(
      QuireAuthRevokedError,
    );

    expect(onAuthRevoked).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rethrows without revoking when refresh fails with 5xx (transient)", async () => {
    refreshTokens.mockRejectedValueOnce(new QuireTokenRefreshError(503));

    await expect(mkClient(mkTokens(NEAR_EXPIRY)).getMe()).rejects.toBeInstanceOf(
      QuireTokenRefreshError,
    );

    expect(onAuthRevoked).not.toHaveBeenCalled();
  });

  // A 4xx that isn't `invalid_grant` says nothing about the user's grant:
  // the HTML 403 of a blocked IP, the app's own credentials
  // (`invalid_client`), or Quire's `server_error`, which it sends as 400.
  it.each([
    ["an HTML 403 (blocked IP)", new QuireTokenRefreshError(403)],
    ["invalid_client", new QuireTokenRefreshError(400, "invalid_client")],
    ["server_error sent as 400", new QuireTokenRefreshError(400, "server_error")],
  ])("keeps the tokens when refresh fails with %s", async (_label, err) => {
    const warn = vi.fn();
    refreshTokens.mockRejectedValueOnce(err);
    const client = new QuireClient({
      tokens: mkTokens(NEAR_EXPIRY),
      apiServer,
      refreshTokens,
      onTokenRefresh,
      onAuthRevoked,
      logger: { error: () => {}, info: () => {}, warn },
    });

    await expect(client.getMe()).rejects.toBe(err);

    expect(onAuthRevoked).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith("quire token refresh rejected; tokens kept", {
      status: err.status,
      oauthError: err.oauthError ?? null,
    });
    // The same refresh token is tried again on the next call.
    expect(client.getTokens().refreshToken).toBe("old-refresh");
  });

  it("treats a 401 as revoked when no refreshTokens callback is wired up", async () => {
    fetchMock.mockResolvedValueOnce(htmlResponse(401));

    const client = new QuireClient({
      tokens: mkTokens(),
      apiServer,
      onAuthRevoked,
    });

    await expect(client.getMe()).rejects.toBeInstanceOf(QuireAuthRevokedError);
    expect(onAuthRevoked).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("apiServer URL normalization", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse([]));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("strips trailing slashes from apiServer", async () => {
    const client = new QuireClient({
      tokens: mkTokens(),
      apiServer: "https://quire.io///",
    });
    await client.listTasks("oid-p1");
    expect(fetchMock.mock.calls[0]![0]).toBe("https://quire.io/api/task/list/oid-p1");
  });
});

describe("project export endpoints", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function mkClient(): QuireClient {
    return new QuireClient({ tokens: mkTokens(), apiServer });
  }

  it("exportProjectCsv returns the raw body string (no JSON parse)", async () => {
    const csv = "id,name\n1,Hello\n2,\"with, comma\"\n";
    fetchMock.mockResolvedValueOnce(
      new Response(csv, { status: 200, headers: { "content-type": "text/csv" } }),
    );

    await expect(mkClient().exportProjectCsv("oid-p1")).resolves.toBe(csv);
    expect(fetchMock.mock.calls[0]![0]).toBe(
      "https://quire.io/api/project/export-csv/oid-p1",
    );
  });

  it("exportProjectJsonById percent-encodes the slug and returns raw text", async () => {
    const body = '{"name":"My Project","tasks":[]}';
    fetchMock.mockResolvedValueOnce(
      new Response(body, { status: 200, headers: { "content-type": "application/json" } }),
    );

    await expect(
      mkClient().exportProjectJsonById("acme/my project"),
    ).resolves.toBe(body);
    expect(fetchMock.mock.calls[0]![0]).toBe(
      "https://quire.io/api/project/export-json/id/acme%2Fmy%20project",
    );
  });
});

describe("listTasks / listSubtasks pagination params", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function mkClient(): QuireClient {
    return new QuireClient({ tokens: mkTokens(), apiServer });
  }

  it("listTasks omits the query string when no paging options are passed", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse([]));
    await mkClient().listTasks("oid-p1");
    const url = fetchMock.mock.calls[0]![0] as string;
    expect(url).toMatch(/\/task\/list\/oid-p1$/);
  });

  it("listTasks forwards limit + cursor as query params (Apr 27 2026)", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse([]));
    await mkClient().listTasks("oid-p1", { limit: 30, cursor: "tok=abc" });
    const url = fetchMock.mock.calls[0]![0] as string;
    expect(url).toContain("limit=30");
    // Cursor must be percent-encoded — `=` in `tok=abc` becomes `%3D`.
    expect(url).toContain("cursor=tok%3Dabc");
  });

  it("listSubtasks supports limit=no for explicit unlimited", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse([]));
    await mkClient().listSubtasks("oid-t1", { limit: "no" });
    const url = fetchMock.mock.calls[0]![0] as string;
    expect(url).toContain("limit=no");
  });
});

describe("getMyTasks scope routing", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function mkClient(): QuireClient {
    return new QuireClient({ tokens: mkTokens(), apiServer });
  }

  it("project scope forces mine=true on /task/search/{projectOid}", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse([]));
    await mkClient().getMyTasks({ project: "oid-p1" }, { status: "active" });
    const url = fetchMock.mock.calls[0]![0] as string;
    expect(url).toContain("/task/search/oid-p1");
    expect(url).toContain("mine=true");
    expect(url).toContain("status=active");
  });

  it("project='-' (Inbox) omits mine=true so self-created tasks aren't dropped", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse([]));
    await mkClient().getMyTasks({ project: "-" }, { status: "active" });
    const url = fetchMock.mock.calls[0]![0] as string;
    expect(url).toContain("/task/search/-");
    expect(url).not.toContain("mine=");
    expect(url).toContain("status=active");
  });

  it("organization scope forces mine=true on /task/search-organization/{orgOid}", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse([]));
    await mkClient().getMyTasks({ organization: "oid-org" }, { priority: "high" });
    const url = fetchMock.mock.calls[0]![0] as string;
    expect(url).toContain("/task/search-organization/oid-org");
    expect(url).toContain("mine=true");
    expect(url).toContain("priority=high");
  });

  it("allOrganizations fans out per-org, includes Inbox last, dedupes by oid", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse([{ oid: "o1" }, { oid: "o2" }]))
      .mockResolvedValueOnce(jsonResponse([{ oid: "t1" }, { oid: "t2" }]))
      .mockResolvedValueOnce(jsonResponse([{ oid: "t2" }, { oid: "t3" }]))
      .mockResolvedValueOnce(jsonResponse([{ oid: "t1" }, { oid: "t4" }]));
    const tasks = await mkClient().getMyTasks(
      { allOrganizations: true },
      { status: "active" },
    );
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(fetchMock.mock.calls[0]![0]).toContain("/organization/list");
    expect(fetchMock.mock.calls[1]![0]).toContain("/task/search-organization/o1");
    expect(fetchMock.mock.calls[1]![0]).toContain("mine=true");
    expect(fetchMock.mock.calls[2]![0]).toContain("/task/search-organization/o2");
    expect(fetchMock.mock.calls[3]![0]).toContain("/task/search/-");
    expect(fetchMock.mock.calls[3]![0]).not.toContain("mine=");
    expect(tasks.map((t) => t.oid)).toEqual(["t1", "t2", "t3", "t4"]);
  });

  it("allOrganizations with inbox=false skips the /task/search/- call", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse([{ oid: "o1" }]))
      .mockResolvedValueOnce(jsonResponse([{ oid: "t1" }]));
    const tasks = await mkClient().getMyTasks(
      { allOrganizations: true, inbox: false },
      { status: "active" },
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(tasks.map((t) => t.oid)).toEqual(["t1"]);
  });

  it("allOrganizations strips cursor — cursors don't compose with fan-out", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse([{ oid: "o1" }]))
      .mockResolvedValueOnce(jsonResponse([]))
      .mockResolvedValueOnce(jsonResponse([]));
    await mkClient().getMyTasks(
      { allOrganizations: true },
      { status: "active", cursor: "tok=abc" },
    );
    for (let i = 1; i < fetchMock.mock.calls.length; i++) {
      expect(fetchMock.mock.calls[i]![0]).not.toContain("cursor=");
    }
  });
});

describe("bulk endpoints accept dry-run (May 22 2026)", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function mkClient(): QuireClient {
    return new QuireClient({ tokens: mkTokens(), apiServer });
  }

  it("bulkCreateTasks omits dry-run by default", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse([]));
    await mkClient().bulkCreateTasks("oid-p1", [{ name: "x" }]);
    const url = fetchMock.mock.calls[0]![0] as string;
    expect(url).toBe("https://quire.io/api/task/bulk-add/oid-p1");
  });

  it("bulkCreateTasks appends dry-run=true when requested", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse([]));
    await mkClient().bulkCreateTasks("oid-p1", [{ name: "x" }], {
      dryRun: true,
    });
    const url = fetchMock.mock.calls[0]![0] as string;
    expect(url).toContain("dry-run=true");
  });

  it("bulkCreateTasks composes return=compact with dry-run", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse([]));
    await mkClient().bulkCreateTasks("oid-p1", [{ name: "x" }], {
      return: "compact",
      dryRun: true,
    });
    const url = fetchMock.mock.calls[0]![0] as string;
    expect(url).toContain("return=compact");
    expect(url).toContain("dry-run=true");
  });

  it("bulkCreateSubtasks composes position + dry-run", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse([]));
    await mkClient().bulkCreateSubtasks("oid-t1", [{ name: "x" }], {
      position: "before",
      dryRun: true,
    });
    const url = fetchMock.mock.calls[0]![0] as string;
    expect(url).toContain("position=before");
    expect(url).toContain("dry-run=true");
  });

  it("bulkUpdateTasks appends dry-run=true", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse([]));
    await mkClient().bulkUpdateTasks("oid-p1", [{ oid: "oid-t1", name: "x" }], {
      dryRun: true,
    });
    const url = fetchMock.mock.calls[0]![0] as string;
    expect(url).toContain("dry-run=true");
  });

  it("bulkRemoveTasks appends dry-run=true and no return param", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse([]));
    await mkClient().bulkRemoveTasks("oid-p1", ["oid-t1"], { dryRun: true });
    const url = fetchMock.mock.calls[0]![0] as string;
    expect(url).toBe("https://quire.io/api/task/bulk-remove/oid-p1?dry-run=true");
  });

  it("bulkMoveTasks appends dry-run after the required task ref", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse([]));
    await mkClient().bulkMoveTasks("oid-p1", ["oid-t1"], {
      task: "root",
      dryRun: true,
    });
    const url = fetchMock.mock.calls[0]![0] as string;
    expect(url).toContain("task=root");
    expect(url).toContain("dry-run=true");
  });

  it("bulkTransferTasks appends dry-run with per-aspect remap flags", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse([]));
    await mkClient().bulkTransferTasks("oid-src", ["oid-t1"], {
      project: "oid-dst",
      tag: false,
      dryRun: true,
    });
    const url = fetchMock.mock.calls[0]![0] as string;
    expect(url).toContain("project=oid-dst");
    expect(url).toContain("tag=false");
    expect(url).toContain("dry-run=true");
  });

  it("bulkApproveTasks appends dry-run alongside state", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse([]));
    await mkClient().bulkApproveTasks("oid-p1", ["oid-t1"], {
      state: "approve",
      dryRun: true,
    });
    const url = fetchMock.mock.calls[0]![0] as string;
    expect(url).toContain("state=approve");
    expect(url).toContain("dry-run=true");
  });

  it("dryRun: false (or omitted) does not emit the param", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse([]));
    await mkClient().bulkApproveTasks("oid-p1", ["oid-t1"], {
      state: "approve",
      dryRun: false,
    });
    const url = fetchMock.mock.calls[0]![0] as string;
    expect(url).not.toContain("dry-run");
  });
});

// DELETE /task/bulk-remove answers one slot per ref, `{ oid }` of the
// removed task or `null` for one it didn't find, and ignores `?return=`:
// no full record, no `id`. The client stopped sending `return=compact`.
describe("bulkRemoveTasks sends no return param", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function mkClient(): QuireClient {
    return new QuireClient({ tokens: mkTokens(), apiServer });
  }

  it("sends the refs in a DELETE with no query string", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse([{ oid: "oid-t1" }, null]));
    const removed = await mkClient().bulkRemoveTasks("oid-p1", ["oid-t1", 7]);
    const url = fetchMock.mock.calls[0]![0] as string;
    expect(url).toBe("https://quire.io/api/task/bulk-remove/oid-p1");
    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    expect(init.method).toBe("DELETE");
    expect(JSON.parse(init.body as string)).toEqual(["oid-t1", 7]);
    expect(removed).toEqual([{ oid: "oid-t1" }, null]);
  });

  it("ignores the deprecated return option", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse([])));
    const c = mkClient();
    await c.bulkRemoveTasks("oid-p1", ["oid-t1"], { return: "compact" });
    await c.bulkRemoveTasks("oid-p1", ["oid-t1"], { return: "full" });
    await c.bulkRemoveTasks("oid-p1", ["oid-t1"], {
      return: "full",
      dryRun: true,
    });
    const urls = fetchMock.mock.calls.map((call) => call[0] as string);
    expect(urls).toEqual([
      "https://quire.io/api/task/bulk-remove/oid-p1",
      "https://quire.io/api/task/bulk-remove/oid-p1",
      "https://quire.io/api/task/bulk-remove/oid-p1?dry-run=true",
    ]);
  });

  // Compile-time: a slot is `{ oid } | null`, so `id` and task fields are
  // type errors. The runtime body only checks the values pass through.
  it("types each slot as { oid } | null", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse([{ oid: "oid-t1" }, null]));
    const removed = await mkClient().bulkRemoveTasks("oid-p1", ["oid-t1", 7]);
    expectTypeOf(removed).toEqualTypeOf<Array<{ oid: string } | null>>();
    const slot = removed[0];
    const _oid: string | undefined = slot?.oid;
    // @ts-expect-error — a bulk-remove slot has no `id`
    const _id: number | undefined = slot?.id;
    // @ts-expect-error — nor a task's `name`
    const _name: string | undefined = slot?.name;
    expect(_oid).toBe("oid-t1");
    expect(removed[1]).toBeNull();
    void _id;
    void _name;
  });
});

// Quire takes a custom field as a top-level key named after the field and
// rejects a `customFields` key (`items[1]: Not allowed: customFields`). The
// bulk writes flatten it as the single-task writes do (1.2.13).
describe("bulk task writes flatten customFields", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn().mockImplementation(async () => jsonResponse([]));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function mkClient(): QuireClient {
    return new QuireClient({ tokens: mkTokens(), apiServer });
  }

  function lastCall(): [string, RequestInit] {
    return fetchMock.mock.calls.at(-1)! as [string, RequestInit];
  }

  function lastBody(): unknown {
    return JSON.parse(lastCall()[1].body as string);
  }

  it("bulkCreateTasks flattens each item's customFields into top-level keys", async () => {
    await mkClient().bulkCreateTasks("oid-p1", [
      { name: "a", customFields: { Points: 3, "Work time": 3600 } },
      { name: "b" },
      { name: "c", priority: "high", customFields: {} },
    ]);
    const [url, init] = lastCall();
    expect(url).toBe("https://quire.io/api/task/bulk-add/oid-p1");
    expect(init.method).toBe("POST");
    expect(lastBody()).toEqual([
      { name: "a", Points: 3, "Work time": 3600 },
      { name: "b" },
      { name: "c", priority: "high" },
    ]);
  });

  it("bulkCreateTasks flattens nested tasks at every level", async () => {
    await mkClient().bulkCreateTasks("oid-p1", [
      {
        name: "root",
        customFields: { Points: 1 },
        tasks: [
          {
            name: "child",
            customFields: { Points: 2 },
            tasks: [{ name: "grandchild", customFields: { Note: "deep" } }],
          },
          { name: "child without fields" },
        ],
      },
    ]);
    expect(lastBody()).toEqual([
      {
        name: "root",
        Points: 1,
        tasks: [
          {
            name: "child",
            Points: 2,
            tasks: [{ name: "grandchild", Note: "deep" }],
          },
          { name: "child without fields" },
        ],
      },
    ]);
    expect(lastCall()[1].body as string).not.toContain("customFields");
  });

  it("bulkCreateSubtasks flattens items and nested tasks, keeping the query", async () => {
    await mkClient().bulkCreateSubtasks(
      "oid-t1",
      [
        { name: "s1", customFields: { Cost: 9.5 } },
        { name: "s2", tasks: [{ name: "s2a", customFields: { Cost: 1 } }] },
      ],
      { position: "after", return: "compact" },
    );
    const [url, init] = lastCall();
    expect(url).toBe(
      "https://quire.io/api/task/bulk-add/oid-t1?position=after&return=compact",
    );
    expect(init.method).toBe("POST");
    expect(lastBody()).toEqual([
      { name: "s1", Cost: 9.5 },
      { name: "s2", tasks: [{ name: "s2a", Cost: 1 }] },
    ]);
  });

  it("bulkUpdateTasks flattens customFields in oid and id items alike", async () => {
    await mkClient().bulkUpdateTasks("oid-p1", [
      { oid: "oid-t1", customFields: { Points: 5, Note: null } },
      { id: 12, name: "renamed", customFields: { Cost: 0 } },
      { id: "#13", priority: "low" },
    ]);
    const [url, init] = lastCall();
    expect(url).toBe("https://quire.io/api/task/bulk-update/oid-p1");
    expect(init.method).toBe("PUT");
    expect(lastBody()).toEqual([
      { oid: "oid-t1", Points: 5, Note: null },
      { id: 12, name: "renamed", Cost: 0 },
      { id: "#13", priority: "low" },
    ]);
  });

  it("a key given both top-level and in customFields keeps its top-level value", async () => {
    const client = mkClient();

    await client.bulkUpdateTasks("oid-p1", [
      { oid: "oid-t1", Points: 1, customFields: { Points: 2, oid: "oid-x", Note: "n" } },
    ]);
    expect(lastBody()).toEqual([{ oid: "oid-t1", Points: 1, Note: "n" }]);

    await client.bulkCreateTasks("oid-p1", [
      { name: "kept", customFields: { name: "dropped", Points: 2 } },
    ]);
    expect(lastBody()).toEqual([{ name: "kept", Points: 2 }]);

    // Same rule as the single-task writes, which share the helper.
    fetchMock.mockImplementation(async () => jsonResponse({}));
    await client.updateTask("oid-t1", {
      name: "kept",
      customFields: { name: "dropped", Points: 2 },
    });
    expect(lastBody()).toEqual({ name: "kept", Points: 2 });
  });

  it("drops customFields: null and sends a non-object customFields as is", async () => {
    const items = [
      { name: "a", customFields: null },
      { name: "b", customFields: "Points=3" },
      { name: "c", customFields: [3], tasks: [{ name: "c1", customFields: { P: 1 } }] },
    ] as unknown as Parameters<QuireClient["bulkCreateTasks"]>[1];
    await mkClient().bulkCreateTasks("oid-p1", items);
    expect(lastBody()).toEqual([
      { name: "a" },
      { name: "b", customFields: "Points=3" },
      { name: "c", customFields: [3], tasks: [{ name: "c1", P: 1 }] },
    ]);
  });

  it("leaves the caller's items untouched", async () => {
    const items = [
      {
        name: "root",
        customFields: { Points: 1 },
        tasks: [{ name: "child", customFields: { Points: 2 } }],
      },
    ];
    const before = structuredClone(items);
    await mkClient().bulkCreateTasks("oid-p1", items);
    await mkClient().bulkUpdateTasks("oid-p1", [{ oid: "o", ...items[0]! }]);
    expect(items).toEqual(before);
  });

  it("takes items typed as plain records, as quire-mcp and quire-cli pass them", async () => {
    const items: Record<string, unknown>[] = [
      { name: "x", customFields: { Points: 3 } },
    ];
    await mkClient().bulkCreateTasks("oid-p1", items);
    expect(lastBody()).toEqual([{ name: "x", Points: 3 }]);
    await mkClient().bulkCreateSubtasks("oid-t1", items);
    expect(lastBody()).toEqual([{ name: "x", Points: 3 }]);
    await mkClient().bulkUpdateTasks("oid-p1", items);
    expect(lastBody()).toEqual([{ name: "x", Points: 3 }]);
  });
});

describe("single-resource writes accept ?return=compact (May 22 2026)", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function mkClient(): QuireClient {
    return new QuireClient({ tokens: mkTokens(), apiServer });
  }

  it("createTask omits the return param by default", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ oid: "t1" }));
    await mkClient().createTask("oid-p1", { name: "x" });
    const url = fetchMock.mock.calls[0]![0] as string;
    expect(url).toBe("https://quire.io/api/task/oid-p1");
  });

  it("createTask appends return=compact when compact: true", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ oid: "t1", id: 1 }));
    await mkClient().createTask("oid-p1", { name: "x" }, { compact: true });
    const url = fetchMock.mock.calls[0]![0] as string;
    expect(url).toBe("https://quire.io/api/task/oid-p1?return=compact");
  });

  it("createSubtask appends return=compact when compact: true", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ oid: "t1", id: 1 }));
    await mkClient().createSubtask("oid-parent", { name: "x" }, { compact: true });
    const url = fetchMock.mock.calls[0]![0] as string;
    expect(url).toContain("return=compact");
  });

  it("createTaskRelative composes position + return=compact", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ oid: "t1", id: 1 }));
    await mkClient().createTaskRelative(
      "oid-sib",
      { name: "x" },
      "after",
      { compact: true },
    );
    const url = fetchMock.mock.calls[0]![0] as string;
    expect(url).toContain("position=after");
    expect(url).toContain("return=compact");
  });

  it("updateTask appends return=compact when compact: true", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ oid: "t1", id: 1 }));
    await mkClient().updateTask("oid-t1", { name: "new" }, { compact: true });
    const url = fetchMock.mock.calls[0]![0] as string;
    expect(url).toBe("https://quire.io/api/task/oid-t1?return=compact");
  });

  it("moveTask composes task + position + return=compact", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ oid: "t1", id: 1 }));
    await mkClient().moveTask("oid-t1", "oid-anchor", "before", { compact: true });
    const url = fetchMock.mock.calls[0]![0] as string;
    expect(url).toContain("task=oid-anchor");
    expect(url).toContain("position=before");
    expect(url).toContain("return=compact");
  });

  it("transferTask threads compact through the params bag", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ oid: "t1", id: 1 }));
    await mkClient().transferTask("oid-t1", {
      project: "oid-dst",
      tag: false,
      compact: true,
    });
    const url = fetchMock.mock.calls[0]![0] as string;
    expect(url).toContain("project=oid-dst");
    expect(url).toContain("tag=false");
    expect(url).toContain("return=compact");
  });

  it("approveTask threads compact through the body bag", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ oid: "t1", id: 1 }));
    await mkClient().approveTask("oid-t1", {
      state: "approve",
      compact: true,
    });
    const url = fetchMock.mock.calls[0]![0] as string;
    expect(url).toContain("state=approve");
    expect(url).toContain("return=compact");
    // Confirm `compact` is NOT echoed into the request body (it's a wire-
    // level query-string control, not a server-side field).
    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    expect(init.body ?? "").not.toContain("compact");
  });

  it("addComment appends return=compact via options", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ oid: "c1" }));
    await mkClient().addComment("oid-t1", "hi", { compact: true });
    const url = fetchMock.mock.calls[0]![0] as string;
    expect(url).toBe("https://quire.io/api/comment/oid-t1?return=compact");
  });

  it("addChatComment strips compact from the body before sending", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ oid: "c1" }));
    await mkClient().addChatComment("oid-chat", {
      description: "hi",
      pinned: true,
      compact: true,
    });
    const url = fetchMock.mock.calls[0]![0] as string;
    expect(url).toBe("https://quire.io/api/comment/chat/oid-chat?return=compact");
    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    const sent = JSON.parse(init.body as string);
    expect(sent).toEqual({ description: "hi", pinned: true });
    expect(sent.compact).toBeUndefined();
  });

  it("updateComment strips compact from the body before sending", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ oid: "c1" }));
    await mkClient().updateComment("oid-c1", {
      description: "edited",
      compact: true,
    });
    const url = fetchMock.mock.calls[0]![0] as string;
    expect(url).toBe("https://quire.io/api/comment/oid-c1?return=compact");
    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    const sent = JSON.parse(init.body as string);
    expect(sent.compact).toBeUndefined();
  });

  // Type-narrowing assertions. These are checked at compile time by tsc
  // (which runs as part of `npm run typecheck` and the prepublishOnly hook);
  // the runtime body is a no-op since the conditional generic only matters
  // at the type layer.
  it("const-generic narrows the return type from compact literal", async () => {
    // Each fetch call needs a fresh Response — bodies can only be consumed once.
    fetchMock.mockImplementation(() =>
      Promise.resolve(jsonResponse({ oid: "t1", id: 1, name: "x" })),
    );
    const c = mkClient();
    const full = await c.createTask("p", { name: "x" });
    const _fullName: string = full.name; // QuireTask path

    const compact = await c.createTask("p", { name: "x" }, { compact: true });
    const _compactOid: string = compact.oid; // QuireCompactRef path
    // @ts-expect-error — QuireCompactRef has no `name`
    const _compactName: string = compact.name;

    const explicit = await c.createTask("p", { name: "x" }, { compact: false });
    const _explicitName: string = explicit.name; // still QuireTask
    void _fullName;
    void _compactOid;
    void _explicitName;
  });
});

describe("compact on the other writes and the task lists", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn().mockImplementation(async () => jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const c = new QuireClient({ tokens: mkTokens(), apiServer });
  const body = { name: "N" };
  const field = { name: "F", type: "text" };
  type Options = { compact?: boolean };

  // Path without `?return=`, and the call. Those in `queried` have a query.
  const plain: [string, (o?: Options) => Promise<unknown>][] = [
    ["/organization/o", (o) => c.updateOrganization("o", body, o)],
    ["/project/p", (o) => c.updateProject("p", body, o)],
    ["/project/add-field/p", (o) => c.addProjectField("p", field, o)],
    ["/project/add-appv-cat/p", (o) => c.addProjectApprovalCategory("p", { id: "a", name: "A" }, o)],
    ["/project/update-appv-cat/p/a", (o) => c.updateProjectApprovalCategory("p", "a", body, o)],
    ["/task/list/p", (o) => c.listTasks("p", o)],
    ["/task/list/t", (o) => c.listSubtasks("t", o)],
    ["/task/t", (o) => c.completeTask("t", o)],
    ["/task/undo-remove/t", (o) => c.undoRemoveTask("t", o)],
    ["/tag/p", (o) => c.createTag("p", body, o)],
    ["/tag/g", (o) => c.updateTag("g", body, o)],
    ["/sublist/project/p", (o) => c.createSublist("project", "p", body, o)],
    ["/sublist/s", (o) => c.updateSublist("s", body, o)],
    ["/sublist/s", (o) => c.updateSublistMembership("s", [{ task: "t" }], o)],
    ["/sublist/undo-remove/s", (o) => c.undoRemoveSublist("s", o)],
    ["/comment/undo-remove/m", (o) => c.undoRemoveComment("m", o)],
    ["/status/id/my_prj", (o) => c.createStatus("my_prj", { name: "S", color: "37", value: 50 }, o)],
    ["/status/id/my_prj/50", (o) => c.updateStatus("my_prj", 50, body, o)],
    ["/doc/project/p", (o) => c.createDocument("project", "p", body, o)],
    ["/doc/d", (o) => c.updateDocument("d", body, o)],
    ["/doc/undo-remove/d", (o) => c.undoRemoveDocument("d", o)],
    ["/chat/project/p", (o) => c.createChat("project", "p", body, o)],
    ["/chat/h", (o) => c.updateChat("h", body, o)],
    ["/chat/undo-remove/h", (o) => c.undoRemoveChat("h", o)],
    ["/insight/project/p", (o) => c.createInsight("project", "p", body, o)],
    ["/insight/i", (o) => c.updateInsight("i", body, o)],
    ["/insight/undo-remove/i", (o) => c.undoRemoveInsight("i", o)],
    ["/insight/add-field/i", (o) => c.addInsightField("i", field, o)],
    ["/dashboard/project/p", (o) => c.createDashboard("project", "p", body, o)],
    ["/dashboard/b", (o) => c.updateDashboard("b", body, o)],
    ["/dashboard/undo-remove/b", (o) => c.undoRemoveDashboard("b", o)],
    ["/reminder/r", (o) => c.updateReminder("r", body, o)],
  ];
  const queried: [string, (o?: Options) => Promise<unknown>][] = [
    ["/project/update-field/p?name=F", (o) => c.updateProjectField("p", "F", {}, o)],
    ["/project/rename-field/p?name=F&new-name=G", (o) => c.renameProjectField("p", "F", "G", o)],
    ["/project/move-field/p?name=F&before=E", (o) => c.moveProjectField("p", "F", "E", o)],
    ["/project/move-field/p?name=F", (o) => c.moveProjectField("p", "F", null, o)],
    ["/insight/update-field/i?name=F", (o) => c.updateInsightField("i", "F", {}, o)],
    ["/insight/rename-field/i?name=F&new-name=G", (o) => c.renameInsightField("i", "F", "G", o)],
    ["/insight/move-field/i?name=F&before=E", (o) => c.moveInsightField("i", "F", "E", o)],
  ];

  it("send return=compact only when compact is true, and never in the body", async () => {
    for (const [cases, separator] of [[plain, "?"], [queried, "&"]] as const) {
      for (const [path, call] of cases) {
        const sent = async (o?: Options): Promise<[string, unknown]> => {
          await call(o);
          const [url, init] = fetchMock.mock.calls.at(-1)! as [string, RequestInit];
          return [url, init.body];
        };
        const [url, wire] = await sent();
        expect(url).toBe(`https://quire.io/api${path}`);
        expect(await sent({ compact: false })).toEqual([url, wire]);
        expect(await sent({ compact: true })).toEqual([`${url}${separator}return=compact`, wire]);
      }
    }
  });

  it("listTasks composes compact with paging", async () => {
    await c.listTasks("p", { status: "active", limit: 50, cursor: "k", compact: true });
    expect(fetchMock.mock.calls[0]![0]).toBe(
      "https://quire.io/api/task/list/p?status=active&limit=50&cursor=k&return=compact",
    );
  });

  it("types the result by the literal, as the record's own identifiers", () => {
    const compact = { compact: true } as const;
    const types = async () => {
      expectTypeOf(await c.updateChat("h", body)).toEqualTypeOf<QuireChat>();
      expectTypeOf(await c.updateChat("h", body, { compact: false })).toEqualTypeOf<QuireChat>();
      expectTypeOf(await c.updateChat("h", body, compact)).toEqualTypeOf<Pick<QuireChat, "oid" | "id">>();
      expectTypeOf(await c.updateTag("g", body, compact)).toEqualTypeOf<QuireCompactRef>();
      expectTypeOf(await c.updateStatus("p", 50, body, compact)).toEqualTypeOf<{ value: number }>();
      expectTypeOf(await c.addProjectField("p", field, compact)).toEqualTypeOf<{ name: string }>();
      expectTypeOf(await c.updateProjectApprovalCategory("p", "a", body, compact)).toEqualTypeOf<{ id: string }>();
      expectTypeOf(await c.listTasks("p")).toEqualTypeOf<QuireTask[]>();
      expectTypeOf(await c.listTasks("p", { limit: 50 })).toEqualTypeOf<QuireTask[]>();
      expectTypeOf(await c.listTasks("p", compact)).toEqualTypeOf<QuireCompactTaskItem[]>();
    };
    void types;
  });
});

describe("getRateLimit hits the hyphenated path (May 22 2026)", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function mkClient(): QuireClient {
    return new QuireClient({ tokens: mkTokens(), apiServer });
  }

  it("calls /rate-limit/{orgOid}, not the deprecated /rate_limit form", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ minute: {}, hour: {} }));
    await mkClient().getRateLimit("oid-org");
    expect(fetchMock.mock.calls[0]![0]).toBe(
      "https://quire.io/api/rate-limit/oid-org",
    );
  });
});

describe("dashboard endpoints (Jul 20 2026)", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function mkClient(): QuireClient {
    return new QuireClient({ tokens: mkTokens(), apiServer });
  }

  it("listDashboards hits /dashboard/list/{ownerType}/{ownerOid}", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse([]));
    await mkClient().listDashboards("project", "oid-p1");
    expect(fetchMock.mock.calls[0]![0]).toBe(
      "https://quire.io/api/dashboard/list/project/oid-p1",
    );
  });

  it("getDashboard hits /dashboard/{oid}", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ oid: "d1", id: "D1", name: "x" }));
    await mkClient().getDashboard("oid-d1");
    expect(fetchMock.mock.calls[0]![0]).toBe(
      "https://quire.io/api/dashboard/oid-d1",
    );
  });

  it("getDashboardById hits the by-ID form and URL-encodes segments", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ oid: "d1", id: "D1", name: "x" }));
    await mkClient().getDashboardById("organization", "my org", "Board 101");
    expect(fetchMock.mock.calls[0]![0]).toBe(
      "https://quire.io/api/dashboard/id/organization/my%20org/Board%20101",
    );
  });

  it("createDashboard POSTs to /dashboard/{ownerType}/{ownerOid}", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ oid: "d1", id: "D1", name: "x" }));
    await mkClient().createDashboard("smart-folder", "oid-sf1", { name: "x" });
    const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe("https://quire.io/api/dashboard/smart-folder/oid-sf1");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ name: "x" });
  });

  it("updateDashboard PUTs archive toggle and null date clears", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ oid: "d1", id: "D1", name: "x" }));
    await mkClient().updateDashboard("oid-d1", { archived: true, due: null });
    const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe("https://quire.io/api/dashboard/oid-d1");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(init.body as string)).toEqual({ archived: true, due: null });
  });

  it("deleteDashboard DELETEs /dashboard/{oid}", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await mkClient().deleteDashboard("oid-d1");
    const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe("https://quire.io/api/dashboard/oid-d1");
    expect(init.method).toBe("DELETE");
  });

  it("undoRemoveDashboard PUTs /dashboard/undo-remove/{oid}", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ oid: "d1", id: "D1", name: "x" }));
    await mkClient().undoRemoveDashboard("oid-d1");
    const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe("https://quire.io/api/dashboard/undo-remove/oid-d1");
    expect(init.method).toBe("PUT");
  });
});

describe("chat/doc follower fields (Jun 4 2026)", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function mkClient(): QuireClient {
    return new QuireClient({ tokens: mkTokens(), apiServer });
  }

  it("createChat forwards followers in the body", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ oid: "c1", id: "C1", name: "x" }));
    await mkClient().createChat("project", "oid-p1", {
      name: "x",
      followers: ["me", "alice@example.com"],
    });
    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    expect(JSON.parse(init.body as string)).toEqual({
      name: "x",
      followers: ["me", "alice@example.com"],
    });
  });

  it("updateChat forwards the full-replace followers list", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ oid: "c1", id: "C1", name: "x" }));
    await mkClient().updateChat("oid-c1", { followers: ["alice"] });
    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    expect(JSON.parse(init.body as string)).toEqual({ followers: ["alice"] });
  });

  it("createDocument forwards followers in the body", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ oid: "d1", id: "D1", name: "x" }));
    await mkClient().createDocument("project", "oid-p1", {
      name: "x",
      followers: ["app"],
    });
    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    expect(JSON.parse(init.body as string)).toEqual({
      name: "x",
      followers: ["app"],
    });
  });

  it("updateDocument forwards follower deltas", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ oid: "d1", id: "D1", name: "x" }));
    await mkClient().updateDocument("oid-d1", {
      addFollowers: ["alice"],
      removeFollowers: ["bob"],
    });
    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    expect(JSON.parse(init.body as string)).toEqual({
      addFollowers: ["alice"],
      removeFollowers: ["bob"],
    });
  });
});

describe("comment emoji reactions (Oct 15 2026)", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function mkClient(): QuireClient {
    return new QuireClient({ tokens: mkTokens(), apiServer });
  }

  it("addCommentEmojis POSTs each emoji percent-encoded and comma-joined, with no body", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await expect(
      mkClient().addCommentEmojis("oid-c1", ["👍", "+1", ":tada:"]),
    ).resolves.toBeUndefined();
    const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe(
      "https://quire.io/api/comment/add-emoji/oid-c1/%F0%9F%91%8D,%2B1,%3Atada%3A",
    );
    expect(init.method).toBe("POST");
    expect(init.body).toBeUndefined();
  });

  it("removeCommentEmojis DELETEs /comment/remove-emoji/{oid}/{emojis}", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await mkClient().removeCommentEmojis("oid-c1", ["❤️", "legacy"]);
    const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe(
      "https://quire.io/api/comment/remove-emoji/oid-c1/%E2%9D%A4%EF%B8%8F,legacy",
    );
    expect(init.method).toBe("DELETE");
  });

  it("drops blank items, and rejects a list with nothing left before any request", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await mkClient().addCommentEmojis("oid-c1", [" rocket ", "", "  "]);
    expect(fetchMock.mock.calls[0]![0]).toBe(
      "https://quire.io/api/comment/add-emoji/oid-c1/rocket",
    );

    await expect(mkClient().addCommentEmojis("oid-c1", [])).rejects.toThrow(
      "addCommentEmojis: no emoji given",
    );
    await expect(
      mkClient().removeCommentEmojis("oid-c1", ["", " "]),
    ).rejects.toThrow("removeCommentEmojis: no emoji given");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("custom-field names go in the query (Oct 23 2026)", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn().mockImplementation(async () => jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function mkClient(): QuireClient {
    return new QuireClient({ tokens: mkTokens(), apiServer });
  }

  function lastCall(): [string, RequestInit] {
    return fetchMock.mock.calls.at(-1)! as [string, RequestInit];
  }

  // A slash, a space and a literal `+`: the path form can't carry a `/`,
  // and a query reads `+` as a space, so it must go out as `%2B`.
  const name = "Over/Under +1";
  const encoded = "Over%2FUnder+%2B1";

  it("project: update / rename / move / remove send ?name=", async () => {
    const client = mkClient();

    await client.updateProjectField("oid-p1", name, { hidden: true });
    expect(lastCall()[0]).toBe(
      `https://quire.io/api/project/update-field/oid-p1?name=${encoded}`,
    );
    expect(lastCall()[1].method).toBe("PUT");
    expect(lastCall()[1].body).toBe(JSON.stringify({ hidden: true }));

    await client.renameProjectField("oid-p1", name, "A/B");
    expect(lastCall()[0]).toBe(
      `https://quire.io/api/project/rename-field/oid-p1?name=${encoded}&new-name=A%2FB`,
    );

    await client.moveProjectField("oid-p1", name, "Due date");
    expect(lastCall()[0]).toBe(
      `https://quire.io/api/project/move-field/oid-p1?name=${encoded}&before=Due+date`,
    );
    await client.moveProjectField("oid-p1", name);
    expect(lastCall()[0]).toBe(
      `https://quire.io/api/project/move-field/oid-p1?name=${encoded}`,
    );

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await client.removeProjectField("oid-p1", name);
    expect(lastCall()[0]).toBe(
      `https://quire.io/api/project/remove-field/oid-p1?name=${encoded}`,
    );
    expect(lastCall()[1].method).toBe("DELETE");
  });

  it("insight: update / rename / move / remove send ?name=", async () => {
    const client = mkClient();

    await client.updateInsightField("oid-i1", name, { formula: "1" });
    expect(lastCall()[0]).toBe(
      `https://quire.io/api/insight/update-field/oid-i1?name=${encoded}`,
    );

    await client.renameInsightField("oid-i1", name, "A/B");
    expect(lastCall()[0]).toBe(
      `https://quire.io/api/insight/rename-field/oid-i1?name=${encoded}&new-name=A%2FB`,
    );

    await client.moveInsightField("oid-i1", name, null);
    expect(lastCall()[0]).toBe(
      `https://quire.io/api/insight/move-field/oid-i1?name=${encoded}`,
    );

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await client.removeInsightField("oid-i1", name);
    expect(lastCall()[0]).toBe(
      `https://quire.io/api/insight/remove-field/oid-i1?name=${encoded}`,
    );
  });
});

describe("Oct 30 2026 server release", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn().mockImplementation(async () => jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function mkClient(): QuireClient {
    return new QuireClient({ tokens: mkTokens(), apiServer });
  }

  function lastCall(): [string, RequestInit] {
    return fetchMock.mock.calls.at(-1)! as [string, RequestInit];
  }

  function lastBody(): unknown {
    return JSON.parse(lastCall()[1].body as string);
  }

  it("search sends createdBy / sourceRef under their hyphenated names", async () => {
    fetchMock.mockImplementation(async () => jsonResponse([]));
    const client = mkClient();

    await client.searchTasks("oid-p1", {
      createdBy: "alice|bob",
      sourceRef: "github",
      status: 100,
      customFields: { sourceRef: "kept" },
    });
    expect(lastCall()[0]).toBe(
      "https://quire.io/api/task/search/oid-p1?created-by=alice%7Cbob&source-ref=github&status=100&sourceRef=kept",
    );

    await client.searchTasksInOrganization("oid-o1", { sourceRef: "jira" });
    expect(lastCall()[0]).toBe(
      "https://quire.io/api/task/search-organization/oid-o1?source-ref=jira",
    );
  });

  it("attachTaskFile sends field in the query, a space as + and a + as %2B", async () => {
    fetchMock.mockImplementation(async () =>
      jsonResponse({ name: "a b.md", url: "https://quire.io/att/x", length: 1 }),
    );
    const client = mkClient();
    const bytes = new Uint8Array([1]);

    await client.attachTaskFile("oid-t1", "a b.md", bytes, "text/markdown");
    expect(lastCall()[0]).toBe("https://quire.io/api/task/attach/oid-t1/a%20b.md");

    await client.attachTaskFile("oid-t1", "a b.md", bytes, "text/markdown", {
      field: "Signed Contracts+1",
    });
    const [url, init] = lastCall();
    expect(url).toBe(
      "https://quire.io/api/task/attach/oid-t1/a%20b.md?field=Signed+Contracts%2B1",
    );
    expect(init.method).toBe("POST");
    expect(init.body).toBe(bytes);

    await client.attachTaskFileByProjectAndId("-", 12, "a b.md", bytes, "text/markdown");
    expect(lastCall()[0]).toBe("https://quire.io/api/task/attach/id/-/12/a%20b.md");

    await client.attachTaskFileByProjectAndId("my_proj", "7", "a.md", bytes, "text/markdown", {
      field: "Files",
    });
    const [idUrl, idInit] = lastCall();
    expect(idUrl).toBe("https://quire.io/api/task/attach/id/my_proj/7/a.md?field=Files");
    expect(idInit.method).toBe("POST");
    expect((idInit.headers as Record<string, string>)["Content-Type"]).toBe("text/markdown");
  });

  it("exports take status, and CSV merge and comments", async () => {
    fetchMock.mockImplementation(
      async () => new Response("x", { status: 200, headers: { "content-type": "text/csv" } }),
    );
    const client = mkClient();

    await client.exportProjectCsv("oid-p1", { status: "active", merge: true });
    expect(lastCall()[0]).toBe(
      "https://quire.io/api/project/export-csv/oid-p1?status=active&merge=true",
    );
    await client.exportProjectCsvById("my_proj", { merge: false });
    expect(lastCall()[0]).toBe(
      "https://quire.io/api/project/export-csv/id/my_proj?merge=false",
    );
    await client.exportProjectCsv("oid-p1", { merge: true, comments: true });
    expect(lastCall()[0]).toBe(
      "https://quire.io/api/project/export-csv/oid-p1?merge=true&comments=true",
    );
    await client.exportProjectCsvById("my_proj", { comments: false });
    expect(lastCall()[0]).toBe(
      "https://quire.io/api/project/export-csv/id/my_proj?comments=false",
    );
    await client.exportProjectJson("oid-p1", { status: "completed" });
    expect(lastCall()[0]).toBe(
      "https://quire.io/api/project/export-json/oid-p1?status=completed",
    );
    await client.exportProjectJsonById("my_proj");
    expect(lastCall()[0]).toBe(
      "https://quire.io/api/project/export-json/id/my_proj",
    );
  });

  it("task writes carry partner and sourceRef; updateTask clears etc / sourceRef with null", async () => {
    const client = mkClient();
    const sourceRef = { github: { repo: "acme/web", issue: 42 }, text: "Source: issue 42" };

    await client.createTask("oid-p1", { name: "T", partner: "UI design team", sourceRef });
    expect(lastBody()).toEqual({ name: "T", partner: "UI design team", sourceRef });

    await client.createSubtask("oid-t1", { name: "S", partner: "oid-team" });
    expect(lastBody()).toEqual({ name: "S", partner: "oid-team" });

    await client.updateTask("oid-t1", { etc: null, sourceRef: null, partner: "oid-team" });
    expect(lastBody()).toEqual({ etc: null, sourceRef: null, partner: "oid-team" });
  });

  it("createSublist takes all; membership changes take single", async () => {
    const client = mkClient();

    await client.createSublist("project", "oid-p1", { name: "L", all: true });
    expect(lastBody()).toEqual({ name: "L", all: true });

    await client.updateSublistMembership("oid-s1", [
      { task: "oid-t1", single: true },
      { task: "oid-t2", exclude: true },
    ]);
    expect(lastBody()).toEqual({
      changes: [
        { task: "oid-t1", single: true },
        { task: "oid-t2", exclude: true },
      ],
    });
  });

  it("updateComment sends asUser in the body and compact as the query", async () => {
    await mkClient().updateComment("oid-c1", {
      pinned: true,
      asUser: true,
      compact: true,
    });
    expect(lastCall()[0]).toBe("https://quire.io/api/comment/oid-c1?return=compact");
    expect(lastBody()).toEqual({ pinned: true, asUser: true });
  });

  it("updateProjectField sends select options with from", async () => {
    await mkClient().updateProjectField("oid-p1", "Severity", {
      options: [{ name: "Critical", from: "High" }, { name: "Low", color: "13" }],
    });
    expect(lastBody()).toEqual({
      options: [{ name: "Critical", from: "High" }, { name: "Low", color: "13" }],
    });
  });
});

describe("downloadFile (Dec 9 2026)", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function mkClient(server = apiServer): QuireClient {
    return new QuireClient({ tokens: mkTokens(), apiServer: server });
  }

  function lastCall(): [string, RequestInit] {
    return fetchMock.mock.calls.at(-1)! as [string, RequestInit];
  }

  const URL_ =
    "https://quire.io/att/Ta/sdcQOGgeUtyaFFzb9p0IwAgi/qfqVmUtC/My%20Report%2B1%20e.md";
  const API_URL =
    "https://quire.io/api/att/Ta/sdcQOGgeUtyaFFzb9p0IwAgi/qfqVmUtC/My%20Report%2B1%20e.md";

  it("GETs the url's path under /api, keeps it percent-encoded, and returns the bytes and headers", async () => {
    const bytes = new Uint8Array([0, 1, 2, 255]);
    fetchMock.mockResolvedValueOnce(
      new Response(bytes, {
        status: 200,
        headers: {
          "content-type": "application/octet-stream",
          "content-disposition": `attachment; filename="My Report+1 e.md"; filename*=UTF-8''My%20Report%2B1%20%C3%A9.md`,
          etag: '"abc"',
          "last-modified": "Wed, 09 Dec 2026 03:24:14 GMT",
        },
      }),
    );

    const file = await mkClient().downloadFile(URL_);
    const [url, init] = lastCall();
    expect(url).toBe(API_URL);
    expect(init.method).toBeUndefined();
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer old-access");
    expect(file).toEqual({
      status: 200,
      bytes,
      contentType: "application/octet-stream",
      name: "My Report+1 é.md",
      contentRange: null,
      etag: '"abc"',
      lastModified: "Wed, 09 Dec 2026 03:24:14 GMT",
    });
  });

  it("sends the request to apiServer, whatever the url's host, and takes a relative or /api url", async () => {
    fetchMock.mockImplementation(async () => new Response("x", { status: 200 }));
    const client = mkClient("https://test.quire.io");
    for (const u of [
      "https://evil.example/att/Ta/o/k/a.md?x=1#y",
      "/att/Ta/o/k/a.md",
      "https://quire.io/api/att/Ta/o/k/a.md",
    ]) {
      const file = await client.downloadFile(u);
      expect(lastCall()[0]).toBe("https://test.quire.io/api/att/Ta/o/k/a.md");
      // No Content-Disposition: the name is the url's last part, decoded.
      expect(file.name).toBe("a.md");
    }
  });

  it("rejects a url that isn't a file stored in Quire, without a request", async () => {
    const client = mkClient();
    for (const u of [
      "https://drive.google.com/file/d/abc/view",
      "https://quire.io/att/Ta/o/k",
      "https://quire.io/att/Ta/o/k/a/b.md",
      "https://quire.io/att/Ta/o/../../task/x/y",
      "",
    ]) {
      await expect(client.downloadFile(u)).rejects.toThrow(
        /Not the url of a file stored in Quire/,
      );
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends range and the conditional headers, and returns 206 and 304", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response("hello", {
        status: 206,
        headers: { "content-type": "text/plain", "content-range": "bytes 0-4/280" },
      }),
    );
    const client = mkClient();
    const part = await client.downloadFile(URL_, { range: "bytes=0-4" });
    expect((lastCall()[1].headers as Record<string, string>).Range).toBe("bytes=0-4");
    expect(part.status).toBe(206);
    expect(new TextDecoder().decode(part.bytes)).toBe("hello");
    expect(part.contentRange).toBe("bytes 0-4/280");

    fetchMock.mockResolvedValueOnce(
      new Response(null, { status: 304, headers: { etag: '"abc"' } }),
    );
    const same = await client.downloadFile(URL_, {
      ifNoneMatch: '"abc"',
      ifModifiedSince: "Wed, 09 Dec 2026 03:24:14 GMT",
    });
    const headers = lastCall()[1].headers as Record<string, string>;
    expect(headers["If-None-Match"]).toBe('"abc"');
    expect(headers["If-Modified-Since"]).toBe("Wed, 09 Dec 2026 03:24:14 GMT");
    expect(same).toMatchObject({ status: 304, contentType: null, etag: '"abc"' });
    expect(same.bytes.byteLength).toBe(0);
  });

  it("throws the JSON error, such as 416 or 502", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ code: 416, message: "Range not satisfiable." }, 416),
    );
    await expect(
      mkClient().downloadFile(URL_, { range: "bytes=99999-" }),
    ).rejects.toThrow("Quire API error 416: Range not satisfiable.");
  });

  it("other endpoints still throw on 304", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 304 }));
    await expect(mkClient().getMe()).rejects.toThrow(/Quire API error 304/);
  });
});

describe("API errors are QuireApiError", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("throws one with status, code and retryAfter", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ code: 429, message: "Slow down." }), {
        status: 429,
        headers: { "content-type": "application/json", "retry-after": "42" },
      }),
    );
    const client = new QuireClient({ tokens: mkTokens(), apiServer });

    const err = await client.getMe().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(QuireApiError);
    expect(err).toMatchObject({ status: 429, code: 429, retryAfter: 42 });
  });

  it("keeps QuireAuthRevokedError for a 401 a refresh can't clear", async () => {
    fetchMock.mockImplementation(async () => htmlResponse(401));
    const client = new QuireClient({
      tokens: mkTokens(),
      apiServer,
      refreshTokens: async () => mkTokens(),
    });

    const err = await client.getMe().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(QuireAuthRevokedError);
    expect(err).not.toBeInstanceOf(QuireApiError);
  });
});

describe("timeout", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // Like Node's fetch: pending until the signal aborts, then rejecting with
  // its reason.
  function hang(_url: string, init: RequestInit): Promise<Response> {
    return new Promise((_resolve, reject) => {
      if (init.signal!.aborted) reject(init.signal!.reason);
      init.signal!.addEventListener("abort", () => reject(init.signal!.reason));
    });
  }

  function signalOf(call: number): AbortSignal | null | undefined {
    return (fetchMock.mock.calls[call]![1] as RequestInit).signal;
  }

  it("sends no signal by default", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ oid: "u1" }));
    await new QuireClient({ tokens: mkTokens(), apiServer }).getMe();
    expect(fetchMock.mock.calls[0]![1]).not.toHaveProperty("signal");
  });

  it("rejects with a TimeoutError when the response doesn't come", async () => {
    fetchMock.mockImplementationOnce(hang);
    const client = new QuireClient({ tokens: mkTokens(), apiServer, timeout: 100 });
    await expect(client.getMe()).rejects.toMatchObject({ name: "TimeoutError" });
  });

  it("covers reading the body", async () => {
    // Headers at once, then a body that never ends, tied to the signal as
    // fetch ties it.
    fetchMock.mockImplementationOnce(async (_url: string, init: RequestInit) =>
      new Response(
        new ReadableStream({
          start(controller) {
            init.signal!.addEventListener("abort", () =>
              controller.error(init.signal!.reason),
            );
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const client = new QuireClient({ tokens: mkTokens(), apiServer, timeout: 100 });
    await expect(client.getMe()).rejects.toMatchObject({ name: "TimeoutError" });
  });

  it("covers the retry after a 401 with the same deadline", async () => {
    fetchMock
      .mockResolvedValueOnce(htmlResponse(401))
      .mockImplementationOnce(hang);
    const client = new QuireClient({
      tokens: mkTokens(),
      apiServer,
      timeout: 100,
      refreshTokens: async () => mkTokens(),
    });

    await expect(client.getMe()).rejects.toMatchObject({ name: "TimeoutError" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(signalOf(1)).toBe(signalOf(0));
  });

  it("covers onAuthRevoked", async () => {
    fetchMock.mockImplementation(async () => htmlResponse(401));
    const client = new QuireClient({
      tokens: mkTokens(),
      apiServer,
      timeout: 100,
      refreshTokens: async () => mkTokens(),
      onAuthRevoked: () => new Promise(() => {}),
    });
    await expect(client.getMe()).rejects.toMatchObject({ name: "TimeoutError" });
  });

  it("covers the token refresh, whose tokens are kept if it ends later", async () => {
    let finishRefresh!: (tokens: ReturnType<typeof mkTokens>) => void;
    const onAuthRevoked = vi.fn();
    const client = new QuireClient({
      tokens: mkTokens(NEAR_EXPIRY),
      apiServer,
      timeout: 100,
      refreshTokens: () => new Promise((resolve) => (finishRefresh = resolve)),
      onAuthRevoked,
    });

    await expect(client.getMe()).rejects.toMatchObject({ name: "TimeoutError" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(onAuthRevoked).not.toHaveBeenCalled();

    finishRefresh({ ...mkTokens(), accessToken: "new-access" });
    await vi.waitFor(() => expect(client.getTokens().accessToken).toBe("new-access"));
    fetchMock.mockResolvedValueOnce(jsonResponse({ oid: "u1" }));
    await client.getMe();
    const { headers } = fetchMock.mock.calls[0]![1] as RequestInit;
    expect(headers).toMatchObject({ Authorization: "Bearer new-access" });
  });

  it("throws from the constructor on a value that can't be a deadline", () => {
    for (const timeout of [0, -1, 1.5, NaN, Infinity, 2 ** 31]) {
      expect(
        () => new QuireClient({ tokens: mkTokens(), apiServer, timeout }),
      ).toThrow(RangeError);
    }
  });

  it("gives each request a deadline of its own", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ oid: "u1" }));
    const client = new QuireClient({ tokens: mkTokens(), apiServer, timeout: 1000 });
    await client.getMe();
    await client.getMe();
    expect(signalOf(0)).toBeInstanceOf(AbortSignal);
    expect(signalOf(1)).not.toBe(signalOf(0));
  });
});

describe("parameters and endpoints the API doc has and the client lacked", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn().mockImplementation(async () => jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function mkClient(): QuireClient {
    return new QuireClient({ tokens: mkTokens(), apiServer });
  }

  function lastCall(): [string, RequestInit] {
    return fetchMock.mock.calls.at(-1)! as [string, RequestInit];
  }

  function lastBody(): unknown {
    return JSON.parse(lastCall()[1].body as string);
  }

  it("listProjects / listProjectsByOrg send archived and add-task only when given", async () => {
    const client = mkClient();

    await client.listProjects();
    expect(lastCall()[0]).toBe("https://quire.io/api/project/list");
    await client.listProjects({ addTask: true });
    expect(lastCall()[0]).toBe("https://quire.io/api/project/list?add-task=true");

    await client.listProjectsByOrg("oid-o1");
    expect(lastCall()[0]).toBe("https://quire.io/api/project/list/oid-o1");
    await client.listProjectsByOrg("oid-o1", { archived: true, addTask: false });
    expect(lastCall()[0]).toBe(
      "https://quire.io/api/project/list/oid-o1?archived=true&add-task=false",
    );
  });

  it("listUsers GETs /user/list", async () => {
    await mkClient().listUsers();
    expect(lastCall()[0]).toBe("https://quire.io/api/user/list");
  });

  it("task creates carry status, successors and asUser, and flatten nested tasks", async () => {
    const client = mkClient();
    const body = {
      name: "T",
      status: 50,
      successors: ["#12"],
      asUser: true,
      customFields: { Points: 3 },
      tasks: [
        {
          name: "A",
          customFields: { Points: 1 },
          tasks: [{ name: "B", customFields: { Points: 2 } }],
        },
      ],
    };
    const sent = {
      name: "T",
      status: 50,
      successors: ["#12"],
      asUser: true,
      Points: 3,
      tasks: [{ name: "A", Points: 1, tasks: [{ name: "B", Points: 2 }] }],
    };

    await client.createTask("oid-p1", body);
    expect(lastBody()).toEqual(sent);
    await client.createSubtask("oid-t1", body);
    expect(lastBody()).toEqual(sent);
    await client.createTaskRelative("oid-t1", body, "after");
    expect(lastBody()).toEqual(sent);
  });

  it("updateTask carries successors and asUser", async () => {
    await mkClient().updateTask("oid-t1", { successors: [], asUser: true });
    expect(lastBody()).toEqual({ successors: [], asUser: true });
  });

  it("createTag carries global", async () => {
    await mkClient().createTag("oid-p1", { name: "Later", global: true });
    expect(lastBody()).toEqual({ name: "Later", global: true });
  });

  it("sublists, documents and chats take id, image and iconColor; updateInsight takes id", async () => {
    const client = mkClient();
    const fields = { id: "plan", image: "icon-view-kanban", iconColor: "37" };

    await client.createSublist("project", "oid-p1", { name: "N", ...fields, partner: "oid-team" });
    expect(lastBody()).toEqual({ name: "N", ...fields, partner: "oid-team" });
    await client.updateSublist("oid-s1", fields);
    expect(lastBody()).toEqual(fields);

    await client.createDocument("project", "oid-p1", { name: "N", ...fields, partner: "oid-team" });
    expect(lastBody()).toEqual({ name: "N", ...fields, partner: "oid-team" });
    await client.updateDocument("oid-d1", fields);
    expect(lastBody()).toEqual(fields);

    await client.createChat("project", "oid-p1", { name: "N", ...fields });
    expect(lastBody()).toEqual({ name: "N", ...fields });
    await client.updateChat("oid-c1", fields);
    expect(lastBody()).toEqual(fields);

    await client.updateInsight("oid-i1", { id: "plan" });
    expect(lastBody()).toEqual({ id: "plan" });
  });
});

describe("storage", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn().mockImplementation(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function mkClient(): QuireClient {
    return new QuireClient({ tokens: mkTokens(), apiServer });
  }

  function lastCall(): [string, RequestInit] {
    return fetchMock.mock.calls.at(-1)! as [string, RequestInit];
  }

  it("listStorage GETs the entries, all or by prefix", async () => {
    const entries = { "sync.a": 1, "sync.b": { on: true } };
    fetchMock.mockImplementation(async () => jsonResponse(entries));

    await expect(mkClient().listStorage()).resolves.toEqual(entries);
    expect(lastCall()[0]).toBe("https://quire.io/api/storage/list");
    await mkClient().listStorage("sync.");
    expect(lastCall()[0]).toBe("https://quire.io/api/storage/list/sync.");
  });

  it("getStorage resolves to the value, its name percent-encoded", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(["a", 1]));
    await expect(mkClient().getStorage("my key")).resolves.toEqual(["a", 1]);
    expect(lastCall()[0]).toBe("https://quire.io/api/storage/my%20key");
  });

  it("setStorage PUTs the value as JSON, falsy ones too", async () => {
    for (const value of [{ a: 1 }, "text", 0, false, "", null]) {
      await expect(mkClient().setStorage("k", value)).resolves.toBeUndefined();
      const [url, init] = lastCall();
      expect(url).toBe("https://quire.io/api/storage/k");
      expect(init.method).toBe("PUT");
      expect(init.body).toBe(JSON.stringify(value));
    }
  });

  it("setStorage rejects a value without JSON before any request", async () => {
    for (const value of [undefined, NaN, new Date(NaN)]) {
      await expect(mkClient().setStorage("k", value)).rejects.toThrow("setStorage");
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("deleteStorage DELETEs the key", async () => {
    await expect(mkClient().deleteStorage("k")).resolves.toBeUndefined();
    expect(lastCall()[0]).toBe("https://quire.io/api/storage/k");
    expect(lastCall()[1].method).toBe("DELETE");
  });
});
