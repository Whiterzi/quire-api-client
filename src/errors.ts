/**
 * Format a Quire API error into a short user-facing message.
 *
 * Quire's error response shapes vary by status code. The Sep 21 2026
 * release made the HTTP status reflect the kind of failure and reserved
 * 429 for rate limits:
 *   - 400 validation → JSON `{ code: 400, message }` (e.g. a missing name,
 *     or a duplicate / reserved id). Previously these carried `code: 469`.
 *   - 402 with `code: 469` → a plan limit or quota (task limit, custom
 *     fields, dashboard, insight, sublist, chat, doc). Retrying never
 *     helps; upgrading does. Since Oct 16 2026 it is also a bulk call, or
 *     a task create with nested `tasks`, holding more items than the
 *     plan's per-minute rate limit; splitting it helps too.
 *   - 402 with `code: 470` → the subscription has EXPIRED. Distinct from a
 *     plan limit: only resubscribing clears it, and no upgrade path within
 *     the current plan applies.
 *   - 403 with `code: 471` → the account is temporarily blocked.
 *   - 429 → the per-minute / per-hour API rate limit, and only that. Always
 *     carries `Retry-After`.
 *   - 409 / 408 → JSON whose `code` echoes the status since Oct 30 2026
 *     (it was 400 / 500). 409 is a value in use, such as a status value
 *     or an approval category's id.
 *   - 401 / 403 / 404 → a full HTML error page
 *
 * Pre-Sep-21 servers returned 469 as a bare status, and wrapped quota in
 * HTTP 429 with a `code: 469` body. Both are still recognised — the
 * `code: 469` body check runs regardless of status, so a client talking to
 * an older server keeps getting the quota message rather than a misleading
 * "retry after" one.
 *
 * Dropping raw HTML from thrown Errors keeps consumer-facing failures
 * readable — otherwise the caller surfaces an entire <!DOCTYPE html>
 * document.
 */

const STATUS_HINTS: Readonly<Record<number, string>> = Object.freeze({
  400: "bad request",
  401: "unauthorized — token invalid or expired",
  402: "payment required — plan limit or expired subscription",
  403: "forbidden — missing Authorization header or insufficient OAuth scope",
  404: "not found — resource may have been deleted or the OID/ID is wrong",
  409: "conflict",
  429: "rate limited",
});

// Quire plan-gates a handful of requests with a bare HTML 403 — no JSON
// code, no distinguishing body. Verified via tests/quire_api/subscription.test.ts.
// Two shapes of gating:
//   - Whole-endpoint gate (SUB3): /task/search-organization/ is paid-only
//     as a whole. Only include paths where the plan check fires BEFORE
//     the resource lookup, so a 403 can be attributed to the plan and not
//     to a missing resource. /task/search-folder/ resource-checks first
//     (SUB5 → 404 on bogus oid), so we can't tell plan-gated apart from
//     not-found there; intentionally excluded.
//   - Query-param gate (SUB6): `limit=no` on /task/search/ requires the
//     paid `qoApiSearchLimit` quota. The endpoint itself is not paid-only,
//     so we only flag 403s where the offending param is present — a
//     regular /task/search/ 403 from scope/membership falls through to
//     the generic hint.
const PAID_ONLY_PATH_PREFIXES: readonly string[] = Object.freeze([
  "/task/search-organization/",
]);

function isPaidOnlyPath(path: string | undefined): boolean {
  if (!path) return false;
  if (PAID_ONLY_PATH_PREFIXES.some((prefix) => path.startsWith(prefix))) {
    return true;
  }
  if (
    path.startsWith("/task/search/") &&
    /[?&]limit=no(?:&|$)/.test(path)
  ) {
    return true;
  }
  return false;
}

// A 404 on a task OID path (e.g. /task/{oid}, /task/move/{oid},
// /task/undo-remove/{oid}) usually means the cached OID is stale — the task
// may have been recreated or the earlier OID was never correct. When the
// user referenced the task by its numeric id (e.g. "#408"), the caller can
// recover via `getTaskByProjectAndId(projectId, taskId)`. Steer it there.
// Excludes /task/id/... (already the resolved form — hinting back at
// get_task_by_id would loop), /task/search* (those take project/org/
// folder OIDs, not task OIDs), and /task/transfer/ (the source task is
// rarely the culprit there — see isTaskTransferPath below).
const TASK_OID_PATH_PATTERNS: readonly RegExp[] = Object.freeze([
  /^\/task\/[^/?]+(?:$|\?)/,
  /^\/task\/(?:move|undo-remove|list)\/[^/?]+(?:$|\?)/,
]);

