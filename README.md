# @quire-io/api-client

A TypeScript client for the [Quire](https://quire.io) [REST API](https://quire.io/dev/api/).

Typed wrappers around `fetch`, OAuth helpers, and error-formatting utilities for the Quire API. Used by the [Quire CLI](https://github.com/quire-io/quire-cli) and other Node-based Quire integrations.

> **Status:** stable since 1.0.0 — the public API follows semver, so a breaking change needs a major version.

## Install

```bash
npm install @quire-io/api-client
```

Requires Node.js 20+.

## What's in the box

| Module | Exports |
|---|---|
| `QuireClient` | Authenticated client covering tasks, projects, organizations, comments, chats, documents, insights, dashboards, reminders, partners, sublists, statuses, tags, custom fields, attachments, timelogs, approvals, undo, app storage. Auto-refreshes tokens via a caller-supplied callback. See [COVERAGE.md](COVERAGE.md) for the full per-endpoint table. |
| `exchangeCode` / `refreshTokens` / `revokeToken` | Parametrized OAuth helpers. Supports both confidential clients (pass `clientSecret`) and public PKCE clients (pass `codeVerifier`). |
| `formatQuireError` | Maps an HTTP error response into a short, user-readable string. Knows about Quire's quota / rate-limit / paid-plan signals. |
| `QuireApiError`, `QuireAuthRevokedError`, `QuireTokenRefreshError` | Typed errors thrown by `QuireClient` and the OAuth helpers. |
| `parseQuireUrl` | Parses a `quire.io` URL into a `{ kind, ... }` descriptor. |
| `looksLikeOid` | Distinguishes a 24-char Quire OID from a slug / numeric id. |
| `resolveColor`, `COLOR_TABLE`, `NAMED_COLORS` | Quire's fixed icon-color palette + friendly name lookup. |
| Type definitions | `QuireTask`, `QuireProject`, `QuireOrganization`, `QuireUser`, `QuireRecurrence`, etc. |

## Usage

Register an OAuth client and look up scopes / endpoints in the [Quire API docs](https://quire.io/dev/api/).

### Confidential client (e.g. server-side OAuth)

```ts
import {
  QuireClient,
  exchangeCode,
  refreshTokens,
} from "@quire-io/api-client";

const tokens = await exchangeCode({
  apiServer: "https://quire.io",
  clientId: process.env.QUIRE_CLIENT_ID!,
  clientSecret: process.env.QUIRE_CLIENT_SECRET!,
  code,
  redirectUri: "https://your.app/callback",
});

const client = new QuireClient({
  tokens,
  apiServer: "https://quire.io",
  refreshTokens: (refreshToken) =>
    refreshTokens({
      apiServer: "https://quire.io",
      clientId: process.env.QUIRE_CLIENT_ID!,
      clientSecret: process.env.QUIRE_CLIENT_SECRET!,
      refreshToken,
    }),
  onTokenRefresh: async (newTokens) => {
    await db.saveTokens(userId, newTokens);
  },
});

const me = await client.getMe();
```

### Public PKCE client (e.g. CLI / installed app)

```ts
import {
  QuireClient,
  exchangeCode,
  refreshTokens,
} from "@quire-io/api-client";

// During login: PKCE code_verifier is generated alongside code_challenge
// and stored in memory until the redirect comes back.
const tokens = await exchangeCode({
  apiServer: "https://quire.io",
  clientId: "your-cli-public-client-id",
  code,
  redirectUri: "http://127.0.0.1:54321/callback",
  codeVerifier,
});

const client = new QuireClient({
  tokens,
  apiServer: "https://quire.io",
  refreshTokens: (refreshToken) =>
    refreshTokens({
      apiServer: "https://quire.io",
      clientId: "your-cli-public-client-id",
      refreshToken,
    }),
  onTokenRefresh: async (newTokens) => {
    await fs.writeFile(credPath, JSON.stringify(newTokens), { mode: 0o600 });
  },
});
```

### Signing out

`revokeToken` revokes a token your app was given (`POST /oauth/revoke`, RFC 7009), e.g. when the user signs out:

```ts
import { revokeToken } from "@quire-io/api-client";

await revokeToken({
  apiServer: "https://quire.io",
  clientId: process.env.QUIRE_CLIENT_ID!,
  clientSecret: process.env.QUIRE_CLIENT_SECRET!,
  token: tokens.refreshToken,
});
```

- **A refresh token** takes the authorization with it, every organization and project it covers: the access tokens issued from it stop working too, and your app gets the `token-revocation` webhook event. It needs `clientSecret`.
- **An access token** is revoked alone; the refresh token keeps working. A public PKCE client, which gets no refresh token, revokes its access token with `clientId` alone.
- A user who authorizes your app again gets the same refresh token (unless the app's scopes changed in between). If your app serves several workspaces and the same Quire user signs in from more than one, they all hold that token, and revoking it signs out every one: revoke it only once none of them uses it.
- It resolves for an unknown or already revoked token too, and throws on `401` when the client credentials don't match.
- Pass `signal` to give up on the request, e.g. `signal: AbortSignal.timeout(10_000)`. An aborted signal rejects the call with its reason, here a `TimeoutError`. `exchangeCode` and `refreshTokens` take one too.

### Timeout

By default a request may run as long as `fetch` lets it. Pass `timeout`, in milliseconds, to give up sooner:

```ts
const client = new QuireClient({ tokens, apiServer: "https://quire.io", timeout: 10_000 });
```

- The call rejects with a `TimeoutError` (a `DOMException`: check `err.name`), not a `QuireApiError`.
- It counts the whole request: a token refresh, the retry after it, and reading the response. A method that sends several requests, such as `getMyTasks`, gives each its own.
- File uploads and downloads count too: use a client without it for large files.
- A write that timed out may still have gone through, so check before sending it again.
- Your `refreshTokens` callback isn't cancelled, and the tokens it gets are still kept. To limit it as well, pass a `signal` to the `refreshTokens` helper.

### Logger

`QuireClient` is silent by default. Pass a `logger` to surface API errors:

```ts
new QuireClient({
  tokens,
  apiServer: "https://quire.io",
  logger: {
    error: (msg, ctx) => console.error(msg, ctx),
    info: (msg, ctx) => console.log(msg, ctx),
  },
});
```

The logger interface is `{ error, info, debug?, warn? }` — any structural match works.

## Search filters

`searchTasks` (project), `searchTasksInOrganization`, and `searchTasksInFolder` all accept the same `QuireTaskSearchParams` shape. See the [interface in `src/client.ts`](src/client.ts#L113-L199) for the full field list and per-field JSDoc; this section covers the grammar shared across many fields.

`createdBy` and `sourceRef` go out as `?created-by=` and `?source-ref=`, the names the API doc gives since Oct 30 2026. `sourceRef` takes a key of a task's `sourceRef` object and matches the tasks that have it, whatever its value.

### Boolean grammar (user / tag / priority / type / createdBy / recurring)

`assignee`, `assignor`, `follower`, `createdBy`, `tag`, `priority`, `type`, `recurring` all share the same grammar:

| Token | Meaning |
|---|---|
| `,` | AND |
| `\|` | OR |
| `!` | NOT |

Values pass through verbatim — the server parses. Quote names containing spaces or special characters: `tag: '"In Progress"'`.

### Date columns

`created`, `edited`, `archived`, `unarchived`, `toggled`, `start`, `due` accept three operand styles:

| Style | Example | Notes |
|---|---|---|
| Keyword | `due: "today"` | `past`, `yesterday`, `today`, `tomorrow`, `upcoming`, `last7d`, `next7d`, `lastWeek`, `thisWeek`, `nextWeek` — timezone is the caller's. |
| `op:value` | `created: "ge:2026-01-01T00:00:00Z"` | Ops: `ge`, `gt`, `le`, `lt`, `eq`, `ne`, `between`, `notBetween`. Operand is ISO 8601; `between` / `notBetween` are inclusive on both ends. |
| Null | `archived: "isNull"` | `isNull` / `isNotNull`, nullable fields only. |

`start` and `due` additionally accept a date-only operand (`YYYY-MM-DD`) that expands to a whole-day window in the caller's timezone.

### Numeric custom fields (May 27 2026)

Number / Money / Duration custom fields accept the **same `op:value` grammar** as date columns — `ge:` / `gt:` / `le:` / `lt:` / `eq:` / `ne:` / `between:v1,v2` (inclusive) / `notBetween:v1,v2` / `isNull` / `isNotNull` (case-insensitive). A bare value is exact match (equivalent to `eq:`). Duration operands use the same `8h` / `30m` shape as the `modified` interval.

```ts
await client.searchTasks(projectOid, {
  customFields: {
    Cost: "ge:100",                 // Money: ≥ 100
    Score: "between:50,150",         // Number: 50 ≤ x ≤ 150
    Effort: "between:8h,40h",        // Duration: 8h ≤ x ≤ 40h
  },
});
```

Other custom-field types are exact match — `Email` / `Hyperlink` also accept `~` / `~*` prefix for regex; `Text` custom fields aren't searchable here (use the top-level `text` parameter for full-text search).

### Scope restrictions

`sublist` and `customFields` are **project-scope only** — the org and folder endpoints reject them with `Unsupported query parameter`.

### Pagination

Pair `limit` (integer, or `"no"` for unlimited; free-plan cap is 30) with `cursor`. The last item of each page carries a `cursor` field; pass it as the next request's `cursor` (with the same `limit` and filters) to fetch the next page. The absence of `cursor` on the final item signals end of stream.

- A cursor reaches at most **1,000,000 rows** deep; a deeper one is `400`. Narrow the search with filters instead.
- A `sublist` search is never paged: it returns no `cursor`, and `cursor` can't be combined with `sublist` (`400`). Pass a `limit` big enough, or `"no"`, to get every match.

### Examples

Mixed filters — boolean grammar, date range, pagination cap:

```ts
const tasks = await client.searchTasks(projectOid, {
  status: "active",
  tag: '"In Progress",urgent',         // (In Progress) AND urgent
  assignee: `${me.oid}|${teammate.oid}`, // me OR teammate
  due: "between:2026-05-01,2026-05-31",
  priority: "high|urgent",
  limit: 50,
});
```

Recently modified (any edit, comment, status flip, etc.) — use the `modified` interval, **not** a date column:

```ts
const recent = await client.searchTasks(projectOid, {
  modified: "7d",        // "24h" / "30m" also valid; default is "7d"
  status: "active",
  limit: 50,
});
```

`modified` defaults to `"7d"` if omitted; pass `modified: false` to search the full history. The response isn't sorted by modified time — sort client-side on `QuireTask.modified` if you need most-recent-first.

## Compact responses

Pass `compact: true` when you create, update, move or restore one of the records below and only need its identifiers. Quire then skips reloading and rendering the record, and the result type narrows to match. `listTasks` and `listSubtasks` take it too.

```ts
const { oid } = await client.createSublist("project", projectOid, { name: "Sprint 12" }, { compact: true });

const refs = await client.listTasks(projectOid, { compact: true });   // { oid, id, cursor? }[]
```

| Record | Compact result |
|---|---|
| Task, organization, project, sublist, document, chat, insight, dashboard | `{ oid, id }` |
| Comment, reminder, tag | `{ oid }` |
| Custom field | `{ name }` |
| Approval category | `{ id }` |
| Status | `{ value }` |

`listTaskTree` and the bulk create, update and approve methods take `return: "compact"` instead, which doesn't narrow the result type. `bulkMoveTasks` and `bulkTransferTasks` are compact by default: pass `return: "full"` for the records.

## Followers

Follower fields share one value grammar everywhere they appear: a user **OID, ID, or email**, plus these special values:

| Value | Meaning |
|---|---|
| `"me"` | The authenticated user |
| `"app"` | The application itself (receives hook notifications) |
| `"app\|team"`, `"app\|team\|channel"` | App follower routed to a team / channel |
| `"app\|/path"` | Appended to the registered hook URL — hook `https://super.app/hooks/standard` + `"app\|/soc1/33456/a7"` → `https://super.app/hooks/standard/soc1/33456/a7` |
| `"inherit"` | **Tasks only.** On add: pull in the parent task's followers. On remove: drop the ones inherited from the parent. |

Three field shapes, all optional and independent:

- `followers` — replaces the entire list.
- `addFollowers` / `removeFollowers` — edit in place, leaving the rest alone.

| Method | `followers` | `addFollowers` / `removeFollowers` |
|---|---|---|
| `createTask` / `createSubtask` / `createTaskRelative` | ✅ | — (create has no list to diff) |
| `updateTask` | ✅ | ✅ |
| `bulkCreateTasks` / `bulkCreateSubtasks` / `bulkUpdateTasks` | ✅ | ✅ (update only — items are free-form records, sent as is but for [`customFields`](#custom-field-values)) |
| `updateProject` | ✅ | ✅ |
| `updateOrganization` | ✅ | ✅ |
| `createChat` / `createDocument` | ✅ | — |
| `updateChat` / `updateDocument` | ✅ | ✅ |

```ts
// Follow a task as the current user, and route notifications to the app.
await client.updateTask(taskOid, { addFollowers: ["me", "app|eng|alerts"] });

// Stop following, but leave everyone else alone.
await client.updateTask(taskOid, { removeFollowers: ["me"] });

// Pin the list to exactly these two.
await client.updateTask(taskOid, { followers: [aliceOid, "bob@example.com"] });
```

Notes:

- A new task, doc or chat is followed only by the users in its `followers`, plus, for a task or doc, anyone @mentioned in its description. Since the Oct 29 2026 server release the creating user is no longer added automatically — include `"me"` to keep following what you create.
- Responses carry followers back as objects (`{ oid, id, name }[]`) on `QuireTask.followers`, `QuireProject.followers`, `QuireOrganization.followers`, `QuireChat.followers`, `QuireDocument.followers` — not as the string refs you sent.
- Documents are followable only when **project-owned**; sending follower fields for other owner types returns `400`.
- With read access only, on a project, task, doc or chat, `addFollowers` / `removeFollowers` may name only yourself (`"me"`, or `"app"` for the app on your behalf); anyone else is `403`, even along with yourself. `followers` takes edit access even as `["me"]` (Oct 30 2026). An organization takes edit access for any follower change.
- On a task, chat or doc, a user `removeFollowers` removes stops getting notifications about it, even if they follow the project or, on a task, are assigned to it. A task lists such a user in `mutes`, and `addFollowers` takes them off. For tasks this works again since the Dec 16 2026 server release (zkoss/boeneo#26420); before it, they kept getting notifications.
- An app follower is given only as `"app"` and its `app|…` forms. A response returns it as a raw `ap|…` OID, which since the Dec 16 2026 server release is `400` in `followers` and `addFollowers`; `removeFollowers` still takes it. So don't write a list read back from a response as `followers` if it may hold an app follower: use the deltas.
- `searchTasks` has a separate read-side `follower` filter — see [Search filters](#search-filters).

## Record visibility (`members`, `private`)

Sublists, documents, chat channels, insights, dashboards and reminders take an optional `members` list at creation, which decides who can see the record. It is a tri-state, and all three states come back explicitly so they can be told apart:

| Sent | Meaning | Returned as |
|---|---|---|
| omitted, or `null` | Every member of the owner (the default) | `null` |
| `[]` | The owner's admins only | `[]` |
| `["me", "bob@example.com"]` | Only those users | list of user objects |

```ts
const mine = await client.createSublist("project", projectOid, {
  name: "Q3 planning",
  members: ["me"],          // only you
});
```

Rules worth knowing before you send it:

- **Create-only.** There is no way to change `members` afterwards — recreate the record.
- Every listed user must already be a member of the owner, and a non-empty list **must include you**. A non-member is rejected with `400` rather than being dropped silently the way a task's `assignees` are.
- `members` cannot be combined with `partner` — that already shares the record with the whole project and the external team. The pair is `400`.
- Responses return `members` as user objects (`{ oid, id, name }`), matching `followers` and `mutes`. Before the Sep 21 2026 server release it was a list of OID strings.

### Hiding from guests and public visitors (`private`)

Sublists, documents, chat channels, insights and dashboards also take `private`, which hides the record from guests and from the visitors of a public project or of a share link — the same switch a custom field has. It is a choice only while every member can see the record (`members` is `null` and there is no `partner`):

```ts
await client.createDocument("project", projectOid, { name: "Salaries", private: true });
await client.updateDocument(docOid, { private: false });   // guests can see it again
```

- Defaults to `false`, and unlike `members` it **can be changed** afterwards with the `update*` methods.
- It is returned only while it is a choice. A record with `members` or a `partner` is always hidden from guests and visitors, so `private` is absent from its response, `true` is accepted as a no-op, and `false` is `400`.
- Reminders don't have it.

## Custom field values

Task writes take custom-field values in `customFields`, keyed by the field's display name. Quire wants each one as a top-level key named after the field and rejects a key named `customFields` (`400 Not allowed: customFields`), so the client moves them up before it sends. That goes for `createTask`, `createSubtask`, `createTaskRelative` and `updateTask`, for the nested `tasks` of the three creates, and for every item of `bulkCreateTasks` / `bulkCreateSubtasks` (nested `tasks` included) and `bulkUpdateTasks`.

```ts
await client.bulkCreateTasks(projectOid, [
  {
    name: "Design",
    customFields: { Points: 3, "Work time": 7200 },   // sent as "Points": 3, "Work time": 7200
    tasks: [{ name: "Mockups", customFields: { Points: 1 } }],
  },
]);
await client.bulkUpdateTasks(projectOid, [{ id: 12, customFields: { Points: 5 } }]);
```

- A key given both at the top level and in `customFields` keeps its top-level value, so `customFields` never changes `name`, say, or a bulk-update item's `oid` / `id`.
- `customFields: null` is dropped. In a bulk item, a `customFields` that isn't an object is sent as is, and Quire rejects the batch naming the item.
- Before 1.2.13 the bulk methods sent their items as is, so a `customFields` in one failed the whole batch with that `400`.

## Custom field access

A custom field can limit who sees and edits its values. `addProjectField` / `updateProjectField` type these keys as `QuireFieldAccess`, and `addInsightField` / `updateInsightField` take the same:

```ts
await client.addProjectField(projectOid, {
  name: "Salary",
  type: "money",
  viewMembers: ["me", "hr@example.com"],   // only these users see the values
  editMembers: ["hr@example.com"],         // and only HR can change them
});

// Read-only in Quire, but still writable from your sync job
await client.updateProjectField(projectOid, "External ID", { locked: true });
```

| Key | Sent | Returned on `QuireFieldDefinition` |
|---|---|---|
| `viewMembers` | user refs (OID, ID, email, `"me"`); `[]` = admins only; `null` lifts it | user objects; absent = no restriction |
| `editMembers` | same; editing also requires viewing | user objects; absent = anyone who can edit the task |
| `locked` | `true` stops everyone editing the values **in Quire**, admins included | `true`, or absent |

- An admin not named in `viewMembers` still sees the definition, but not the values: the API leaves the field out of the tasks it returns. Writing a field the caller can't edit is `400`, and a field the caller can't view is an unknown `searchTasks` parameter (`400`).
- `locked` doesn't apply to the API — your writes still go through. `editMembers` does.
- `private` (hidden from guests and public visitors) is a choice only without `viewMembers`: with it the field is always hidden from them, so `private: false` is `400`. Clearing `viewMembers` later leaves the field private.
- Like the other field flags, `private` and `locked` come back only when `true`.

## Reminders

A reminder notifies the people it names, either before a task's start/due date or at a time of its own. Unlike every other work endpoint, **`ownerType` is always required** — there is no implied `project`.

```ts
// Standalone reminder on a project
await client.createReminder("project", projectOid, {
  when: "2027-01-15T09:00:00.000Z",
  leads: [{ minutes: 30 }, { days: 1, at: "09:00" }],
});

// Personal reminder in your own inbox
await client.createReminder("project", "-", { when: "2027-01-15T09:00:00.000Z" });

// On a task that already has a start or due date — send `leads` alone
await client.createReminder("task", taskOid, { leads: [{ days: 1 }] });
```

What it fires from depends on the task:

- Task **with** a start or due date → it fires from that date. Sending `when` or `recurrence` is rejected with `400`, because they would be ignored.
- No task, or a task with **neither** date → `when` is required.

`leads` says when to notify ahead of the fire time, one notification each. Each entry names exactly one of `minutes` (an absolute offset) or `days` (calendar days, so it keeps its wall-clock time across a daylight-saving change); `at` (`"HH:mm"`) is only valid with `days` and is read in the creating member's timezone. Omitting `leads` means a single notification at the fire time (`[{ minutes: 0 }]`). Max 30 leads, none negative or beyond 10,000 days.

Listing is by owner, and a project's list includes the reminders on its tasks — narrow it by passing `"task"`:

```ts
await client.listReminders("project", projectOid);        // project + its tasks'
await client.listReminders("task", taskOid);              // just this task's
await client.listReminders("project", projectOid, { limit: 100 });

// Still to fire at a time of their own — e.g. to sync to a calendar
await client.listReminders("project", projectOid, {
  timing: "standalone",
  status: "active",
});
```

Reminders are ordered by `oid` — stable, but **not** chronological, so sort client-side on the field you care about. With a numeric `limit`, the last item of a page carries a `cursor` when more remain.

Two filters narrow a list server-side; omitted, it is unchanged:

- `timing` — `"standalone"` for the reminders firing at their own `when` (no task, or a task with neither a start nor a due date), `"anchored"` for those firing from their task's date (their `when` is null).
- `status` — `"active"` for only those with a notification still to come (not all past, not on a completed or archived task); `"all"` is the default. A page still holds `limit` reminders while that many remain.

`deleteReminder` is **permanent**: a reminder is not moved to the trash and cannot be restored, so there is no undo-remove for it.

## Comment reactions

A comment — on a task or in a chat — carries its emoji reactions as `emojis`: each an `emoji` and the `users` who reacted with it, in the order the apps show them. The field is omitted when there are none.

```ts
await client.addCommentEmojis(commentOid, ["+1", "tada"]);   // 👍 🎉
await client.removeCommentEmojis(commentOid, ["👍"]);

const { emojis } = await client.getComment(commentOid);
// [{ emoji: "🎉", users: [{ oid, id, name }] }]
```

- Give an emoji as itself or by its GitHub / Slack shortcode, with or without colons and in any case — `"+1"`, `":thumbsup:"` and `"👍"` are the same. Names are the safer choice from scripts: no look-alike characters or missing variation selectors. Responses always return the emoji itself. The full list is in Quire's [Emojis](https://quire.io/dev/api/#emojis) reference.
- **Add accepts only the 20 emojis Quire's reaction picker offers.** One invalid emoji rejects the whole call with `400` and nothing is written. Remove accepts any value, so a reaction with an emoji the picker no longer offers can still be removed.
- Both are idempotent and resolve to nothing — read the comment back for the result. At most 20 distinct emojis per call.
- A reaction always belongs to the authorizing user, never the app. The comment's author is notified of each one added.
- `addCommentEmojis` on a missing or deleted comment is `404`; `removeCommentEmojis` is a silent no-op, like every delete.
- The client doesn't validate emojis itself — the server's `400` names the one it rejected. It only refuses an empty list.

## Storage

A small key-value store for your app's own data, such as a sync cursor or a user's settings. It is kept per authorization: a refreshed access token sees the same data, and the data is deleted once the authorization is revoked or expires.

```ts
await client.setStorage("sync.cursor", { since: "2026-12-23T00:00:00Z" });
await client.getStorage("sync.cursor");     // { since: "2026-12-23T00:00:00Z" }
await client.listStorage("sync.");          // { "sync.cursor": { since: ... } }
await client.deleteStorage("sync.cursor");
```

- A value is any JSON value of at most 4 KiB; a larger one is `413`. Setting `null` deletes the key; `undefined` and `NaN`, which have no JSON, throw.
- `getStorage` throws `404` for a key with nothing stored; `deleteStorage` doesn't.
- `listStorage` returns at most 20 entries, by key ascending, and has no paging: narrow it by prefix.
- Name keys with letters, digits, `-`, `_` and `.`. One that a URL has to encode, such as a space, comes back percent-encoded in `listStorage`, and a `/` or `\` is rejected. `id` and `list` are reserved, and a name or prefix can't be just `.` or `..`.
- The number of keys is limited by the user's plan, from 15 on the Free plan: a new key over it is `402` with body `code` 469.

## Errors

| Class | Thrown when |
|---|---|
| `QuireAuthRevokedError` | The user's grant was revoked or expired past the refresh window. The caller should clear stored tokens and prompt the user to re-authorize. |
| `QuireTokenRefreshError` | A token refresh failed. Carries the HTTP `status` and, when Quire's body is an OAuth error, its `oauthError` code. Only `invalid_grant` means the grant is dead: the client converts that to `QuireAuthRevokedError` automatically and calls `onAuthRevoked`. Anything else (5xx, `invalid_client`, `server_error`, a non-OAuth 4xx such as an HTML 403) is rethrown with the stored tokens kept, so callers may retry. A custom `refreshTokens` callback should pass the `error` code too: one that throws without it never revokes. |
| `QuireApiError` | Any other failure of a `QuireClient` call that Quire answered. Carries the HTTP `status`, the `code` of Quire's JSON body (undefined when the body isn't one) and `retryAfter`, the `Retry-After` header in seconds. The body is run through `formatQuireError` for the `message`, so it stays compact and consumer-friendly. |
| `Error` | `exchangeCode` or `revokeToken` failed; the message gives the HTTP status. |

```ts
try {
  await client.createTask(projectOid, { name: "Design" });
} catch (err) {
  if (err instanceof QuireApiError && err.status === 429)
    await sleep((err.retryAfter ?? 60) * 1000);
  else throw err;
}
```

Since the Sep 21 2026 server release the HTTP status carries the category and the JSON body's `code` the specific cause. `formatQuireError` maps them to distinct messages, because the recovery differs:

| Status + body `code` | Meaning | What helps |
|---|---|---|
| `402` + `469` | Plan limit or quota (tasks, custom fields, dashboard, insight, sublist, chat, doc, public projects, export), or a bulk call / nested task create over the plan's per-call cap | Upgrading, or for an oversized batch, splitting it. Retrying as is never does. |
| `402` + `470` | Subscription **expired** | Resubscribing — no in-plan upgrade clears it |
| `403` + `471` | Account temporarily blocked | Waiting, or contacting Quire |
| `429` | The per-minute / per-hour API rate limit, and only this | Backing off; always carries `Retry-After` |
| `400` + `400` | Validation (missing name, duplicate or reserved id) | Fixing the request |
| `409` + `409` | A value in use: a status value, an approval category's id, a custom field's name (body `code` 400 before Oct 30 2026) | Picking another value |

Before that release, plan limits and expired subscriptions both came back as `429`, which invited callers to back off and retry a condition that only upgrading could clear. The body-`code` checks are status-independent, so a client pointed at an older server still gets the right message.

## Development

```bash
npm install
npm test            # offline / mocked unit tests (CI-default)
npm run typecheck   # tsc --noEmit
npm run build       # tsc → dist/
npm run gen-coverage  # regenerate COVERAGE.md from src/client.ts
```

### Live API tests

A separate, **opt-in** suite under [`tests/live/`](tests/live/) exercises
`QuireClient` against the real Quire API. It's gated on a configured env
file (see [tests/live/README.md](tests/live/README.md) for setup) and never
runs during `npm test`.

```bash
npm run test:live:prepare   # one-time OAuth bootstrap → writes tokens to ~/.config/quire/test-api.env
npm run test:live           # run the full live-API suite
```

## License

[MIT](LICENSE) © Potix Corporation
