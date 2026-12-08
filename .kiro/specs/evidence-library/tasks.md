# Implementation Plan: Evidence Library (Milestone 1)

## Overview

TypeScript implementation on branch `feat/m0-intake-stages` (`main` + S8, PR #11 pending merge), following design decisions D1–D10 exactly. The order keeps the app working after every task: first the additive model/contract layer and canvas schema v3, then the per-user Library_Store, then pure libraries, then the leased ingestion runner, then API routes, then the M1 rules in the shared engine, then the three AI features, then the UI, and finally the exit-check e2e spec. Property-based tests use `fast-check` (already a dependency) with at least 100 runs each and the tag comment `// Feature: evidence-library, Property N: <property text>`. Each property test sits next to the code it checks. Unit tests run with `npm run test:run`; type checks with `npm run typecheck`.

## Tasks

- [x] 1. Model and contract layer (canvas schema v3)
  - [x] 1.1 Add the three M1 AI feature ids to `FEATURES` in `src/lib/ai/plans.ts`
    - Add `ai.extract` (Free and Pro), `ai.discover` and `ai.observe` (Pro only, matching `ai.research` and `ai.review`)
    - Confirm `planAllows` answers each id per plan; update any exhaustive feature lists or snapshot tests that enumerate `FEATURES`
    - _Requirements: 9.1, 10.2, 11.4, 11.9, 15.1, 15.10, 17.5, 17.11_

  - [x] 1.2 Create `src/data/anchor.ts` with `passageAnchorSchema`
    - Shape only: `libraryEntryId` (uuid), `version` (positive int), `page` (positive int), `start` (non-negative int), `end` (positive int), `quote` (max `SOURCE_QUOTE_MAX`)
    - Export the `PassageAnchor` type; resolution against Paper_Text comes in task 4.18
    - _Requirements: 10.1, 10.14_

  - [x] 1.3 Add the `extracted` member (Extracted_Provenance) to `src/data/model/provenance.ts`
    - Discriminated `extractor`: `{ by: 'researcher' }` or `{ by: 'ai', ai: aiOriginSchema }` (feature id checked against `FEATURES`, model label, acceptance time)
    - Add an `extractedProvenance()` constructor; keep all M0 members unchanged
    - _Requirements: 10.1, 10.2_

  - [x] 1.4 Write unit tests for Extracted_Provenance parsing
    - Accepts researcher and AI extractors; rejects a missing anchor, feature id, model label or (on accepted items and cards) acceptance time; rejects an unknown feature id
    - _Requirements: 10.1, 10.2_

  - [x] 1.5 Add the Evidence family and the `source`, `theme`, `interpretation` types to `src/data/model/nodeTypes.ts`, and list them in `src/data/model/enabled.ts`
    - `NODE_FAMILIES.evidence` (label "Evidence") listed after Problem framing
    - `source`: stage `literature`, fields `{ libraryEntryId?: uuid }`, `ai: []`; `theme`: stages `literature` and `framework`, no fields, `ai: ['ai.observe']`; `interpretation`: stage `literature`, no fields, `ai: []`
    - Add AI guides so `src/lib/ai/vocabulary.ts` picks the types up automatically; update M0 contract tests that enumerate families or enabled types
    - _Requirements: 9.1, 9.2, 18.5, 19.1_

  - [x] 1.6 Add M1 relations and pairs to `src/data/model/relations.ts`
    - New: `notes-limitation` (source→finding, source→theme, neither default), `derived-from` (interpretation→finding, default), `extracted-from` (finding→source and variable→source, each default)
    - Extend `supports` (finding→theme default, interpretation→theme default, interpretation→conclusion default, source→theme not default), `contradicts` (finding→theme, interpretation→theme, source→theme, none default), `addresses` (theme→objective, theme→research-question, source→objective, source→research-question, each default)
    - Leave every M0 row, label and default untouched; `defaultRelation(source, theme)` falls back to `related-to`
    - _Requirements: 9.3, 9.4, 9.5, 9.6, 9.7, 9.8, 9.9, 9.10, 9.13, 9.14_

  - [x] 1.7 Write property test for the Validity_Map orientation invariant
    - **Property 11: Validity_Map orientation invariant**
    - Generate relation ids and pairs of distinct node types; assert at most one of A→B and B→A is listed, and that a frozen copy of the M0 rows, labels and defaults is unchanged
    - **Validates: Requirements 9.9**

  - [x] 1.8 Write property test for the Validity_Map single-default invariant
    - **Property 12: Validity_Map single-default invariant**
    - Generate unordered node-type pairs; assert at most one default (skipping the symmetric `related-to` fallback), and `defaultRelation(source, theme) === 'related-to'` in both orders
    - **Validates: Requirements 9.13, 9.10**

  - [x] 1.9 Bump the canvas schema to v3 in `src/data/schema.ts`
    - `CANVAS_SCHEMA_VERSION = 3`, `z.literal(3)`; add pure `migrateV2ToV3` (stamps the version only) to the `migrateCanvas` chain (`legacy → v1 → v2 → v3`)
    - `edgeSchema` gains optional `anchor: passageAnchorSchema`; node types and relations widen through `enabled.ts` and the validity map
    - Confirm `hydrate` in `src/lib/project-store.ts` uses the same `migrateCanvas` chain, `refuseDowngrade` still returns 409 `stale-schema`, and the lazy rewrite-on-save is unchanged; update M0 tests that assert version 2
    - _Requirements: 10.14, 19.1, 19.2, 19.3, 19.4, 19.5, 19.7, 19.9, 19.10_

  - [x] 1.10 Write property test for v2→v3 migration preservation
    - **Property 29: v2→v3 migration preserves everything but the version**
    - Extend the canvas arbitraries in `src/data/__tests__/arbitraries.ts` with v2 canvases; assert nodes, edges, types, fields, relations, Provenance and workspace state are unchanged, no `libraryEntryId`, Extracted_Provenance or anchor is added, and only `schemaVersion` becomes 3
    - **Validates: Requirements 19.3**

  - [x] 1.11 Write property test for v3 migration idempotence
    - **Property 30: Canvas v3 migration idempotence**
    - Generate v3 canvases (with Evidence family cards, `libraryEntryId`, Extracted_Provenance and connector anchors); assert `migrateCanvas(c)` deep-equals `c` ignoring key order
    - **Validates: Requirements 19.5**

  - [x] 1.12 Write property test for the v3 parse→serialise→parse round-trip
    - **Property 31: Canvas v3 parse→serialize→parse round-trip**
    - **Validates: Requirements 19.6**

  - [x] 1.13 Write property test that the stored-canvas loader equals the schema parse
    - **Property 32: Loader equals schema parse**
    - Generate stored canvases of versions legacy, 1, 2 and 3; assert the `project-store` loader result deep-equals `canvasSchema` parse of the same input
    - **Validates: Requirements 19.4**

  - [x] 1.14 Write unit tests for schema version edge cases
    - A v4 canvas is rejected with an unsupported-version error; a v2 save against a stored v3 canvas gets 409 `stale-schema`; an opened v2 canvas stays v2 in storage until the next save writes v3; an anchor naming a deleted entry still parses
    - _Requirements: 10.14, 19.7, 19.9, 19.10_

- [x] 2. Checkpoint: model and contract layer
  - Run `npm run test:run` and `npm run typecheck`. Ensure all tests pass, ask the user if questions arise.

- [x] 3. Library_Store (migration 0003, schema, store, blob keys)
  - [x] 3.1 Declare the Library_Store tables in `src/lib/schema.ts` and emit `migrations/0003_library.sql`
    - Tables from the design's Data Models: `library_entry`, `paper_text`, `evidence_item`, `evidence_dimension`, `project_inclusion`, `ingestion_job`, `duplicate_dismissed`, `dismissed_observation`, with their indexes and the `UNIQUE (userId, originalSha256)` index; plus the Node-only `library_blob(userId, key, mime, bytes)` table
    - Generate the D1 migration with `npm run db:migration` so `ensureSchema` (SQLite) and `wrangler d1 migrations apply` (D1) create identical tables; extend `src/lib/__tests__/schema.test.ts`
    - _Requirements: 1.1, 1.11, 3.7, 17.10_

  - [x] 3.2 Add library blob keys to `src/lib/blob-store.ts` and a Node fallback
    - `libraryEntry(u, e)`, `libraryOriginal(u, e)`, `libraryText(u, e, v)` under `library/<userId>/<entryId>/`
    - On Node (no R2 binding) store these keys in `library_blob`; on Workers use R2 through the same `BlobStore` interface (`put/get/delete/deletePrefix`)
    - _Requirements: 1.2, 1.11_

  - [x] 3.3 Create `createLibraryStore(sql, blobs)` in `src/lib/library-store.ts` with entries, originals, ownership and the Library_Limit
    - Entry create/get/list/update scoped by `userId`; `get`/`owns` return `null` for both missing and foreign objects
    - `putOriginal(bytes, mime)` computes SHA-256, writes the blob first, then the row in one `sql.batch`; a failed blob write leaves no partial Original_File; `readOriginal` returns bytes and stored media type
    - Library_Limit config map (`free: 50`, `pro: 2000`) counting `contentState <> 'metadata-only'`; `canAddContent(userId, plan)` returns the limit number for refusals
    - New entries default Source_Quality `not-assessed`
    - _Requirements: 1.1, 1.3, 1.4, 1.9, 1.10, 1.11, 5.1, 5.2, 5.3, 5.9, 16.2_

  - [x] 3.4 Write property test for Original_File byte and hash round-trip
    - **Property 3: Original_File byte and hash round-trip**
    - Generate byte arrays; store through the memory `Sql` and `memoryBlobStore`; assert read bytes are identical and their SHA-256 equals the recorded hash
    - **Validates: Requirements 5.2, 5.3**

  - [x] 3.5 Add Paper_Text version methods to `library-store.ts`
    - `addPaperTextVersion(entryId, fullText, blocks, pageCount)` writes the body to `libraryText(u, e, v)` with `v = max + 1` (first is 1) and the block JSON row; `getPaperText(entryId, version)` and `latestVersion(entryId)`; never rewrites an earlier version
    - _Requirements: 5.4, 5.5, 10.9_

  - [x] 3.6 Write property test for Paper_Text versioning
    - **Property 4: Paper_Text versioning preserves earlier versions and anchors**
    - Generate sequences of re-processings and anchors on earlier versions; assert versions are 1..n, earlier text and blocks are byte-equal, and earlier anchors still resolve
    - **Validates: Requirements 5.5, 10.9**

  - [x] 3.7 Add Project_Inclusion methods, entry hard delete and the project-deletion cascade
    - `include(projectId, entryId, { status, origin, reason? })`: creates exactly one row (`PRIMARY KEY (projectId, entryId)`) with relevance `not-assessed`; an existing `candidate`/`rejected` row becomes `accepted` keeping Origin, reason and relevance; an `accepted` row is unchanged
    - `setInclusionStatus`, `setRelevance`, `setQuality`, `listInclusions(projectId)`, `projectsIncluding(entryId)`
    - `deleteEntry(entryId)`: one batch deleting rows for the entry, its Paper_Text rows, items, dimensions, inclusions and jobs, then `deletePrefix(libraryEntry(u, e))`; a failed delete leaves the entry listed and a confirmed retry completes it
    - Hook project deletion in `src/lib/project-store.ts` / `src/lib/projects-api.ts` to delete only that project's inclusions
    - _Requirements: 1.5, 1.6, 1.8, 1.12, 1.13, 3.8, 15.5, 15.6, 16.1, 16.3, 16.4, 16.7, 16.8_

  - [x] 3.8 Write property test for quality and relevance independence
    - **Property 21: Quality and relevance are independent**
    - Generate entries included in several projects and random sequences of quality and relevance changes; assert each change leaves the other attribute and every other inclusion's relevance unchanged
    - **Validates: Requirements 16.1, 16.4**

  - [x] 3.9 Write unit tests for Library_Store lifecycle
    - Include twice creates one inclusion; project deletion keeps entries and other projects' inclusions; entry deletion removes everything and later reads return `null`; Library_Limit excludes metadata-only entries and refuses a file attach at the limit
    - _Requirements: 1.5, 1.6, 1.8, 1.9, 1.10, 1.12, 1.13_

- [x] 4. Pure libraries
  - [x] 4.1 Create `src/lib/doi.ts` with `normaliseDoi`, `isDoiShape` and `normaliseTitle`
    - Trim, strip a case-insensitive `https://doi.org/`, `http://doi.org/`, `https://dx.doi.org/`, `http://dx.doi.org/` or `doi:` prefix, lowercase; `isDoiShape` checks `10.<registrant>/<non-empty suffix>`
    - `normaliseTitle`: lowercase, remove punctuation, collapse whitespace, trim
    - _Requirements: 2.3, 2.5, 3.4, 3.5_

  - [x] 4.2 Write property test for Normalised_DOI
    - **Property 1: Normalised_DOI idempotence and output form**
    - **Validates: Requirements 3.5**

  - [x] 4.3 Add duplicate detection to `library-store.ts`
    - Store `normalisedDoi`, `normalisedTitle` and `pubYear` on every metadata write; `findByDoi`, `findBySha256`
    - `suspectedDuplicates(userId)`: same Normalised_Title and year, excluding pairs where both DOIs exist and differ, and excluding dismissed pairs whose stored title/year snapshot is unchanged; `dismissDuplicate(a, b)` stores the canonical sorted pair with the snapshot
    - _Requirements: 3.1, 3.2, 3.4, 3.7_

  - [x] 4.4 Write unit tests for duplicate detection
    - DOI match across Content_States, SHA-256 match while the matching job is `queued`, title+year flag, different-DOI exclusion, re-flag after a title or year change
    - _Requirements: 3.1, 3.2, 3.4, 3.7_

  - [x] 4.5 Create the pure comparison part of `src/lib/metadata-verifier.ts`
    - `fieldsMatch(a, b)`: title and container equal ignoring case, punctuation and repeated whitespace; authors equal family-name lists in order (case-insensitive); year equal
    - `fillFromRegistry(meta, record)`: fills only empty fields, records `fromRegistry`, never touches `researcherSet` fields
    - `decideStatus(meta, record | null, reason?)`: `verified`, `mismatch` with per-field diffs, `unverified` with reason, or `incomplete` naming empty Required_Citation_Fields (still recording diffs)
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 7.8_

  - [x] 4.6 Write property test for registry fill
    - **Property 6: Registry fill never overwrites set values**
    - **Validates: Requirements 7.8**

  - [x] 4.7 Write property test for the metadata field-match predicate
    - **Property 7: Metadata field-match predicate**
    - **Validates: Requirements 7.1**

  - [x] 4.8 Write unit tests for verification status decisions
    - One example per outcome: all match → `verified`; differing year → `mismatch` with both values; no record → `unverified`; missing container after fill → `incomplete` with diffs kept
    - _Requirements: 7.2, 7.3, 7.4, 7.5_

  - [x] 4.9 Add `citationFromMetadata(meta)` to `src/lib/citation.ts`
    - Builds the Source_Card `source` citation record: title, authors in order, date at the precision held, container, DOI, URL; kind `article` for journal/proceedings, `book` for a publisher, `other` with no container; volume, issue and pages stay in the entry
    - Cut title, container, DOI and each author to 500 characters, keep the first 30 authors, omit a URL over 2,000 characters or with a non-http(s) scheme; never mutate the input
    - _Requirements: 9.11, 9.12_

  - [x] 4.10 Write property test for the Source_Card citation record
    - **Property 13: Source_Card citation record respects limits and kind**
    - **Validates: Requirements 9.11, 9.12**

  - [x] 4.11 Create `src/lib/reference-io.ts` with the BibTeX and RIS Reference_Parser and Reference_Printer
    - Parser: choose format by `.bib`/`.ris`; fill title, authors (file order), year or date, container, DOI, URL, volume, issue, pages; decode LaTeX accent commands to Unicode and remove grouping braces; skip entries with a syntax error or no title, reporting 1-based position, start line and reason, and continue
    - Printer: one entry per record, non-empty fields only, distinct BibTeX citation keys
    - Enforce 5 MB (5,242,880 bytes) and 2,000-entry limits as typed errors
    - _Requirements: 8.1, 8.2, 8.4, 8.8, 8.9_

  - [x] 4.12 Write property test for BibTeX round-trip
    - **Property 8: BibTeX print→parse round-trip**
    - Generate Publication_Metadata within field limits, including braces, accents and special characters
    - **Validates: Requirements 8.5**

  - [x] 4.13 Write property test for RIS round-trip
    - **Property 9: RIS print→parse round-trip**
    - **Validates: Requirements 8.6**

  - [x] 4.14 Write unit tests for Reference_Parser specifics
    - LaTeX accents (`{\"o}`, `\'e`), nested braces, an entry with no title and one with a syntax error reported with position, line and reason, over-limit files rejected
    - _Requirements: 8.1, 8.2, 8.8, 8.9_

  - [x] 4.15 Factor the pure grouping core and add the Paper_Text builder
    - Move the pdf.js-independent loop out of `src/lib/pdfText.ts` so `pdfLayout.ts` (`linesOf`, `paragraphsOf`, `repeatedLines`, `pdfDetails`) serves both the live reader and ingestion, with no behaviour change for the reader (existing `pdfLayout.test.ts` and `reader.test.ts` still pass)
    - Create `src/lib/pdf-extract.ts` with pure `buildPaperText(pages)`: blocks (heading, paragraph, quote, item) with 1-based page, joined by exactly one `\n`, `start` = running length, `end = start + text.length`; pages with zero non-whitespace characters marked `extractable: false`; pages after 400 dropped with total page count recorded
    - _Requirements: 5.4, 5.6, 5.7, 5.8_

  - [x] 4.16 Write property test for the Paper_Text offset invariant
    - **Property 2: Paper_Text offset invariant**
    - Generate synthetic page run/line sequences, including blank pages and Unicode; assert `0 ≤ start < end ≤ length`, ascending non-overlapping blocks, and `fullText.slice(start, end) === block.text`
    - **Validates: Requirements 5.7, 5.4**

  - [x] 4.17 Write unit tests for blank and oversized documents
    - A blank page is marked not extractable and later pages still processed; a 401-page input yields pages 1–400 and records the total and the cut
    - _Requirements: 5.6, 5.8_

  - [x] 4.18 Add `resolveAnchor(paperText, anchor)` to `src/data/anchor.ts`
    - Accept only when `start ≥ 0`, `start < end`, `end ≤ length`, `fullText.slice(start, end) === quote`, and `page` equals the page of the block containing `start`; return a typed reason on failure for the "passage does not match the paper text" message
    - _Requirements: 10.5, 10.6_

  - [x] 4.19 Write property test for the anchor resolution invariant
    - **Property 5: Anchor resolution invariant**
    - Generate Paper_Text versions plus valid anchors and anchors corrupted in offset, quote or page; assert acceptance if and only if every condition holds
    - **Validates: Requirements 10.5, 10.6**

  - [x] 4.20 Create `src/lib/evidence-record.ts` with the Evidence_Record schema and pure helpers
    - Zod schemas for the eleven Dimension_Ids, Dimension_States, Evidence_Items (text, Item_Kind, Confidence, Review_Status, variable role, `derivesFrom`, anchor required outside `publication`, Extracted_Provenance); `serialiseRecord`/`parseRecord`
    - `validateRecord` rejecting omitted, duplicated or unknown Dimension_Ids or a missing state
    - `canSetDimensionState(state, items)`; `metadataOnlyRecord(record)` setting the ten non-`publication` Dimensions to `not-extractable` with no items; `pendingRecord()`
    - _Requirements: 6.3, 10.3, 11.1, 11.2, 11.14, 11.16, 12.12_

  - [x] 4.21 Write property test for Evidence_Record round-trip
    - **Property 16: Evidence_Record serialize→parse round-trip**
    - **Validates: Requirements 11.14**

  - [x] 4.22 Write property test for Evidence_Record dimension completeness
    - **Property 17: Evidence_Record dimension completeness**
    - Generate records with omitted, duplicated, extra or state-less dimensions; assert storage if and only if exactly the eleven ids each appear once with a state, and that a rejected write leaves the stored record unchanged
    - **Validates: Requirements 11.1, 11.2**

  - [x] 4.23 Add Evidence_Record and review methods to `library-store.ts`
    - Dimension rows created `pending` when an entry is created `processing` or a new Paper_Text version is stored; `metadata-only` applies `metadataOnlyRecord`; storing an item sets its Dimension to `found`
    - Item writes: reject anchorless items outside `publication` and anchors failing `resolveAnchor`, storing nothing
    - Review operations: accept (records acceptance time), reject (kept, hidden from placement), edit, mark verified, edit of a `verified` item's text or anchor returns it to `accepted`, set Dimension_State (via `canSetDimensionState`, flag `setByResearcher`), accept-all with a single-step `undoAcceptAll`; each change is one read-decide-batch so a failure keeps prior values
    - _Requirements: 6.3, 10.3, 10.4, 10.6, 11.3, 11.16, 12.2, 12.3, 12.4, 12.5, 12.6, 12.7, 12.8, 12.11, 12.12, 12.13_

  - [x] 4.24 Write property test for metadata-only dimensions
    - **Property 18: metadata-only clears the ten extractable dimensions**
    - **Validates: Requirements 6.3**

  - [x] 4.25 Write property test for accept-all and single undo
    - **Property 19: Accept-all then single undo is a round-trip**
    - **Validates: Requirements 12.8**

  - [x] 4.26 Write property test for Dimension_State changes
    - **Property 20: Dimension_State change respects its items**
    - **Validates: Requirements 12.12**

- [x] 5. Checkpoint: storage and pure libraries
  - Run `npm run test:run` and `npm run typecheck`. Ensure all tests pass, ask the user if questions arise.

- [x] 6. Ingestion pipeline and leased runner (D1, D2)
  - [x] 6.1 Add Ingestion_Job methods to `library-store.ts`
    - `createJob` (status `queued`, written in the same batch as the entry); `claimJob(owner, now, leaseMs)` via compare-and-set `UPDATE … WHERE status IN ('queued','running') AND (leaseExpiresAt IS NULL OR leaseExpiresAt < ?)`; `renewLease`, `completeStage` (adds to `stageDone`, advances `stage`), `failJob(stage, reason)` (also sets Content_State `failed`), `retryJob` (only from `failed`: back to `queued`, Content_State `processing`, `stage` = failed stage; otherwise refused unchanged)
    - `sweepStalled(now)`: fails jobs whose `stageStartedAt` is over 15 minutes old or whose running lease expired, reason "interrupted", keeping completed-stage results
    - _Requirements: 4.1, 4.5, 4.6, 4.10, 4.11_

  - [x] 6.2 Add the server-side PDF adapter to `src/lib/pdf-extract.ts`
    - Add the `unpdf` dependency (serverless pdf.js); stream page by page into the `buildPaperText` core; HTML Original_Files become page 1 through the existing reader text extraction
    - Corrupt or password-protected PDFs throw a typed "could not be processed" error
    - _Requirements: 5.4, 5.6, 5.8, 5.10_

  - [x] 6.3 Write unit tests for the PDF adapter
    - A 2-page fixture PDF yields two pages of blocks; a page without a text layer is not extractable; a corrupt file raises the typed error
    - _Requirements: 5.4, 5.6, 5.10_

  - [x] 6.4 Add the Scholarly_Registry client for the library
    - Extend the OpenAlex client in `src/lib/ai/web-search.ts` (or a thin `src/lib/registry.ts` over it) with an injectable `fetch`: DOI lookup and Library_Search (15-second timeout, at most 25 results with open-access flag), title search, open-access full-text location, and the verification fetch (10 seconds, 3 attempts)
    - Typed results distinguish no record, unavailable and timeout
    - _Requirements: 2.3, 2.6, 2.11, 2.12, 7.1, 7.9, 7.11_

  - [x] 6.5 Add library passages to the project search index
    - Add a `library` variant to `ChunkSource` and functions in `src/lib/ai/search-index.ts` to index an entry's highest Paper_Text version for a project (`key = lib:<entryId>:v<version>:<start>`), remove by key prefix, and replace on a new version; a failed index write leaves no partial set
    - _Requirements: 18.1, 18.2, 18.8, 18.9_

  - [x] 6.6 Create the Pipeline_Stage functions in `src/lib/ingestion.ts`
    - `ingesting`: obtain bytes (upload, URL fetch, or open-access lookup for DOI/search/import entries), SHA-256 duplicate check, Library_Limit check, store the Original_File before `processing`; no file obtained → Content_State `metadata-only`, `metadataOnlyRecord`, job `succeeded`
    - `processing`: new Paper_Text version, Dimensions `pending`, not-extractable page notes and >400-page note
    - `metadata`: read title/authors/DOI from the content; DOI duplicate → reuse the existing entry (attach the file to a metadata-only match under the Library_Limit) and drop the incoming entry and job
    - `verifying`: the verifier of task 4.5 with the registry client (DOI fetch, or title lookup needing exactly one match); unreachable after 3 attempts → `unverified` and continue
    - `extracting`: skipped for metadata-only entries with zero charge; calls an injectable extractor (no-op that leaves Dimensions `pending` until task 12.5)
    - `indexing`: index passages for every `accepted` inclusion of the entry
    - Every stage is runtime-agnostic and receives `sql`, `blobs`, `fetch` and clock through parameters
    - _Requirements: 2.8, 2.11, 3.1, 3.2, 3.6, 4.5, 5.1, 5.5, 5.9, 5.10, 6.1, 6.3, 6.4, 7.1, 7.2, 7.3, 7.4, 7.5, 7.8, 7.9, 7.11, 11.3, 18.8, 18.9_

  - [x] 6.7 Add the runner tick to `src/lib/ingestion.ts`
    - `runTick({ sql, blobs, fetch, now, owner })`: sweep stalled jobs, claim one job, run exactly one stage not in `stageDone`, persist progress and `stageStartedAt`, release or renew the lease; a thrown stage error records the failed stage and a plain-language reason with no stack trace and keeps completed results
    - _Requirements: 4.1, 4.5, 4.6, 4.8, 4.10_

  - [x] 6.8 Write property test for ingestion resume
    - **Property 36: Ingestion resume preserves completed stages**
    - Generate jobs failing at random stages; retry; assert no completed stage re-runs and the Original_File and Paper_Text versions are unchanged
    - **Validates: Requirements 4.6, 4.10**

  - [x] 6.9 Write property test for cross-runtime determinism
    - **Property 37: Pipeline is deterministic across runtimes**
    - Run the same generated inputs through `sqliteSql` and the D1-shaped fake in `src/lib/__tests__/memory-sql.ts`/`d1.test.ts` with `memoryBlobStore`; assert identical stage sequences, job status and Content_State
    - **Validates: Requirements 4.8, 1.11**

  - [x] 6.10 Wire the runner into both runtimes
    - `server.ts`: an in-process `setInterval` calling `runTick`
    - `src/worker.ts`: a `scheduled` handler running ticks until no job is claimable or the time budget ends; add a one-minute Cron Trigger to `wrangler.jsonc`
    - `src/lib/app.ts`: accept a `scheduleTick` option (Workers: `ctx.waitUntil(runTick(...))`; Node: no-op, the interval picks the job up) used by Entry_Point routes
    - _Requirements: 1.11, 4.1, 4.8_

  - [x] 6.11 Write integration tests for the runner
    - Two concurrent runners never claim the same job; a stage stalled past 15 minutes and an expired lease are both swept to `failed` "interrupted"; a DOI entry with no open full text ends `metadata-only` and `succeeded`; retry of a non-failed job is refused
    - _Requirements: 2.11, 4.10, 4.11, 6.1_

- [x] 7. Checkpoint: ingestion
  - Run `npm run test:run` and `npm run typecheck`. Ensure all tests pass, ask the user if questions arise.

- [x] 8. API routes and Entry_Points (D9)
  - [x] 8.1 Create `src/lib/library-api.ts` and mount it in `src/lib/app.ts` behind `requireUser`
    - `GET /api/library/entries` (summaries with Content_State, job status, stage, created time), `GET /api/library/entries/:id` (metadata, verification, dimensions, inclusions with project names, page notes), `GET …/:id/original` (bytes with stored media type), `GET …/:id/text?version=`, `DELETE …/:id`
    - Missing and foreign objects return the identical 404 body
    - _Requirements: 1.3, 1.4, 1.7, 1.8, 1.13, 4.2, 4.3, 5.3, 5.11, 10.7, 10.8_

  - [x] 8.2 Write property test for ownership
    - **Property 34: Ownership returns not-found and never mutates**
    - Generate two users and random objects of each kind (entry, original, Paper_Text, item, inclusion); assert requests by the non-owner return the same response as a random missing id and leave the store unchanged
    - **Validates: Requirements 1.3, 1.4, 5.11**

  - [x] 8.3 Add `POST /api/library/entries` for file, DOI, URL and search-result Entry_Points
    - File: 1 byte to 26,214,400 bytes starting with `%PDF-` regardless of extension; otherwise reject naming PDF and 25 MB
    - DOI: `isDoiShape`, registry lookup (15 s), metadata stored; URL: ≤2,048 chars, http(s), fetched through the reader's public-address checks with 30 s timeout and 25 MB limit, HTML or PDF only; each rejection names its reason and creates nothing
    - Duplicates by SHA-256 or Normalised_DOI reuse the existing entry and return a notice with its title and id; Library_Limit refusals state the number
    - With a `projectId`, ensure exactly one `accepted` inclusion (Origin `researcher`, existing Origin kept)
    - Write entry and `queued` job in one batch, call `scheduleTick`, and return without running a stage
    - _Requirements: 1.9, 1.10, 2.1, 2.2, 2.3, 2.4, 2.5, 2.7, 2.9, 2.12, 3.1, 3.2, 3.3, 3.6, 3.8, 4.1, 16.2_

  - [x] 8.4 Write property test for the PDF upload gate
    - **Property 35: PDF upload gating predicate**
    - Generate byte arrays around the size limits with and without the `%PDF-` signature; assert acceptance if and only if both hold, and that a rejection leaves entries, inclusions and jobs unchanged
    - **Validates: Requirements 2.1, 2.2**

  - [x] 8.5 Write unit tests for Entry_Point rejections and notices
    - Each DOI/URL rejection reason, registry-unavailable message, duplicate notice content, response returned before any stage runs
    - _Requirements: 2.5, 2.12, 3.3, 4.1_

  - [x] 8.6 Add attach, verification, metadata, quality and job routes
    - `POST …/:id/attach` (metadata-only entries only; PDF gate and Library_Limit; same id, metadata and inclusions; Content_State `processing`; new job)
    - `POST …/:id/verify` (new registry request, replaces record and status, keeps Researcher_Set_Values); `PUT …/:id/metadata` (stores a Researcher_Set_Value and re-compares against the stored record without a registry request)
    - `PUT …/:id/quality` (values `high|moderate|low|not-assessed`, otherwise rejected with prior value kept)
    - `GET /api/library/jobs?ids=` and `POST /api/library/jobs/:id/retry` (refused with "already in progress or finished" unless `failed`)
    - _Requirements: 2.10, 4.3, 4.6, 4.11, 6.7, 7.6, 7.7, 7.10, 16.3, 16.6, 16.8_

  - [x] 8.7 Add reference import and export routes
    - `POST /api/library/reference-import`: name and limit checks reject the whole file; each readable reference becomes an `import`-origin `metadata-only` entry (DOI matches, including repeats within the file, count as matched); jobs queued only for references with a DOI; return added, matched, skipped (with position, line, reason) and, if stopped early, the first unprocessed position
    - `POST /api/library/reference-export`: 1 to 2,000 entry ids in list order, `.bib` or `.ris`, including metadata-only entries; otherwise refuse with the 1–2,000 message
    - With a `projectId`, inclusions get Origin `import`
    - _Requirements: 2.8, 2.9, 2.13, 3.3, 8.3, 8.7, 8.9, 8.10, 8.11_

  - [x] 8.8 Write property test for import counts
    - **Property 10: Reference import counts partition the file**
    - Generate Reference_Files mixing new, duplicate-DOI (within the file and against the library) and unreadable entries; assert added + matched + skipped equals the entry count
    - **Validates: Requirements 8.3**

  - [x] 8.9 Add `GET /api/library/search`
    - Query of 1 to 300 characters; at most 25 results with title, authors, year, container and open-access flag; empty-result and registry-unavailable responses
    - _Requirements: 2.6, 2.12_

  - [x] 8.10 Add inclusion and duplicate routes
    - `GET/POST/PUT /api/projects/:pid/inclusions` (list, include, accept/reject candidate, set relevance); accepting a metadata-only candidate starts a full-text job; a status change to or from `accepted` adds or removes the project's library passages from the search index with a per-inclusion retry on failure
    - Duplicate flags in the entry list and `POST /api/library/duplicates/dismiss`
    - _Requirements: 1.5, 1.12, 3.4, 3.7, 15.5, 15.6, 15.12, 16.4, 16.7, 16.8, 18.1, 18.2, 18.9_

  - [x] 8.11 Add Evidence_Item routes
    - Manual item creation from a Source_Reader selection (`stated`, researcher Extracted_Provenance, anchor validated), accept, reject, edit, mark verified, accept-all, undo accept-all, set Dimension_State; anchorless or non-matching items rejected with the matching message
    - _Requirements: 10.4, 10.6, 11.10, 12.2, 12.3, 12.4, 12.5, 12.6, 12.7, 12.8, 12.11, 12.12, 12.13_

  - [x] 8.12 Write route tests for evidence items and inclusions
    - Empty-text edit and bad anchor rejected with prior values kept; failed write returns an error with previous values; including twice is idempotent; invalid relevance value rejected
    - _Requirements: 1.12, 12.11, 12.13, 16.8_

- [x] 9. Checkpoint: API
  - Run `npm run test:run` and `npm run typecheck`. Ensure all tests pass, ask the user if questions arise.

- [ ] 10. M1 rules in the shared engine (D7)
  - [x] 10.1 Extend `src/data/model/rules.ts`
    - Add the seven M1 ids to `RULE_IDS`; add optional `GraphView.library` (`inclusions: Map<entryId, status>`, `entries: Map<entryId, Set<version>>`); export `OBSERVATION_ONLY_RULES = { 'finding-unsourced', 'objective-without-evidence' }`
    - _Requirements: 14.1, 14.9_

  - [ ] 10.2 Create `src/data/rules/evidenceM1.ts` and register the rules in `src/data/rules/index.ts`
    - `evidence-edge-unanchored`, `source-unresolved`, `anchor-unresolved`, `interpretation-underived`, `theme-without-evidence`, `finding-unsourced`, `objective-without-evidence`, each version 1, pure, reading endpoints through `orient()`, one issue per subject; rules needing `library` return nothing when it is absent
    - `extracted-from` counts toward `finding-unsourced` but not `finding-dangling` (adjust `src/data/rules/evidence.ts`); `contradicts` counts for `theme-without-evidence` and stays out of `conclusion-unbacked` and other backing checks
    - _Requirements: 9.14, 10.15, 14.1, 14.2, 14.3, 14.4, 14.5, 14.6, 14.7, 14.8, 14.10, 14.11, 14.15, 14.16_

  - [ ] 10.3 Write property test for rule-engine parity
    - **Property 24: Rule-engine parity across callers**
    - Generate GraphViews with the `library` field; run the engine through the client badge path and the server gap-check path; assert equal issue sets matched on `ruleId`, `ruleVersion`, `nodeIds` and `edgeIds`
    - **Validates: Requirements 14.12**

  - [ ] 10.4 Write property test for M0 canvases
    - **Property 25: M0 canvases raise no M1 badges and the same M0 issues**
    - **Validates: Requirements 14.13**

  - [ ] 10.5 Write property test for one issue per subject and clearing
    - **Property 26: One issue per rule per subject, cleared when fixed**
    - **Validates: Requirements 14.16**

  - [ ] 10.6 Write unit tests for each M1 rule
    - One firing and one non-firing example per rule, including a Source→Theme connector drawn in either direction and a deleted entry/version for `anchor-unresolved`
    - _Requirements: 14.2, 14.3, 14.4, 14.5, 14.6, 14.7, 14.8, 14.10, 14.11, 14.15_

  - [ ] 10.7 Wire `graph.library` on the client
    - Create `src/library/api.ts` and `src/library/useLibraryStore.ts` (zustand) holding entries, job status, Content_State, and the current project's inclusions and entry→versions map
    - Build `graph.library` from that store in the existing `runRules`/`issuesByNode` cache; card and connector badge code filters `OBSERVATION_ONLY_RULES`; recompute when an inclusion status changes or an entry is deleted
    - _Requirements: 14.9, 14.12, 14.13, 14.17_

  - [ ] 10.8 Wire `graph.library` on the server
    - Extend `loadProject` in `src/lib/app.ts` to attach the same `library` map read from the Library_Store for the user and project before the gap check
    - _Requirements: 14.12_

  - [ ] 10.9 Write property test for migration and the Observation-only rules
    - **Property 33: Migration preserves issues and keeps the two rules off badges**
    - Generate canvases below version 3; assert equal issue sets before and after migration and no `finding-unsourced` or `objective-without-evidence` issue in the badge output
    - **Validates: Requirements 19.8**

- [ ] 11. Checkpoint: rules
  - Run `npm run test:run` and `npm run typecheck`. Ensure all tests pass, ask the user if questions arise.

- [ ] 12. AI features: `ai.extract`, `ai.discover`, `ai.observe` (D8)
  - [ ] 12.1 Add request and output schemas to `src/lib/ai/contracts.ts`
    - `extractOutputSchema` (per-dimension `state?`, `reason?` ≤300 chars, `items?` with text, Item_Kind, Confidence, variable role, `derivesFrom`, anchor `{ version, page, start, end, quote }`), `discoverOutputSchema` (work refs + reason ≤500 chars naming cards used), `observeOutputSchema` (observation text, cited anchors, optional theme cards and connectors)
    - _Requirements: 11.1, 11.5, 15.2, 17.5_

  - [ ] 12.2 Create the extractor output validator in `src/lib/ai/extract-validate.ts`
    - Discard items whose anchor names a version other than the entry's highest or fails `resolveAnchor`; discard `interpretation` items naming no stored, non-rejected, non-discarded `stated` item; discard duplicates of existing items (text + version + page + offsets); ignore a proposed `absent`/`not-extractable`/`not-applicable` state for a Dimension that already holds items or was set by the Researcher
    - _Requirements: 11.6, 11.7, 11.13, 11.17, 12.9, 12.10_

  - [ ] 12.3 Write property test for anchor-validation discard
    - **Property 14: Extractor discards items failing anchor validation**
    - **Validates: Requirements 11.6**

  - [ ] 12.4 Write property test for unrooted interpretations
    - **Property 15: Extractor discards unrooted interpretations**
    - **Validates: Requirements 11.7**

  - [ ] 12.5 Implement `extractEvidence` and `POST /api/ai/extract`, and plug it into the `extracting` stage
    - `features.ts`: send Paper_Text page by page as numbered untrusted blocks with offset bases, stating that instruction-like text is content; one entry per request
    - `routes.ts`: `prepare(res, 'ai.extract', role)` plan and allowance check, `runFeature` time limit and one-action usage; surviving items stored as `candidate` with Extracted_Provenance naming `ai.extract` and the model
    - `ingestion.ts`: replace the no-op extractor; metadata-only entries send nothing and charge zero (including batch starts); plan refusal or zero allowance leaves Dimensions `pending`; a failed or unparseable response leaves Dimensions `pending`, keeps stored items, and continues the job
    - _Requirements: 6.4, 11.4, 11.5, 11.9, 11.11, 11.12, 11.13, 11.15, 12.9, 12.10_

  - [ ] 12.6 Write integration tests for `ai.extract` with a mocked model
    - Injection text in the paper stays in the untrusted block; metadata-only entries charge zero; a failed model call leaves Dimensions `pending` and the job `succeeded`; a re-run keeps existing items and adds new candidates
    - _Requirements: 6.4, 11.9, 11.12, 11.15, 12.9, 12.10_

  - [ ] 12.7 Implement `discoverLiterature` and `POST /api/ai/discover`
    - Pro-gated; requires a topic, problem, objective or research-question card; queries the registry (30 s); proposes ≤10 works only from that response with metadata copied unchanged; skips works already included in the project; links to an existing entry by Normalised_DOI or creates a `metadata-only`, `ai`-origin entry; inclusions `candidate`, Origin `ai`, relevance `not-assessed`, plain-text reason
    - _Requirements: 3.8, 15.1, 15.2, 15.3, 15.7, 15.10, 15.11, 16.2, 16.7_

  - [ ] 12.8 Write integration tests for `ai.discover` with a mocked model and registry
    - Works the response does not contain are dropped; already-included works are skipped; plan refusal and registry failure create nothing
    - _Requirements: 15.3, 15.7, 15.10, 15.11_

  - [ ] 12.9 Implement `observeProject`, `POST /api/ai/observe` and observation dismissal
    - Pro-gated; sends at most 20 passages from accepted/verified items of accepted inclusions; returns proposals only (nothing stored as computed agreement)
    - Pure `dropUncitedObservations(observations, evidenceState)` removes citations that are not anchors of accepted/verified items of accepted inclusions and drops observations left with none
    - `GET/POST /api/projects/:pid/observations/dismiss` storing key + fingerprint in `dismissed_observation`
    - _Requirements: 17.5, 17.6, 17.8, 17.9, 17.10, 17.11, 17.12, 18.6_

  - [ ] 12.10 Write property test for AI Observation citation dropping
    - **Property 27: AI Observation citation dropping**
    - **Validates: Requirements 17.6**

  - [ ] 12.11 Extend AI citations, context and the proposal cleaner
    - `src/lib/ai/citations.ts`: refs resolving to library passages become `[[anchor:…]]` markers with entry id, version, page, offsets and quote; refs not in the index are dropped
    - `src/lib/ai/project-content.ts`: other features send at most 20 plain-text untrusted passages with their anchors
    - `cleanSuggestions`/`keptRelation`: keep the M0 drop and `related-to` downgrade; also drop proposed Source_Cards without an accepted inclusion and Evidence_Relations whose anchor is not in the project index
    - _Requirements: 18.3, 18.4, 18.5, 18.6, 18.7, 18.10_

  - [ ] 12.12 Write property test for AI answer citations
    - **Property 28: AI answer citations resolve or are dropped**
    - **Validates: Requirements 18.3, 18.4**

  - [ ] 12.13 Write unit tests for the proposal cleaner gate
    - A disallowed `supports` pair downgrades to `related-to`; a Source_Card for a candidate inclusion is dropped; an Evidence_Relation with an unindexed anchor is dropped
    - _Requirements: 18.7, 18.10_

- [ ] 13. Checkpoint: AI features
  - Run `npm run test:run` and `npm run typecheck`. Ensure all tests pass, ask the user if questions arise.

- [ ] 14. UI
  - [ ] 14.1 Create the Library_View screen in `src/library/LibraryView.tsx` and add it to the app navigation
    - Entry list with Origin, Content_State labels ("Reference only, no text" plus attach action), job status, stage, creation time to the minute in local time, failure stage and reason, Source_Quality, and each inclusion's project, status and relevance
    - Poll entries and jobs every ~3 s while any shown job is `queued`/`running`; update rows in place without moving focus, selection or panels; never block the canvas or documents
    - _Requirements: 4.2, 4.3, 4.4, 4.5, 4.7, 4.9, 6.2, 6.6, 15.8, 16.5_

  - [ ] 14.2 Add Entry_Point controls to the Library_View
    - Upload, DOI, URL, Library_Search results with add buttons, BibTeX/RIS import with the added/matched/skipped report (entry text rendered as plain text), export with selection; show every rejection, limit, registry-unavailable and duplicate notice (with open control) from the API
    - _Requirements: 1.9, 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.12, 2.13, 3.3, 8.2, 8.3, 8.9, 8.10, 8.11_

  - [ ] 14.3 Add the entry detail view
    - Metadata edit, mismatch values side by side with a choice, verification retry, page notes with the OCR notice
    - Eleven Dimensions with states; candidates labelled as AI proposals with Accept, Edit, Reject; Confidence labels; mark as checked; accept-all with undo; Dimension_State control; AI extraction action shown unavailable for metadata-only entries
    - Quality and relevance selectors, suspected-duplicate flags with "not duplicates", candidate inclusion accept/reject, delete confirmation naming including projects (cancel changes nothing; failure keeps the entry listed with an error)
    - Failed writes re-show the stored values
    - _Requirements: 1.7, 1.13, 3.4, 3.7, 5.6, 6.2, 6.7, 7.6, 7.7, 7.10, 11.8, 12.1, 12.2, 12.3, 12.4, 12.5, 12.7, 12.8, 12.13, 15.5, 15.6, 16.3, 16.4, 16.6_

  - [ ] 14.4 Write component tests for the Library_View
    - Delete confirmation lists projects or says none include it; candidate items show the AI-proposal label and actions; Confidence label text; metadata-only label and attach action
    - _Requirements: 1.7, 6.2, 11.8, 12.1_

  - [ ] 14.5 Add Paper_Text mode to `src/layout/SourceReader.tsx`
    - Render a stored Paper_Text version named by an anchor (even if newer exists), scroll to the page, highlight exactly `[start, end)`; "no longer available" with the stored quote for a deleted entry or missing version
    - Selection actions: "Extract as → Dimension" (manual `stated` item) and the existing Finding extract, which also adds the `finding` Evidence_Card for an accepted inclusion
    - _Requirements: 10.7, 10.8, 10.9, 11.10, 13.11, 13.14_

  - [ ] 14.6 Add card styles and the Source_Card inspector in `src/nodes/`
    - `source`, `theme`, `interpretation` styles; Source_Card shows title/authors/year, Verification_Status, Content_State label ("Reference only" while metadata-only), Source_Quality and the project's Source_Relevance from `useLibraryStore`, updating without reload
    - Inspector lists all eleven Dimensions with states and the placeable accepted/verified items not yet on the canvas; candidate or rejected inclusions offer no placement
    - New Theme_Cards get `researcher` Provenance
    - _Requirements: 6.5, 6.6, 13.6, 13.7, 13.8, 13.10, 15.4, 15.9_

  - [ ] 14.7 Add placement actions to `canvasActions`
    - Place entry: one Source_Card with `libraryEntryId` and `citationFromMetadata`; existing card is selected instead
    - Place finding/variable item: Evidence_Card with Extracted_Provenance plus an `extracted-from` connector to the Source_Card (adding the Source_Card if missing); place interpretation: Interpretation_Card with `derived-from` to each named finding card (refused if a named item is candidate or rejected); existing cards are selected
    - Every placement is one undo step and leaves Library_Store records unchanged
    - _Requirements: 9.11, 13.1, 13.2, 13.3, 13.4, 13.5, 13.9, 13.10, 13.12, 13.13_

  - [ ] 14.8 Write property test for placement idempotence
    - **Property 22: Canvas placement is idempotent**
    - **Validates: Requirements 13.2, 13.12**

  - [ ] 14.9 Write property test for placement undo/redo
    - **Property 23: Canvas placement is one undo/redo step**
    - **Validates: Requirements 13.9**

  - [ ] 14.10 Add the Passage_Prompt
    - When a Source_Card connector is given or changed to `supports`, `contradicts` or `notes-limitation` without an anchor, offer "select a passage" (opens the Source_Reader and stores the selection as an anchor against the shown version) or "pick an Evidence_Item" (copies that item's anchor); closing keeps the connector unanchored
    - _Requirements: 10.10, 10.11, 10.12, 10.13_

  - [ ] 14.11 Write unit tests for the Passage_Prompt flows
    - Selection stores a resolving anchor; picking an item copies its anchor; closing leaves the connector unchanged and flagged by `evidence-edge-unanchored`
    - _Requirements: 10.10, 10.11, 10.12, 10.13_

  - [ ] 14.12 Create the Observations_Panel in `src/observations/`
    - Opens only from its control; closed control shows the Current_Observation count (hidden at zero); lists deterministic Observations including the two Observation-only rules, contradiction entries with both titles, the incomplete-citation list, and AI Observations (Pro control or Pro-required label; error message on failure or 60 s timeout); dismissals persist per project and return when the fingerprint changes
    - _Requirements: 14.9, 14.14, 17.1, 17.2, 17.3, 17.4, 17.5, 17.8, 17.10, 17.11, 17.12_

  - [ ] 14.13 Extend `src/data/aiProposals.ts` for `ai.observe` ghost proposals
    - Ghost Theme_Cards and connectors carrying Passage_Anchors; accepting stamps `ai` provenance with `ai.observe`; proposals whose endpoint card or item no longer exists are not added and the panel says so
    - _Requirements: 17.7, 17.13, 18.7_

  - [ ] 14.14 Write unit tests for the ghost proposal extension
    - Accept adds cards and connectors with anchors in one step; a stale endpoint is skipped
    - _Requirements: 17.7, 17.13_

  - [ ] 14.15 Add the paper-suggestions control for `ai.discover`
    - In the project workspace: Pro-gated button, reasons for a missing topic/problem/objective/research-question card or registry failure, results shown as candidate inclusions in the Library_View for accept or reject
    - _Requirements: 15.1, 15.4, 15.5, 15.6, 15.10, 15.11_

- [ ] 15. Checkpoint: UI
  - Run `npm run test:run`, `npm run typecheck` and `npm run lint`. Ensure all tests pass, ask the user if questions arise.

- [ ] 16. Exit check (Requirement 20)
  - [ ] 16.1 Add server-side e2e mocks and fixtures
    - An `E2E_MOCKS=1` switch in `server.ts` (set in `playwright.config.ts`, like `DEV_MAILBOX`) that injects a fixed Scholarly_Registry `fetch` and a fixed `buildModel`, so no real external request is made
    - Fixtures in `e2e/fixtures/`: a 2-page PDF with a text layer whose DOI the registry mock verifies, and a 1-reference BibTeX file whose full text the mock reports as not accessible
    - _Requirements: 20.1_

  - [ ] 16.2 Record the version 2 canvas fixture baseline
    - Add `e2e/fixtures/v2-canvas.json` and generate `e2e/fixtures/v2-canvas.baseline.json` (node ids, connector ids, card badge rule ids) by running the M0 engine at commit `39e8fec` in a `git worktree`, so the baseline predates M1
    - _Requirements: 20.11_

  - [ ] 16.3 Write `e2e/evidence-library.spec.ts`
    - Upload from inside a project → processing → full-text and verified; findings with highlighted anchors; accept one finding and place entry and finding; Theme_Card with an unanchored `supports` connector shows `evidence-edge-unanchored`, then anchoring via passage selection clears it; BibTeX import yields 1 metadata-only entry; reload keeps everything; a second project includes the entry from the Library_View with 1 `accepted` inclusion
    - _Requirements: 20.1, 20.2, 20.3, 20.4, 20.5, 20.6, 20.7, 20.8, 20.9_

  - [ ] 16.4 Write the v2 fixture e2e check
    - Open the v2 fixture on the M1 build; assert the baseline node ids, connector ids and card badge rule ids, and no `finding-unsourced` or `objective-without-evidence` badge
    - _Requirements: 19.8, 20.11_

  - [ ] 16.5 Run the exit-check spec in CI with the existing suites
    - Update `.github/workflows/ci.yml` if needed so unit tests, existing e2e specs and the exit-check spec run in the same CI job
    - _Requirements: 20.10_

- [ ] 17. Final checkpoint
  - Run `npm run test:run`, `npm run typecheck` and `npm run e2e`. Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional test tasks and can be skipped for a faster MVP; core implementation tasks are never optional.
- Every one of the design's 37 Correctness Properties has its own property-test sub-task, placed next to the code it checks, with at least 100 `fast-check` runs and the tag `// Feature: evidence-library, Property N: <text>`.
- Store-level properties run against the in-memory/SQLite `Sql` and `memoryBlobStore` already used in tests.
- Logging decisions D1–D10 under "Milestone 1 — design decisions" in `.agents/tasks/product-decisions.md` §11 is a documentation step outside this coding plan.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2"] },
    { "id": 1, "tasks": ["1.3", "1.5"] },
    { "id": 2, "tasks": ["1.4", "1.6"] },
    { "id": 3, "tasks": ["1.7", "1.8", "1.9"] },
    { "id": 4, "tasks": ["1.10", "1.11", "1.12", "1.13", "1.14", "3.1", "3.2"] },
    { "id": 5, "tasks": ["3.3"] },
    { "id": 6, "tasks": ["3.4", "3.5"] },
    { "id": 7, "tasks": ["3.6", "3.7"] },
    { "id": 8, "tasks": ["3.8", "3.9", "4.1", "4.5", "4.9", "4.11", "4.15", "4.18", "4.20"] },
    { "id": 9, "tasks": ["4.2", "4.3", "4.6", "4.7", "4.8", "4.10", "4.12", "4.13", "4.14", "4.16", "4.17", "4.19", "4.21", "4.22"] },
    { "id": 10, "tasks": ["4.4", "4.23"] },
    { "id": 11, "tasks": ["4.24", "4.25", "4.26", "6.1", "6.2", "6.4", "6.5"] },
    { "id": 12, "tasks": ["6.3", "6.6"] },
    { "id": 13, "tasks": ["6.7"] },
    { "id": 14, "tasks": ["6.8", "6.9", "6.10"] },
    { "id": 15, "tasks": ["6.11", "8.1"] },
    { "id": 16, "tasks": ["8.2", "8.3"] },
    { "id": 17, "tasks": ["8.4", "8.5", "8.6"] },
    { "id": 18, "tasks": ["8.7"] },
    { "id": 19, "tasks": ["8.8", "8.9"] },
    { "id": 20, "tasks": ["8.10"] },
    { "id": 21, "tasks": ["8.11"] },
    { "id": 22, "tasks": ["8.12", "10.1"] },
    { "id": 23, "tasks": ["10.2"] },
    { "id": 24, "tasks": ["10.3", "10.4", "10.5", "10.6", "10.7", "10.8"] },
    { "id": 25, "tasks": ["10.9", "12.1"] },
    { "id": 26, "tasks": ["12.2"] },
    { "id": 27, "tasks": ["12.3", "12.4", "12.5"] },
    { "id": 28, "tasks": ["12.6", "12.7"] },
    { "id": 29, "tasks": ["12.8", "12.9"] },
    { "id": 30, "tasks": ["12.10", "12.11"] },
    { "id": 31, "tasks": ["12.12", "12.13", "14.1"] },
    { "id": 32, "tasks": ["14.2", "14.5", "14.6"] },
    { "id": 33, "tasks": ["14.3", "14.7"] },
    { "id": 34, "tasks": ["14.4", "14.8", "14.9", "14.10", "14.13"] },
    { "id": 35, "tasks": ["14.11", "14.12", "14.14"] },
    { "id": 36, "tasks": ["14.15", "16.1", "16.2"] },
    { "id": 37, "tasks": ["16.3", "16.4", "16.5"] }
  ]
}
```
