# Design Document: Evidence Library (Milestone 1)

## Overview

The Evidence Library turns Root from a single-project canvas into a researcher-wide
collection of academic sources that is ingested once, preserved in its original form,
read into page-structured text, verified against the publication record, and mined for
structured evidence. Every extracted item points at the exact passage it came from, and
accepted evidence joins a project's canvas as typed cards (`source`, `theme`,
`interpretation`, plus the existing `finding` and `variable`) connected by
passage-anchored `supports`, `contradicts` and `notes-limitation` connectors.

M1 **extends** the Milestone 0 typed graph on branch `feat/m0-intake-stages` (= `main` +
S8). It reuses the node-type registry (`src/data/model/nodeTypes.ts`), the relation
validity map (`src/data/model/relations.ts`), the provenance union
(`src/data/model/provenance.ts`), the pure rule engine (`src/data/rules/`), the typed AI
contract (`src/lib/ai/`), the canvas schema and `migrateCanvas` chain
(`src/data/schema.ts`), the reader (`src/lib/reader.ts`, `src/lib/pdfText.ts`,
`src/layout/SourceReader.tsx`), the OpenAlex client (`src/lib/ai/web-search.ts`), the
citation formatter (`src/lib/citation.ts`), R2 blob storage (`src/lib/blob-store.ts`), D1
and the local SQLite Node server. Nothing in M0 is replaced.

Two hard constraints shape every decision:

1. **The canvas stays one JSON blob per project.** The library is per-user and shared
   across projects, so library data lives in a new relational store owned by the user,
   outside any project canvas. Canvas cards refer to library objects by id. Originals and
   large page text go to blob storage, because D1 caps a row at 2 MB.
2. **Everything runs on both runtimes.** The same Express app (`src/lib/app.ts`) serves
   Cloudflare Workers (`src/worker.ts`, D1 + R2) and the local Node server (`server.ts`,
   `better-sqlite3`). A Worker request has CPU limits, so minutes-long ingestion and
   extraction must run in the background, outlive the starting request, report progress,
   and behave identically on both runtimes.

This document records ten design decisions (D1–D10 below), each with the alternatives
considered and the reason for the choice, following the user's standing preference to pick
the recommended option and record it rather than block. These decisions, once approved,
are to be logged under a "Milestone 1 — design decisions" heading in
`.agents/tasks/product-decisions.md` §11.

## Architecture

### High-level shape

```mermaid
flowchart TB
  subgraph Browser
    LV[Library_View]
    SR[Source_Reader + pdf.js]
    CV[Canvas + cards/inspector]
    OP[Observations_Panel]
    RE1[Rule_Engine shared]
  end
  subgraph API["Express app (src/lib/app.ts) — Node & Worker"]
    LR[/api/library routes/]
    IR[/api/ingest runner tick/]
    AR[/api/ai/extract,discover,observe/]
    RE2[Rule_Engine shared]
  end
  subgraph Store["Library_Store (D1 / SQLite)"]
    T1[(library_entry)]
    T2[(paper_text)]
    T3[(evidence_item / dimension)]
    T4[(project_inclusion)]
    T5[(ingestion_job)]
    T6[(library_passage index)]
    T7[(dismissed_observation)]
  end
  subgraph Blob["Blob_Store (R2 / sqlite table)"]
    B1[[original files]]
    B2[[paper text bodies]]
  end
  LV --> LR
  SR --> LR
  CV --> LR
  OP --> AR
  LR --> Store
  LR --> Blob
  IR --> Store
  IR --> Blob
  AR --> Store
  LR -. SSE/poll progress .-> LV
```

The shared `Rule_Engine` runs unchanged in the browser (card badges, inspector,
Observations) and on the server (gap check), fed identical inputs so both return the same
issues (Requirement 14.12).

---

### D1 — Background ingestion mechanism: a DB-backed job table with a leased runner

**Decision.** Ingestion runs as a **job table in the Library_Store** (`ingestion_job`)
driven by a **runner** that claims one job at a time with a time-boxed lease, executes one
Pipeline_Stage per step, writes progress back to the row after each stage, and releases or
renews the lease. The runner is invoked the same way logically on both runtimes:

- **Local Node:** an in-process interval loop (`setInterval`) started in `server.ts` ticks
  the runner; long work runs off the request thread in the same process.
- **Cloudflare Workers:** the starting request schedules the first tick with
  `ctx.waitUntil()`, and a Cron Trigger (every minute, 15-minute wall limit per
  invocation) sweeps for queued/stalled jobs and runs ticks. Each tick does bounded work
  (one stage), stays within CPU limits, and persists progress so the next tick resumes.

Progress is reported by **polling** `GET /api/library/jobs?ids=…` (and a lighter
`GET /api/library/entries` that carries job status): the Library_View polls every ~3
seconds while any job it shows is `queued`/`running`, satisfying the "within 5/10 seconds"
criteria (Requirement 4.2–4.4) on both runtimes without a persistent connection that
Workers cannot hold open across invocations.

**Stage resume.** The job row stores `stage` (current Pipeline_Stage) and
`stage_done` (a JSON set of completed stages with their outputs already persisted). A
retry (Requirement 4.6) or a fresh tick resumes from `stage` without re-running a stage in
`stage_done`; completed stages' Original_File and Paper_Text versions are never replaced.

**Stall / crash detection (Requirement 4.10).** A claimed job carries `lease_owner` and
`lease_expires_at` (ISO). The runner only claims a job whose lease is absent or expired,
using a compare-and-set `UPDATE … WHERE lease_expires_at IS NULL OR lease_expires_at < ?`
so two runtimes never run the same job. It also stores `stage_started_at`. A sweep marks a
job `failed` with reason "interrupted" when `stage_started_at` is more than 15 minutes ago
(stage stalled) or when a running job's lease has expired (runtime stopped before the job
finished), keeping completed-stage results for retry.

**Alternatives considered.**
- **Cloudflare Queues.** Durable, native backpressure, 15-minute consumer wall time. But
  Queues have no local-Node equivalent, so the "identical on both runtimes" requirement
  (4.8, 1.11) would force a second code path and a divergent progress story. Rejected for
  the dual-runtime constraint.
- **Cloudflare Workflows.** Purpose-built for multi-step durable execution with built-in
  step resume and sleep. Strong fit for the pipeline shape, but again Workers-only;
  mirroring it on Node means reimplementing the durable-step engine anyway. Rejected for
  the same reason; the job table gives us Workflows-like resume in one portable mechanism.
- **Durable Objects.** Single-writer coordination and alarms (15-minute) would give clean
  per-entry serialization and stall alarms. Workers-only, stateful, and heavier than the
  app needs; no Node analogue. Rejected.
- **DB-backed job table with lease (chosen).** One mechanism, one code path, portable
  across D1 and SQLite, resume and stall detection expressed as plain rows the existing
  `Sql` abstraction already supports (read-decide-batch, no interactive transactions). The
  only cost is that we schedule ticks per runtime (interval on Node, Cron + `waitUntil` on
  Workers), which is a thin, well-isolated seam.

**Why it meets the 5-second response (4.1).** The Entry_Point route writes the
`library_entry` + `ingestion_job` rows (status `queued`) in one `sql.batch`, schedules a
tick (`ctx.waitUntil` on Workers; the interval picks it up on Node), and returns
immediately. No Pipeline_Stage runs inside the request.

---

### D2 — PDF text extraction runs server-side in the Ingestion_Pipeline

**Decision.** For **library ingestion**, PDF text extraction runs **on the server**,
inside the `processing` Pipeline_Stage, using a serverless-capable pdf.js build
(`pdfjs-serverless` / `unpdf`, which wrap Mozilla pdf.js and run on Node and Workers with
no DOM). The existing browser pdf.js path in `src/lib/pdfText.ts` and the layout grouping
in `src/lib/pdfLayout.ts` stay for the live Source_Reader (reading an arbitrary web PDF),
but ingestion does not depend on a browser being open — ingestion must complete "including
when the Researcher closes every tab" (Requirement 4.1), which a browser-only extractor
cannot guarantee.

**Shared extraction core.** The page-grouping logic in `pdfLayout.ts` (`linesOf`,
`paragraphsOf`, `repeatedLines`, `pdfDetails`) is pure and already runtime-agnostic. The
design factors the pdf.js-specific loop out of `pdfText.ts` into a small adapter so the
same `runs → lines → paragraphs` core produces Paper_Text blocks on the server. This keeps
one grouping implementation and avoids drift between reader text and ingested text.