function isTaskOidPath(path: string | undefined): boolean {
  if (!path) return false;
  if (path.startsWith("/task/id/")) return false;
  return TASK_OID_PATH_PATTERNS.some((re) => re.test(path));
}

// Issue #16 — `/task/transfer/{oid}?project=<dest>` 404s misread as a
// stale source OID under the generic hint. In practice the source task is
// almost never the culprit: the destination `project` slug is wrong, the
// caller lacks membership there, or the transfer is project→Inbox (Quire
// only allows the reverse). Branch the message before the generic hint
// fires so the caller debugs the destination, not the source.
const TASK_TRANSFER_PATH_PATTERN = /^\/task\/transfer\/[^/?]+(?:$|\?)/;

function isTaskTransferPath(path: string | undefined): boolean {
  return path !== undefined && TASK_TRANSFER_PATH_PATTERN.test(path);
}

export function formatQuireError(
  status: number,
  body: string,
  contentType: string | null,
  path?: string,
  retryAfter?: string | null,
): string {
  // Body-code checks run BEFORE the status branches below. Since Sep 21
  // 2026 the status carries the category (402 / 403) and the body code the
  // specific cause; on older servers quota arrived as a bare 469 or wrapped
  // in a 429, and the generic 429 path would mis-tell the caller to wait
  // and retry when retrying can never help.
  const bodyCode = extractCode(body, contentType);
  const bodyMessage = extractMessage(body, contentType);

  // 470 — expired subscription. Checked before 469 so it doesn't get
  // reported as a plan limit: no upgrade clears an expired subscription.
  if (bodyCode === 470) {
    return bodyMessage
      ? `Quire subscription expired (470): ${bodyMessage} See https://quire.io/pricing.`
      : "Quire subscription expired (470). Resubscribe at https://quire.io/pricing.";
  }

  // 471 — temporarily blocked account. Not a permissions problem, so keep
  // it clear of the generic 403 hint about OAuth scopes.
  if (bodyCode === 471) {
    return bodyMessage
      ? `Quire account temporarily blocked (471): ${bodyMessage}`
      : "Quire account temporarily blocked (471). Try again later or contact Quire support.";
  }

  if (status === 469 || bodyCode === 469) {
    return bodyMessage
      ? `Quire quota exceeded (469): ${bodyMessage} See https://quire.io/pricing.`
      : "Quire quota exceeded (469). See https://quire.io/pricing.";
  }

  if (status === 403 && isPaidOnlyPath(path)) {
    return "Quire API error 403: this request requires a paid Quire plan. See https://quire.io/pricing.";
  }

  if (status === 429) {
    const wait = formatRetryAfter(retryAfter);
    return wait
      ? `Quire API error 429 (rate limited — retry after ${wait})`
      // No Retry-After header on the response. Quire's rate limits are
      // minute-bucketed (qrlMin* / qrlHr* — see boeneo's RateLimit code),
      // so 60s is the safe floor: if the bucket is one-minute, waiting a
      // full minute clears it; if it's hour-bucket, the caller will get
      // another 429 at 60s and can back off further.
      : "Quire API error 429 (rate limited — wait at least 60s before retrying; precise wait time unavailable)";
  }

  if (contentType && contentType.includes("application/json")) {
    try {
      const parsed = JSON.parse(body) as { message?: unknown };
      if (typeof parsed.message === "string" && parsed.message.length > 0) {
        return `Quire API error ${status}: ${parsed.message}`;
      }
    } catch {
      // fall through to the short-hint path
    }
  }

  const hint = STATUS_HINTS[status];
  const base = hint
    ? `Quire API error ${status} (${hint})`
    : `Quire API error ${status}`;

  if (status === 404 && isTaskTransferPath(path)) {
    return `${base}. On /task/transfer this is most likely the destination \`project\` id (wrong slug, no membership, or a project→Inbox transfer — which Quire forbids). The source task OID is rarely the cause here; verify \`project\` and your destination access before re-resolving the task.`;
  }
  if (status === 404 && isTaskOidPath(path)) {
    return `${base}. If the user referenced the task by its numeric id (e.g. "#408"), call \`get_task_by_id(projectId, taskId)\` to resolve a current OID.`;
  }
  return base;
}

// The JSON body's `code`, which since Sep 21 2026 carries the specific
// cause while the HTTP status carries the category. Read independently of
// status so a pre-Sep-21 server's 429-wrapped 469 is still recognised.
function extractCode(body: string, contentType: string | null): number | null {
  const parsed = parseJsonBody(body, contentType);
  return typeof parsed?.code === "number" ? parsed.code : null;
}

