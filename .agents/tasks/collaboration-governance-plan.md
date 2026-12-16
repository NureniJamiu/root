# Collaboration & governance: implementation plan

Implementation plan for the collaboration & governance workstream in `.agents/tasks/product-decisions.md` §10 and the corresponding entry in §11. It turns the supervisor-feedback, object-permission, history, retention and integrity decisions into a data model, an access contract, and a sequence of shippable slices. Read with `m0-plan.md` (provenance, typed edges) and `document-studio-readiness.md` (the reverse-sync engine this reuses).

Status: **Draft for approval.** Nothing is implemented or committed. Decisions D1–D13 each carry a recommendation; per the standing preference, the recommendation is adopted for anything not overridden, and the outcome is logged in `product-decisions.md` §11.

---

## 0. Naming and history hygiene

This workstream is deliberately named after what it does, never after its position in the roadmap.

- Branch: `feat/collaboration-governance`.
- Commits: `feat(access): …`, `feat(comments): …`, `feat(history): …`, `feat(retention): …`, `feat(integrity): …`, `test(e2e): …`.
- PR title: "Collaboration and governance: supervisor feedback, object permissions, history and retention."
- No roadmap position or iteration number in branch names, commit messages, PR titles or descriptions, migration filenames, test names, spec filenames, or code comments. Scope references point at `product-decisions.md` §10.
- Plan file: `.agents/tasks/collaboration-governance-plan.md`.
- Migration: `migrations/0005_collaboration.sql`.
- Exit-check spec: `e2e/collaboration-governance.spec.ts`.

---

## 1. Goal and exit check

**Goal:** an owner can invite a supervisor; the supervisor reviews *research objects* rather than paragraphs, comments on them, sees what a comment touches, and cannot edit; every AI contribution and decision is recorded server-side; the owner gets a defensible change history, a complete export, and a real trash/restore/purge model; the integrity promises are surfaced honestly.

**Exit check (from §10, made testable).** One Playwright spec, `e2e/collaboration-governance.spec.ts`, uses two browser contexts:

1. The owner builds a project with an Objective, a Research question and a Finding, a document section anchored to the Objective, and one accepted Library inclusion.
2. The owner invites a supervisor by email. The invite is followed through the development mailbox and accepted by a second user.
3. The supervisor sees the project under "Shared with you" and opens it read-only: no Add/Edit/Delete, no AI menu, a visible "reviewing as supervisor" banner. The canvas, the anchored document section and the accepted inclusion are visible; the owner's personal library and unaccepted candidates are not.
4. The supervisor comments on the Objective. The comment appears on the card badge and in the inspector, with a deterministic "Potentially affected" list naming the Research question and the anchored document section.
5. The owner edits the Objective. The comment persists, marked "on an earlier version", and is never auto-resolved. The history drawer records the edit with actor, time and changed fields.
6. The owner accepts an AI suggestion. History records the decision, and the saved object's provenance is server-stamped `ai` (feature, model, server time) when read back through the API.
7. The supervisor cannot edit (controls absent, API returns 403), cannot open the history drawer, and cannot run an AI feature.
8. The owner exports the project. The archive contains canvas, documents, comments and history, and its canvas re-parses through `canvasSchema`.
9. The owner moves the project to trash; it disappears; restore returns it; the purge date is shown. Purge itself is covered by integration tests with a controlled clock.
10. The integrity drawer shows AI-contribution counts, citation metadata and duplicate checks, consistency results and the latest limitations. It makes no plagiarism or AI-detection claim.
11. Reloading keeps membership, comments and history.

Plus: every existing unit test and e2e spec passes, and a project with no collaborators behaves exactly as it does today.

---

## 2. Out of scope

- Full multi-role collaboration (the "C" architecture), an editor role, real-time co-editing, presence, mentions, email digests or push notifications.
- Per-object invite *UI*. The model and API support object-scoped grants from day one (D3); the share dialog exposes whole-project access only.
- Document-block-level comments. Feedback is on research objects (§10a); object comments appear beside their anchored document sections. The comment table allows document/library targets for later.
- AI-proposed revisions from a comment (optional S8b; recommended defer).
- Account-level supervisor dashboards, cross-project analytics, or notifications.
- Similarity/plagiarism checking (explicit non-goal, §10c).
- Moving the canvas from one JSON blob to relational node/edge tables.
- Rebuilding instrument administration or the data workspace.

---

