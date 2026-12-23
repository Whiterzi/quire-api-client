/**
 * Quire API type definitions.
 *
 * Verified against https://quire.io/dev/api/ (April 2026).
 * Each interface includes typed fields for common/important properties
 * plus a [key: string]: unknown catch-all so untyped fields still pass
 * through at runtime (callers that JSON.stringify the full API response
 * surface every field verbatim).
 */

// ---------------------------------------------------------------------------
// Tokens (our internal shape, not a Quire API response)
// ---------------------------------------------------------------------------
export interface QuireTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number; // epoch ms
}

// ---------------------------------------------------------------------------
// Shared shapes
// ---------------------------------------------------------------------------

/**
 * How Quire returns enum-like task fields (priority, status) on GET/POST
 * responses: a paired value + display name. Write paths still accept the
 * bare value or name — this shape only shows up on reads.
 */
export interface QuireEnumValue {
  value: number;
  name: string;
}

/**
 * The compact response shape returned by `?return=compact` on the write
 * endpoints of tasks, comments, reminders and tags. Identifiers only — `oid`
 * always, plus `id` for a task; the others have no integer id, so callers
 * should treat `id` as optional. Other records answer with the identifiers
 * of their own type, e.g. `Pick<QuireChat, "oid" | "id">`.
 *
 * Opting into compact skips the server's post-write reload + render, which
 * is the real performance win on top of the smaller payload — useful for
 * agent / bulk workflows that only need the OID to chain follow-up calls.
 */
export interface QuireCompactRef {
  oid: string;
  id?: number;
}

/** One task of `listTasks` / `listSubtasks` with `compact: true`. */
export interface QuireCompactTaskItem {
  oid: string;
  id: number;
  /** On the last item of a page with more to come. */
  cursor?: string;
}

