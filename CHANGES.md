# Changelog

## Unreleased

- **Fix: `bulkRemoveTasks`' result type** — it typed a slot as `{ oid, id? }`, a full `QuireTask` or `null`, and sent `?return=compact` by default. `DELETE /task/bulk-remove` ignores `?return=` and answers one slot per submitted ref: `{ oid }` of the removed task, or `null` for one Quire didn't find (already removed, never existed, or removed with an earlier item's subtree). There is no `id` and no full record, whatever `return` says. The method now resolves to `Array<{ oid: string } | null>` and sends no `return` param. Covered by TBD1, TBD2 and TBDRY3.
    - `options.return` is still accepted, so existing calls compile, but it is `@deprecated` and ignored. `dryRun` works as before, and a dry-run answers the same slots.
    - Code that reads `id` from a slot no longer compiles; it was always `undefined`. Keep the IDs of the refs you sent if you need them.
    - On the wire, the only change is that `?return=compact` is no longer sent; the response is the same.
- **`QuireApiError`** — an API failure of a `QuireClient` call now throws this subclass of `Error`, with the HTTP `status`, the `code` of Quire's JSON body (undefined when the body isn't one) and `retryAfter`, the `Retry-After` header in seconds. Tell failures apart by these instead of matching on the message.
    - `message` is unchanged. `name` is `QuireApiError` where it was `Error`, so `String(err)` and the first line of `stack` start with it.
    - `QuireAuthRevokedError` and `QuireTokenRefreshError` are as before, and aren't subclasses of it. `exchangeCode` and `revokeToken` still throw a plain `Error`.
- **`timeout`** — a new option of `QuireClient`: give up on an API request after this many milliseconds, with a `TimeoutError`. It counts the whole request: a token refresh, the retry after a `401`, and reading the response. File uploads and downloads count too. Off by default. The README has a section on it.
- **`signal` on `exchangeCode` and `refreshTokens`** — an `AbortSignal` passed to `fetch`, as `revokeToken` takes.
- **Project list filters** — `listProjects` and `listProjectsByOrg` take `{ archived, addTask }`: `archived: true` lists archived projects too, and `addTask: true` only those the user can add tasks to, sent as `?add-task=`. The type is exported as `QuireProjectListOptions`.
- **Task writes:**
    - `createTask`, `createSubtask` and `createTaskRelative` take `status`, `successors`, `asUser`, and `tasks` to create subtasks along with the task. `customFields` of the nested `tasks` are flattened at every level, as on bulk-add.
    - `updateTask` takes `asUser`, and `successors`, which replaces the whole list.
- **Storage** — `listStorage`, `getStorage`, `setStorage` and `deleteStorage` keep the app's own data with the authorization, as JSON values by key. The README has a section on it.
- **`listUsers`** — the current user and their colleagues (`GET /user/list`).
- **More fields:**
    - `createTag` takes `global`.
    - The create and update methods of sublists, documents and chats take `id`, `image` and `iconColor`, as those of insights and dashboards do, and `updateInsight` takes `id`.
    - `createSublist` and `createDocument` take `partner`.
- **`compact` on the remaining writes and the task lists** — `{ compact: true }` sends `?return=compact`, and Quire answers with only the record's identifiers. It was on the main task and comment writes and on creating a reminder; now also on:
    - the create, update and undo-remove methods of sublists, documents, chats, insights and dashboards, and `updateSublistMembership`: `{ oid, id }`
    - `updateOrganization` and `updateProject`: `{ oid, id }`
    - `completeTask` and `undoRemoveTask`: `{ oid, id }`; `undoRemoveComment`, `createTag`, `updateTag` and `updateReminder`: `{ oid }`
    - the add, update, rename and move methods of project and insight fields: `{ name }`
    - `addProjectApprovalCategory` and `updateProjectApprovalCategory`: `{ id }`; `createStatus` and `updateStatus`: `{ value }`
    - `listTasks` and `listSubtasks`: `{ oid, id }` per task, plus the last one's `cursor`, exported as `QuireCompactTaskItem`

    The result type follows the option, so calls without it are typed as before. These methods are generic now: `ReturnType<QuireClient["createTag"]>`, say, also covers the compact result; use `QuireTag`.
- **`require()` finds the package** — `exports` has a `default` condition, so `require("@quire-io/api-client")` loads it on Node 20.19+ and 22.12+, which can `require` an ES module; it was `ERR_PACKAGE_PATH_NOT_EXPORTED`. `import` is as before.
- Without the new options and parameters, nothing changes on the wire, but for `bulkRemoveTasks` above.

## 1.2.13 — 2026-12-17

- **Fix: bulk writes flatten `customFields`** — `bulkCreateTasks`, `bulkCreateSubtasks` and `bulkUpdateTasks` sent their items as is, so an item with `customFields`, the shape `createTask` and `updateTask` take, failed the whole batch. Quire takes a custom field as a top-level key named after the field, and rejects a `customFields` key with `400`: `items[0]: Not allowed: customFields` on bulk-add, ``items[0]: Not allowed to access `customFields` `` on bulk-update. Each item's `customFields` now goes out as top-level keys, as on the single-task writes, and so do those in the nested `tasks` of a bulk-add item, at every level. Covered by TBA3 and TBU2.
    - A key given both at the top level and in `customFields` keeps its top-level value, as on the single-task writes, so `customFields` can't change an item's `name`, say, or a bulk-update item's `oid` / `id`. `customFields: null` is dropped.
    - A `customFields` that isn't an object, which free-form items can carry, is sent as is, and Quire rejects the batch naming the item. The single-task writes do the same now: from untyped code they used to spread a string or an array into index keys.
    - The items are typed `QuireBulkCreateTaskItem`, whose `tasks` nest more of them, and `QuireBulkUpdateTaskItem`: each a `Record<string, unknown>` that may carry `customFields?: Record<string, unknown>`. Both are exported. Code that passes `Record<string, unknown>[]` compiles as before.
    - The README has a section on custom field values.
    - An item without `customFields` goes out as before.

## 1.2.12 — 2026-12-16

Follows the **Dec 16 2026** server release (production build 1871). A new OAuth helper and a newly declared field; nothing changes on the wire for existing calls.

