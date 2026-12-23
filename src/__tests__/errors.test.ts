import { describe, it, expect } from "vitest";
import { QuireApiError, formatQuireError, quireApiError } from "../errors.js";

describe("formatQuireError", () => {
  it("maps 469 to the quota / pricing hint", () => {
    expect(formatQuireError(469, "whatever", "application/json"))
      .toBe("Quire quota exceeded (469). See https://quire.io/pricing.");
  });

  // Quire wraps ecQuotaExceeded (code 469) inside HTTP 429 for at least
  // POST /insight/{projectOid} on a free-plan project — verified against a
  // local Quire dev server (see SUB7 in tests/quire_api/subscription.test.ts).
  // The generic 429 "rate limited — retry after Xs" message would mislead
  // the caller into telling the user to wait when waiting won't help.
  it("treats 429 with `code: 469` JSON body as quota exceeded, surfacing the body message", () => {
    const body = JSON.stringify({
      code: 469,
      message: "Unable to perform this action due to insight quota limitations. Please upgrade your subscription or contact us for more details.",
    });
    expect(
      formatQuireError(429, body, "application/json; charset=utf-8"),
    ).toBe(
      "Quire quota exceeded (469): Unable to perform this action due to insight quota limitations. Please upgrade your subscription or contact us for more details. See https://quire.io/pricing.",
    );
  });

  it("uses the body message when status 469 has a JSON `message` field", () => {
    const body = JSON.stringify({ code: 469, message: "Custom quota detail." });
    expect(formatQuireError(469, body, "application/json")).toBe(
      "Quire quota exceeded (469): Custom quota detail. See https://quire.io/pricing.",
    );
  });

  // Sep 21 2026 — plan limits and quotas moved from 429 to 402, keeping
  // body code 469. The body-code check is status-independent, so both the
  // new and the legacy shape land on the same message.
  it("maps 402 with `code: 469` to the quota message", () => {
    const body = JSON.stringify({
      code: 469,
      message: "Unable to perform this action due to insight quota limitations.",
    });
    expect(formatQuireError(402, body, "application/json")).toBe(
      "Quire quota exceeded (469): Unable to perform this action due to insight quota limitations. See https://quire.io/pricing.",
    );
  });

  // 470 is an EXPIRED subscription, not a plan limit — no upgrade clears
  // it, only resubscribing, so it must not read as a quota message.
  it("maps 402 with `code: 470` to the expired-subscription message", () => {
    const body = JSON.stringify({ code: 470, message: "Subscription expired." });
    expect(formatQuireError(402, body, "application/json")).toBe(
      "Quire subscription expired (470): Subscription expired. See https://quire.io/pricing.",
    );
  });

  it("maps a bare 402 with `code: 470` and no message", () => {
    expect(formatQuireError(402, JSON.stringify({ code: 470 }), "application/json")).toBe(
      "Quire subscription expired (470). Resubscribe at https://quire.io/pricing.",
    );
  });

  // 471 is a temporarily blocked account. The generic 403 hint talks about
  // OAuth scopes, which would send the caller down the wrong path.
  it("maps 403 with `code: 471` to the blocked-account message", () => {
    const body = JSON.stringify({ code: 471, message: "Account is blocked." });
    expect(formatQuireError(403, body, "application/json")).toBe(
      "Quire account temporarily blocked (471): Account is blocked.",
    );
  });

  // Validation errors carry `code: 400` since Sep 21 2026 (they used to
  // carry 469). They must reach the generic message path, NOT the quota one.
  it("treats a 400 with `code: 400` as an ordinary validation error", () => {
    const body = JSON.stringify({ code: 400, message: "Name is required." });
    expect(formatQuireError(400, body, "application/json")).toBe(
      "Quire API error 400: Name is required.",
    );
  });

  // Since Oct 30 2026 a 409's body `code` is 409, where it was 400; either
  // way the server's message comes through.
  it("shows a 409's message, such as a status value in use", () => {
    const body = JSON.stringify({ code: 409, message: "Status value 50 is already in use." });
    expect(formatQuireError(409, body, "application/json")).toBe(
      "Quire API error 409: Status value 50 is already in use.",
    );
  });

  it("falls through to the rate-limit message for a 429 without `code: 469`", () => {
    expect(formatQuireError(429, "", "text/html", "/task/oid_x", "30"))
      .toBe("Quire API error 429 (rate limited — retry after 30s)");
  });

  it("falls through to the rate-limit message for a 429 with non-JSON body", () => {
    expect(formatQuireError(429, "<html>throttled</html>", "text/html"))
      .toBe("Quire API error 429 (rate limited — wait at least 60s before retrying; precise wait time unavailable)");
  });

  it("falls through to the rate-limit message for a 429 with JSON but no quota code", () => {
    expect(
      formatQuireError(429, JSON.stringify({ message: "slow down" }), "application/json"),
    ).toBe("Quire API error 429 (rate limited — wait at least 60s before retrying; precise wait time unavailable)");
  });

  it("uses the JSON `message` field when the body is JSON", () => {
    const body = JSON.stringify({ code: 400, message: "Invalid color for `color`: blue" });
    expect(formatQuireError(400, body, "application/json")).toBe(
      "Quire API error 400: Invalid color for `color`: blue",
    );
  });

  it("falls back to the status hint for HTML 404 bodies", () => {
    const body = "<!DOCTYPE html><html><body>Not Found</body></html>";
    expect(formatQuireError(404, body, "text/html; charset=utf-8"))
      .toBe("Quire API error 404 (not found — resource may have been deleted or the OID/ID is wrong)");
  });

  it("falls back to the status hint for HTML 401 bodies", () => {
    expect(formatQuireError(401, "<!DOCTYPE html>...", "text/html"))
      .toBe("Quire API error 401 (unauthorized — token invalid or expired)");
  });

  it("falls back to the status hint for HTML 403 bodies", () => {
    expect(formatQuireError(403, "<!DOCTYPE html>...", "text/html"))
      .toBe("Quire API error 403 (forbidden — missing Authorization header or insufficient OAuth scope)");
  });

  it("flags a 403 on a paid-only path as plan-gated", () => {
    expect(
      formatQuireError(
        403,
        "<!DOCTYPE html>...",
        "text/html",
        "/task/search-organization/oid_abc123?text=foo",
      ),
    ).toBe(
      "Quire API error 403: this request requires a paid Quire plan. See https://quire.io/pricing.",
    );
  });

  it("flags a 403 on /task/search/ with limit=no as plan-gated", () => {
    expect(
      formatQuireError(
        403,
        "<!DOCTYPE html>...",
        "text/html",
        "/task/search/oid_proj?text=x&limit=no",
      ),
    ).toBe(
      "Quire API error 403: this request requires a paid Quire plan. See https://quire.io/pricing.",
    );
  });

  it("does not apply the plan-gated message to 403s on non-paid paths", () => {
    expect(
      formatQuireError(403, "<!DOCTYPE html>...", "text/html", "/task/oid_abc123"),
    ).toBe(
      "Quire API error 403 (forbidden — missing Authorization header or insufficient OAuth scope)",
    );
  });

  it("does not flag a regular /task/search/ 403 (no limit=no) as plan-gated", () => {
    expect(
      formatQuireError(
        403,
        "<!DOCTYPE html>...",
        "text/html",
        "/task/search/oid_proj?text=x&limit=10",
      ),
    ).toBe(
      "Quire API error 403 (forbidden — missing Authorization header or insufficient OAuth scope)",
    );
  });

  it("does not apply the plan-gated message to non-403 statuses on paid paths", () => {
    expect(
      formatQuireError(
        404,
        "<!DOCTYPE html>...",
        "text/html",
        "/task/search-organization/oid_abc123",
      ),
    ).toBe(
      "Quire API error 404 (not found — resource may have been deleted or the OID/ID is wrong)",
    );
  });

  it("handles malformed JSON gracefully (treats as no-hint fallback)", () => {
    expect(formatQuireError(400, "{not-json", "application/json"))
      .toBe("Quire API error 400 (bad request)");
  });

  it("handles missing content-type", () => {
    expect(formatQuireError(500, "", null))
      .toBe("Quire API error 500");
  });

  it("formats a 429 with delta-seconds Retry-After under a minute", () => {
    expect(
      formatQuireError(429, "", "text/html", "/task/oid_x", "30"),
    ).toBe("Quire API error 429 (rate limited — retry after 30s)");
  });

  it("formats a 429 with delta-seconds Retry-After over a minute", () => {
    expect(
      formatQuireError(429, "", "text/html", "/task/oid_x", "125"),
    ).toBe("Quire API error 429 (rate limited — retry after 2m 5s)");
  });

  it("formats a 429 with delta-seconds Retry-After on a round minute", () => {
    expect(
      formatQuireError(429, "", "text/html", "/task/oid_x", "180"),
    ).toBe("Quire API error 429 (rate limited — retry after 3m)");
  });

  it("falls through to the raw value when Retry-After is an HTTP-date", () => {
    expect(
      formatQuireError(
        429,
        "",
        "text/html",
        "/task/oid_x",
        "Wed, 21 Oct 2026 07:28:00 GMT",
      ),
    ).toBe(
      "Quire API error 429 (rate limited — retry after Wed, 21 Oct 2026 07:28:00 GMT)",
    );
  });

  it("falls back to a 60s floor message when the Retry-After header is missing", () => {
    expect(formatQuireError(429, "", "text/html", "/task/oid_x"))
      .toBe("Quire API error 429 (rate limited — wait at least 60s before retrying; precise wait time unavailable)");
  });

  it("falls back to a 60s floor message when the Retry-After header is blank", () => {
    expect(formatQuireError(429, "", "text/html", "/task/oid_x", "   "))
      .toBe("Quire API error 429 (rate limited — wait at least 60s before retrying; precise wait time unavailable)");
  });

  // When a cached/stale task OID 404s and the user referenced the task by
  // numeric id (e.g. "#408"), steer the caller toward `getTaskByProjectAndId`
  // so they can recover without falling back to a text search.
  it("appends a get_task_by_id hint for 404 on /task/{oid}", () => {
    expect(
      formatQuireError(404, "<!DOCTYPE html>...", "text/html", "/task/oid_abc123"),
    ).toBe(
      'Quire API error 404 (not found — resource may have been deleted or the OID/ID is wrong). If the user referenced the task by its numeric id (e.g. "#408"), call `get_task_by_id(projectId, taskId)` to resolve a current OID.',
    );
  });

  it("appends the hint for 404 on /task/move/{oid}", () => {
    expect(
      formatQuireError(404, "<!DOCTYPE html>...", "text/html", "/task/move/oid_abc123?task=root"),
    ).toContain("call `get_task_by_id(projectId, taskId)`");
  });

  // /task/transfer 404s used to ride the same generic hint as /task/{oid},
  // which sent the caller hunting for a stale source OID even though the
  // source is almost never the culprit. Steer it at the destination
  // project / scope / direction instead.
  it("returns a transfer-specific 404 message instead of the get_task_by_id hint", () => {
    const msg = formatQuireError(
      404,
      "<!DOCTYPE html>...",
      "text/html",
      "/task/transfer/oid_abc123?project=Some_Project",
    );
    expect(msg).toContain("/task/transfer");
    expect(msg).toContain("destination");
    expect(msg).toContain("project→Inbox");
    expect(msg).not.toContain("call `get_task_by_id");
  });

  it("appends the hint for 404 on /task/undo-remove/{oid}", () => {
    expect(
      formatQuireError(404, "<!DOCTYPE html>...", "text/html", "/task/undo-remove/oid_abc123"),
    ).toContain("call `get_task_by_id(projectId, taskId)`");
  });

  it("does NOT append the hint when the 404 comes from the id form itself", () => {
    expect(
      formatQuireError(404, "<!DOCTYPE html>...", "text/html", "/task/id/Proj_X/408"),
    ).toBe(
      "Quire API error 404 (not found — resource may have been deleted or the OID/ID is wrong)",
    );
  });

  it("does NOT append the hint for 404 on search paths that take project/org OIDs", () => {
    expect(
      formatQuireError(404, "<!DOCTYPE html>...", "text/html", "/task/search/oid_proj?text=x"),
    ).toBe(
      "Quire API error 404 (not found — resource may have been deleted or the OID/ID is wrong)",
    );
    expect(
      formatQuireError(404, "<!DOCTYPE html>...", "text/html", "/task/search-organization/oid_org"),
    ).toBe(
      "Quire API error 404 (not found — resource may have been deleted or the OID/ID is wrong)",
    );
  });

  it("does NOT append the hint for 404 on non-task paths", () => {
    expect(
      formatQuireError(404, "<!DOCTYPE html>...", "text/html", "/tag/oid_abc"),
    ).toBe(
      "Quire API error 404 (not found — resource may have been deleted or the OID/ID is wrong)",
    );
  });
});