// ---------------------------------------------------------------------------
// User
// ---------------------------------------------------------------------------
export interface QuireUser {
  oid: string;
  id: string;
  name: string;
  nameText?: string;
  nameHtml?: string;
  email?: string;
  url?: string;
  image?: string;
  iconColor?: string;
  description?: string;
  descriptionText?: string;
  descriptionHtml?: string;
  website?: string;
  // IETF BCP 47 language tag (e.g. "en", "zh-TW"). Added Oct 30 2025.
  locale?: string;
  // IANA tz database name (e.g. "Asia/Taipei"). Added Oct 30 2025.
  timeZone?: string;
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// Organization
// ---------------------------------------------------------------------------
export interface QuireOrganization {
  oid: string;
  id: string;
  name: string;
  nameText?: string;
  nameHtml?: string;
  url?: string;
  image?: string;
  iconColor?: string;
  description?: string;
  descriptionText?: string;
  descriptionHtml?: string;
  email?: string;
  website?: string;
  // Free plan returns `{ plan: "Free" }` — `due` and `expired` only appear
  // on paid subscriptions. Verified via tests/quire_api/subscription.test.ts.
  subscription?: { plan: string; due?: string; expired?: boolean };
  followers?: { oid: string; id: string; name: string }[];
  createdBy?: { oid: string; id: string; name: string };
  createdAt?: string;
  editedAt?: string;
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// Project
// ---------------------------------------------------------------------------
export interface QuireProject {
  oid: string;
  id: string;
  name: string;
  nameText?: string;
  nameHtml?: string;
  url?: string;
  image?: string;
  iconColor?: string;
  description?: string;
  descriptionText?: string;
  descriptionHtml?: string;
  email?: string;
  website?: string;
  // Dates only, `yyyy-MM-dd` (Oct 30 2026); omitted when not set.
  start?: string;
  due?: string;
  archivedAt?: string;
  publicAt?: string;
  // Map of custom-field definitions keyed by display name. Present since
  // the Apr 22 2026 release — empty object when no definitions are set.
  fields?: Record<string, QuireFieldDefinition>;
  // Approval categories configured on the project (Apr 24 2026). Includes an
  // implicit "Default" entry (id: "") alongside any caller-added categories.
  // Field is ABSENT (undefined) when no custom category has ever been added —
  // Quire doesn't materialize the Default until the first add-appv-cat call.
  approvalCategories?: QuireApprovalCategory[];
  followers?: { oid: string; id: string; name: string }[];
  createdBy?: { oid: string; id: string; name: string };
  createdAt?: string;
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// Custom-field definition (project-level)
//
// Shape mirrors the add-field / update-field request bodies on
// `/project/*-field/…` (Apr 22 2026). Canonical keys are enumerated in
// boeneo/server/lib/src/api/field.dart around line 45 — we type the
// universal ones and keep a catch-all for type-specific config
// (`options`, `formula`, `resultType`, `lookupType`, etc.).
// ---------------------------------------------------------------------------
export interface QuireFieldDefinition {
  name: string;
  /** `text` | `number` | `money` | `date` | `duration` | `select` | `checkbox`
      | `user` | `task` | `hyperlink` | `email` | `formula` | `file` | `lookup` */
  type: string;
  hidden?: boolean;
  // Hidden from guests and from the visitors of a public project or of a
  // share link. Like the other flags here, returned only when true. A choice
  // only without `viewMembers` (Oct 15 2026): with it the field is always
  // hidden from them, so it isn't returned. Clearing `viewMembers` leaves
  // the field private.
  private?: boolean;
  percent?: boolean;
  clearOnDup?: boolean;
  multiple?: boolean;
  // Who can view / edit the values (Oct 15 2026), as user objects. Absent
  // means no restriction — everyone `private` allows / anyone who can edit
  // the task; `[]` means the admins only. An admin not named still sees
  // the definition, but not the values, and can't write them.
  viewMembers?: { oid: string; id: string; name: string }[];
  editMembers?: { oid: string; id: string; name: string }[];
  // No one can edit the values in Quire, admins included; the API still
  // can, e.g. to push values from another system.
  locked?: boolean;
  // Whether you can SET this field's values through the API, on the tasks
  // you can edit (changing the definition itself still needs an admin).
  // `false` for a `formula` field, when you can't edit tasks in the project
  // (a guest, or an app not granted editing tasks), and when the field's
  // `viewMembers` / `editMembers` leaves you out (an empty list admits the
  // admins only). `locked` doesn't count, since the API ignores it.
  // Returned on a project's fields only — not insight fields, not webhooks —
  // and ignored when adding or updating a field.
  //
  // Added Nov 18 2026 as `valueEditable` and renamed to `editable` on
  // Nov 24 2026. The server still returns `valueEditable` too for now, with
  // the same value; read `editable`.
  editable?: boolean;
  /** @deprecated Nov 24 2026 alias of `editable`; still returned for now. */
  valueEditable?: boolean;
  [key: string]: unknown;
}

// Who can see and edit a custom field's values (Oct 15 2026) — the write
// side, accepted by add-field and update-field on projects and insights.
// Users are an OID, ID, email or "me", and must be members of the field's
// owner (an external team's members included). `[]` means the admins only;
// null lifts the restriction. Returned on `QuireFieldDefinition`.
export interface QuireFieldAccess {
  // A choice only without `viewMembers`; with it the field is always hidden
  // from guests and public visitors, so `false` is 400.
  private?: boolean;
  viewMembers?: string[] | null;
  // Editing also requires viewing. Unlike `locked`, this applies to API
  // writes too: a write to a field the caller can't edit is 400.
  editMembers?: string[] | null;
  locked?: boolean;
}

// One entry of a select field's `options` on update-field (Oct 30 2026). An
// object, not a plain string. `from` names the current option this entry
// renames to `name`; without it the entry is the current option of that
// `name`, or a new one. Leave out `color` to keep the matched option's.
export interface QuireFieldOptionUpdate {
  name: string;
  color?: string;
  from?: string;
}

// ---------------------------------------------------------------------------
// Approval — project-level categories + task-level state (Apr 24 2026).
//
// Shape verified live against the Apr 24 2026 release:
//   - AppvCat.claimers / approvers: semantic null = "anyone", [] = "admins
//     only", [oids] = explicit user list. Server OMITS the key entirely
//     when the roster semantic is "anyone" — do NOT infer the value from
//     the key's absence beyond "anyone."
//   - Approval.requester / approver are bare user-OID strings, not the
//     { oid, name, ... } user summaries used elsewhere in the task shape.
//   - After a full revoke (awaiting → cleared) the task response drops the
//     `approval` key entirely — callers should treat undefined as "no
//     active approval."
//
// May 1 2026 (boeneo #24609): {oid, id} companion fields ride alongside
// the bare-OID variants — claimerRefs / approverRefs / requesterRef /
// approverRef. The companion form preserves the same tri-state as its
// counterpart (omitted = anyone; [] = admins-only; list = explicit
// roster). Callers can project responses through the new fields to
// surface human-readable user ids instead of opaque OIDs; the bare-OID
// fields are kept in the type for the wire contract.
//
// See PAC1–PAC5 and TA1–TA5 in tests/quire_api/{project,task}.test.ts.
// ---------------------------------------------------------------------------
export interface QuireApprovalCategory {
  /** Caller-supplied id — must pass `isValidId`. "" is the implicit Default. */
  id: string;
  name: string;
  /** Absent = anyone; [] = admins only; [userOids] = explicit roster. */
  claimers?: string[];
  /** Absent = anyone; [] = admins only; [userOids] = explicit roster. */
  approvers?: string[];
  /** {oid, id} companion to claimers (May 1 2026). Same tri-state semantics. */
  claimerRefs?: { oid: string; id: string }[];
  /** {oid, id} companion to approvers (May 1 2026). Same tri-state semantics. */
  approverRefs?: { oid: string; id: string }[];
  /** A user object since Oct 30 2026, as every other `createdBy`; the creator's bare OID before. */
  createdBy?: { oid: string; id: string; name: string };
  createdAt?: string;
  [key: string]: unknown;
}

export interface QuireApproval {
  /** Category id. "" resolves to the project's implicit Default category. */
  category: string;
  state: "awaiting" | "approved" | "rejected" | "changes";
  /** User OID of the original requester; preserved across state transitions. */
  requester: string;
  /** User OID of the last approver/rejecter; absent on pure "request" state. */
  approver?: string;
  /** {oid, id} companion to requester (May 1 2026). */
  requesterRef?: { oid: string; id: string };
  /** {oid, id} companion to approver (May 1 2026). Absent while state="awaiting". */
  approverRef?: { oid: string; id: string };
  toggledAt?: string;
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// Attachment — file attached to a task (or comment, eventually). Verified by
// A1/A2 in tests/quire_api/attachment.test.ts.
//
// `url` is absolute everywhere since Oct 30 2026: a file stored in Quire is
// under `https://quire.io/att/`, one from an external storage links to that
// service. That covers `attachments[]` on tasks, comments and projects, a
// file custom field's value, and webhooks, which until then carried a Quire
// file relative (`/att/...`); only POST /task/attach returned it absolute.
// Since Dec 7 2026 a File custom field's value is a list of this shape too,
// as is a formula's that returns files; until then each file's `createdAt`
// was milliseconds since the epoch and `createdBy` the uploader's OID. A
// task's custom field values are untyped (`QuireTask[name]`), so cast a
// File field's value to `QuireAttachment[]`.
// Since Dec 9 2026 `QuireClient.downloadFile(url)` downloads a file stored
// in Quire (`type` 2) with the access token: GET of its `url` with `/api`
// inserted after the host.
// Files are stored with `x-amz-acl: public-read` — the path segment is
// unguessable but the URL itself is not authenticated.
// ---------------------------------------------------------------------------
export interface QuireAttachment {
  name: string;
  url: string;
  length: number;
  /** Where it is stored: 1 Google Drive, 2 Quire storage, 3 OneDrive, 4 Dropbox, 5 Box. */
  type?: number;
  createdAt?: string;
  createdBy?: { oid: string; id: string; name: string };
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// Recurrence — see docs/quire-recurring.md for the full wire contract and
// TR1–TR9 in tests/quire_api/task.test.ts for live-API coverage.
//
// byweekday uses 0..6 = Mon..Sun. It's an array for weekly rules and a
// single int for monthly/yearly "nth-week" rules. byweekno pairs with
// byweekday for "nth week of the month" ("last" = last week). bydayno is
// mutually exclusive with byweekno. sincelatest is daily-only. until
// (ISO date) is the only end condition Quire supports. seriesId is
// server-assigned — omit on writes.
//
// Since Oct 30 2026 a write may leave out `interval` (default 1) and
// `sincelatest` (default false), as the API doc says; they were 400. An
// `interval` of 0 or less is 400, where it was taken as 1.
// ---------------------------------------------------------------------------
export interface QuireRecurrence {
  freq: "daily" | "weekly" | "monthly" | "yearly";
  interval?: number;
  byweekday?: number | number[];
  byweekno?: number | "last";
  bydayno?: number;
  bymonth?: number;
  until?: string;
  dupsubtasks?: boolean;
  sincelatest?: boolean;
  seriesId?: string;
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// Task — id is an integer (numeric ID within project), not a string
// ---------------------------------------------------------------------------
export interface QuireTask {
  oid: string;
  id: number;
  name: string;
  nameText?: string;
  nameHtml?: string;
  description?: string;
  descriptionText?: string;
  descriptionHtml?: string;
  url?: string;
  // Quire returns status and priority as a { value, name } pair on GET
  // responses (e.g. `{ value: 100, name: "Completed" }`, `{ value: 1, name:
  // "High" }`) even though PUT/POST bodies accept the numeric value or the
  // capitalized name directly. Keep read and write shapes distinct.
  status?: QuireEnumValue;
  complete?: boolean;
  priority?: QuireEnumValue;
  due?: string;
  start?: string;
  // Built-in Estimate field. Non-negative integer seconds. Not a custom field.
  etc?: number;
  createdAt?: string;
  editedAt?: string;
  archivedAt?: string;
  archivedBy?: { oid: string; id: string; name: string } | null;
  // Last comment timestamp. Bumped by /comment POSTs; drives the `commented`
  // search filter on /task/search*.
  commentedAt?: string;
  // The JSON object an app stored with the task, as is; omitted if none. Its
  // `text`, if any, is the Markdown Quire shows as the task's source line;
  // other keys are the apps' own data, each under a key named after its app.
  // Find tasks by one of those keys with the `sourceRef` search filter.
  // Written by createTask / updateTask.
  sourceRef?: Record<string, unknown>;
  // The external team the task is shared with, and who shared it. Omitted
  // when it isn't shared with one.
  partner?: { oid: string; name: string; [key: string]: unknown };
  partnerBy?: { oid: string; id: string; name: string } | null;
  // Peekaboo (archived) state. `reshowAt` is the auto-reshow timestamp, set
  // when it was hidden for a number of days or until a time (null means
  // "never auto-reshow"); `peekaboo` is a derived `true` set whenever
  // archivedAt is non-null. See tests/live/task-peekaboo.live.test.ts.
  reshowAt?: string | null;
  peekaboo?: boolean;
  // Recurrence spec — see QuireRecurrence above and docs/quire-recurring.md.
  // Null when the task has no active recurrence (or field absent on read).
  recurrence?: QuireRecurrence | null;
  // Omitted for a guest member, and for a non-member of a public project,
  // when the project hides time logs from guests (its default) — since the
  // Oct 23 2026 server release.
  timelogs?: QuireTimelog[];
  // Task dependencies round-trip as `"#<numeric-id>"` strings, not { oid }
  // objects. Quire edits only the `successors` side via PUT /task/{oid};
  // `predecessors` is computed server-side and is read-only.
  successors?: string[];
  predecessors?: string[];
  // {oid, id} companions to successors / predecessors (May 2 2026), the
  // same shape as `?return=compact`.
  successorRefs?: { oid: string; id: number }[];
  predecessorRefs?: { oid: string; id: number }[];
  // Approval state (Apr 24 2026). Absent when no approval has been requested
  // or after a full revoke. Managed via POST /task/approve and DELETE
  // /task/revoke-approval — not via PUT /task/{oid}.
  approval?: QuireApproval;
  // Quire marks organizational containers with `section: true` and timeline
  // markers with `milestone: true`. Normal tasks have neither set.
  section?: boolean;
  milestone?: boolean;
  parent?: { oid: string; id: number; name?: string };
  project?: { oid: string; id: string; name?: string };
  sublist?: { oid: string; name?: string };
  assignees?: { oid: string; id: string; name: string }[];
  followers?: { oid: string; id: string; name: string }[];
  // Users who muted the task: no notifications about it, even if they are
  // assigned or follow the project. `removeFollowers` mutes such a user
  // (again since the Dec 16 2026 server release, zkoss/boeneo#26420), and
  // `addFollowers` takes them off.
  mutes?: { oid: string; id: string; name: string }[];
  tags?: { oid: string; id: string; name: string }[];
  customFields?: Record<string, unknown>;
  attachments?: QuireAttachment[];
  comments?: unknown[];
  externalLinks?: unknown[];
  effort?: unknown;
  createdBy?: { oid: string; id: string; name: string };
  editedBy?: { oid: string; id: string; name: string };
  [key: string]: unknown;
}

// /task/list ?depth= subtree fetch (Apr 27 2026). Each task carries a
// nested `tasks` field for its walked children. When the plan-tier cap is
// hit, the last sibling at the cropped level carries `cropped: true` and
// the caller drills into that level via a follow-up /task/list call. The
// type is recursive and reuses the QuireTask catch-all so it works in both
// default mode (full task records) and `?return=compact` mode
// (`{oid, id, tasks?, cropped?}` — the stripped fields just stay
// `undefined` in the typed view).
export type QuireTaskNode = QuireTask & {
  tasks?: QuireTaskNode[];
  cropped?: boolean;
};

// Time-log entry on a task (Apr 27 2026 add/update/remove endpoints).
// Identity is the (user, start, end) triple; sub-second precision is
// truncated to whole seconds server-side. The server response only emits
// `billable` when its value is true (false is implicit absence) — see
// boeneo/web/test/api/src/timelog_test.dart.
export interface QuireTimelog {
  start: string;
  end: string;
  user: { oid: string; id?: string; name?: string };
  note?: string;
  billable?: boolean;
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// Tag
// ---------------------------------------------------------------------------
export interface QuireTag {
  oid: string;
  name: string;
  nameText?: string;
  nameHtml?: string;
  color?: string;
  url?: string;
  // true: available across the organization's projects; false: limited to
  // one project. Change it on updateTag (Nov 13 2026) — see its `global` /
  // `project`.
  global?: boolean;
  createdBy?: { oid: string; id: string; name: string };
  createdAt?: string;
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// Sublist
// ---------------------------------------------------------------------------
export interface QuireSublist {
  oid: string;
  id: string;
  name: string;
  nameText?: string;
  nameHtml?: string;
  url?: string;
  image?: string;
  iconColor?: string;
  description?: string;
  descriptionText?: string;
  descriptionHtml?: string;
  // Dates only, `yyyy-MM-dd` (Oct 30 2026); a timestamp at midnight UTC
  // (`2026-11-02T00:00:00.000Z`) before.
  due?: string;
  start?: string;
  archivedAt?: string;
  owner?: unknown;
  partner?: unknown;
  createdBy?: { oid: string; id: string; name: string };
  createdAt?: string;
  // Tri-state visibility (Sep 21 2026). All three states are returned
  // explicitly, so they can be told apart:
  //   null → every member of the owner can see this record
  //   []   → the owner's admins only
  //   list → only those users
  // Before Sep 21 2026 this was a list of OID strings; it is now a list of
  // user objects, matching `followers` / `mutes`. Set it at creation only —
  // changing it afterwards isn't supported.
  members?: { oid: string; id: string; name: string }[] | null;
  // Hidden from guests and from the visitors of a public project or of a
  // share link (Oct 15 2026), like a custom field's `private`. Present only
  // when `members` and `partner` are both null — the one case where it's a
  // choice (default false). Absent otherwise: a record shared with an
  // external team, with selected members or with the admins only is always
  // hidden from them.
  private?: boolean;
  // true: every task of the owner is in the sublist except the excluded
  // ones; false: only the included ones. Either way a task brings its
  // subtasks. Chosen at creation (createSublist's `all`).
  all?: boolean;
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------
export interface QuireStatus {
  oid?: string;
  value: number;
  name: string;
  color?: string;
  projectOid?: string;
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// Chat channel
// ---------------------------------------------------------------------------
export interface QuireChat {
  oid: string;
  id: string;
  name: string;
  nameText?: string;
  nameHtml?: string;
  description?: string;
  descriptionText?: string;
  descriptionHtml?: string;
  url?: string;
  image?: string;
  iconColor?: string;
  owner?: unknown;
  partner?: unknown;
  archivedAt?: string;
  // Follower management shipped Jun 4 2026 — both lists are user refs.
  // `mutes` lists the users who muted the channel and get no notifications
  // about it. A user `updateChat`'s `removeFollowers` removes stops getting
  // them, even if they follow the project.
  followers?: { oid: string; id: string; name: string }[];
  mutes?: { oid: string; id: string; name: string }[];
  createdBy?: { oid: string; id: string; name: string };
  createdAt?: string;
  // Tri-state visibility (Sep 21 2026). All three states are returned
  // explicitly, so they can be told apart:
  //   null → every member of the owner can see this record
  //   []   → the owner's admins only
  //   list → only those users
  // Before Sep 21 2026 this was a list of OID strings; it is now a list of
  // user objects, matching `followers` / `mutes`. Set it at creation only —
  // changing it afterwards isn't supported.
  members?: { oid: string; id: string; name: string }[] | null;
  // Hidden from guests and from the visitors of a public project or of a
  // share link (Oct 15 2026), like a custom field's `private`. Present only
  // when `members` and `partner` are both null — the one case where it's a
  // choice (default false). Absent otherwise: a record shared with an
  // external team, with selected members or with the admins only is always
  // hidden from them.
  private?: boolean;
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// Document
// ---------------------------------------------------------------------------
export interface QuireDocument {
  oid: string;
  id: string;
  name: string;
  nameText?: string;
  nameHtml?: string;
  description?: string;
  descriptionText?: string;
  descriptionHtml?: string;
  url?: string;
  image?: string;
  iconColor?: string;
  owner?: unknown;
  partner?: unknown;
  archivedAt?: string;
  // Follower management shipped Jun 4 2026 — only project-owned documents
  // are followable; the fields are absent for other owner types. `mutes`
  // lists the users who muted the document and get no notifications about
  // it, as on QuireChat.
  followers?: { oid: string; id: string; name: string }[];
  mutes?: { oid: string; id: string; name: string }[];
  createdBy?: { oid: string; id: string; name: string };
  createdAt?: string;
  // Tri-state visibility (Sep 21 2026). All three states are returned
  // explicitly, so they can be told apart:
  //   null → every member of the owner can see this record
  //   []   → the owner's admins only
  //   list → only those users
  // Before Sep 21 2026 this was a list of OID strings; it is now a list of
  // user objects, matching `followers` / `mutes`. Set it at creation only —
  // changing it afterwards isn't supported.
  members?: { oid: string; id: string; name: string }[] | null;
  // Hidden from guests and from the visitors of a public project or of a
  // share link (Oct 15 2026), like a custom field's `private`. Present only
  // when `members` and `partner` are both null — the one case where it's a
  // choice (default false). Absent otherwise: a record shared with an
  // external team, with selected members or with the admins only is always
  // hidden from them.
  private?: boolean;
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// Dashboard — collection of widgets owned by a project, organization,
// folder, or smart-folder (Jul 20 2026). The API manages the dashboard
// container only; widget definitions are not part of the public API yet.
// ---------------------------------------------------------------------------
export type QuireDashboardOwnerType =
  | "project"
  | "organization"
  | "folder"
  | "smart-folder";

export interface QuireDashboard {
  oid: string;
  id: string;
  name: string;
  nameText?: string;
  nameHtml?: string;
  description?: string;
  descriptionText?: string;
  descriptionHtml?: string;
  url?: string;
  image?: string;
  iconColor?: string;
  owner?: unknown;
  partner?: unknown;
  archivedAt?: string;
  createdBy?: { oid: string; id: string; name: string };
  createdAt?: string;
  // Tri-state visibility (Sep 21 2026). All three states are returned
  // explicitly, so they can be told apart:
  //   null → every member of the owner can see this record
  //   []   → the owner's admins only
  //   list → only those users
  // Before Sep 21 2026 this was a list of OID strings; it is now a list of
  // user objects, matching `followers` / `mutes`. Set it at creation only —
  // changing it afterwards isn't supported.
  members?: { oid: string; id: string; name: string }[] | null;
  // Hidden from guests and from the visitors of a public project or of a
  // share link (Oct 15 2026), like a custom field's `private`. Present only
  // when `members` and `partner` are both null — the one case where it's a
  // choice (default false). Absent otherwise: a record shared with an
  // external team, with selected members or with the admins only is always
  // hidden from them.
  private?: boolean;
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// Rate limit — Apr 22 2026
//
// GET /rate-limit/{orgOid} returns per-hour and per-minute API-usage
// buckets for an organization. `limit: -1` on either bucket means
// unlimited. `reset` is a Unix timestamp in seconds. The endpoint itself
// is free (doesn't count against the quota) — see
// ../boeneo/server/lib/src/api/rate_limit_api.dart.
// ---------------------------------------------------------------------------
export interface QuireRateLimitBucket {
  limit: number;
  used: number;
  remaining: number;
  reset: number;
}

export interface QuireRateLimit {
  organization: string;
  plan: string;
  hour: QuireRateLimitBucket;
  minute: QuireRateLimitBucket;
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// Insight view (custom project/org view) — Apr 22 2026
// ---------------------------------------------------------------------------
export type QuireInsightOwnerType =
  | "project"
  | "organization"
  | "folder"
  | "smart-folder";

export interface QuireInsight {
  oid: string;
  id: string;
  name: string;
  nameText?: string;
  nameHtml?: string;
  description?: string;
  descriptionText?: string;
  descriptionHtml?: string;
  url?: string;
  image?: string;
  iconColor?: string;
  color?: string;
  owner?: { oid: string; id?: string; type?: string };
  partner?: unknown;
  archivedAt?: string;
  // Insight-level custom-field definitions (Apr 22 2026). Same shape as
  // QuireProject.fields, but insights accept only the `formula` and
  // `lookup` types — `number` / `money` / `date` / `text` / etc. return 400.
  fields?: Record<string, QuireFieldDefinition>;
  createdBy?: { oid: string; id: string; name: string };
  createdAt?: string;
  editedAt?: string;
  // Tri-state visibility (Sep 21 2026). All three states are returned
  // explicitly, so they can be told apart:
  //   null → every member of the owner can see this record
  //   []   → the owner's admins only
  //   list → only those users
  // Before Sep 21 2026 this was a list of OID strings; it is now a list of
  // user objects, matching `followers` / `mutes`. Set it at creation only —
  // changing it afterwards isn't supported.
  members?: { oid: string; id: string; name: string }[] | null;
  // Hidden from guests and from the visitors of a public project or of a
  // share link (Oct 15 2026), like a custom field's `private`. Present only
  // when `members` and `partner` are both null — the one case where it's a
  // choice (default false). Absent otherwise: a record shared with an
  // external team, with selected members or with the admins only is always
  // hidden from them.
  private?: boolean;
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// Partner — external team attached to a project
// ---------------------------------------------------------------------------
export interface QuirePartner {
  oid: string;
  name: string;
  color?: string;
  image?: string;
  project?: { oid: string; id: string; name: string };
  createdAt?: string;
  createdBy?: { oid: string; id: string; name: string };
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// Comment — has NO `id` field (only `oid`)
// ---------------------------------------------------------------------------
export interface QuireComment {
  oid: string;
  description?: string;
  descriptionText?: string;
  descriptionHtml?: string;
  url?: string;
  attachments?: QuireAttachment[];
  pinAt?: string;
  pinBy?: { oid: string; id: string; name: string };
  // The task or chat channel it was posted on. `id` is a task's integer ID
  // or a chat's string ID. The comment's own `ownerType`, an internal
  // number, is gone since Oct 30 2026; read `owner.type` instead.
  owner?: {
    oid: string;
    id: number | string;
    type: "Task" | "Chat";
    name?: string;
    url?: string;
    [key: string]: unknown;
  };
  // A comment posted with `asUser: true` gives the app here: `id` is
  // `ap|<app ID>`, `name` the app's name and `oid` its agent OID (`ap|…`).
  createdBy?: { oid: string; id: string; name: string };
  createdAt?: string;
  editedBy?: { oid: string; id: string; name: string };
  editedAt?: string;
  // Emoji reactions (Oct 15 2026), in stored order — what the apps show.
  // Omitted, not `[]`, when there are none.
  emojis?: QuireCommentEmoji[];
  [key: string]: unknown;
}

// One reaction on a comment: the emoji itself (never the shortcode it may
// have been added by) and the users who reacted with it, rendered the same
// as a task's followers.
export interface QuireCommentEmoji {
  emoji: string;
  users: { oid: string; id: string; name: string }[];
}

// ---------------------------------------------------------------------------
// Reminder — Sep 21 2026
//
// A reminder notifies the people it names, either before a task's start or
// due date, or at a time of its own. `ownerType` is ALWAYS required on the
// reminder endpoints — unlike sublist / doc / chat / insight / dashboard,
// there is no implied `project`.
// ---------------------------------------------------------------------------

export type QuireReminderOwnerType =
  | "project"
  | "organization"
  | "folder"
  | "smart-folder"
  | "task";

/**
 * When to notify, counting back from the fire time. Exactly one of
 * `minutes` / `days` per entry:
 *   - `minutes` — an absolute offset, so 30 stays 30 real minutes across a
 *     daylight-saving transition. There is no `hours`; an hour is 60.
 *   - `days` — calendar days, so the lead keeps its wall-clock time across
 *     a DST transition. There is no `weeks`; a week is 7.
 * `at` ("HH:mm", 24-hour) is only valid with `days`, and is read in the
 * timezone of the member who created the reminder. Neither field may be
 * negative (nothing fires after the fire time) or exceed 10,000 days, and
 * a reminder carries at most 30 leads.
 */
export interface QuireReminderLead {
  minutes?: number;
  days?: number;
  at?: string;
}

export interface QuireReminder {
  oid: string;
  // Null when the reminder stands on its own. Only these four fields come
  // back — fetch the task itself for its dates. `id` is the task's integer
  // ID, as on a task.
  task?: { oid: string; id: number; name: string; url?: string } | null;
  // Null whenever `task` has a start or due date: the reminder then fires
  // from that date instead, and `leads` counts back from it.
  when?: string | null;
  // Always null while the reminder is anchored to a dated task — it then
  // repeats with the task's own schedule.
  recurrence?: (QuireRecurrence & { seriesId?: string }) | null;
  leads?: QuireReminderLead[];
  name?: string | null;
  nameText?: string;
  nameHtml?: string;
  partner?: unknown;
  // Tri-state, all three returned explicitly:
  //   null → every member of the owner can see it
  //   []   → the owner's admins only
  //   list → only those users
  members?: { oid: string; id: string; name: string }[] | null;
  owner?: unknown;
  url?: string;
  createdBy?: { oid: string; id: string; name: string };
  createdAt?: string;
  // Present on the LAST item of a `?limit=`-paginated page when more
  // remain; pass it back as `?cursor=`.
  cursor?: string;
  [key: string]: unknown;
}