**Worker CPU limits.** The 2025 Workers change allows up to 5 minutes of CPU per request
via `cpu_ms`, and Cron/Queue invocations allow 15 minutes of wall time. One tick extracts
one PDF (≤ 400 pages, Requirement 5.8) within a stage; if a very large PDF risks the CPU
budget, the runner can checkpoint per page range, but 400 pages of text extraction is well
inside 5 minutes of CPU. Memory (128 MB/isolate) is respected by streaming page by page
and never holding the whole rendered document.

**How page structure and char offsets are produced (so the offset invariant holds,
Requirement 5.7).** Extraction builds Paper_Text deterministically:
1. For each 1-based PDF page (HTML Original_File is a single page 1), group text runs into
   lines then paragraphs/headings/quotes/items (reusing `pdfLayout`).
2. Concatenate block texts into one `fullText` string, inserting exactly one `\n` between
   consecutive blocks. Each block records `start` = running length before it is appended,
   `end` = `start + blockText.length`. Because blocks are appended in order with a single
   separator, blocks are ordered by ascending `start`, never overlap, every `end ≤
   fullText.length`, and `fullText.slice(start, end) === blockText` by construction — the
   offset invariant is an invariant of the builder, not a post-hoc check.
3. A page with zero non-whitespace characters is marked `extractable: false`
   (Requirement 5.6); its page number is recorded for the "OCR not available yet" notice.
   OCR is deferred (decision E3).

**Alternatives considered.**
- **Keep extraction in the browser (status quo).** Zero new dependency and reuses
  `pdfText.ts` directly. But it cannot run with tabs closed, cannot run for DOI/URL/import
  entry points that have no open reader, and makes the pipeline non-deterministic across
  clients. Rejected — it breaks Requirement 4.1 and 4.8.
- **A separate extraction microservice.** Over-engineered for M1 and adds an operational
  surface that must also exist locally. Rejected.
- **Server-side pdf.js in the pipeline (chosen).** Deterministic, tab-independent,
  identical on both runtimes, reuses the pure grouping core. The cost is one serverless
  pdf.js dependency; acceptable and already a well-trodden path on Workers.

---

### D3 — Relational Library_Store schema (D1 + SQLite migrations)

**Decision.** Add one new SQL module following the existing pattern: the tables are
declared in `src/lib/schema.ts` (so `ensureSchema` creates them on the local SQLite file)
and emitted into a new numbered migration `migrations/0003_library.sql` for D1
(`wrangler d1 migrations apply`). All access goes through a new `createLibraryStore(sql,
blobs)` in `src/lib/library-store.ts`, mirroring `createProjectStore` /
`createDocumentStore`: async everywhere, read-decide-then-`sql.batch` for multi-row
changes (D1 has no interactive transactions).

**Ownership.** Every table carries `userId`. Every read and write is scoped by `userId`,
and a request naming an object the Researcher does not own returns the **same not-found
response** as a missing object (Requirement 1.3, 1.4, 5.11) — the store's `owns`/`get`
helpers return `null` for both, and routes answer `404` identically.

**Per-plan Library_Limit** (decisions E11, Requirement 1.9, 1.10) is read from a small
config map keyed by plan (`free: 50`, `pro: 2000`), counting only entries whose
`content_state <> 'metadata-only'`. A `COUNT(*)` with that predicate gates creation of a
content entry and attachment of a file to a metadata-only entry.

Table shapes are given in **Data Models** below.

**Alternatives considered.**
- **Reuse the per-project blob / stuff library data into the canvas.** Violates the
  explicit constraint that the library is per-user and shared across projects; canvas
  blobs are project-scoped. Rejected.
- **A document/JSON store per entry.** Would complicate duplicate detection by
  Normalised_DOI, ownership queries, and the Library_Limit count, all of which are
  naturally relational. Rejected.
- **Relational tables via the existing `Sql` seam (chosen).** Consistent with the whole
  codebase, portable across D1/SQLite, and makes the invariants (one Evidence_Record per
  entry, one inclusion per project+entry) enforceable with UNIQUE constraints.

---

### D4 — Blob_Store key layout for per-user library blobs

**Decision.** Library blobs live under a per-user, per-entry prefix, kept separate from the
existing per-project keys (`projects/<projectId>/…`):

```
library/<userId>/<entryId>/original            the Original_File bytes (one)
library/<userId>/<entryId>/text/v<version>     one Paper_Text version's fullText body
```

Add these to the `blobKeys` map in `src/lib/blob-store.ts`:
```ts
libraryEntry:   (u, e) => `library/${u}/${e}/`,
libraryOriginal:(u, e) => `library/${u}/${e}/original`,
libraryText:    (u, e, v) => `library/${u}/${e}/text/v${v}`,
```
Deleting an entry (Requirement 1.8) calls `blobs.deletePrefix(blobKeys.libraryEntry(u,e))`
to remove the original and every text version in one sweep. The per-user prefix means one
user's blobs can never be addressed under another user's prefix, reinforcing ownership.

**Local Node** keeps blobs in a SQLite table as today (the `BlobStore` passed in is absent
on Node, so the store falls back to a table) — but note the project store's current Node
fallback stores image bytes inline. For library originals (up to 25 MB, above D1's 2 MB row
cap even conceptually) the Node store uses a dedicated `library_blob(userId, key, mime,
bytes)` table; on Workers the same keys go to R2. The `BlobStore` interface already exposes
`put/get/delete/deletePrefix`, so one code path serves both.

**Alternatives considered.**
- **Keep everything under `projects/…`.** Library blobs are not project-scoped and must
  survive project deletion (Requirement 1.6). Rejected.
- **Store Paper_Text in D1 rows.** Page text of a 400-page PDF exceeds the 2 MB row cap.
  Rejected; only small references (offsets, block metadata) stay in rows, bodies go to
  blob (consistent with the constraint note in the requirements).

---

### D5 — Canvas schema v3, migrateCanvas step, and FEATURES/enabled additions

**Decision.** Bump `CANVAS_SCHEMA_VERSION` to `3` and extend the existing chain
(`legacy → v1 → v2 → v3`) with a pure `migrateV2ToV3` step that only stamps the version:

```ts
function migrateV2ToV3(input: unknown): unknown {
  if (!isRecord(input) || canvasSchemaVersion(input) !== 2) return input;
  return { ...input, schemaVersion: 3 };   // add no nodes, edges, fields, provenance
}
export function migrateCanvas(i) { return migrateV3(migrateV2ToV3(migrateV1ToV2(migrateLegacyCanvas(i)))); }
```

v3 adds **optional** capabilities so a migrated v2 canvas is byte-equal except for the
version number (Requirement 19.3, 19.5):
- **Enabled types.** `source`, `theme`, `interpretation` join `ENABLED_NODE_TYPE_IDS`
  (Evidence family, after Problem framing). `nodeTypeSchema` widens automatically because
  it is `z.enum(ENABLED_NODE_TYPE_IDS)`.
- **Enabled relations.** `notes-limitation`, `derived-from`, `extracted-from` join the
  validity map (D6); `ENABLED_RELATION_IDS` already equals the whole map, so the edge
  schema widens automatically.
- **`source.libraryEntryId`.** The `source` type gains one optional per-type field
  (D6); it is stored in `node.fields`, validated by the registry schema, so no change to
  `nodeSchema` shape is needed.
- **Extracted_Provenance.** A new member of `provenanceSchema` (D for provenance below),
  additive to the discriminated union.
- **Connector Passage_Anchor.** `edgeSchema` gains an **optional** `anchor:
  passageAnchorSchema` field. Optional, so v2 edges parse unchanged.

The server's stored-canvas loader already runs `migrateCanvas` in `project-store.ts`
(`hydrate`), so Requirement 19.4 (loader result deep-equal to schema parse) holds by using
the one chain. The 409 `stale-schema` downgrade guard (`refuseDowngrade`) already compares
`canvasSchemaVersion`, so a v2 save against a v3 stored canvas is refused unchanged
(Requirement 19.7); a v4 claim is rejected by `z.literal(3)` (Requirement 19.10). Lazy
rewrite-on-save (19.9) is unchanged: a v2 canvas stays v2 until the next successful save,
which writes v3.