## 3. What the code looks like today (findings that shape the plan)

Verified by reading the files named; symbols rather than line numbers, so the plan does not drift.

| Finding | Where | Consequence |
|---|---|---|
| Ownership is a single column. Every project route and store filters on `project.userId`, and `projects.list` auto-creates a first project when the list is empty. | `src/lib/project-store.ts`, `src/lib/app.ts`, `src/lib/document-store.ts` | The owner stays implicit (`project.userId`); membership is additive. No backfill and no second source of truth. |
| Access checks are ad hoc: `projects.owns` in `app.ts`, `ownsProject` in the library router, `userId` arguments everywhere. | `src/lib/app.ts`, `src/lib/library-api.ts` | One resolver plus middleware replaces them. Stores keep taking the **content owner**; per-user state takes an explicit actor. |
| The library is personal; project inclusion is one row per `(projectId, entryId)` with the owner's `userId`. | `src/lib/schema.ts` (`library_entry`, `project_inclusion`), `src/lib/library-store.ts` | A supervisor must see **accepted inclusions of this project only** — never the owner's personal library or unaccepted candidates. |
| `dismissed_observation` is keyed `(projectId, key)` but carries a `userId`. | `src/lib/schema.ts` | Two members would collide. The key becomes `(userId, projectId, key)`. |
| There is no comment, membership, history or versioning model. Documents have an optimistic `revision` but no history; the canvas has no revision at all. | `migrations/`, `src/lib/document-store.ts`, `src/lib/project-store.ts` | New tables. Snapshots are new; documents keep their revision guard. |
| `propagation.ts` already computes `affectedDownstream` and is documented for "future object-level feedback propagation". `document_region` indexes node→region and `document_link` indexes document→node. | `src/data/propagation.ts`, `src/lib/document-store.ts` | Feedback propagation is wiring, not new graph theory. The reverse-sync payload and the comment payload share one query. |
| `nodeFingerprint` is a canonical semantic hash that ignores position and UI state. | `src/data/propagation.ts` | Reuse it for comment version anchors, canvas change detection and AI acceptance tokens. |
| Provenance is client-asserted. `ai_usage` records feature/model/tokens but has no `projectId`. | `src/data/model/provenance.ts`, `src/lib/schema.ts` (`ai_usage`), `src/lib/ai/routes.ts` | The server becomes authoritative for `origin: ai` and records which project a call served. |
| AI features are per-user and project-scoped through `loadProject(userId, projectId)`; the call spends the user's quota. | `src/lib/app.ts`, `src/lib/ai/routes.ts` | AI is owner-only. A supervisor gets 403 and no menu. |
| Delete is a hard delete that cascades documents, search index and inclusions. There is no trash, restore or purge. | `src/lib/app.ts` (`DELETE /api/projects/:id`), `src/lib/project-store.ts` | Soft delete plus a purge sweep. The cascade grows to the new tables and snapshot blobs. |
| Only documents export (DOCX/Markdown/PDF). There is no project export. | `src/editor/export/`, `src/app/AppShell.tsx` | A project archive endpoint and menu action. |
| The router is a static switch; the reset-password flow carries `?token=`. | `src/routing/routes.ts`, `src/pages/auth/ResetPasswordPage.tsx` | Invites use `/invite?token=…`; no router refactor. |
| A development mailbox and a two-context e2e precedent already exist. | `src/lib/mailer.ts`, `e2e/persistence-reload.spec.ts` | The supervisor exit check is feasible without new test infrastructure. |
| A one-minute cron already drives ingestion; the Node server has an interval loop. | `wrangler.jsonc`, `src/worker.ts`, `server.ts` | The purge sweep rides the same tick. |
| The project list is `StructuralIndexRail`; there is no role concept. | `src/layout/StructuralIndexRail.tsx`, `src/app/AppShell.tsx` | Add a "Shared with you" group, a role badge and a read-only banner. |
| The prompts already carry "never suppress limitations" language in places. | `src/lib/ai/features.ts` | Extract it into one shared policy constant used by every generative feature, with prompt tests. |

---

## 4. Design decisions

### D1. Implicit owner + `project_member` for everyone else [Confirm]

`project.userId` stays the owner. Non-owners get rows in `project_member`. This avoids a backfill, avoids a dual source of truth, and means an existing project is unchanged until it is shared.

```ts
project_member {
  projectId, userId,
  role: 'supervisor' | 'viewer',
  scopeKind: 'project' | 'objects',
  invitedBy, createdAt,
  PRIMARY KEY (projectId, userId)
}
```

