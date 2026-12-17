# Root UI & UX Friendliness Roadmap

**Goal:** Transform Root from a technical, developer-feeling interface into a warm, approachable, and intuitive research & writing workspace—one focused step at a time.

## Core Design Principles
- **Flat, calm surfaces:** Avoid nested cards ("cards inside cards"). Use clean hairline borders (`1px`), generous whitespace, and background tint shifts (`--paper`, `--panel`, `--subtle`) to separate sections.
- **Minimal or zero shadows:** Keep the interface flat. Use shadows only minimally (if at all) for floating layers like modals or popovers where separation is strictly needed.
- **Readable, human typography:** Use a clean sans-serif (`Plus Jakarta Sans`) for all dashboard UI, canvas cards, and editor chrome. Reserve `EB Garamond` strictly for the editor's writing surface; `JetBrains Mono` is not used in the workspace.
- **Plain, friendly language:** Replace system/engineering jargon with clear human phrasing while preserving genuine research domain terms (`Methodology`, `Evidence Library`, `Research Question`, `Framework`, `Citation`, `DOI`).
- **Focused surfaces:** Move secondary states into toasts, tuck workspace extensions into the sidebar, and keep the top bar and lists uncluttered.

## Branch & Commit Rules
- **Single feature branch:** Implement all roadmap steps inside the `feat/approachable-ui` branch, landing each completed work unit as its own focused commit.
- **Descriptive, step-free commit messages:** Describe what changed directly (e.g., `feat(ui): refine typography, soften control surfaces, and unify icons`). Never reference roadmap step numbers (`step 1`, `step 2`, etc.) in branch names or commit messages.

---

## Step-by-Step Plan

### Step 1: Typography, Surface Softening & Icon Consistency (Done)
- [x] **UI Sans-Serif Font:** Load `Plus Jakarta Sans` in `index.html` and map `font-sans` to it in `tailwind.config.ts` (instead of `EB Garamond`). The dashboard body, canvas cards, drawers, and editor chrome all use sans; `EB Garamond` remains only on the editor's writing surface.
- [x] **De-monospacing Controls:** Replace `font-mono` and `font-serif` classes across the workspace with `font-sans`, including `Button.tsx`, `AppHeader.tsx`, `StructuralIndexRail.tsx`, drawers, canvas cards, and editor panels. Bump `8px–10.5px` micro-labels to `11px–11.5px`.
- [x] **Radius & Flatness:** Soften `2px–4px` sharp corners to `6px–8px` on buttons, inputs, cards, modals, drawer sections, and toasts while keeping the flat, minimal-shadow aesthetic.
- [x] **Unified Iconography:** Standardize inline SVGs across `src/layout/panelIcons.tsx`, `src/nodes/icons.tsx`, `AppHeader.tsx`, and `StructuralIndexRail.tsx` to a single consistent stroke weight (`1.5px–1.75px`) and size, adding missing icons (e.g., `History`, `Readiness`, `Methodology`).

### Step 2: Toast System Upgrade (States & Feedback) (Done)
- [x] **Typed Toasts (`src/app/Toasts.tsx`):** Extend `ToastSurface` and `showNotice` to support distinct states:
  - `loading` / `processing` (with spinner, persistent until updated or dismissed)
  - `success` (green/finding accent)
  - `warning` (amber/evidence accent)
  - `error` (red/question accent, with optional retry/reload)
  - `info` (neutral/topic accent)
- [x] **Move Inline Statuses to Toasts:** Route background actions (saving errors, ingestion queued/completed, AI generation progress/failures, exports, invites) through the upgraded toast system instead of cluttering lists and panels with persistent status banners or badges.

### Step 3: Simpler, Friendlier Wordings (Done)
- [x] **Sidebar & Documents (`StructuralIndexRail.tsx`):**
  - `"24 w"` → `"24 words"`
  - `"Set where you are with this research"` → `"Research stage"`
  - `"Cite ideas with @."` → `"Type @ to link an idea or source."`