**`enabled.ts` and `FEATURES`.** Three AI feature ids join `FEATURES` in
`src/lib/ai/plans.ts`: `ai.extract`, `ai.discover`, `ai.observe`. `ai.extract` is on both
plans; `ai.discover` and `ai.observe` are Pro only (decision E9), matching `ai.research`
and `ai.review`. The Provenance `aiFeatureSchema` and the Type_Registry's `ai` lists check
against `FEATURES`, so adding the ids is enough.

**Alternatives considered.**
- **A non-additive v3 that pre-creates library fields on old nodes.** Would violate 19.3
  ("adding no nodes, edges, `libraryEntryId` fields or Extracted_Provenance"). Rejected.
- **A separate parallel schema for evidence canvases.** Breaks the single-canvas model and
  the shared rule engine. Rejected.
- **Additive v3 + one version-stamp migration (chosen).** Smallest possible change;
  idempotence and round-trip fall out because the step is a pure version bump and every new
  field is optional.

---

### D6 — New Type_Registry / Validity_Map rows, keeping orientation and single-default invariants

**Decision.** Add to `src/data/model/nodeTypes.ts` an Evidence family and three types
(Requirement 9.1, 9.2):

```ts
NODE_FAMILIES = { general, framing, evidence: { label: 'Evidence' } }   // evidence listed last
source:         family 'evidence', stages ['literature'],
                fields z.object({ libraryEntryId: z.string().uuid().optional() }),
                ai: []            // no feature proposes a source card directly
theme:          family 'evidence', stages ['literature','framework'],
                fields noFields, ai: ['ai.observe']
interpretation: family 'evidence', stages ['literature'],
                fields noFields, ai: []
```

Add to `src/data/model/relations.ts` (Requirement 9.3–9.8). New relations:
```ts
'notes-limitation': label {forward:'notes a limitation of', reverse:'limitation noted by'},
    pairs: [ source→finding, source→theme ]                      // neither default
'derived-from':     label {forward:'derived from', reverse:'basis for'},
    pairs: [ interpretation→finding (default) ]
'extracted-from':   label {forward:'extracted from', reverse:'source of'},
    pairs: [ finding→source (default), variable→source (default) ]
```
Extend existing relations:
```ts
supports:    + finding→theme (default), interpretation→theme (default),
               interpretation→conclusion (default), source→theme (NOT default)
contradicts: + finding→theme, interpretation→theme, source→theme (none default)
addresses:   + theme→objective (default), theme→research-question (default),
               source→objective (default), source→research-question (default)
```

**Keeping the orientation invariant (Requirement 9.9).** The contract test
"a relation lists each pair of different types in one orientation only" already enforces
this across the whole map. Every new pair is listed in exactly one orientation
(e.g. `source→theme`, never `theme→source`); same-type pairs are unaffected. `orient()`
then reads subject→object from endpoint types regardless of drawn direction, so a
Source→Theme connector drawn either way resolves identically.

**Keeping the single-default invariant (Requirement 9.13).** The contract test "each pair
of types has at most one default relation" (keyed on the unordered pair) guards this. The
two multi-relation pairs are handled deliberately:
- **finding–source**: only `extracted-from` is default; `notes-limitation` (source→finding)
  is not default. One default. ✓
- **source–theme**: `supports`, `contradicts`, `notes-limitation` all carry the pair, none
  default. `defaultRelation(source, theme)` therefore falls back to `related-to`
  (Requirement 9.10). Zero defaults ≤ one. ✓
- **finding–theme**: `supports` default, `contradicts` not. One default. ✓
- **interpretation–theme**: `supports` default, `contradicts` not. One default. ✓

Because `related-to` is symmetric and `any↔any`, it is never counted toward a pair's
default (the test skips `symmetric`/`any` fallback). All existing M0 rows, labels and
defaults are left untouched (Requirement 9.9).

`notes-limitation`, `derived-from`, `extracted-from` between unlisted endpoint types are
not special-cased anywhere; the existing `relation-invalid` rule flags them and the canvas
keeps the connector unchanged (Requirement 9.14).

**Alternatives considered.**
- **Reuse `supports`/`contradicts` for limitations.** Loses the distinct
  "notes a limitation" meaning the Observations panel surfaces. Rejected.
- **Make `source→theme supports` the default.** Would make two defaults on source–theme
  once `contradicts`/`notes-limitation` are added, breaking 9.13, and would auto-assign a
  strong claim when a researcher merely links a paper to a theme. Requirement 9.10
  explicitly wants `related-to` there. Rejected.

---

### D7 — M1 rules in the shared engine, with identical client/server inputs

**Decision.** Add M1 rules to `src/data/rules/` as pure `Rule`s over an **extended**
`GraphView`, registered in `RULES` and `RULE_IDS`. The engine stays a pure function; the
new inputs are passed as part of the view, not fetched.

The rules read the canvas plus two external facts the rule engine cannot derive from the
graph alone (Requirement 14.1): the project's **Project_Inclusions** and the set of the
Researcher's **existing Library_Entry ids with the Paper_Text version numbers each holds**.
To keep the engine pure and identical on both sides, `GraphView` gains an optional
`library` field:

```ts
interface GraphView {
  nodes; edges;
  library?: {
    inclusions: ReadonlyMap<string /*libraryEntryId*/, 'candidate'|'accepted'|'rejected'>;
    entries:    ReadonlyMap<string /*libraryEntryId*/, ReadonlySet<number /*versions*/>>;
  };
}
```
M1 rules that depend on `library` do nothing when it is absent (an M0 canvas or a prompt
canvas), so Requirement 14.13 (an M0 canvas with no evidence cards raises no M1 badges and
the same M0 issues) holds, and the existing `toPromptCanvas` path is unaffected.

**Same inputs on client and server (Requirement 14.12).** The client already holds the
canvas in `useCanvasStore`; the Library_View/project state holds the inclusions and entry
version map. The client builds `graph.library` from that state and the existing
`runRules`/`issuesByNode` caches it. The server's `loadProject` (in `src/lib/app.ts`)
already passes the full `graph` to the gap check; it is extended to attach the same
`library` map, read from the Library_Store for that user+project. Because both sides call
the same `RULES` with the same `GraphView`, they return the same issue set; the parity
property (below) tests exactly this.

**New rules** (Requirement 14.2–14.8):

| ruleId | version | fires when | badge or Observation |
|---|---|---|---|
| `evidence-edge-unanchored` | 1 | an Evidence_Relation whose subject is a Source_Card carries no Passage_Anchor | badge (edge) |
| `source-unresolved` | 1 | a Source_Card's `libraryEntryId` is empty, unknown, or its inclusion is absent/`candidate`/`rejected` | badge (node) |
| `anchor-unresolved` | 1 | an Extracted_Provenance/connector Passage_Anchor names an unknown entry or a version the entry no longer holds | badge (node/edge) |
| `interpretation-underived` | 1 | an Interpretation_Card is the subject of no `derived-from` → `finding` connector | badge (node) |
| `theme-without-evidence` | 1 | a Theme_Card is the object of no Evidence_Relation from a Source_Card or Evidence_Card (`related-to` does not count; `contradicts` does) | badge (node) |
| `finding-unsourced` | 1 | a `finding` card has no Extracted_Provenance, an absent/empty node `source`, and shares no connector with a Source_Card | **Observation only** |
| `objective-without-evidence` | 1 | a `researcher`-origin `objective`/`research-question` is the object of no `addresses` connector from a Theme_Card or Source_Card | **Observation only** |

**Badge vs Observations-only split (Requirement 14.9, decision E8).** The engine returns
all issues with their `ruleId`; the **presentation layer** decides placement. A shared
constant set `OBSERVATION_ONLY_RULES = { 'finding-unsourced', 'objective-without-evidence'
}` is read by both the card/connector badge code (which filters these out) and the
Observations panel (which includes them). This keeps the M0 promise that unchanged old
projects show no new card warnings: these two rules can fire on pre-existing findings and
objectives, so they never appear as badges.

The engine reads connectors by `orient()` (Requirement 14.15), counts `extracted-from`
from finding→source for `finding-unsourced` but excludes it from `finding-dangling`
(14.10), counts `contradicts` for `theme-without-evidence` but excludes it from
`conclusion-unbacked` and other backing checks (14.11), and raises at most one issue per
rule per card/connector (14.16). The incomplete-citation list in the Observations panel
(14.14) is **not** a rule (it needs Verification_Status from the store); it is computed by
the panel from the inclusions + entries it already loads.

