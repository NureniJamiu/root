# Evidence Library — Agent Handoff Document

Generated after session ending at task 68/131.

---

## Repository

- **Path**: `/Users/user/Documents/projects/root`
- **Branch**: `feat/m0-intake-stages`
- **Spec**: `.kiro/specs/evidence-library/` (requirements.md, design.md, tasks.md, tasks.meta.json)

---

## Current Progress

**68 / 131 tasks complete.** Last clean checkpoint: **Checkpoint 7 (ingestion)**.

Full-suite verification at handoff: **136 test files / 1226 tests passing**, both `tsc -b` and `tsc -p tsconfig.server.json` clean.

---

## Recent Git History

```
53d2dcf  feat(library): library API router foundation + scheduleTick seam + ingestion runner integration tests (6.11, 8.1)
1ce2951  chore(hooks): stage root runtime files in task commits
a6ffc67  feat(ingestion): wire runner into Node + Workers, plus resume/determinism tests (6.8, 6.9, 6.10)
7ebaa5e  feat(ingestion): leased runner tick (6.7)
a521468  feat(ingestion): Pipeline_Stage functions + full PDF adapter tests (6.3, 6.6)
6e8dd34  feat(ingestion): Ingestion_Job methods, PDF adapter, registry client, library passages (6.1, 6.2, 6.4, 6.5)
```

---

## Group Status

| Group | Status |
|-------|--------|
| 1. Model / contract layer (canvas v3) | ✅ Complete |
| 2. Checkpoint: model and contract layer | ✅ Passed |
| 3. Library_Store | ✅ Complete |
| 4. Pure libraries | ✅ Complete |
| 5. Checkpoint: storage and pure libraries | ✅ Passed |
| 6. Ingestion pipeline and leased runner | ✅ Complete |
| 7. Checkpoint: ingestion | ✅ Passed |
| **8. API layer** | 🔄 8.1 done — **8.2 and 8.3 interrupted** |
| 9–17. API, rules, AI features, UI, e2e | ⏳ Not started |

---

## Interrupted Tasks — Action Required

Tasks **8.2** and **8.3** hit a "Usage limit reached" error mid-dispatch and are currently marked `in_progress` in `tasks.meta.json` **with no actual work on disk**.

### Verify nothing was written

```bash
ls /Users/user/Documents/projects/root/src/lib/__tests__/library-api.ownership.property.test.ts
# should: No such file or directory

grep -n "POST.*entries\|kind.*file\|kind.*doi" \
  /Users/user/Documents/projects/root/src/lib/library-api.ts
# should: no matches (the route was not added)
```

### Reset and re-queue

If neither file exists, reset both tasks:

```
task_update(taskId="8.2 Write property test for ownership", status="not_started")
task_update(taskId="8.3 Add `POST /api/library/entries`...", status="not_started")
```

Then run the standard start-of-session procedure below.

---

## Standard Start-of-Session Procedure

1. `task_list(tasksFilePath=".../tasks.md")` — confirm total/completed/remaining counts.
2. `task_list(status="in_progress")` — check for any stuck tasks; reset as above if needed.
3. `task_update(status="queued")` with **no taskId** — batch-queues all not-started non-optional leaf tasks.
4. `task_list(status="ready")` — get the first wave of ready tasks.
5. Mark each ready task `in_progress`, then dispatch to `spec-task-execution` subagents (max 5 concurrent).
6. After each wave completes: run `.kiro/hooks/commit-task.sh "<conventional commit message>"` before moving to the next wave.

---

## Commit Enforcement

A wave-boundary commit hook is in place: `.kiro/hooks/commit-task.sh "<message>"`.

It stages only: `src/`, `migrations/`, `e2e/`, `tailwind.config.ts`, `server.ts`, `src/worker.ts`, `wrangler.jsonc`, `.kiro/specs/`. It is a safe no-op when nothing is staged.

**Call it after every wave** (batch of parallel tasks that all complete), not after every individual task. For sequential stretches this is effectively one commit per task.

---

## User Preferences (confirmed in this session)

| Preference | Decision |
|------------|----------|
| Commit cadence | Wave-boundary commits via the hook |
| workerd binary failure | Auto-repair without asking: `rm -rf node_modules/@cloudflare/workerd-darwin-64 && npm install` |
| Checkpoint pauses | None — continue straight through all 131 tasks |
| Concurrency limit | Max 5 subagents in parallel |
| On task failure | Stop and report; do not auto-retry |

---

## workerd Environment Note