`project_invite` holds pending invitations: id, projectId, lower-cased email, role, scopeKind, SHA-256 of the emailed token, invitedBy, expiresAt (7 days), acceptedAt, revokedAt, createdAt. Accepting an invite creates the membership and marks the invite accepted in one batch. Revoking deletes the membership and writes an event. Active memberships only; the invite row is the audit record.

### D2. Roles and capabilities [Confirm]

| Capability | owner | supervisor | viewer |
|---|---|---|---|
| view project (canvas, documents, readiness, accepted inclusions) | yes | yes | yes |
| comment on objects | yes | yes (scope-limited) | no |
| edit canvas/documents/library inclusions | yes | no | no |
| run AI features | yes | no | no |
| invite/revoke, export, trash/restore, history | yes | no | no |

`edit` is owner-only in this version; the grant model already carries a capability, so an editor role is additive later. "Manage" is not a separate stored capability — it is `role === 'owner'`.

### D3. Object-level grants exist from day one; the V1 share dialog is project-wide [Confirm]

`object_grant { projectId, userId, objectKind: 'node' | 'document' | 'library-entry', objectId, capability: 'view' | 'comment', grantedBy, createdAt }`. A membership with `scopeKind: 'objects'` may comment only on granted objects. The API accepts an object list when inviting; the dialog in this version offers whole-project access only. The alternative — document-level permissions — is explicitly rejected by §10e because feedback attaches to research objects.

### D4. A scoped supervisor sees the whole project read-only; comments are scoped [Confirm]

You cannot judge an objective without its context. A scoped supervisor can read the canvas, documents and readiness, but can comment only on granted objects and sees only comments on those objects (plus their own). A project-scoped supervisor sees all comments. Neighbourhood-only visibility was considered and rejected: it is surprising and makes "potentially affected" lists unstable.

### D5. Feedback lives on research objects and survives edits [Confirm]

```ts
object_comment {
  id, projectId,
  objectKind: 'node' | 'document' | 'library-entry',
  objectId,
  parentId?,                 // one reply level
  authorId, body,
  objectFingerprint,         // nodeFingerprint at comment time
  objectSnapshot,            // compact JSON: type label, title, short excerpt
  status: 'open' | 'resolved',
  resolvedBy?, resolvedAt?,
  createdAt, updatedAt
}
```

- V1 writes `objectKind: 'node'` only. The schema allows the other kinds for later.
- An edit never moves or auto-resolves a comment. When the current fingerprint differs, the thread renders "on an earlier version" with the snapshot and a "view current" toggle.
- Deleting a node does not delete its comments; the thread shows "target removed" (the same `missing-target` idea as reverse-sync). Only the author or the owner can delete a comment; the owner or the thread author can resolve it. Deletion is a tombstone: the body is withheld, replies stay readable, and a `comment.deleted` event records who removed what.
- **"Potentially affected"** is deterministic: `affectedDownstream(canvas, [nodeId])` plus anchored `document_region` rows plus `document_link` documents. No AI, no network.

### D6. Change history is derived at the server write boundary; snapshots are bounded and blob-backed [Confirm]

- `change_event` is written by the server at a write boundary (canvas save, document save, comment route, decision endpoint, membership route, export, trash), never constructed by the client: `project-created`, `project-renamed`, `node-added`, `node-edited`, `node-removed`, `edge-added`, `edge-removed`, `edge-retyped`, `document-created`, `document-edited`, `document-deleted`, `ai-accepted`, `ai-rejected`, `provenance-rejected`, `comment-added`, `comment-resolved`, `comment-deleted`, `member-invited`, `member-joined`, `member-revoked`, `export`, `project-trashed`, `project-restored`, `project-purged`.
- Canvas events come from a diff of the stored and incoming canvas using `nodeFingerprint` (so dragging and collapsing never create events). A save with more than 200 semantic changes writes one `canvas-bulk-edit` event with counts instead.
- Document edits are coalesced: at most one `document-edited` event per document per five minutes, carrying word-count delta.
- `project_snapshot` and `document_snapshot` keep metadata in the database and bytes in the existing blob store. Bounds: 20 snapshots/project, 10/document, 20 MB/project, 10 MB/document, oldest-first eviction. A snapshot is taken at most every five minutes when the semantic diff is non-empty, and always on a manual "save a checkpoint". Restore is owner-only, writes a new event, and never deletes history.
- This is a decision/change history, not a chat log. It records what changed, by whom, and what the AI contributed — not every keystroke or prompt.