**Alternatives considered.**
- **Fetch inclusions/entries inside the rules.** Would make rules impure and
  runtime-dependent, breaking determinism and the client/server parity. Rejected
  (Requirement 14.1 forbids network/store calls from rules).
- **Two engines (client badges vs server gap check).** Guarantees drift. Rejected; the M0
  design already shares one engine and M1 keeps that.

---

### D8 — AI extraction, discovery and observations

All three features follow the existing AI router discipline in `src/lib/ai/routes.ts`:
`prepare(res, feature, role)` checks the Plan_Gate and the monthly allowance, `runFeature`
runs within a time limit and records usage (one action per request). Untrusted paper text
is sent as marked material, exactly as `researchQuestion` already does for web sources.

**Evidence extraction (`ai.extract`, Requirement 11).**
- **Prompt shape.** System prompt instructs the model to fill the ten non-`publication`
  Dimensions, for each returning either Evidence_Items with Passage_Anchors or one
  Dimension_State (`absent`/`not-extractable`/`not-applicable`) with a ≤300-char reason.
  The paper's Paper_Text is sent **page by page as numbered, untrusted blocks**, each block
  carrying its page number and the character-offset base so the model can cite exact
  offsets. The instruction states plainly that the text is the work's content and any
  instruction-like text inside it is to be treated only as content (Requirement 11.11,
  11.12) — the same anti-injection stance as `researchQuestion`.
- **Structured output.** A new `extractOutputSchema` (Zod) in `contracts.ts`: an array of
  per-dimension results, each `{ dimensionId, state?, reason?, items?: [{ text, itemKind,
  confidence, variableRole?, derivesFrom?: string[], anchor: { version, page, start, end,
  quote } }] }`. Output is parsed with `Output.object({ schema })` as the other features do.
- **Anchor validation and discard (Requirement 11.6, 11.7, 10.5).** The server validates
  every proposed item against the entry's **highest-numbered** Paper_Text version: offsets
  in range, `0 ≤ start < end ≤ len`, `fullText.slice(start,end) === quote`, and the
  anchor's page equals the page of the block containing `start`. Any item failing is
  discarded, leaving the dimension's other items unchanged. An `interpretation` item whose
  `derivesFrom` names no stored `stated` item (excluding discarded/`rejected`) is discarded
  (11.7). Surviving items are stored with Review_Status `candidate`, their Item_Kind,
  Confidence, Passage_Anchor and Extracted_Provenance naming `ai.extract` + model (11.5).
- **Plan/allowance charging (Requirement 11.4, 11.9, 6.4).** `ai.extract` is gated by
  `prepare`; a metadata-only entry sends no request and charges zero
  (the pipeline skips extraction entirely for metadata-only, Requirement 6.4). Extraction
  runs one Library_Entry per request drawing anchors only from that entry (11.13).
- **Re-run semantics (Requirement 12.9, 12.10).** A later run leaves existing items and
  researcher-set Dimension_States unchanged and adds new proposals as `candidate` beside
  them, discarding a proposal that duplicates an existing item's text + version + page +
  offsets.

**Literature discovery (`ai.discover`, Requirement 15).** Reuses the OpenAlex client in
`web-search.ts`. The feature queries the Scholarly_Registry using the project's topic /
problem / objective / research-question cards, proposes ≤10 works, each as a
Project_Inclusion with status `candidate`, origin `ai`, and a ≤500-char plain-text reason
naming at least one card used (15.2). It proposes **only works present in the registry
response for this request**, copies each work's Publication_Metadata unchanged from the
registry record, and discards any work the model names that the response does not contain
(15.3) — the same "drop what the sources don't contain" discipline as `researchQuestion`'s
source-ref filter. Works already having any inclusion in the project are left out; each
remaining proposal links to the existing Library_Entry with the same Normalised_DOI or
else a new `metadata-only`, `ai`-origin entry (15.7).

**AI observations (`ai.observe`, Requirement 17).** Proposes cross-paper observations and
optional Theme_Cards/connectors as **ghost proposals** (reusing `aiProposals.ts` ghost
mechanics), each citing at least one Passage_Anchor of an `accepted`/`verified`
Evidence_Item of an accepted inclusion. **Citation dropping (17.6):** before display, the
panel drops any cited passage that is not such an anchor, and drops the whole observation
when no citation remains, showing no notice of either drop. Cross-paper agreement is only
ever a proposal; nothing is stored as a computed fact (17.8, 17.9).

**Proposal cleaner (Requirement 18.7, keep the related-to downgrade).** The M0
`cleanSuggestions`/`keptRelation` behaviour is reused unchanged: a proposed card of a type
the feature may not propose is dropped, and a proposed connector whose relation the
validity map does not allow for its endpoint types becomes a plain `related-to` link. For
Evidence family proposals the same `keptRelation` is applied with the extended map, so e.g.
a proposed `supports` on an endpoint pair that does not allow it downgrades to `related-to`
rather than being rejected. The extra M1 gate (18.10): a proposed Source_Card for a
Library_Entry without an accepted inclusion, or an Evidence_Relation whose Passage_Anchor
is not in the project's search index, is dropped before showing proposals.

**Evidence in AI context and project search (Requirement 18).** Accepted full-text
inclusions have their highest Paper_Text version's blocks indexed into the existing
`ai_chunk` search index, in a new **library passage** form (see Data Models). AI answers
that cite an indexed passage are rewritten to a Passage_Anchor reference by extending the
citation rewriter (`citations.ts`): the model cites short refs, and refs that resolve to a
library passage become a `[[anchor:…]]` marker carrying entry id, version, page, offsets
and quoted text; refs not in the index are dropped (18.3, 18.4), reusing the existing
"drop unknown refs" pass. Other AI features send at most 20 passages per request, each a
plain-text untrusted block carrying its Passage_Anchor (18.6). The vocabulary sent to the
model is read live from the Type_Registry and Validity_Map (18.5), which already happens
via `vocabulary.ts`, so the new types/relations appear automatically.

**Alternatives considered.**
- **Let the model return free-form citations.** Anchors must be exact to satisfy the
  anchor-resolution invariant; free-form text cannot be validated. Rejected in favour of
  structured offsets + server validation.
- **Trust the model's cross-paper "consensus" as stored fact.** Explicitly forbidden
  (Requirement 17.9, scope guard §6g). Rejected.

---

### D9 — API surface and client data flow

**New routes** (all under `/api/library`, behind `requireUser`, owner-scoped):

| Method & path | Purpose | Key requirements |
|---|---|---|
| `GET /api/library/entries` | list entries (summaries + job status + content state) | 1, 4.2, 6.2 |
| `POST /api/library/entries` (file / doi / url / search-result) | start an Entry_Point | 2.1–2.7, 3 |
| `POST /api/library/entries/:id/attach` | attach a PDF to a metadata-only entry | 2.10, 6.7 |
| `GET /api/library/entries/:id` | entry detail (metadata, dimensions, verification) | 6, 7 |
| `DELETE /api/library/entries/:id` | hard delete after confirmation | 1.7, 1.8, 1.13 |
| `GET /api/library/entries/:id/original` | stream Original_File bytes | 5.3, 5.11 |
| `GET /api/library/entries/:id/text?version=` | a Paper_Text version | 5.5, 10.7 |
| `POST /api/library/entries/:id/verify` | retry verification | 7.10 |
| `PUT /api/library/entries/:id/metadata` | edit metadata / choose mismatch value | 7.6, 7.7 |
| `PUT /api/library/entries/:id/quality` | set Source_Quality | 16.3 |
| `GET/POST /api/library/jobs` | poll job status / retry a failed job | 4.3, 4.6, 4.11 |
| `POST /api/library/reference-import` | import BibTeX/RIS | 8.1–8.3, 8.9, 8.10 |
| `POST /api/library/reference-export` | export BibTeX/RIS | 8.4, 8.7, 8.11 |
| `GET /api/library/search` | Library_Search over the registry | 2.6, 2.12 |
| `GET/POST/PUT /api/projects/:pid/inclusions` | list/create/update Project_Inclusions, set relevance | 1.5, 1.12, 16.4 |
| `POST /api/ai/extract` · `/api/ai/discover` · `/api/ai/observe` | the three AI features | 11, 15, 17 |
| `GET/POST /api/projects/:pid/observations/dismiss` | dismiss / list dismissed | 17.10 |