describe("quireApiError", () => {
  it("carries the status, the body's code and Retry-After, with formatQuireError's message", () => {
    const body = JSON.stringify({ code: 429, message: "Too many requests." });
    const err = quireApiError(429, body, "application/json", "/user/id/me", "90");

    expect(err).toBeInstanceOf(QuireApiError);
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("QuireApiError");
    expect(err).toMatchObject({ status: 429, code: 429, retryAfter: 90 });
    expect(err.message).toBe(
      formatQuireError(429, body, "application/json", "/user/id/me", "90"),
    );
  });

  it("keeps a code that differs from the status", () => {
    const err = quireApiError(402, JSON.stringify({ code: 469 }), "application/json");
    expect(err).toMatchObject({ status: 402, code: 469 });
    expect(err.retryAfter).toBeUndefined();
  });

  it("has no code when the body isn't Quire's JSON", () => {
    const err = quireApiError(404, "<!DOCTYPE html><html>...</html>", "text/html");
    expect(err.status).toBe(404);
    expect(err.code).toBeUndefined();
  });

  it("leaves retryAfter undefined for a Retry-After that isn't in seconds", () => {
    for (const value of ["Wed, 23 Dec 2026 07:28:00 GMT", "", null]) {
      expect(quireApiError(503, "", null, undefined, value).retryAfter).toBeUndefined();
    }
  });
});