### D7. Server-side provenance stamping with signed acceptance tokens [Confirm]

- Every AI response that proposes canvas objects carries a `provenanceToken` per item: HMAC over `projectId | feature | model | nodeFingerprint(item) | issuedAt`, using the existing server secret. Tokens expire after 24 hours and are project-bound.
- The token travels with the proposal and is stripped before the canvas is stored. On save, the server verifies each `origin: 'ai'` object. Valid → it stamps `acceptedAt` with server time and normalises feature/model from the token. Missing, invalid or expired → the object becomes `origin: 'unrecorded'` and a `provenance-rejected` event is written. It never silently relabels AI work as researcher work, and it never silently trusts a model label.
- This is stateless: no proposal table and no extra round trip.
- **Fallback if wiring tokens through every proposal is too broad for one slice:** validate the claim against recent `ai_usage` rows for `(userId, projectId, feature, model)` and stamp the time. It is weaker (it cannot bind the exact content) and should be replaced by tokens before shipping.

### D8. Delete semantics (#19): trash, restore, purge; originals are tombstoned [Confirm]

- `project.deletedAt` and `project.purgeAfter` (default 30 days, `PROJECT_RETENTION_DAYS`). Delete is a soft delete: the project disappears from lists, access is denied except to the owner for restore, and the purge date is shown.
- Purge hard-deletes rows and blobs (canvas images, assets, snapshots, document blobs, regions, comments, events) and is triggered by the existing one-minute sweep and on demand.
- `erasure_event` keeps proof of erasure — an HMAC of the user id, scope (`project`/`account`), project id, time and reason — with no research content.
- Deleting a project never deletes the owner's Library originals; only its inclusions.
- Library entry deletion stays a personal, explicit hard delete (existing route). Account erasure deletes research data and auth rows; billing and usage rows keep an opaque subject hash. Legal review before shipping.

### D9. Export is complete and machine-readable [Confirm]

`GET /api/projects/:id/export?format=json|zip` (owner only).

- JSON: schema version, project metadata, the canvas (provenance and workspace included), documents with content and structure, comments, history, accepted inclusion metadata, formatting profiles.
- ZIP adds `documents/*.md`, `images/*`, `library/inclusions.json` and a short `README.txt`. Library originals are included only with `includeOriginals=1`.
- `jszip` is currently only a transitive dependency; add it as a direct dependency.
- The exported canvas must re-parse through `canvasSchema` (test), so an export is also a schema round-trip check.

### D10. Integrity surfaces are honest and reuse the existing engines [Confirm]

One `IntegrityDrawer`, visible to every member:

- **A. AI contribution tracking:** counts by provenance origin, the list of AI-originated objects with feature/model/server time, and an explicit count of `unrecorded` objects ("origin was not recorded before provenance existed").
- **B. Citation verification:** the existing un-hallucinatable citation links plus two new deterministic rules — `source-missing-metadata` (author, year, title/DOI) and `source-duplicate` (normalised DOI or title+year).
- **C. Claim verification:** the semantic review/interpretation results from the readiness engine, labelled as potential weakness.
- **D. Consistency checks:** the deterministic rule engine's output.
- **E. Limitations:** the latest interpretation's limitations, plus one shared `LIMITATIONS_POLICY` prompt constant used by every generative feature, with tests asserting it is present. The AI never suppresses limitations.
- No score out of 100 (the readiness rule holds here too). A visible line states the non-goal: Root does not offer plagiarism or AI-detection checks. A copy test guards it.

### D11. AI is owner-only [Confirm]

Every project-scoped `/api/ai/*` call requires the owner. A supervisor cannot spend the owner's quota or write generated content into a shared project. The UI hides the AI menu for non-owners. `ai_usage.projectId` is added (nullable, for features that have no project) so the history and integrity views can attribute AI operations.

### D12. Notifications are in-app only [Confirm]

A small `project_seen(projectId, userId, lastSeenAt)` table drives "new comments since your last visit" badges for every member, owner included. Invite mail is the only outbound email. Digests and push are deferred.

### D13. Naming and history hygiene [Confirm]

See §0. The plan, branch, commits, PR, migration, specs and comments all describe the work, never the roadmap position.

---

## 5. Data model (migration `0005_collaboration.sql`)