The ingestion runner tick is internal (invoked by the Node interval and the Worker Cron /
`waitUntil`), not a public route.

**Client state and data flow.**
- **Library_View** (new screen): a zustand store (`useLibraryStore`) holding entries,
  their job status and content state; it polls `GET /api/library/entries` + `GET
  /api/library/jobs` while any shown job is active, so progress, completion and failure
  appear within the required windows without reloading (4.2–4.4, 4.7). Deletion shows the
  confirmation listing including projects (1.7).
- **Source_Reader extensions.** The existing `SourceReader.tsx` gains a Paper_Text mode: it
  renders a Library_Entry's stored Paper_Text version (not a live fetch), highlights a
  Passage_Anchor's `[start,end)` on the anchored page (10.7), and, when opened from a
  `Passage_Prompt`, returns a selection as offsets against the shown version (10.11). It
  gains an "Extract as → Dimension" action to create a manual `stated` Evidence_Item
  (11.10) and the existing Finding extract (13.11). A deleted entry / missing version shows
  the "no longer available" message with the stored quoted text (10.8).
- **Source_Card + inspector.** The `source` node renders title/authors/year from the
  entry's metadata (13.1), shows Verification_Status, Content_State label, Source_Quality
  and the project's Source_Relevance from the store (13.7), and a "Reference only" label
  while metadata-only (6.5). The inspector lists all eleven Dimensions with their states and
  the placeable accepted/verified items not yet on the canvas (13.8). Placement adds cards
  + `extracted-from`/`derived-from` connectors as one undo step via `canvasActions`
  (13.3–13.9), reusing the ghost/accept and `addIdeas` machinery.
- **Observations_Panel** (new): opens only on its control (17.1), shows a count when closed
  (17.2), lists deterministic Observations (including the two Observation-only rules),
  contradiction entries (17.4), the incomplete-citation list (14.14), and AI Observations
  when `ai.observe` is allowed. Dismissals are persisted per project (17.10).

**The `Passage_Prompt` (Requirement 10).** When a connector from a Source_Card is given an
Evidence_Relation (or changed to one) without an anchor, the canvas shows the prompt
offering (a) select a passage in the Source_Reader, or (b) pick an accepted/verified
Evidence_Item of that entry; closing without choosing leaves the connector unanchored, which
the `evidence-edge-unanchored` rule flags (10.13).

---

### D10 — Error handling and testing posture

Covered in the **Error Handling** and **Testing Strategy** sections below. In brief: every
failure path in ingestion sets job `failed` + Content_State `failed` with a plain-language
reason and keeps completed-stage results for retry (4.5, 4.10, 5.9, 5.10); registry and AI
failures that may continue do not fail the job (7.9, 11.15); all store writes are
read-decide-batch so a failed write leaves prior values intact and surfaces the previous
values (12.13, 16.8); the exit-check spec `e2e/evidence-library.spec.ts` runs the whole
flow against SQLite with mocked AI and registry (Requirement 20).

## Components and Interfaces

New and changed modules, grouped by layer. New modules marked **new**.

### Model layer (`src/data/model/`)
- `nodeTypes.ts` — add `evidence` family and `source`/`theme`/`interpretation` types.
- `relations.ts` — add `notes-limitation`, `derived-from`, `extracted-from`; extend
  `supports`, `contradicts`, `addresses`.
- `enabled.ts` — add the three types to `ENABLED_NODE_TYPE_IDS` (Evidence family last).
- `provenance.ts` — add the `extracted` member (Extracted_Provenance) and
  `extractedProvenance()` constructor.
- `rules.ts` — add the seven M1 rule ids to `RULE_IDS`; extend `GraphView` with the
  optional `library` field; export `OBSERVATION_ONLY_RULES`.

### Rule engine (`src/data/rules/`)
- `evidenceM1.ts` **new** — the seven M1 rules, pure over the extended `GraphView`.
- `index.ts` — register the new rules in `RULES`.

### Canvas schema & anchors (`src/data/`)
- `schema.ts` — `CANVAS_SCHEMA_VERSION = 3`, `migrateV2ToV3`, optional edge `anchor`,
  `passageAnchorSchema`, `source.libraryEntryId` via the registry.
- `anchor.ts` **new** — `passageAnchorSchema`, `resolveAnchor(paperText, anchor)` and the
  anchor-resolution predicate reused by the store, the reader and the rules.

### Library store & pipeline (`src/lib/`)
- `library-store.ts` **new** — `createLibraryStore(sql, blobs)`: entries, originals,
  paper-text versions, evidence records/items, inclusions, jobs, dismissed observations,
  ownership helpers, Library_Limit checks.
- `library-schema.ts` **new** (or extend `schema.ts`) — the new tables; emitted into
  `migrations/0003_library.sql`.
- `ingestion.ts` **new** — the Pipeline_Stage functions (`ingesting`, `processing`,
  `metadata`, `verifying`, `extracting`, `indexing`) and the leased runner tick.
- `pdf-extract.ts` **new** — server-side pdf.js adapter producing Paper_Text blocks + full
  text, reusing `pdfLayout.ts`.
- `metadata-verifier.ts` **new** — the Scholarly_Registry comparison (Requirement 7).
- `reference-io.ts` **new** — BibTeX/RIS `Reference_Parser` and `Reference_Printer`.
- `doi.ts` **new** — `normaliseDoi`, `normaliseTitle`.
- `reader.ts` / `pdfText.ts` / `pdfLayout.ts` — factor the pure grouping core out of
  `pdfText.ts` for reuse by `pdf-extract.ts`; no behaviour change for the live reader.
- `blob-store.ts` — add the `library*` keys.
- `schema.ts` (`src/lib/`) — register the new tables + a `library_blob` Node table.
- `app.ts` — mount the library routes; extend `loadProject` to attach `graph.library`.

### AI layer (`src/lib/ai/`)
- `plans.ts` — add `ai.extract` (both plans), `ai.discover`, `ai.observe` (Pro).
- `contracts.ts` — `extractOutputSchema`, `discoverOutputSchema`, `observeOutputSchema`,
  request schemas, and the library-passage source variant.
- `features.ts` — `extractEvidence`, `discoverLiterature`, `observeProject`.
- `routes.ts` — `/extract`, `/discover`, `/observe` routes.
- `citations.ts` / `project-content.ts` / `search-index.ts` — the `[[anchor:…]]` marker,
  library-passage chunks, and index add/remove on inclusion changes.

### Client (`src/`)
- `library/` **new** — `LibraryView`, `useLibraryStore`, entry list/detail, duplicate
  flags, import/export, quality/relevance controls.
- `layout/SourceReader.tsx` — Paper_Text mode, anchor highlight, Passage_Prompt selection,
  Dimension extract.
- `nodes/` — `source`/`theme`/`interpretation` card styles, Source_Card inspector panel.
- `observations/` **new** — `ObservationsPanel`, dismissal store.
- `data/aiProposals.ts` — extend ghost proposals to carry Evidence family cards/connectors
  and Passage_Anchors for `ai.observe`.

## Data Models

### Library_Store tables (D1 / SQLite)