function extractMessage(
  body: string,
  contentType: string | null,
): string | null {
  const parsed = parseJsonBody(body, contentType);
  return typeof parsed?.message === "string" && parsed.message.length > 0
    ? parsed.message
    : null;
}

function parseJsonBody(
  body: string,
  contentType: string | null,
): { code?: unknown; message?: unknown } | null {
  if (!contentType || !contentType.includes("application/json")) return null;
  try {
    return JSON.parse(body) as { code?: unknown; message?: unknown };
  } catch {
    return null;
  }
}

// Parse the Retry-After header into a short human string. Accepts the
// delta-seconds form (RFC 7231 §7.1.3 — "120") that Quire uses in
// practice; falls back to the raw value for HTTP-date or unparseable
// inputs so the wait time still surfaces rather than getting dropped.
function formatRetryAfter(retryAfter: string | null | undefined): string | null {
  if (!retryAfter) return null;
  const trimmed = retryAfter.trim();
  if (!trimmed) return null;
  if (!/^\d+$/.test(trimmed)) return trimmed;

  const secs = Number.parseInt(trimmed, 10);
  if (secs < 60) return `${secs}s`;
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return s ? `${m}m ${s}s` : `${m}m`;
}

// The delta-seconds form of Retry-After, the only one Quire sends, as a number.
function retryAfterSeconds(retryAfter: string | null | undefined): number | undefined {
  const trimmed = retryAfter?.trim();
  return trimmed && /^\d+$/.test(trimmed) ? Number.parseInt(trimmed, 10) : undefined;
}

// Thrown by QuireClient for any API response that isn't a success, except a
// 401 that a token refresh can't clear (QuireAuthRevokedError). The message is
// formatQuireError's; read `status` and `code` to tell failures apart
// instead of matching on it.
export class QuireApiError extends Error {
  constructor(
    message: string,
    /** The HTTP status. */
    public readonly status: number,
    /**
     * The `code` of Quire's JSON body: the status echoed, or a specific cause
     * such as 469 (plan limit), 470 (subscription expired) or 471 (account
     * blocked). Undefined when the body isn't Quire's JSON, e.g. an HTML page.
     */
    public readonly code?: number,
    /** `Retry-After` in seconds, when the response has one. Quire sends it with every 429. */
    public readonly retryAfter?: number,
  ) {
    super(message);
    this.name = "QuireApiError";
  }
}

export function quireApiError(
  status: number,
  body: string,
  contentType: string | null,
  path?: string,
  retryAfter?: string | null,
): QuireApiError {
  const err = new QuireApiError(
    formatQuireError(status, body, contentType, path, retryAfter),
    status,
    extractCode(body, contentType) ?? undefined,
    retryAfterSeconds(retryAfter),
  );
  // Start the stack at the caller: error reports may keep only its top frames.
  Error.captureStackTrace?.(err, quireApiError);
  return err;
}

// Thrown by QuireClient when the user's Quire OAuth grant is gone — either
// revoked by the user / admin, or expired past the refresh window. The
// message is user-facing: it surfaces through CLI output / UI as-is, so
// the consumer can tell the user exactly what to do. Consumers may pass a
// custom message tailored to their UX (e.g. "run `quire login` again").
export class QuireAuthRevokedError extends Error {
  constructor(
    message = "Quire authorization has been revoked or expired. Please reauthorize.",
  ) {
    super(message);
    this.name = "QuireAuthRevokedError";
  }
}

// Thrown by the package's `refreshTokens` helper, and by any consumer-
// supplied `refreshTokens` callback, when Quire's `/oauth/token` endpoint
// rejects the request. `oauthError` is the RFC 6749 §5.2 `error` code from
// Quire's JSON body, when the body is one. Only `invalid_grant` means the
// refresh token itself is dead (the user revoked the app, or the grant is
// gone), and only that makes `QuireClient` wipe the user's stored tokens.
// Every other failure keeps them: a 5xx or network error, `invalid_client`
// (the app's own credentials, so every user at once), `server_error`
// (which Quire sends with a 400), and a body that isn't an OAuth error at
// all, such as the HTML 403 page served when the caller's IP is blocked.
export class QuireTokenRefreshError extends Error {
  constructor(
    public readonly status: number,
    public readonly oauthError?: string,
  ) {
    super(
      `Quire token refresh failed: ${status}${oauthError ? ` ${oauthError}` : ""}`,
    );
    this.name = "QuireTokenRefreshError";
  }
}