New tables (columns abbreviated to the ones that matter; all timestamps are ISO strings written by the server):

| Table | Purpose | Key columns |
|---|---|---|
| `project_member` | active non-owner memberships | `projectId, userId, role, scopeKind, invitedBy, createdAt` |
| `project_seen` | per-member "new since last visit" | `projectId, userId, lastSeenAt` |
| `project_invite` | pending/used invitations | `id, projectId, email, role, scopeKind, tokenHash, invitedBy, expiresAt, acceptedAt, revokedAt, createdAt` |
| `object_grant` | object-scoped comment access | `projectId, userId, objectKind, objectId, capability, grantedBy, createdAt` |
| `object_comment` | supervisor feedback on objects | as D5 |
| `change_event` | decision/change history | `id, projectId, actorId, actorKind, action, objectKind, objectId, beforeHash, afterHash, summary, metadata, at` |
| `project_snapshot` | bounded canvas checkpoints | `projectId, version, blobKey, summary, actorId, byteSize, createdAt` |
| `document_snapshot` | bounded document checkpoints | `documentId, version, blobKey, actorId, byteSize, createdAt` |
| `erasure_event` | proof of purge | `id, subjectHash, scope, projectId, at, reason` |

Altered:

- `project` gains `deletedAt TEXT` and `purgeAfter TEXT`; list queries filter `deletedAt IS NULL`.
- `ai_usage` gains `projectId TEXT` (nullable) and an index on `(projectId, createdAt)`.
- `dismissed_observation` is rebuilt with `PRIMARY KEY (userId, projectId, key)` (SQLite requires a table rebuild: create new, copy, drop, rename).

Indexes: `project_member(userId)`, `project_invite(projectId, createdAt DESC)`, `object_grant(projectId, userId)`, `object_comment(projectId, objectKind, objectId, createdAt)`, `object_comment(projectId, status)`, `change_event(projectId, at DESC)`, `change_event(projectId, objectKind, objectId, at DESC)`, `project_snapshot(projectId, createdAt)`.

`src/lib/schema.ts` gains a `COLLABORATION` block and the altered columns; the existing schema/migration equivalence test keeps the two in step. Before deploying, take a `wrangler d1 export` snapshot, as earlier workstreams did.

**Cascade:** `projects.removeStatements` and the delete route gain the new tables (members, invites, grants, comments, events, snapshots, seen) and the snapshot blobs; `documents.removeProjectStatements` gains document snapshots. The delete route writes an `erasure_event` (proof) before the rows go, and erasure events are never cascaded away. The existing blob-prefix delete covers canvas images; add a snapshot prefix.

---

## 6. Access model

`src/lib/access.ts` is the only place that answers "may this person do this?".

```ts
type Capability = 'view' | 'comment' | 'edit' | 'manage';

interface Access {
  projectId: string;
  ownerId: string;
  role: 'owner' | 'supervisor' | 'viewer';
  scopeKind: 'project' | 'objects';
  can(capability: Capability, target?: { kind: ObjectKind; id: string }): boolean;
}

resolveAccess(sql, userId, projectId): Promise<Access | null>
```