```sql
CREATE TABLE "library_entry" (
  "id"                TEXT PRIMARY KEY NOT NULL,
  "userId"            TEXT NOT NULL,
  "contentState"      TEXT NOT NULL,          -- processing | full-text | metadata-only | failed
  "verificationStatus" TEXT NOT NULL,         -- verified | mismatch | unverified | incomplete | (pending)
  "origin"            TEXT NOT NULL,          -- researcher | ai | import
  "sourceQuality"     TEXT NOT NULL DEFAULT 'not-assessed',
  "metadata"          TEXT NOT NULL,          -- Publication_Metadata JSON
  "registryRecord"    TEXT,                   -- stored Scholarly_Registry record JSON
  "normalisedDoi"     TEXT,                   -- null when no DOI
  "normalisedTitle"   TEXT,
  "pubYear"           INTEGER,
  "originalKey"       TEXT,                   -- blob key, null until stored
  "originalMime"      TEXT,
  "originalSha256"    TEXT,                   -- hex; UNIQUE per user enforced below
  "pageNotes"         TEXT,                   -- not-extractable pages, >400-page note
  "createdAt"         TEXT NOT NULL,
  "updatedAt"         TEXT NOT NULL
);
CREATE INDEX "idx_library_entry_user" ON "library_entry" ("userId", "updatedAt" DESC);
CREATE INDEX "idx_library_entry_doi"  ON "library_entry" ("userId", "normalisedDoi");
CREATE INDEX "idx_library_entry_dup"  ON "library_entry" ("userId", "normalisedTitle", "pubYear");
CREATE UNIQUE INDEX "uq_library_original_hash" ON "library_entry" ("userId", "originalSha256");

CREATE TABLE "paper_text" (
  "entryId"   TEXT NOT NULL,
  "version"   INTEGER NOT NULL,              -- 1-based, monotonic
  "bodyKey"   TEXT NOT NULL,                 -- blob key for fullText
  "blocks"    TEXT NOT NULL,                 -- JSON: [{kind,page,start,end,extractable}]
  "length"    INTEGER NOT NULL,              -- fullText length
  "pageCount" INTEGER NOT NULL,
  "createdAt" TEXT NOT NULL,
  PRIMARY KEY ("entryId", "version")
);

CREATE TABLE "evidence_item" (
  "id"          TEXT PRIMARY KEY NOT NULL,
  "entryId"     TEXT NOT NULL,
  "dimensionId" TEXT NOT NULL,               -- one of the 11 Dimension_Ids
  "text"        TEXT NOT NULL,
  "itemKind"    TEXT NOT NULL,               -- stated | interpretation
  "confidence"  TEXT NOT NULL,               -- supported | partially-supported | uncertain
  "reviewStatus" TEXT NOT NULL,              -- candidate | accepted | verified | rejected
  "variableRole" TEXT,                       -- only for the variables dimension
  "derivesFrom" TEXT,                        -- JSON array of stated item ids (interpretation)
  "anchor"      TEXT,                        -- Passage_Anchor JSON; null only in publication dim
  "provenance"  TEXT NOT NULL,               -- Extracted_Provenance JSON
  "createdAt"   TEXT NOT NULL,
  "updatedAt"   TEXT NOT NULL
);
CREATE INDEX "idx_evidence_item_entry" ON "evidence_item" ("entryId", "dimensionId");

CREATE TABLE "evidence_dimension" (          -- the per-dimension state; items live above
  "entryId"     TEXT NOT NULL,
  "dimensionId" TEXT NOT NULL,
  "state"       TEXT NOT NULL,               -- pending|found|absent|not-extractable|not-applicable
  "reason"      TEXT,                         -- <=300 chars when absent/not-*
  "setByResearcher" INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY ("entryId", "dimensionId")
);

CREATE TABLE "project_inclusion" (
  "projectId"  TEXT NOT NULL,
  "entryId"    TEXT NOT NULL,
  "userId"     TEXT NOT NULL,
  "status"     TEXT NOT NULL,                -- candidate | accepted | rejected
  "origin"     TEXT NOT NULL,                -- researcher | ai | import
  "relevance"  TEXT NOT NULL DEFAULT 'not-assessed',
  "reason"     TEXT,                          -- AI-stated reason, plain text
  "createdAt"  TEXT NOT NULL,
  "updatedAt"  TEXT NOT NULL,
  PRIMARY KEY ("projectId", "entryId")        -- exactly one inclusion per project+entry
);
CREATE INDEX "idx_inclusion_entry" ON "project_inclusion" ("entryId");

CREATE TABLE "ingestion_job" (
  "id"             TEXT PRIMARY KEY NOT NULL,
  "entryId"        TEXT NOT NULL,
  "userId"         TEXT NOT NULL,
  "status"         TEXT NOT NULL,            -- queued | running | succeeded | failed
  "stage"          TEXT NOT NULL,            -- current Pipeline_Stage
  "stageDone"      TEXT NOT NULL,            -- JSON set of completed stages
  "failedStage"    TEXT,
  "reason"         TEXT,                     -- plain-language failure reason
  "leaseOwner"     TEXT,
  "leaseExpiresAt" TEXT,
  "stageStartedAt" TEXT,
  "createdAt"      TEXT NOT NULL,
  "updatedAt"      TEXT NOT NULL
);
CREATE INDEX "idx_job_claim" ON "ingestion_job" ("status", "leaseExpiresAt");

CREATE TABLE "duplicate_dismissed" (          -- "not duplicates" pairs (Requirement 3.7)
  "userId"   TEXT NOT NULL,
  "entryA"   TEXT NOT NULL,                   -- ids sorted so the pair is canonical
  "entryB"   TEXT NOT NULL,
  "titleA"   TEXT NOT NULL, "yearA" INTEGER,  -- re-flag only if these change
  "titleB"   TEXT NOT NULL, "yearB" INTEGER,
  PRIMARY KEY ("userId", "entryA", "entryB")
);

CREATE TABLE "dismissed_observation" (        -- Requirement 17.10
  "userId"    TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "key"       TEXT NOT NULL,                  -- stable per observation (ruleId+ids / ai key)
  "fingerprint" TEXT NOT NULL,                -- of the concerned items; changes => re-show
  PRIMARY KEY ("projectId", "key")
);
```

**Search-index passages** reuse the existing `ai_chunk` table (`src/lib/schema.ts`). A
library passage is stored with `source` = `{"kind":"library","entryId","version","page",
"start","end"}` and `key` = `lib:<entryId>:v<version>:<start>`, so inclusion changes remove
a Library_Entry's passages by key prefix (18.2) and a new version replaces them (18.8). No
new table is needed; the `ChunkSource` union gains a `library` variant.

### Canvas v3 additions (Zod)

```ts
export const passageAnchorSchema = z.object({
  libraryEntryId: z.string().uuid(),
  version: z.number().int().positive(),
  page: z.number().int().positive(),
  start: z.number().int().nonnegative(),
  end: z.number().int().positive(),
  quote: z.string().max(SOURCE_QUOTE_MAX),
});

// provenance.ts — new member, additive to the discriminated union:
z.object({
  origin: z.literal('extracted'),
  anchor: passageAnchorSchema,
  extractor: z.discriminatedUnion('by', [
    z.object({ by: z.literal('researcher') }),
    z.object({ by: z.literal('ai'), ai: aiOriginSchema }),  // feature+model+acceptedAt
  ]),
  edited: z.boolean(),
});

// edgeSchema gains:  anchor: passageAnchorSchema.optional()
// source type fields: { libraryEntryId: z.string().uuid().optional() }
```

Extracted_Provenance requires the AI feature id, model label, and (on accepted/verified
items and canvas cards) the acceptance time via `aiOriginSchema`; a missing required value
is rejected by the discriminated union (Requirement 10.1, 10.2). Parsing a canvas whose
anchor names a deleted entry/version does **not** fail — the schema validates only the
anchor's shape, resolution is a rule (Requirement 10.14, 10.15).

### Publication_Metadata

```ts
interface PublicationMetadata {
  title?: string; authors?: string[]; year?: number; date?: string;   // YYYY | YYYY-MM | full
  container?: string; doi?: string; url?: string;
  volume?: string; issue?: string; pages?: string;
  fromRegistry?: string[];   // field names filled from the registry (Requirement 7.8)
  researcherSet?: string[];  // Researcher_Set_Value fields (never overwritten)
}
```

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid
executions of a system — essentially, a formal statement about what the system should do.
Properties serve as the bridge between human-readable specifications and machine-verifiable
correctness guarantees.*

PBT **is** appropriate here: the feature centres on pure transformations (DOI/title
normalisation, PDF→Paper_Text, BibTeX/RIS parse/print, Evidence_Record serialisation,
canvas migration, the rule engine, citation rewriting) with explicit round-trip,
idempotence and invariant laws stated in the requirements. The repo already depends on
`fast-check`. Infrastructure, timing, UI-wording and model-judgement criteria are covered by
example, integration or e2e tests, not PBT (see Testing Strategy).

**Property reflection applied.** Overlapping candidates were consolidated: the extractor
discard behaviours for invalid anchors (11.6) and dangling interpretations (11.7) are kept
as two properties because they validate distinct requirement clauses, but both are phrased
as "stored set equals the validated subset". The three migration laws (19.3 preservation,
19.5 idempotence, 19.6 round-trip) are distinct fixpoint/round-trip statements and are kept
separate. The orientation (9.9) and single-default (9.13) map laws are independent and kept
separate. Ownership (1.3/1.4/5.11) is one property spanning all named object kinds rather
than one per kind.