- [x] **Readiness & Checks (`ReadinessDrawer.tsx`, `ObservationsPanel.tsx`):**
  - Clarify `Observations` vs `Readiness` naming (e.g., `"Checks"` / `"Review"`).
  - `"Actual error"` / `"Potential weakness"` / `"Needs human judgment"` → `"Missing or broken"` / `"Worth strengthening"` / `"For you to decide"`.
- [x] **Guide Popover (`AppHeader.tsx`):** Replace the two dense paragraphs of connector mechanics with a scannable, bulleted quick-start card.

### Step 4: Evidence Library Cleanup & Detail Modal (Done)
- [x] **Declutter Badges (`src/library/LibraryView.tsx`, `LibraryEntryDetail.tsx`):**
  - Audit and remove redundant `9.5px` uppercase mono badges (`contentState`, `jobStatus`, `inclusionStatus`, `origin`, `sourceQuality`, `sourceRelevance`, `reviewStatus`, `confidence`).
  - Keep at most 1–2 essential status indicators per row as clean, plain-text labels or subtle colored dots, and move transient processing/error states to **Toasts** (Step 2).
- [x] **Reduce Card Nesting:** Present library entries as clean list rows divided by hairline rules rather than heavy stacked cards.
- [x] **Modal for Paper / Evidence Details:** Replace the right-hand detail sidebar in `LibraryView.tsx` with a centered **modal popup** when an evidence item/paper is clicked, giving abstracts, extracted items, and anchors comfortable reading width without squishing the library list.

### Step 5: Sidebar Redesign for Extensions (Done)
- [x] **Compact Project Switcher (`StructuralIndexRail.tsx`):** Replace the always-expanded project list with a clean project switcher at the top + `+ New Project`.
- [x] **Workspace Extensions Navigation:** Organize the active project's tools cleanly in the sidebar:
  - **Canvas** (Research Map)
  - **Evidence Library** (moved out of the top bar)
  - **Writing** (with the active project's documents nested underneath)
  - **Data & Analysis** (dedicated extension slot)
  - **Methodology** (moved out of the top bar)
- [x] **Bottom Utility Area:** Help/Guide trigger, Settings link, and the clickable Profile trigger.

### Step 6: Dashboard Top Bar Tidyness (Done)
- [x] **Declutter `AppHeader.tsx`:** With `Library` and `Methodology` moved to the sidebar, keep the top bar focused on:
  - **Left:** Sidebar toggle (when collapsed), editable Project Title, and a subtle `Saved / Saving…` indicator (moved from `NodeInspectorRail.tsx`).
  - **Center/Right:** Focused view switcher (`Canvas | Split | Write`), `AI` assistant, `Share`, `+ Add Idea`, and `Inspector` toggle.
  - **Overflow (`···`) Menu:** Move secondary utilities (`History`, `Type filter`, `Read web page`) into a clean menu.

### Step 7: Clickable Profile, Profile Page & Settings Page (Done)
- [x] **Clickable Profile Menu (`StructuralIndexRail.tsx`):** Replace the static user card and permanent red `Sign out` button with a clickable profile row that opens a popover (`Profile`, `Settings`, `Theme`, `Sign out`).
- [x] **New Routes (`src/routing/routes.ts`, `RootRouter.tsx`):** Add `/profile` and `/settings` routes protected by `AuthGuard`.
- [x] **Profile Page:** View/edit display name, initials/avatar, email, and password/security settings.
- [x] **Settings Page:** Consolidate settings into clear tabs, properly placing **AI Settings** inside Settings:
  - **General & Appearance** (Theme, default view)
  - **AI & Models** (migrated from `AiSettingsDialog.tsx` — model selection, API keys, usage)
  - **Plan & Billing** (migrated from `BillingSection` inside `AiSettingsDialog.tsx`)

### Step 8: Secondary Polish (Canvas Overlays & Empty States) (Done)
- [x] **Stage Panel (`src/app/StagePanel.tsx`):** Soften the floating canvas overlay so it feels lightweight rather than a technical HUD. (Done)
- [x] **Friendly Empty States:** Improve empty states for new projects, empty documents, and empty library with clear next-step guidance (and a natural hook for the future learning/tutorial subdomain). (Done)