- Owner is `project.userId === userId`; otherwise the membership row decides; otherwise `null` (404, not 403, so a project's existence is not leaked).
- `requireProjectAccess(capability, target?)` middleware resolves once per request and puts `access`, `ownerId` and `actorId` on `res.locals`.
- **Store rule:** every existing store keeps its `userId` parameter, but it now means the **content owner**. Per-user state (observation dismissals, AI settings) takes the actor explicitly. This is the smallest change that keeps all existing queries correct.
- Route matrix (tested route by route):

| Route group | Required |
|---|---|
| `GET /api/projects`, `GET /api/projects/:id` | member (`view`) |
| `PUT/POST/DELETE /api/projects/:id` | owner (`edit`/`manage`) |
| `GET /api/projects/:pid/documents`, `.../backlinks`, `.../document-regions` | member (`view`) |
| document create/update/delete, assets upload, formatting profiles | owner (`edit`) |
| `GET /api/projects/:pid/inclusions`, observation dismissals | member (`view`); non-owners see **accepted** inclusions only |
| inclusion create/update/delete, observation dismiss | owner (`edit`) |
| `/api/library/*` (personal library, originals) | owner only — never shared |
| `/api/ai/*` project-scoped | owner (`edit`) |
| comments | `view` to read, `comment` to write, author/owner to delete or resolve |
| history, export, invites, trash/restore | owner (`manage`) |

- Non-owner read shape: canvas, documents, readiness, accepted inclusions with metadata, accepted evidence items and passage text. Original PDF bytes stay owner-only in this version (recorded as a decision).
- Invites are email-bound: the accepting account's email must match the invite. Tokens are 32 random bytes, stored hashed, single-use, 7-day expiry, rate-limited, and revocable. No user enumeration: an invite request always returns success.

---

## 7. Slices

Each slice ships on its own and passes typecheck, lint, unit tests and e2e. Order matters; S4 can run in parallel with S5 after S3.

### S1. Contract and migration (review gate, no UI)
Finalise D1–D13 as `src/lib/access.ts` types, the migration, and a short README table. Review gate: approve the capability matrix, comment/history model, retention policy and export shape. **This blocks everything else.**

### S2. Membership, invites and the access resolver
- Tables, invite/accept/revoke, `resolveAccess`, middleware, route matrix.
- Owner behaviour unchanged; a project with no members is byte-for-byte the same to its owner.
- `projects.list` returns owned + shared summaries with a `role` field; auto-create a first project only when the user has neither.
- Fix `dismissed_observation`'s key.
- Tests: access matrix (owner/supervisor/viewer/revoked/expired/foreign email), every route's 200/403/404, no personal-library leakage.

### S3. Read-only sharing
- Shared project group in `StructuralIndexRail`, role badge, read-only canvas/documents/readiness, "reviewing as supervisor" banner, AI hidden.
- `POST /api/projects/:id/invite`, `GET/DELETE .../members`, `/invite?token=…` acceptance page (sign-in or sign-up first), invite mail, dev-mailbox flow.
- Tests: two-context e2e read; supervisor write attempts 403; owner can revoke and the session loses access.

### S4. Object-scoped grants
- `scopeKind: 'objects'`, `object_grant` API, scoped comment checks and scoped comment visibility.
- UI picker deferred; the API and tests cover it so the capability is real, not aspirational.
- Tests: a grant to one objective allows commenting there and nowhere else; project-scoped grants are unaffected.

### S5. Comments on research objects
- Comment API (create/reply/resolve/delete), node-card badge, inspector Feedback thread, composer, "Potentially affected" list, anchored document-section display, in-app seen markers.
- Comments survive edits (snapshot + fingerprint), survive node deletion (target removed), and are never auto-resolved.
- Tests: comment component tests; propagation list matches `affectedDownstream` + regions; permission negatives; a comment remains readable after the node is edited and deleted.

### S6. History, provenance stamping and audit
- Canvas diff → `change_event`; document edit coalescing; comment/member/export/trash events.
- AI acceptance tokens, server-side stamping, `provenance-rejected`, `ai_usage.projectId`.
- Bounded snapshots in blob storage, restore endpoint, History drawer (owner only) with actor/action/date filters and "restore this version".
- Tests: diff derivation (position-only changes produce nothing), event cap, snapshot eviction by count and bytes, token verify/tamper/expiry/cross-project, restore round-trip, `unrecorded` downgrade.

### S7. Retention, export and privacy
- Trash/restore/purge, purge sweep on the existing cron/interval, `erasure_event`, account-erasure endpoint.
- `GET /api/projects/:id/export` JSON and ZIP, project menu action, export event.
- `/privacy` page, footer link, and an expanded AI disclosure beside the existing provider note (what is sent, what is retained, how to export/delete).
- Tests: trash hides and blocks, restore returns, purge removes rows and blobs, erasure keeps only proof, export manifest and canvas round-trip, ZIP contents.

### S8. Integrity surfaces
- `IntegrityDrawer` with sections A–E; `source-missing-metadata` and `source-duplicate` rules; shared `LIMITATIONS_POLICY` constant and prompt tests; non-goal copy test.
- Reuses the readiness engine, the citation resolver and the interpretation results; no new AI endpoint.
- **S8b (optional, recommended defer):** "Suggest a revision" on a comment thread, reusing the existing rewrite + diff-preview machinery. It is additive and should not hold the workstream.

### S9. Exit check and docs
- The two-context Playwright spec from §1, a retention/erasure spec, DESIGN.md additions (role badge, comment thread, history and integrity drawers), README/DEPLOY notes (retention env, cron, invite mail), and a cleanup pass for stale single-user assumptions.

---

## 8. Tests

- **Unit:** access resolver matrix; capability checks; comment snapshot/fingerprint; canvas diff (add/edit/remove/edge/retype, position-only ignored); snapshot eviction; retention purge; export manifest; integrity counts; new rules; prompt policy presence.
- **Integration (server):** invite lifecycle (create/accept/revoke/expire/wrong email/reuse), route matrix, shared reads, personal-library isolation, comment CRUD and permissions, history on save, restore, purge, export.
- **Property:** canvas diff is order-independent and idempotent; `nodeFingerprint` unchanged by position/UI; export → `migrateCanvas` → `canvasSchema` round-trips; no non-owner can ever obtain `edit`.
- **E2E:** `e2e/collaboration-governance.spec.ts` (exit check) and `e2e/retention-erasure.spec.ts` (trash/restore/export/erasure), both using the existing fixtures and a second browser context.

---

## 9. Risks

| Risk | Mitigation |
|---|---|
| The route-by-route access refactor is broad and easy to miss a hole. | One middleware and one resolver; a route-matrix test that walks every route; stores keep the owner argument so query semantics do not change. |
| A supervisor sees the owner's personal library or unaccepted candidates. | Explicit scoping in the library routes; a dedicated isolation test; non-owners read accepted inclusions only. |
| Server-side provenance work balloons across every AI feature. | Token helper at the proposal boundary; the `ai_usage` plausibility fallback is documented; tokens can land per feature without changing the canvas schema. |
| Whole-canvas diffing is expensive on large canvases. | In-memory diff of already-parsed canvases; event cap with a bulk summary; semantic fingerprint ignores UI noise. |
| Snapshots grow storage without bound. | Blob storage, per-project and per-document count and byte budgets, oldest-first eviction, coalesced capture. |
| Comments drift or vanish after edits. | Snapshot + fingerprint; never auto-resolve; comments survive node deletion with a "target removed" state. |
| Trash/restore collides with immutable originals and defensible history. | Tombstone metadata, purge bytes, `erasure_event` proof, library originals untouched by project deletion, legal review before account erasure ships. |
| Invite email deliverability or token forwarding. | Dev mailbox in tests, copyable link, email-bound acceptance, hashed single-use tokens, expiry, revocation. |
| Scope creep from AI revision proposals and document-block comments. | Both are explicitly deferred; the comment table allows them later without migration. |
| Existing tests assume one user and one owner. | Keep owner behaviour identical; add role fields rather than changing shapes; churn concentrates in project-summary and route tests. |

---

## 10. Decisions needed from you

Each has a recommendation. Per the standing preference, the recommendation is adopted for anything not overridden, and the outcome is logged in `product-decisions.md` §11.

1. **D1:** implicit owner (`project.userId`) plus `project_member` for non-owners, no backfill. *Recommend: yes.*
2. **D2:** three roles — owner, supervisor (view + comment), viewer (view). No editor role in this version. *Recommend: yes.*
3. **D3:** object-level grants modelled and API-tested now; whole-project invite UI only. *Recommend: yes.*
4. **D4:** a scoped supervisor sees the whole project read-only, but comments only on granted objects. *Recommend: yes.*
5. **D5:** comments on research objects only, versioned by snapshot, never auto-resolved; document-block comments deferred. *Recommend: yes.*
6. **D6:** server-derived change history plus bounded blob snapshots and owner-only restore. *Recommend: yes.*
7. **D7:** signed acceptance tokens for server-verified AI provenance. *Recommend: yes; fall back to the `ai_usage` check only if the token plumbing threatens the slice.*
8. **D8:** trash with a 30-day restore window, hard purge, `erasure_event` proof; library originals untouched. *Recommend: yes.*
9. **D9:** JSON + ZIP project export, originals only on request. *Recommend: yes.*
10. **D10:** one integrity drawer, A–E, no score, explicit non-goal line. *Recommend: yes.*
11. **D11:** AI owner-only. *Recommend: yes.*
12. **D12:** in-app notifications only. *Recommend: yes.*
13. **D13:** the naming and history hygiene in §0. *Recommend: yes.*
14. **Non-owner source access:** a supervisor sees accepted inclusion metadata, evidence items and passage text, but not the original PDF bytes. *Recommend: yes for this version; revisit if supervisors need to read the paper itself.*
15. **S8b:** AI-proposed revisions from comments now or later. *Recommend: later; the comment plus affected list already closes the feedback loop.*