### Property 1: Normalised_DOI idempotence and output form

*For any* DOI-like input string, normalising it removes leading/trailing whitespace and a
leading DOI-resolver or `doi:` prefix and lowercases the result, and normalising an already
normalised DOI returns the identical string.

**Validates: Requirements 3.5**

### Property 2: Paper_Text offset invariant

*For any* Original_File processed into a Paper_Text version, every block has `0 ≤ start <
end ≤ length(fullText)`, blocks are ordered by ascending start without overlap, and
`fullText.slice(start, end)` equals the block's text character for character.

**Validates: Requirements 5.7, 5.4**

### Property 3: Original_File byte and hash round-trip

*For any* byte sequence stored as an Original_File, reading it back returns identical bytes
whose SHA-256 equals the hash recorded at ingestion.

**Validates: Requirements 5.2, 5.3**

### Property 4: Paper_Text versioning preserves earlier versions and anchors

*For any* Library_Entry and any sequence of re-processings, the stored versions are the
contiguous integers 1..n, and creating a new version leaves every earlier version's full
text and blocks, and the version/page/offsets/quoted text of every existing Passage_Anchor,
unchanged.

**Validates: Requirements 5.5, 10.9**

### Property 5: Anchor resolution invariant

*For any* Paper_Text version and any candidate Passage_Anchor, the Evidence_Library accepts
the anchor if and only if the start is ≥ 0, start < end, end ≤ the version length, the text
between the offsets equals the quoted passage character for character, and the anchor's page
equals the page of the block containing the start offset.

**Validates: Requirements 10.5, 10.6**

### Property 6: Registry fill never overwrites set values

*For any* Publication_Metadata and any registry record, filling empty fields from the
registry leaves every non-empty field and every Researcher_Set_Value unchanged and changes
only fields that were empty.

**Validates: Requirements 7.8**

### Property 7: Metadata field-match predicate

*For any* pair of Publication_Metadata values, the verifier's field comparison treats title
and container as matching exactly when they are equal ignoring case, punctuation and
repeated whitespace, authors as matching exactly when the family-name lists are equal
(case-insensitively) in order, and year as matching exactly when the years are equal.

**Validates: Requirements 7.1**

### Property 8: BibTeX print→parse round-trip

*For any* valid Publication_Metadata record, printing it as BibTeX then parsing the result
produces an equivalent record (equal title, authors in order, year or date, container, DOI,
URL, volume, issue and pages after trimming).

**Validates: Requirements 8.5**

### Property 9: RIS print→parse round-trip

*For any* valid Publication_Metadata record, printing it as RIS then parsing the result
produces an equivalent record under the same definition of equivalence as Property 8.

**Validates: Requirements 8.6**

### Property 10: Reference import counts partition the file

*For any* Reference_File within the size and entry limits, the number of references added as
new entries, the number matched to existing entries by Normalised_DOI, and the number
skipped sum to the number of entries in the file.

**Validates: Requirements 8.3**

### Property 11: Validity_Map orientation invariant

*For all* relations and all pairs of distinct node types A and B, the map lists the relation
for at most one of A→B and B→A, across both the M0 rows and the rows added for M1, and every
M0 relation, pair, label and default is unchanged.

**Validates: Requirements 9.9**

### Property 12: Validity_Map single-default invariant

*For all* unordered pairs of node types, the map marks at most one relation as the default,
including finding–source and source–theme, and `defaultRelation(source, theme)` is
`related-to`.

**Validates: Requirements 9.13, 9.10**

### Property 13: Source_Card citation record respects limits and kind

*For any* Publication_Metadata, the derived Source_Card citation record cuts title,
container, DOI and each author to 500 characters, keeps at most 30 authors, omits a URL that
is too long or has another scheme, sets kind by container, and leaves the Library_Entry's
Publication_Metadata unchanged.

**Validates: Requirements 9.11, 9.12**

### Property 14: Extractor discards items failing anchor validation

*For any* Evidence_Extractor output, the set of stored Evidence_Items equals the subset whose
Passage_Anchor names the entry's highest Paper_Text version and passes the anchor-resolution
invariant; every other proposed item is absent and the dimension's other items are unchanged.

**Validates: Requirements 11.6**

### Property 15: Extractor discards unrooted interpretations

*For any* Evidence_Extractor output, every stored `interpretation` Evidence_Item names at
least one stored `stated` Evidence_Item of the same Library_Entry (counting neither discarded
nor `rejected` items); interpretations that name none are absent.

**Validates: Requirements 11.7**

### Property 16: Evidence_Record serialize→parse round-trip

*For any* Evidence_Record, serialising then parsing produces a record with the same eleven
Dimensions, the same Dimension_States, and the same Evidence_Items with equal text,
Item_Kind, Passage_Anchor, Confidence, Review_Status, Provenance and variable role.

**Validates: Requirements 11.14**

### Property 17: Evidence_Record dimension completeness

*For any* candidate Evidence_Record, the Evidence_Library stores it if and only if it holds
exactly the eleven Dimension_Ids, each once, each with a Dimension_State, and rejects a
record that omits, duplicates or adds a Dimension_Id or omits a state, leaving the previously
stored record unchanged.

**Validates: Requirements 11.1, 11.2**

### Property 18: metadata-only clears the ten extractable dimensions

*For any* Library_Entry set to Content_State `metadata-only`, the ten Dimensions other than
`publication` have Dimension_State `not-extractable` with zero Evidence_Items.

**Validates: Requirements 6.3**

### Property 19: Accept-all then single undo is a round-trip

*For any* set of `candidate` Evidence_Items in a Dimension, accepting all of them as one
action and then a single undo returns each to `candidate` and removes the acceptance time
that action recorded.

**Validates: Requirements 12.8**

### Property 20: Dimension_State change respects its items

*For any* Dimension and its Evidence_Items, a change to Dimension_State is stored if and only
if it is consistent — `found` requires at least one non-`rejected` item, and
`absent`/`not-extractable`/`not-applicable` require no `accepted` or `verified` item —
otherwise the previous Dimension_State is kept.

**Validates: Requirements 12.12**

### Property 21: Quality and relevance are independent

*For any* sequence of Source_Quality and Source_Relevance changes, setting one attribute
leaves the stored value of the other, and the relevance of every other Project_Inclusion of
the same Library_Entry, unchanged.

**Validates: Requirements 16.1, 16.4**

### Property 22: Canvas placement is idempotent

*For any* canvas and any Library_Entry or Evidence_Item already represented on it, placing
that entry or item again selects the existing card and adds no node, no connector and no undo
step.

**Validates: Requirements 13.2, 13.12**

### Property 23: Canvas placement is one undo/redo step

*For any* placement that adds a set of cards and connectors, a single undo removes all of
them and a single redo restores all of them, while the Library_Store records are unchanged.

**Validates: Requirements 13.9**

### Property 24: Rule-engine parity across callers

*For any* canvas graph, Project_Inclusions and existing-entry/version map, the Rule_Engine
returns the same set of M1 issues on repeated and independent invocations, where two issues
match on `ruleId`, `ruleVersion`, `nodeIds` and (where both carry them) `edgeIds`.

**Validates: Requirements 14.12**

### Property 25: M0 canvases raise no M1 badges and the same M0 issues

*For any* canvas with no Source, Theme, Interpretation or Evidence card and no library input,
the Rule_Engine raises no M1 card or connector badge and raises exactly the M0 issue set the
M0 engine raises for that canvas.

**Validates: Requirements 14.13**

### Property 26: One issue per rule per subject, cleared when fixed

*For any* inputs, the Rule_Engine raises at most one issue per M1 rule for each card or
connector, and after the inputs are changed so a rule's condition no longer holds, the next
evaluation raises no issue from that rule for that subject.

**Validates: Requirements 14.16**

### Property 27: AI Observation citation dropping

*For any* AI Observation and any project evidence state, the only cited passages that survive
display are Passage_Anchors of `accepted` or `verified` Evidence_Items of accepted
Project_Inclusions in the project, and an AI Observation with no surviving citation is dropped
entirely.

**Validates: Requirements 17.6**

### Property 28: AI answer citations resolve or are dropped