`@cloudflare/workerd-darwin-64` has had its native binary missing twice (empty `bin/` from a broken optional-dep install). If `d1.test.ts` fails with a `generateBinPath` error:

```bash
rm -rf node_modules/@cloudflare/workerd-darwin-64
npm install
```

This re-fetches the binary properly through the dependency tree (the `--no-save` workaround used earlier was insufficient and broke on the next install).

---

## Key Architecture Decisions Made During This Session

### Canvas schema v3 (group 1)
- `CANVAS_SCHEMA_VERSION = 3`; added `passageAnchorSchema` optional on edges
- `migrateV2ToV3` is a pure version-bump (no data added)
- Evidence node types: `source`, `theme`, `interpretation` in family `evidence`
- New relations: `notes-limitation`, `derived-from`, `extracted-from`; extended `supports`, `contradicts`, `addresses`

### Library_Store (group 3)
- `createLibraryStore(sql, blobs)` — single factory, all methods user-scoped
- `sqliteBlobStore(sql)` — Node fallback for R2; keys under `library/<userId>/<entryId>/`
- Library_Limit: free=50, pro=2000 (content entries only; metadata-only excluded)
- `duplicate_dismissed` ledger: re-flagged when title or year changes (snapshot comparison)
- `evidence_item` / `evidence_dimension` tables managed via `putRecord` / `addItem` etc.
- `AcceptAllResult` token for single-undo (in-memory, not persisted)

### Ingestion pipeline (group 6)
- **Stage order**: `ingesting → processing → metadata → verifying → extracting → indexing`
- **Stage functions** in `src/lib/ingestion.ts`, injected deps (StageDeps), no singletons
- **Runner tick** (`runTick`) drives a job to completion in one call; lease prevents double-claim
- **Node**: `startIngestionLoop` in `server.ts` via `ingestionDeps` from `ingestion-runner.ts`
- **Workers**: `scheduled` handler + `ctx.waitUntil` after fetch, using `runUntilIdle`
- **Shared builder**: `ingestionDeps({ sql, blobs, env })` in `src/lib/ingestion-runner.ts`
- `INGESTION_RUNNER=off` or `NODE_ENV=test` disables the Node loop

### Library API (group 8, partial)
- `createLibraryRouter(opts)` in `src/lib/library-api.ts`
- Mounted at `/api/library` behind `requireUser` in `app.ts`
- Routes live: `GET /entries`, `GET /entries/:id` (with dimensions, inclusions, job)
- `sendLibraryError` maps `LibraryError` → HTTP, surfaces `limit` per Req 1.9
- `scheduleTick?: () => void` seam added to both `AppDeps` and `LibraryRouterOptions`
- Section layout stubbed for tasks 8.3–8.11

### Scholarly_Registry client
- `createScholarlyRegistry(env, fetch?)` in `src/lib/scholarly-registry.ts`
- Four outcomes: `found | not-found | ambiguous | unreachable`
- Reuses `OPENALEX_API_KEY` / `OPENALEX_EMAIL` from the research env

### search-index library passages
- `ChunkSource` extended with `{ kind: 'library'; entryId; version; page; start; end }`
- Key: `lib:<entryId>:v<version>:<start>` — stable, non-colliding
- `syncLibraryEntry` / `removeLibraryEntryStatements` added to `SearchIndex`

---

## What Task 8.3 Needs to Implement

`POST /api/library/entries` with four Entry_Point kinds (body discriminated on `kind`):

| Kind | Body | Behaviour |
|------|------|-----------|
| `file` | raw `application/pdf` body | store bytes via `putOriginal`, create entry, enqueue job, check Library_Limit and PDF size gate |
| `doi` | `{ kind: "doi", doi: string }` | validate DOI shape, create entry with DOI in metadata, enqueue job |
| `url` | `{ kind: "url", url: string }` | create entry with URL, enqueue job (fetch deferred to `ingesting` stage) |
| `search-result` | `{ kind: "search-result", metadata: PublicationMetadata }` | create entry from provided metadata, enqueue job |

After creating entry and job: call `opts.scheduleTick?.()`. Return 201 with the created entry. Duplicate notices per design/Req 3.1–3.6.

Property test 8.4 (PDF upload gate) and unit tests 8.5 (rejections/notices) are separate tasks.

---

## Untracked Files to Ignore

The following exist in the working tree but are intentionally NOT committed (not spec work):

- `.agents/`
- `docs/INVESTOR-BRIEF.md`
- `docs/PITCH.md`

Do not `git add` these.