- **`revokeToken`** — revokes a token your app was given (`POST /oauth/revoke`, RFC 7009), e.g. when the user signs out. It takes `apiServer`, `clientId`, `clientSecret` and the `token`, and optionally `tokenTypeHint` and `signal`, and resolves to nothing. Covered by OA3-OA5.
    - A refresh token takes the authorization with it, every organization and project it covers: the access tokens issued from it stop working too, and the app gets the `token-revocation` webhook event. An access token is revoked alone, and its refresh token keeps working.
    - `clientSecret` is required, except for an access token issued with PKCE, which a public client revokes with `clientId` alone.
    - A user who authorizes the app again gets the same refresh token (unless the app's scopes changed in between), so all of that user's sign-ins to the app share it, one per Slack workspace say, and revoking it signs out every one.
    - It resolves for an unknown or already revoked token too, and for another app's, which Quire leaves alone. It throws when the client credentials don't match: a `401`, whose `invalid_client` JSON body the API doc gives, but quire.io's front end serves its HTML error page for it, so the message may lack the code.
    - `signal` is an `AbortSignal` passed to `fetch`, to give up on the request; an aborted signal rejects the call with its reason. With `signal: AbortSignal.timeout(10_000)` it rejects with a `TimeoutError` after 10 s rather than running until Node's own fetch timeout, as `quire logout` wants (quire-io/quire-cli#13).
    - COVERAGE.md lists the OAuth helpers, `exchangeCode`, `refreshTokens` and `revokeToken`, in a section of their own.
- **`QuireTask.mutes`** — the users who muted the task and get no notifications about it, even if they are assigned or follow the project. The API has long returned it; the client now declares it. On a task, `removeFollowers` mutes a user who still gets the task as an assignee or through the project, and `addFollowers` takes the mute off. The server had stopped muting them on a task update, so they kept getting notifications; this release mutes them again (zkoss/boeneo#26420). Covered by TF4.
- **No code change:**
    - **Unfollowing a chat or doc** — the API doc now says what `removeFollowers` of `updateChat` / `updateDocument` does without `mutes`: a removed user stops getting notifications about it, even if they follow the project. The client's comments say so too, and `QuireChat`'s comment no longer calls `mutes` a subset of the followers.
    - **An app follower only as `"app"`** — `followers` and `addFollowers` reject an app follower's raw `ap|…` OID, the form a response returns it in, with `400`; `removeFollowers` still takes it. So writing a task's `followers` read back from a response fails if they include an app follower: use the deltas (zkoss/boeneo#26426). `updateTask`'s comment and the README say so.
    - **Formulas in CSV export** — `exportProjectCsv` and `exportProjectCsvById` give a formula (`{{...}}`) in a description, a text field or a comment as its value, as the apps show it. JSON export keeps the Markdown as written.

## 1.2.11 — 2026-12-14

- **Fix: only `invalid_grant` revokes** — `QuireClient` treated any 4xx from `/oauth/token` as a dead grant: it called `onAuthRevoked` and threw `QuireAuthRevokedError`. Quire also answers `400` for `invalid_client` (the app's own credentials) and for `server_error`, and while the caller's IP is blocked its front end serves an HTML `403`. On Dec 13 2026 such a block made quire-mcp drop the stored tokens of every user who called in meanwhile (zkoss/boeneo#26416). Now only `invalid_grant` revokes. Any other failure is rethrown as `QuireTokenRefreshError` with the tokens kept, and a 4xx among them is logged through `logger.warn`.
    - `QuireTokenRefreshError` carries `oauthError`, the `error` code of Quire's JSON body (undefined when the body isn't one), and its message includes it: `Quire token refresh failed: 400 invalid_grant`. The `refreshTokens` helper fills it in.
    - A custom `refreshTokens` callback must pass the code too, `new QuireTokenRefreshError(status, error)`, to keep revoking dead grants: a failure without it never revokes.
    - Nothing changes on the wire.

## 1.2.10 — 2026-12-09

Follows the **Dec 7** and **Dec 9 2026** server releases. A new method; nothing changes on the wire for existing calls.

- **`downloadFile`** (Dec 9) — downloads a file stored in Quire with the access token: an attachment of a task, a comment or a project, or a file in a File field. Pass the file's `url` (`https://quire.io/att/{type}/{ownerOid}/{key}/{name}`); the client sends `GET /api/att/...` to its own `apiServer`, the url's path copied as it is, still percent-encoded. It resolves to `{ status, bytes, contentType, name, contentRange, etag, lastModified }`, `bytes` a `Uint8Array` of the whole body. A url without that path, such as a file from Google Drive, OneDrive, Dropbox or Box, throws before any request; download those from their service. Covered by A9-A12.
    - `{ range }` sends `Range`, e.g. `bytes=0-1048575`: the response is `206`, with `contentRange`, and a range past the end of the file is `416`. Ask for parts of a large file this way.
    - `{ ifNoneMatch }` and `{ ifModifiedSince }` take the `etag` and `lastModified` of an earlier download: an unchanged file resolves with `status` `304` and no bytes, where other methods throw on any status that isn't 2xx.
    - Errors are JSON, as elsewhere: `403` when you can't read what the file belongs to, `404` no such file (a part of the url changed, too), `502` the file couldn't be read. At most 4 downloads with the same token run at once; another is `429` with `Retry-After: 30`. Each counts as one call against the rate limit, whatever its size.
    - `name` comes from `Content-Disposition`. It is the name the url spells, which can differ from the attachment's `name`: an `é` in `name` is an `e` in the url.
- **No code change** (Dec 7):
    - **File field values** — a file in a File field now has the shape of an entry of `attachments[]`, `QuireAttachment`: `createdAt` is an ISO 8601 string and `createdBy` a user object (`{ oid, id, name }`). They were milliseconds since the epoch and the uploader's OID, as the 1.2.9 notes say. A formula that returns files, and a task in a webhook, do the same. A task's custom field values are `unknown` to the client, so cast a File field's value to `QuireAttachment[]`; its comment now says so. A6 checks both.
    - **Formula values** — a formula field that returns time logs, an approval, tags, an external team, favorites or comments gives them in the shape of the task's own field, or of `getComment`, not in the stored form (epoch times, OIDs). The client leaves a formula field's value `unknown` as well. `evaluateFormula` computes its own values from a task's GET and is unaffected.

## 1.2.9 — 2026-12-07

Follows the **Dec 4 2026** server release. A new optional parameter and a new method; nothing changes on the wire for existing calls.

- **Upload into a File field** — `attachTaskFile` takes `{ field }`, the name of one of the task's File custom fields: the file is added to the files that field holds, instead of the task's attachments. The response is the same `{ name, url, length }`. A field that isn't a File field you can edit, or no such field, is `400`. The name goes in the query, a space as `+` and a `+` as `%2B`. Covered by A5-A7.
    - On a task's GET, a File field's value lists its files as `attachments[]` does, except that each `createdAt` is milliseconds since the epoch and `createdBy` is the uploader's OID, not a user object. The Dec 7 2026 server release gives them the `attachments[]` shape.
- **`attachTaskFileByProjectAndId`** — the same upload, `field` included, addressed by the project's ID and the task's ID (`POST /task/attach/id/{projectId}/{taskId}/{filename}`), as `getTaskByProjectAndId` reads a task. `projectId` is `-` for a personal task in My Tasks. The client had only the OID form. Covered by A8.

## 1.2.8 — 2026-11-26

Follows the **Nov 6**, **Nov 13**, **Nov 18** and **Nov 24 2026** server releases. New optional fields only; nothing changes on the wire for existing calls.

- **Field `editable`** — a `QuireFieldDefinition` now carries `editable`: whether you can set that field's values through the API, on the tasks you can edit. It's `false` for a `formula` field, when you can't edit tasks in the project (a guest, or an app not granted editing tasks), and when the field's `viewMembers` / `editMembers` leaves you out (an empty list admits the admins only); `locked` doesn't count. Returned on a project's fields only, and ignored when adding or updating a field. The Nov 18 release added it as `valueEditable`; Nov 24 renamed it to `editable` and keeps `valueEditable` as an alias, same value, for now. `QuireFieldDefinition` declares both; read `editable`. Covered by PF8.
- **`updateTag` moves a tag between scopes** — the body takes `global` and `project` (Nov 13). `global: true` makes the tag available across the organization's projects; `global: false` limits it to one `project`, which is then required. `project` is the project's OID, ignored when `global` is true. Passing `project` without `global` is `400`; with `global: false` in an organization, the project must belong to the tag's organization, else `404`. `QuireTag` declares `global`. Covered by TAG2b.
- **No code change:**
    - **Webhook `taskSummaries`** (Nov 6) — each task in a webhook's `taskSummaries` now also carries `nameText` / `nameHtml` and `descriptionText` / `descriptionHtml`, as a task's GET does. The client doesn't model webhook payloads, so nothing changes here.
    - **Task `createdAt` / `createdBy` on update** (Nov 13) — the server now rejects them with `400`. `updateTask`'s body never offered either, so the client's surface is unchanged.

## 1.2.7 — 2026-11-04

Follows the **Nov 3 2026** server release (production build 1863). New optional parameters only; `peekaboo` widens to `boolean | number | string`.

- **CSV export takes `comments`** — `exportProjectCsv` and `exportProjectCsvById` take `{ comments: true }` to include each task's comments, oldest first, as `<author>, <when>:` and the text on the next line. Each is in a column of its own, or a task's are all in one column, separated by a blank line, with `merge`. Comments without text are skipped. Covered by P8c.
- **`peekaboo` as a time** — on task create and update alike, `true` hides a task indefinitely, a positive integer up to 10000 for that many days, and a larger one until then, in milliseconds since the epoch. It also takes a date/time string, such as `2026-11-04T09:30Z`, or a date only, for 6 AM that day in the user's time zone. A past time, such as one in seconds, is `400`; the task shows again within the hour after the time. Covered by TP4-TP8.
    - `updateTask` used to read every integer as such a time, so `7` showed the task again at once. Its comment said so; it now says this.
    - `createTask`, `createSubtask` and `createTaskRelative` take `peekaboo`, which the API doc has listed but the client didn't take.
    - `updateTask`'s comment also notes that `false` unarchives the task along with its archived ancestors and descendants, where it used to be `500`, and that archiving an archived task does nothing, so changing the reshow time takes `false` first.

## 1.2.6 — 2026-10-30

Follows the **Oct 30 2026** server release and the API doc review behind it (zkoss/boeneo#26111). Methods keep their signatures and the new parameters are optional, but four types change to what the server returns, so code that relied on the old ones fails to compile: `QuireApprovalCategory.createdBy`, `QuireTask.sourceRef`, `QuireReminder.task.id` and `QuireRecurrence.interval`.

- **Fix: `QuireApprovalCategory.createdBy` is a user object** — `{ oid, id, name }`, as every other `createdBy`. Until this release the server returned the creator's bare OID, which the client typed as `string`. Covered by PAC1.
- **Fix: `QuireTask.sourceRef` is a JSON object** (`Record<string, unknown>`), not a string. It always was; the API doc now says so. Its `text`, if any, is the Markdown Quire shows as the task's source line, and each app keeps its own data under a key named after it.
- **`sourceRef` and `partner` on task writes** — `createTask`, `createSubtask`, `createTaskRelative` and `updateTask` take both, as the API doc lists. A comment on `QuireTask.sourceRef` said the write path existed; it didn't.
    - `sourceRef` is stored and returned as is, at most about 2,048 characters. On `updateTask` it replaces the whole object, another app's keys included, and `null` removes it. Covered by T13d.
    - The server rejects as "too big" a `sourceRef` where a nested object or list is followed by a key with a string value, however small, the API doc's own example included. Until it is fixed, put such keys (`text`, say) first; the comment's example does.
    - `partner` is the name or OID of one of the project's external teams; anything else is `400`, where an update used to ignore it. `updateTask` can't take a task off its team: `null` is `400` too. Covered by T13e.
    - `QuireTask` declares `partner`, `partnerBy` and `archivedBy`.
- **Search sends `created-by` and `source-ref`** — `QuireTaskSearchParams.createdBy` and `.sourceRef` keep their names but go out under the hyphenated ones the API doc now gives. The server still takes the camelCase names, so results don't change. `sourceRef` matches the tasks whose `sourceRef` has that key, whatever its value.
- **Fix: `QuireReminder.task.id` is a number**, the task's integer ID, as on a task.
- **`QuireRecurrence.interval` is optional** — a write may leave out `interval` (default `1`) and, for `daily`, `sincelatest` (default `false`); both were `400`. An `interval` of 0 or less is `400`, where it was taken as 1. Responses still carry `interval`. Covered by TR10.
- **`updateTask`'s `etc` takes `null`** to clear the estimate; it was `400`. Covered by T13c.
- **Sublists** — `createSublist` takes `all`: `true` puts every task of the owner in the sublist, to leave some out afterwards. `QuireSublist` declares it, and each change passed to `updateSublistMembership` takes `single`, which changes the task without its subtasks. Both were in the API doc but not in the client. Covered by SL14.
    - `start` / `due` are dates only: they come back as `yyyy-MM-dd`, where they were a timestamp at midnight UTC, and a time of day is `400`. Covered by SL12.
- **Comments** — `updateComment` takes `asUser`: `true` records the app as `editedBy`, and as `pinBy` when it pins. Covered by C3c.
    - `QuireComment.owner` is typed `{ oid, id, type: "Task" | "Chat", … }`, where it was `unknown`. The server no longer returns the comment's `ownerType`, an internal number; read `owner.type`. Covered by C3.
- **Exports take `status`** — `exportProjectCsv`, `exportProjectJson` and their by-ID forms take `{ status: "active" | "completed" | "all" }`, and the CSV ones `merge`, which puts a repeated header's values in one column. New exported types `QuireExportOptions` and `QuireExportCsvOptions`. Without options the URL is unchanged.
- **Select options on `updateProjectField`** — `options` is typed `QuireFieldOptionUpdate[]` (new exported type): `{ name, color?, from? }`. `from` renames that option and the tasks set to it keep their value; without it an option no entry names is removed and its tasks lose the value. An entry without `color` keeps its color, and `[]` removes every option, as `conditionFormat: []` removes every rule. Offline test only.
- **Attachment URLs are absolute everywhere** — `attachments[]` on tasks, comments and projects, a file custom field's value, and webhooks. Until this release the server gave a Quire file there as `/att/...`, and `QuireAttachment`'s comment said to prepend the server; it no longer does, and `type` lists the storage kinds (1 Google Drive … 5 Box). Covered by A2 and A4.
- **The rest of the release changes only comments**:
    - A value in use is `409` with body `code` 409: a status value on create or update (it was `400`, and `200` with nothing changed), and an approval category's `id` (it was `200` with the existing category). The README's error table has a `409` row. Covered by S9 and PAC1b.
    - `402` with body `code` 469 for `undoRemoveTask` beyond the task limit, `transferTask` beyond the target's limits or bringing reminders into a plan without them, `updateProject`'s `public: true` without public projects, and an export below Professional, which now costs 1 unit.
    - `updateProject`'s `start` / `due` take a project admin and a date only. Covered by P10.
    - With read access, `addFollowers` / `removeFollowers` may name only yourself, and `followers` takes edit access even as `["me"]` (`updateProject`, `updateTask`, `updateDocument`, `updateChat`, and the README's Followers notes).
    - The time-log methods return `[]` to a caller who can't see the project's time logs; reminders on a task the caller can't see are `404`, and a task reminder's `members` must all see the task; `partner` must be one of the project's teams; a notification `url` can't be `javascript:`; a task status filter outside 0..100 is `400`.
- `COVERAGE.md` shows the export endpoints' optional query.

## 1.2.5 — 2026-10-29

Follows the **Oct 29 2026** server release (production build 1862). Closes #1.

- **`createSublist` takes `start`, `due` and `includes`** — the API doc now lists `start` / `due` only on a sublist, which the server accepts; `updateSublist` and `QuireSublist` already had them. `includes` lists task OIDs to put in the new sublist, each with all its descendants; the API doc has listed it, but the client didn't take it. Covered by the new SL12 and SL13.
- **Followers of a new task, doc or chat** — only the users in `followers`, plus anyone @mentioned in a task's or doc's description, follow it. The server no longer adds the current user; pass `"me"` to keep them following. The comments on `createTask`, `createSubtask`, `createTaskRelative` and `createChat`, and the README's Followers notes, said the caller was added automatically; they now say this, and `createDocument`'s says it too. No code change. Covered by the new TF0; TF1 already passed `"me"`.
- The same release makes the authorizing user, not the app, follow a task or chat when a comment is posted. Nothing changes here.

## 1.2.4 — 2026-10-27

Follows the **Oct 19** and **Oct 23 2026** server releases (production build 1861). Method signatures don't change.

- **Custom-field names go in the query** (zkoss/boeneo#26048) — `updateProjectField`, `renameProjectField`, `moveProjectField` and `removeProjectField`, and their four insight counterparts, send the field's name as `?name=` (rename's new name as `&new-name=`) instead of in the path.
    - A name with a `/`, such as `Over/Under`, now works; in the path it was rejected with `400`.
    - Until the Oct 23 server release, the path form didn't decode the name, so any name needing encoding (`Billable Amount`, `External ID`) was never found. An update, rename, move or remove of such a field returned success and changed nothing, and adding one again kept the old definition. The server now decodes the path too, but it is deprecated.
    - The server's new answers, in the methods' comments: a missing field, or a missing `before` field, is `404` on update, rename and move, where it was `200`; add, or a rename to a name already taken, is `409`; removing a missing field stays `204`. A caller who isn't an admin gets `403` before any of them.
    - Covered by the new offline tests in `src/__tests__/client.test.ts`, and by PF1-PF5 and IF1-IF5, which now use names with a space, a `/` and a `+`, plus PF4b and IF4b for `404` / `409`. PF4 and IF4 now check the order a move gives.
- **`approveTask`'s `comment.asUser: true` posts the comment as the app** — the Oct 19 server release applies it (zkoss/boeneo#26031); the approval stays the user's. TA9 is a plain test again, and the JSDoc no longer says the server ignores it.
- **Attachment names** — `attachTaskFile` and `attachCommentFile` already encode the file name, and since the Oct 23 server release the server decodes it: `My Report.md` used to be saved as `My%20Report.md`. Their comments note it, and that a name can't contain `/` or `\`. A1-A4 in `tests/live/attachment.live.test.ts` now use names with spaces.
- **`QuireTask.timelogs`** notes that it is omitted for a guest member, and for a non-member of a public project, when the project hides time logs from guests, as the Oct 23 server release does.
- The Oct 19 release honors `asUser` on each item of `bulk-add` and `bulk-update`; a nested task's must match its top-level task's. The items pass through as given, so nothing changes here.
- `COVERAGE.md` shows the field endpoints' `?name=` query: the generator reads the new `fieldNameQuery` helper.

## 1.2.3 — 2026-10-19

Follows the rest of the **Oct 16 2026** server release; 1.2.2 covered its `createdBy` change. Apart from the `asUser` fix, nothing changes on the wire. The release's `400` for malformed nested `tasks` and its higher personal-project rate limits need nothing here.

- **Fix: `approveTask`'s `comment.asUser` is a `boolean`**, as on `addComment`, not a `string`. The server acts only on `true`, so no string could post the comment as the app. Code that passed a string now fails to compile.
    - The server still ignores it on `/task/approve`, though the API doc says it posts the comment as the app: the comment comes out as the authorizing user's. TA9 checks the documented behaviour and is expected to fail until the server is fixed.
- **Approval comments** — `approveTask` and `bulkApproveTasks` describe the comment an approval logs as the server writes it and as the API doc now gives it. No code change.
    - The header is a plain `<category>: <status>` line, no longer described as bold. The category name is left out for the default category, and the status is in the authorizing user's language, so don't parse it.
    - `approve`, `reject` and `change` log the comment even without `comment`, holding only the header; `bulkApproveTasks` logs one on each task. `request` logs one only with `comment`.
    - `category` takes the category's ID, not its name.
    - Covered by TA7 and the new TA8 (header-only comment) and TA10 (a named category's header) in `tests/live/task-approve.live.test.ts`.
- **Bulk batch size** — the bulk methods' comments give the new cap. No code change: the client can't know the plan, so it doesn't split batches.
    - A batch holds at most 300 items, and no more than the plan's per-minute rate limit: e.g. 50 on the Free plan, or 25 in a personal project on the Free plan. A larger batch is `402` with body `code` `469`, like a plan limit; over 300 is `400`.
    - In `bulkCreateTasks` / `bulkCreateSubtasks`, each nested task counts as an item, for both the cost and the cap. A `POST /task` with nested `tasks` is capped the same way.
    - `formatQuireError`'s doc comment and the README's error table note that a `402` + `469` can mean an oversized batch, which splitting fixes too. Its message is unchanged and still shows the server's text.

## 1.2.2 — 2026-10-16

- **Fix: `createdBy` of a comment, tag or partner is a user object again** — `QuireComment.createdBy`, `QuireTag.createdBy` and `QuirePartner.createdBy` are typed `{ oid, id, name }`, as in 1.1.0 and as the API doc gives. The Oct 16 2026 server release renders them so (zkoss/boeneo#26017); until then they were the creator's bare OID, which 1.2.0 typed as `string`. Code written against 1.2.0's `string` now fails to compile; read `createdBy.oid` for the OID.
    - A comment posted with `asUser: true` gives the app: `id` is `ap|<app ID>`, `name` the app's name and `oid` its agent OID (`ap|…`).
    - The same server release returns an app acting for a user (`asUser`) in a task's `createdBy`, `editedBy`, `followers` and the like as the app (`id` `ap|<app ID>` and the app's name) instead of a placeholder. The types are unchanged.
    - Covered by C1, C1a, C5a, TAG1 and PT1.

## 1.2.1 — 2026-10-16

- **Fix: no `start` / `due` on a dashboard, doc or chat** — `createDashboard` / `updateDashboard` no longer take `start` / `due`, and `QuireDashboard`, `QuireDocument` and `QuireChat` no longer declare them. Only a sublist has these dates: on a dashboard, doc, chat or insight the server rejects them with `400` (`Not allowed to access field(s)`) and never returns them. The API doc lists them for all five because they share one model. A call that passed either was always rejected, and now fails to compile.
    - The dashboard methods' comments give `402` for the plan limit, not `429`, following the Sep 21 2026 status split.
    - Covered by the new `tests/live/dashboard.live.test.ts` (DB1-DB7; DB5 for the dates), and by D8 and CH6.

## 1.2.0 — 2026-10-16

Fills the gaps found by checking the client against the API reference: the **Sep 25 2026** server release, which 1.1.0 skipped, and parameters and fields the client never exposed. The new parameters are optional and the methods keep their signatures. The exception is the `createdBy` and `color` type fixes below: code that read a property of a user object that was never there now gets a compile error instead of `undefined`.

- **Reminder list filters** — covers the **Sep 25 2026** server release, which 1.1.0 skipped. `QuireReminderListOptions` gains `timing` and `status`, so `listReminders`, `listRemindersById` and `listTaskRemindersById` can send `?timing=` and `?status=`. Omitted, the list is unchanged.
    - `timing: "standalone"` lists the reminders firing at their own `when` (no task, or a task with neither a start nor a due date); `"anchored"` those firing from their task's date, whose `when` is null.
    - `status: "active"` lists only the reminders with a notification still to come — not one whose notifications are all past, nor one on a completed or archived task. `"all"` is the default. A page still holds `limit` reminders while that many remain.
    - The same release's reminder webhooks (activity types `84` / `87` / `88` and `192` / `193` / `194`) are server-side only and need nothing here. Covered by RM9-RM10 in `tests/live/reminder.live.test.ts`.
- **Insights of any owner** — `listInsights(ownerType, ownerOid)` lists the insights of a project, organization, folder or smart folder (new exported type `QuireInsightOwnerType`). The one-argument `listInsights(projectOid)` still works, for a project.
    - **Fix:** an organization OID passed to the one-argument form was `404`. The server reads an OID without an owner type as a project's; it does not route by entity type, as the client's comment claimed.
    - `createInsight` takes all four owner types and always sends the owner type in the URL. It also takes `partner`, to share the insight with an external team, and `QuireInsight` declares it.
    - The API doc lists `start` / `due` on an insight too, but the server rejects both with `400` (`Not allowed to access field(s)`), so the client doesn't take them. Covered by I2 and I7-I8 in `tests/live/insight.live.test.ts`.
- **Task list status filter** — `listTasks` and `listSubtasks` take `status` — `"active"`, `"completed"`, or one status value (0..100) — through the new exported `QuireTaskListOptions`, next to `limit` / `cursor`. It filters before paging. Covered by TPG6 in `tests/live/task-pagination.live.test.ts`.
- **Comment flags on create** — `addComment(taskOid, text, { pinned, asUser })` pins the comment as it is created, or posts it as the app instead of the authorizing user. `addChatComment` takes `asUser` as well; it already took `pinned`. Covered by C1a and C5a in `tests/live/comment.live.test.ts`.
- **`QuireTask.successorRefs` / `predecessorRefs`** — the `{oid, id}` companions to `successors` / `predecessors` from the May 2 2026 server release, which the client declared for approvals but not for tasks. Covered by T21 in `tests/live/task-deps.live.test.ts`.
- **Fix: `createdBy` of a comment, tag or partner is a string** — `QuireComment.createdBy`, `QuireTag.createdBy` and `QuirePartner.createdBy` are typed `string`, the creator's user OID, which is what the server returns. The API doc gives a user object, as tasks, projects and the rest return, and the client followed it, so `comment.createdBy.name` compiled but was always `undefined`. The server keeps the string for compatibility (zkoss/boeneo#26017). A comment posted with `asUser: true` holds the app's agent OID, `ap|…`.
    - `QuirePartner.color` is typed `string` (a palette code like `"37"`, as a tag's), not `number`, and `QuirePartner` declares `image`, `project` and `createdAt`.
    - Covered by C1, TAG1 and PT1.
- **Package metadata:** `homepage` points to the Quire API reference instead of the GitHub repo, which stays linked as `repository`. The link carries `utm_source=npm&utm_medium=referral&utm_campaign=api-client` so GA4 can attribute the visits; on quire.io/dev/api/ the tag stays out of Quire's signup-source stats. The README's status line no longer calls the package pre-1.0.

## 1.1.0 — 2026-10-16

Covers the **Oct 15 2026** server release. Everything is additive: new methods, new optional fields and wider body types, so existing callers compile and behave as before. The release's reminder rules for public-project visitors and guests are server-side only and need nothing here.

- **Comment emoji reactions** (zkoss/boeneo#26000) — `addCommentEmojis(commentOid, emojis)` and `removeCommentEmojis(commentOid, emojis)` wrap `POST /comment/add-emoji/{commentOid}/{emojis}` and `DELETE /comment/remove-emoji/{commentOid}/{emojis}`. `QuireComment.emojis` (new exported type `QuireCommentEmoji`) carries a comment's reactions on every read — get, list, create, update and undo-remove — and is omitted when there are none.
    - An emoji can be the emoji itself or its GitHub / Slack shortcode (`+1`, `:tada:`, any case); the client percent-encodes each and joins them with commas. Responses always return the emoji itself.
    - All or nothing: an add with any emoji outside the 20 Quire's reaction picker offers is rejected with `400` and writes nothing. At most 20 distinct emojis per call. Both resolve to `undefined` (`204`) — read the comment for the result. An empty list throws before any request; nothing else is validated client-side.
    - `removeCommentEmojis` on a missing or deleted comment is a `204` no-op like every delete, not the `404` the API doc listed (quire-api/quire-api#78). Covered by CE1-CE16 in `tests/live/comment-emoji.live.test.ts`.
- **`private` on works** — `createSublist` / `updateSublist`, `createDocument` / `updateDocument`, `createChat` / `updateChat`, `createInsight` / `updateInsight` and `createDashboard` / `updateDashboard` accept `private?: boolean`, and `QuireSublist`, `QuireDocument`, `QuireChat`, `QuireInsight` and `QuireDashboard` declare it. When true, guests and the visitors of a public project or of a share link don't see the record — like a custom field's `private`.
    - A choice only while `members` and `partner` are both null; defaults to `false` and can be changed later, unlike `members`. It is returned only then.
    - With `members` or `partner` set the record is always hidden from them: `private` is absent from the response, `true` is a no-op and `false` is `400`. Covered by SL9-SL11 in `tests/live/sublist.live.test.ts`.
- **Custom field access** — `QuireFieldDefinition` declares `viewMembers`, `editMembers` and `locked`, and `addProjectField` / `updateProjectField` / `addInsightField` / `updateInsightField` type them on the way in through the new exported `QuireFieldAccess`. The bodies still accept any other key, so existing callers compile unchanged.
    - `viewMembers` / `editMembers`: user refs in, user objects out. `[]` means the admins only, `null` lifts the restriction, and absent in a response means none. An admin not named sees the definition but not the values: the API leaves the field out of tasks, a write to it is `400`, and searching on it is an unknown query parameter (`400`).
    - `locked` stops editing in Quire only — API writes still go through. `editMembers` does apply to the API.
    - `private` is a choice only without `viewMembers` (`false` with it is `400`), and clearing `viewMembers` leaves the field private. Like the other field flags, `private` and `locked` are returned only when true. Covered by PF1-PF7 in the new `tests/live/project-field.live.test.ts`; PF6-PF7 need `QUIRE_TEST_COLLEAGUE_EMAIL`.
- **Task search cursors** — documented on `QuireTaskSearchParams.cursor` and in the README; no code change.
    - A `sublist` search no longer puts a `cursor` on its last item, which was rejected with `400` when passed back. It is a single page, so pass a `limit` big enough, or `"no"`. Covered by TPG5 in `tests/live/task-pagination.live.test.ts`.
    - A cursor reaches at most 1,000,000 rows deep; a deeper one is `400`.
- **README:** the `members` example assigned to `const private`, a reserved word in strict mode; renamed.
- **Live tests** — two fixes from a full run against the Enterprise test org.
    - RL1 looked its rate limit up through the removed `/rate_limit` path (now `400 Invalid path`), read no limit, and so never took its skip on a high tier. It uses `/rate-limit` now. The client's comments no longer say the old path is still accepted.
    - TA7 no longer pins the approval comment's header wording. The API doc gives `**<stream>: <status>**`, but production stores a plain `Approved` for the default stream, so `approveTask`'s comments now promise only a header line and a blank line.

## 1.0.0 — 2026-09-22

First stable release. The client has tracked the Quire REST API through twelve 0.1.x releases without a shape change to `QuireClient`, so the public surface is now committed to under semver.

**Breaking:** `members` is returned as a list of user objects (`{oid, id, name}`) where the server previously returned a list of OID strings — see the entry below. The change is server-side (Sep 21 2026), so it reaches callers on 0.1.12 too; this release declares the new shape in the types.

The first four entries below cover the **Sep 21 2026** server release (zkoss/boeneo#25825); the task-follower and live-test entries after them are independent of it.

- **Reminder API** — nine new endpoints wrapped: `createReminder(ownerType, ownerOid, body)`, `createReminderById`, `createTaskReminderById(projectId, taskId, body)`, `getReminder(oid)`, `listReminders(ownerType, ownerOid, {limit, cursor})`, `listRemindersById`, `listTaskRemindersById`, `updateReminder(oid, body)`, `deleteReminder(oid)`. New exported types `QuireReminder`, `QuireReminderLead`, `QuireReminderOwnerType`, `QuireCreateReminderBody`, `QuireReminderListOptions`.
    - `ownerType` is **always required** — unlike sublist / doc / chat / insight / dashboard, these endpoints have no implied `project`. Pass `"project"` with ownerOid `"-"` for the caller's own inbox.
    - What a reminder fires from depends on its task: one **with** a start or due date supplies the time, so `when` / `recurrence` are rejected with `400`; with no task, or a task with neither date, `when` is required.
    - `leads` entries name exactly one of `minutes` (absolute offset) or `days` (calendar days, keeping wall-clock time across a DST change), with an optional `at` (`"HH:mm"`, `days` only). Omitting it means one notification at the fire time.
    - `deleteReminder` is permanent — reminders don't go to the trash, so there is deliberately no `undoRemoveReminder`.
    - Lists are ordered by `oid`: stable but **not** chronological. Covered by RM1-RM8 in `tests/live/reminder.live.test.ts`.
- **`members` on create** — `createSublist`, `createDocument`, `createChat`, `createInsight` and `createDashboard` accept an optional `members?: string[]` (user OID, ID, email, or `"me"`), so a record can be created visible only to chosen users. Tri-state: omit or pass null for every member of the owner, `[]` for the owner's admins only, a list for just those users. Create-only — it cannot be changed afterwards. A listed non-member is rejected with `400` (not silently dropped the way a task's `assignees` are), a non-empty list must include the caller, and combining it with `partner` is `400`. Covered by SL5-SL8 in `tests/live/sublist.live.test.ts`.
- **`members` in responses** — `QuireSublist`, `QuireChat`, `QuireDocument`, `QuireDashboard`, `QuireInsight` and `QuireReminder` now declare `members` as `{oid, id, name}[] | null`, matching `followers` / `mutes`. **Breaking on the wire**: the server previously returned a list of OID strings here. All three states are returned explicitly, so `null` (everyone) and `[]` (admins only) can be told apart.
- **Error taxonomy** — `formatQuireError` follows the release's status split, which moved plan limits off `429`:
    - `402` + body `code` `469` → plan limit / quota. Previously `429`, which invited a back-off-and-retry that could never clear it.
    - `402` + `470` → **expired subscription**, checked before 469 so it isn't reported as a plan limit — only resubscribing helps.
    - `403` + `471` → temporarily blocked account, kept clear of the generic 403 hint about OAuth scopes.
    - `429` now means the API rate limit and nothing else; validation errors carry `code: 400` where they used to carry `469`.
    - The body-`code` checks are status-independent, so the legacy bare-`469` and `429`-wrapped-`469` shapes still resolve to the quota message against an older server. SUB7 accepts either status and pins the body code.

- **Task follower management** — `createTask` / `createSubtask` / `createTaskRelative` accept an optional `followers?: string[]`; `updateTask` gains full-replace `followers` plus `addFollowers` / `removeFollowers`. Values are user OID, ID, or email, plus `"me"`, `"app"` (with the `app|team` / `app|team|channel` / `app|/path` syntaxes), and the task-only `"inherit"` — on add it pulls in the parent task's followers, on remove it drops the ones inherited from the parent. `QuireTask.followers` was already declared, so reads are unchanged. Covered by TF1-TF3 in `tests/live/task.live.test.ts`.
- `updateProject` / `updateOrganization` gain the full-replace `followers` field to sit alongside the `addFollowers` / `removeFollowers` deltas they already had — `UpdateProjectBody` / `UpdateOrganizationBody` have accepted it since Apr 22 2026, the client just never exposed it.
- The bulk task endpoints (`bulkCreateTasks`, `bulkCreateSubtasks`, `bulkUpdateTasks`) needed no change — their items are pass-through `Record<string, unknown>`, so `BulkUpdateTaskItem`'s follower fields already worked.
- New README **Followers** section documents the shared value grammar (including the `app|…` hook-path forms) and which methods take which field shape.
- **Live-test bootstrap now works with public (PKCE) OAuth apps** — `scripts/prepare-test-tokens.ts` treats `QUIRE_CLIENT_SECRET` as optional: present keeps the confidential authorization-code flow, blank/absent switches to PKCE (S256 challenge on the authorize leg, `code_verifier` on the token leg). Needed because the Quire CLI app is a public client with no secret, so the old secret-only path 400s against it.
- The bootstrap's loopback server now binds an ephemeral port (`listen(0, "127.0.0.1")`) and derives `redirect_uri` from the bound port, matching what quire-cli does. Quire ignores the port on loopback redirects (RFC 8252 §7.3, documented under "Loopback redirect URIs" in the API reference), so a registration of `http://127.0.0.1/callback` covers every port. Removes the "free up port 8000 first" requirement; `QUIRE_OAUTH_PORT` pins a port if an app registration needs one.
- `tests/live/helpers.ts` no longer hard-requires `QUIRE_TEST_REFRESH_TOKEN` — a public app's code exchange may not return one. Without it the client trusts the recorded `expiresAt` instead of forcing a refresh on the first call, and a refresh attempt fails with a "re-run prepare" message. `oauth.live.test.ts` OA1 skips when there's no refresh token; OA2 still runs.

## 0.1.12 — 2026-08-21

- **Dashboard API** (server release Jul 20 2026, zkoss/boeneo#25387) — new `QuireDashboard` type plus seven methods: `listDashboards(ownerType, ownerOid)`, `getDashboard(oid)`, `getDashboardById(ownerType, ownerId, dashboardId)`, `createDashboard(ownerType, ownerOid, body)`, `updateDashboard(oid, body)` (set `archived: true`/`false` to archive/unarchive; pass `null` on `start`/`due` to clear), `deleteDashboard(oid)`, and `undoRemoveDashboard(oid)` (idempotent, `429` at the per-owner quota — same as create). Owner types: `project`, `organization`, `folder`, `smart-folder` (exported as `QuireDashboardOwnerType`). The API manages the dashboard container only — widget definitions aren't part of the public API yet.
- **Chat & Doc follower management** (server release Jun 4 2026) — `createChat` / `createDocument` accept an optional `followers?: string[]` (user OID, ID, or email; `"me"` / `"app"` with the `app|team` / `app|/path` syntaxes). `updateChat` gains full-replace `followers` alongside the existing `addFollowers` / `removeFollowers`; `updateDocument` gains all three. `QuireChat` / `QuireDocument` response types now declare `followers` and `mutes`. Note: documents are followable only when project-owned — sending follower fields for other owner types returns `400`.
- No client change needed for the Jul 31 2026 Comment API URL-form removals — the client already uses only the surviving forms (`/comment/{commentOid}`, `/comment/chat/{chatOid}`, `/comment/list/chat/{chatOid}`, OID-form undo-remove).

## 0.1.11 — 2026-05-28

- New `QuireClient.runInsight(insightOid, { groupBy?, status? })` — runs a project-scoped insight server-side and returns the aggregated 2D-array result (`[[headers...], [row...], ...]`). Wraps `GET /insight/run/{insightOid}` from the May 27 2026 server release (#24834). `groupBy` defaults to `member` and accepts `section`; `status` defaults to `active` and accepts `completed` / `all`. Status is applied at the SQL load layer so narrower queries cost less.
- `approveTask` body extends to accept an optional `comment?: { description, pinned?, asUser? }` — when supplied, the server posts a companion comment on the task as a side effect of the approval, auto-prefixed with `**<stream>: <status>**\n\n` (May 27 2026, #24855). The approval response shape is unchanged; fetch the created comment via `getTaskComments` if you need it. `bulk-approve` is intentionally not extended (server-side decision — its body is already a top-level task-ref array).
- `searchTasks` (project / org / folder) — Number, Money, and Duration custom-field filters now accept the same `op:value` grammar as date columns: `ge:` / `gt:` / `le:` / `lt:` / `eq:` / `ne:` / `between:v1,v2` (inclusive) / `notBetween:v1,v2` / `isNull` / `isNotNull` (case-insensitive). A bare value remains exact match (May 27 2026, #24851). No client shape change — `customFields: { Cost: "ge:100" }` just works now; README's **Numeric custom fields** subsection documents the grammar.

## 0.1.10 — 2026-05-22

- Single-resource write methods on the hot path accept an optional `compact?: boolean`. When true the client appends `?return=compact`; the server skips its post-write reload + render and returns just `{oid, id}` — meaningful network + CPU win for agent / bulk workflows that only need the OID to chain a follow-up call. Methods covered: `createTask`, `createSubtask`, `createTaskRelative`, `updateTask`, `moveTask`, `transferTask`, `approveTask`, `addComment`, `addChatComment`, `updateComment`.
- New exported type `QuireCompactRef` — `{ oid: string; id?: number }`. Return types use a `const Compact extends boolean = false` generic so call sites narrow from the literal: `client.createTask(...)` stays `Promise<QuireTask>`, `client.createTask(..., { compact: true })` becomes `Promise<QuireCompactRef>`. Existing callers are unaffected — the default preserves the pre-0.1.10 return type exactly.
- `approveTask` compact path returns a `QuireCompactRef` of the **task** (not the approval) — matches the server's `compactResponse(oidTask, task.id)` shape verified against approval_api.dart.

## 0.1.9 — 2026-05-22

- Bulk task endpoints accept a new `dryRun?: boolean` option — `bulkCreateTasks`, `bulkCreateSubtasks`, `bulkUpdateTasks`, `bulkRemoveTasks`, `bulkMoveTasks`, `bulkTransferTasks`, `bulkApproveTasks`. Forwarded as `?dry-run=true`. The server runs the full operation in a transaction (auth, permission, FK, business rules) and rolls back before responding, so the result payload mirrors the real call's shape — a successful dry-run signals that resubmitting without the flag is likely to succeed. Race conditions and quota consumption between calls aren't pre-checked. Per-item rate-limit cost still applies to dry-runs.
- `getRateLimit` now hits the renamed `/rate-limit/{orgOid}` path. The underscore form (`/rate_limit`) is deprecated server-side but still accepted, so older clients keep working — bump to 0.1.9 to track the canonical URL.
- No client change for the Storage API rate-limit retiering shipped the same day; Storage endpoints aren't part of this package.

## 0.1.8 — 2026-05-15

- `sendNotification` now accepts an optional `recipients?: string[]` field, matching the server change shipped 2026-05-15. Each entry is a user OID, ID, or email; the server's eligibility set is the authorizing user plus colleagues visible to the app (per `GET /user/list`). Special value `["*"]` (must be the sole entry) broadcasts to every visible user; mixing `*` with other entries returns 400. Unknown or invisible recipients return 404 with an identical response for every case, so the endpoint can't be used to probe user existence. Rate-limit cost: every 10 delivered recipients counts as 1 unit (rounded up, minimum 1 per call); over-budget calls get 429 with no partial delivery. Omitting `recipients` preserves the previous self-only behavior.
- No client change for the Storage API rate-limit retiering shipped the same day — Storage endpoints aren't part of this package, but be aware that storage-using callers now share their org's standard per-minute / per-hour bucket instead of a flat 200/min, 3000/hr per-OApp cap.

## 0.1.7 — 2026-05-11

- Export `QuireMyTasksScope` and `QuireMyTasksFilter` from the package barrel. 0.1.6 added the types to `src/client.ts` but forgot the `src/index.ts` re-export, so `import type { QuireMyTasksScope } from "@quire-io/api-client"` failed with TS2305. 0.1.7 is the first 0.1.x release on npm; 0.1.6 was tagged on GitHub but never published.

## 0.1.6 — 2026-05-11

- `QuireClient.getMyTasks(scope, filter?)` — composite helper that returns the [My Tasks view](https://github.com/quire-io/quire-platform-docs/blob/main/product/features/view.md#my-tasks) by leaning on the server's `mine=true` predicate. Three scopes: `{ project }` (free plan; pass `project: "-"` for the user's private Inbox), `{ organization }` (paid plan), or `{ allOrganizations: true, inbox? }` (fan out across every org the user belongs to, dedupe by OID, include Inbox by default). The Inbox path intentionally omits `mine=true` — the server resolves `-` to the inbox project then applies the project-member predicate, which drops undated self-created Inbox captures.
- New exported types `QuireMyTasksScope` (discriminated union of the three scopes) and `QuireMyTasksFilter` (`QuireTaskSearchParams` minus `mine` / `assignee` / `assignor` / `follower` / `createdBy` — fields that would conflict with the My Tasks predicate).

## 0.1.5 — 2026-05-09

- Formula evaluator: duration literals (`MM:SS`, `HH:MM:SS`), arithmetic (`dur + dur`, `dur * num`, `num * dur`, `dur / num`, `num / dur`, `dur - dur`, `date + dur`, `date - dur`, `date - date → dur`), and member access (`.days`, `.hours`, `.minutes`, `.seconds`).
- Formula evaluator: date member access (`.year`, `.month`, `.day`, `.hour`, `.minute`, `.second`).
- Formula evaluator: `<now>` date literal evaluates to current `Date`.
- Formula evaluator: `WORKDAYS(date1, date2[, mode])` function. Mode follows Excel WORKDAY.INTL conventions for two-day weekends (1–7) and Quire's shifted single-day weekend codes (9–15, where 9 = Sun-only).
- `SUM` / `AVG` / `MIN` / `MAX` accept duration arguments and return `QureDuration` when any input is a duration.
- New public class `QureDuration` (added to `FormulaValue` union).

## 0.1.4 — 2026-05-09

- Formula evaluation engine (`evaluateFormula`, `evaluateTaskFormulaFields`) — client-side evaluator for the Quire formula language: arithmetic, comparison, logical and string operators, ternary, `where`/`map`/`order by`/`limit`, and aggregate functions (`COUNT`, `SUM`, `AVG`, `MIN`, `MAX`, `SORT`, `DISTINCT`, `ISEMPTY`, `ISNOTEMPTY`, `WORKDAYS`). Full null-propagation semantics matching the server implementation.
- `flattenTaskTree(nodes)` — flatten a `QuireTaskNode[]` export tree into a `QuireTask[]` for formula evaluation.
- `parseExportJson(raw)` — parse the raw string returned by `exportProjectJson` and return a flat `QuireTask[]`.
- `loadProjectTasksForFormula(client, projectOid)` — tiered loader: tries the full export endpoint first (paid plan), falls back to the flat task-list endpoint on any error. Returns `{ tasks, via }` where `via` is `"export"` or `"list"`.
- `FormulaContext`, `FormulaValue`, `FormulaTasksResult` type exports.

## 0.1.3 — 2026-05-08

- `QuireClientOptions.headers` — optional `Record<string, string>` merged into every outgoing request before per-request headers. Callers use this to inject `User-Agent`, `X-Request-ID`, or other global headers without patching each call site.

## 0.1.2 — 2026-05-07

- `QuireClient.exportProjectCsv(projectOid)` / `exportProjectCsvById(projectId)` / `exportProjectJson(projectOid)` / `exportProjectJsonById(projectId)` — wrap `GET /api/project/export-csv/*` and `/api/project/export-json/*`. Each returns the raw response body as a string (CSV text or JSON dump) so callers can stream straight to disk; pass through `JSON.parse` if you want the parsed object.

## 0.1.1 — 2026-05-07

- `QuireClient.sendNotification({ message, url? })` — wraps `POST /api/notification`. Fires an in-app notification to the calling user. Requires the `share` OAuth scope.

## 0.1.0 — 2026-05-06

Initial release.

### Public API

- `QuireClient` — authenticated wrapper around the Quire REST API. Constructor takes a single opts object: `{ tokens, apiServer, logger?, refreshTokens?, onTokenRefresh?, onAuthRevoked? }`.
- `exchangeCode({ apiServer, clientId, clientSecret?, code, redirectUri, codeVerifier? })` — supports both confidential and public-PKCE OAuth grants.
- `refreshTokens({ apiServer, clientId, clientSecret?, refreshToken })` — same shape, for the refresh-token grant.
- `QuireAuthRevokedError`, `QuireTokenRefreshError`, `formatQuireError`.
- `parseQuireUrl`, `looksLikeOid`, `resolveColor`, `COLOR_TABLE`, `NAMED_COLORS`.
- Type definitions for every Quire resource (`QuireTask`, `QuireProject`, `QuireOrganization`, `QuireUser`, `QuireRecurrence`, etc.).