*For any* AI answer text, every Passage_Anchor reference the rewriter emits resolves to a
passage in the project's search index, and every cited passage not in the index is removed
while the rest of the answer text is unchanged.

**Validates: Requirements 18.3, 18.4**

### Property 29: v2→v3 migration preserves everything but the version

*For any* version 2 canvas, migrating to version 3 keeps every node, edge, node type, field,
relation, Provenance value and the workspace state unchanged, adds no nodes, edges,
`libraryEntryId` fields or Extracted_Provenance, and changes only the schema version to 3.

**Validates: Requirements 19.3**

### Property 30: Canvas v3 migration idempotence

*For any* version 3 canvas, migrating it returns a canvas deep-equal to the input, ignoring
object key order.

**Validates: Requirements 19.5**

### Property 31: Canvas v3 parse→serialize→parse round-trip

*For any* version 3 canvas, parsing then serialising then parsing produces a canvas
deep-equal to the first parse result, including `libraryEntryId` fields, Extracted_Provenance
and connector Passage_Anchors.

**Validates: Requirements 19.6**

### Property 32: Loader equals schema parse

*For any* stored canvas, the server's stored-canvas loader result is deep-equal to the
Canvas_Schema parse result for the same input.

**Validates: Requirements 19.4**

### Property 33: Migration preserves issues and keeps the two rules off badges

*For any* canvas with a schema version below 3, the Rule_Engine returns the same issue set
for the migrated and unmigrated canvas (matching on `ruleId`, `ruleVersion` and affected node
and edge ids), and no `finding-unsourced` or `objective-without-evidence` issue appears as a
card badge.

**Validates: Requirements 19.8**

### Property 34: Ownership returns not-found and never mutates

*For any* object (Library_Entry, Original_File, Paper_Text, Evidence_Item or
Project_Inclusion) and any signed-in Researcher who does not own it, a request naming the
object returns the same response as for a non-existent object and leaves the object
unchanged.

**Validates: Requirements 1.3, 1.4, 5.11**

### Property 35: PDF upload gating predicate

*For any* uploaded file bytes, the Evidence_Library accepts the upload as a content entry if
and only if the length is between 1 and 26,214,400 bytes and the content begins with the
`%PDF-` signature, and otherwise rejects it without creating or changing any Library_Entry,
Project_Inclusion or Ingestion_Job.

**Validates: Requirements 2.1, 2.2**

### Property 36: Ingestion resume preserves completed stages

*For any* Ingestion_Job with a set of completed Pipeline_Stages, retrying a `failed` job
resumes from the failed stage without re-running a completed stage and without replacing the
Original_File or Paper_Text versions the completed stages produced.

**Validates: Requirements 4.6, 4.10**

### Property 37: Pipeline is deterministic across runtimes

*For any* input, the Ingestion_Pipeline passes through the same sequence of Pipeline_Stages
and reaches the same job status and Content_State regardless of runtime, because both
runtimes drive the same runtime-agnostic stage functions.

**Validates: Requirements 4.8, 1.11**

## Error Handling

**Ingestion failures (Requirement 4.5, 4.10, 5.9, 5.10).** Each Pipeline_Stage runs inside
the runner tick wrapped so a throw sets the job `failed`, the Content_State `failed`, records
the failed stage and a plain-language reason with no stack trace or internal code, and keeps
every Original_File, Paper_Text version and Publication_Metadata already produced. A stage
stalled past 15 minutes or a running job whose lease expired is swept to the same `failed`
state with reason "interrupted". Retry (4.6) requeues from the failed stage; a retry request
on a non-`failed` job is refused with an "already in progress or finished" message (4.11).

**Continue-on-failure stages (Requirement 7.9, 11.15).** Verification that cannot reach the
registry after 3 attempts sets Verification_Status `unverified` with a reason and lets the
job continue without failing. Extraction that fails or returns unparseable output leaves the
affected Dimensions in `pending`, keeps stored items, lets the job continue, and surfaces a
"extraction failed" action that re-runs only extraction. Indexing failure inside an
Ingestion_Job fails the job at the `indexing` stage; indexing started outside a job (on an
inclusion change) leaves Content_State unchanged and shows a per-inclusion retry (18.9).

**Store write failures (Requirement 12.13, 16.8, 1.13).** Every mutating operation is
read-decide-`sql.batch`, so a failed write leaves all prior values intact; the route returns
an error and the client re-shows the previously stored values. A failed entry deletion keeps
the entry listed and completes on a confirmed retry (1.13).

**Anchor and reference failures.** A submitted Evidence_Item without an anchor outside the
`publication` dimension, or with an anchor failing the resolution invariant, is rejected with
a clear message and stores nothing (10.4, 10.6, 12.11). A deleted entry or missing version in
an open anchor shows the "no longer available" message with the stored quoted text (10.8) and
the `anchor-unresolved`/`source-unresolved` rules flag the canvas (10.15, 15.9). Reference
import reports skipped entries with 1-based position, start line and reason, always rendering
any echoed entry text as plain text, never markup (8.2, 2.13).

**Untrusted content.** Paper_Text, web pages and registry responses are always sent to the
model as plain text inside blocks marked untrusted, with instruction-like text kept verbatim
inside the block and never interpreted (11.11, 11.12, 18.6), matching the existing reader and
research stance.

**Limits and gating.** Library_Limit refusals state the limit's number and change no data
(1.9, 6.7); plan/quota refusals use the existing AI router 402/403 responses (11.9, 15.10,
17.11).

## Testing Strategy

**Dual approach.** Property-based tests verify the universal laws in the Correctness
Properties section; example-based unit tests and integration tests cover specific scenarios,
UI behaviour, infrastructure wiring and model-dependent behaviour. Both are necessary: the
properties catch general correctness across the large input spaces (strings, metadata
records, canvases, PDFs, extractor outputs), while examples pin concrete behaviours and
messages.

**Property-based tests.** Each property above becomes a single `fast-check` property test
(the repo's existing PBT library — do not hand-roll), run with a minimum of 100 iterations,
tagged with a comment `Feature: evidence-library, Property N: <text>`. Generators to build:
Publication_Metadata records within field limits; Reference_Files mixing new/duplicate/bad
entries; synthetic PDF run/line sequences (including blank and >400-page pages) feeding the
Paper_Text builder; Evidence_Records and extractor outputs (with valid and corrupted
anchors); v2 and v3 canvases extending the existing canvas arbitraries in
`src/data/__tests__/arbitraries.ts`; GraphViews with the `library` field. Store-level
properties (ownership, versioning, quality/relevance independence, resume) run against the
in-memory/SQLite `Sql` and `memoryBlobStore` already used in tests.

**Example and edge-case unit tests.** Duplicate detection by DOI and SHA-256 (3.1, 3.2);
verifier status transitions (7.2–7.5); BibTeX/RIS decode specifics — LaTeX accents, brace
removal (8.1); zero-text page and >400-page handling (5.6, 5.8); PDF-signature and
DOI/URL-shape rejections (2.2, 2.5); Passage_Prompt flows (10.10–10.13); placement flows
(13.1, 13.3–13.5). These extend the existing vitest suites.

**Integration / mock-based tests.** The three AI features run against a mocked language model
(as `e2e/ai.spec.ts` mocks `/api/ai/*` and the AI router accepts an injected `buildModel`),
asserting that whatever the model returns, anchor validation, interpretation rooting,
citation dropping and the proposal cleaner hold (11.12, 17.6, 18.7). The runner and both
runtimes are exercised by running the pipeline through the `Sql` seam against `sqliteSql` and
a D1-shaped fake, asserting identical stage sequences and terminal states (Property 37, 4.8,
1.11), with the Worker blob path covered by `memoryBlobStore`.

**Exit-check e2e (Requirement 20).** A new Playwright spec `e2e/evidence-library.spec.ts`
runs against the local Node server with SQLite, the AI provider and Scholarly_Registry
replaced by mocks returning fixed responses, with no real external request. It performs the
full scripted flow of Requirement 20 criteria 2–9 (upload → processing → full-text →
verified → findings with highlighted anchors → accept → place → anchored connector → BibTeX
metadata-only import → reload persistence → second project inclusion) and asserts the stated
observable outcomes. The existing unit tests and e2e specs must pass in the same CI run
(20.10), and a version-2 canvas fixture must open with identical node/connector ids and card
badge rule ids and no Observation-only badges (20.11).
