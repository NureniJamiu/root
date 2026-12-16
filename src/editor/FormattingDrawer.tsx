/**
 * `FormattingDrawer` — institutional formatting profile upload, candidate rule
 * review/confirmation (§0.3, §9g), and live deterministic document validation
 * (§0.2).
 */

import type { JSONContent } from '@tiptap/core';
import { useEffect, useMemo, useRef, useState } from 'react';

import { useCanvasStore } from '../data';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { CITATION_STYLES } from '../lib/citation';
import type { CitationStyle, PublicationMetadataInput } from '../lib/citation';
import {
  createFormattingProfileApi,
  deleteFormattingProfileApi,
  fetchFormattingProfiles,
  updateFormattingProfileApi,
  uploadGuidelinesPdfApi,
} from '../lib/formatting-api';
import { useLibraryStore } from '../library';
import { emitSaveError } from '../persistence';

import type { LibraryCitationEntry } from './export/notes';
import { FORMATTING_FONTS, FORMATTING_PRESETS } from './formattingProfile';
import type { FormattingFontFamily, FormattingProfile, FormattingRules } from './formattingProfile';
import type { DocumentStructure } from './structure';
import { validateDocumentFormatting } from './validateDocument';

export interface FormattingDrawerProps {
  readonly projectId: string;
  readonly content: JSONContent;
  readonly structure: DocumentStructure;
  readonly activeProfile: FormattingProfile | null;
  readonly onSelectProfile: (profile: FormattingProfile | null) => void;
  readonly onClose: () => void;
}

export function FormattingDrawer({
  projectId,
  content,
  structure,
  activeProfile,
  onSelectProfile,
  onClose,
}: FormattingDrawerProps): JSX.Element {
  const [profiles, setProfiles] = useState<FormattingProfile[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(structure.formattingProfileId ?? activeProfile?.id ?? null);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [pendingRemove, setPendingRemove] = useState<FormattingProfile | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const canvas = useCanvasStore((s) => s.canvas);
  const libEntries = useLibraryStore((s) => s.entries);
  const inclusions = useLibraryStore((s) => (projectId ? s.inclusionsByProject[projectId] : undefined));

  const ideasMap = useMemo(() => new Map(canvas.nodes.map((n) => [n.id, n])), [canvas.nodes]);
  const libraryMap = useMemo(() => {
    const accepted = new Set<string>();
    for (const inc of inclusions ?? []) {
      if (inc.status === 'accepted') accepted.add(inc.entryId);
    }
    return new Map<string, LibraryCitationEntry>(
      libEntries
        .filter((e) => !inclusions || accepted.has(e.id))
        .map((e) => [e.id, { id: e.id, metadata: e.metadata as PublicationMetadataInput }]),
    );
  }, [inclusions, libEntries]);

  useEffect(() => {
    let cancelled = false;
    void fetchFormattingProfiles(projectId).then((list) => {
      if (cancelled) return;
      setProfiles(list);
      const match =
        list.find((p) => p.id === (structure.formattingProfileId ?? selectedId)) ?? list[0] ?? null;
      if (match) {
        setSelectedId(match.id);
        if (structure.formattingProfileId === match.id) onSelectProfile(match);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const inspected = useMemo(
    () => profiles.find((p) => p.id === selectedId) ?? activeProfile ?? null,
    [activeProfile, profiles, selectedId],
  );

  const [draftRules, setDraftRules] = useState<FormattingRules | null>(inspected?.rules ?? null);
  useEffect(() => {
    setDraftRules(inspected?.rules ?? null);
  }, [inspected?.id, inspected?.updatedAt]);

  const validationIssues = useMemo(
    () =>
      validateDocumentFormatting({
        content,
        structure,
        profile: inspected?.status === 'confirmed' ? inspected : null,
        ideas: ideasMap,
        library: libraryMap,
      }),
    [content, ideasMap, inspected, libraryMap, structure],
  );

  const handleApplyPreset = async (presetId: string): Promise<void> => {
    const preset = FORMATTING_PRESETS.find((p) => p.id === presetId);
    if (!preset || saving) return;
    setSaving(true);
    try {
      const created = await createFormattingProfileApi(projectId, {
        name: preset.name,
        status: 'confirmed',
        rules: preset.rules,
      });
      if (!created) {
        emitSaveError({ message: 'Could not save formatting profile.' });
        return;
      }
      setProfiles((prev) => [created, ...prev]);
      setSelectedId(created.id);
      onSelectProfile(created);
    } finally {
      setSaving(false);
    }
  };

  const handleUploadPdf = async (file: File): Promise<void> => {
    setUploading(true);
    try {
      const res = await uploadGuidelinesPdfApi(projectId, file);
      if (!res.ok) {
        emitSaveError({ message: res.message });
        return;
      }
      setProfiles((prev) => [res.profile, ...prev]);
      setSelectedId(res.profile.id);
      // Do NOT activate unconfirmed proposed profiles automatically (§0.3).
    } finally {
      setUploading(false);
    }
  };

  const handleConfirmOrSave = async (): Promise<void> => {
    if (!inspected || !draftRules || saving) return;
    setSaving(true);
    try {
      const updated = await updateFormattingProfileApi(projectId, inspected.id, {
        status: 'confirmed',
        rules: draftRules,
      });
      if (!updated) {
        emitSaveError({ message: 'Could not confirm formatting profile.' });
        return;
      }
      setProfiles((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
      onSelectProfile(updated);
    } finally {
      setSaving(false);
    }
  };

  const handleRemove = async (id: string): Promise<void> => {
    const ok = await deleteFormattingProfileApi(projectId, id);
    if (!ok) return;
    setProfiles((prev) => prev.filter((p) => p.id !== id));
    if (selectedId === id) setSelectedId(null);
    if (structure.formattingProfileId === id) onSelectProfile(null);
  };

  return (
    <aside
      className="border-b border-rule bg-panel px-4 py-3 max-h-[58vh] overflow-y-auto shrink-0"
      aria-label="Institutional formatting and validation"
      data-testid="formatting-drawer"
    >
      <div className="flex items-center justify-between gap-3 pb-2 border-b border-rule">
        <div>
          <span className="block font-mono text-[9.5px] uppercase tracking-[0.08em] text-accent">
            Institutional Formatting &amp; Compliance
          </span>
          <h3 className="m-0 font-serif text-[17px] font-medium text-ink-strong">
            Extract guideline rules, confirm layout, and validate structure
          </h3>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="h-7 px-2 rounded-[2px] font-mono text-[10px] text-muted hover:text-ink-strong hover:bg-sunken cursor-pointer"
          data-testid="btn-close-formatting-drawer"
        >
          Close
        </button>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={uploading}
          onClick={() => fileRef.current?.click()}
          className="h-7 px-2.5 rounded-[2px] border border-accent bg-paper font-mono text-[9.5px] text-accent hover:bg-sunken cursor-pointer disabled:opacity-50"
          data-testid="btn-upload-guidelines-pdf"
        >
          {uploading ? 'Extracting PDF…' : 'Upload guidelines PDF'}
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="application/pdf,.pdf"
          hidden
          data-testid="input-guidelines-pdf"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void handleUploadPdf(file);
          }}
        />
        {FORMATTING_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            disabled={saving}
            onClick={() => void handleApplyPreset(preset.id)}
            className="h-7 px-2.5 rounded-[2px] border border-rule-strong bg-paper font-mono text-[9.5px] text-ink hover:border-ink cursor-pointer"
            data-testid={`btn-formatting-preset-${preset.id}`}
          >
            + {preset.name}
          </button>
        ))}
      </div>

      {profiles.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          {profiles.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setSelectedId(p.id)}
              className={`h-6 px-2 rounded-[2px] font-mono text-[9.5px] border cursor-pointer ${
                selectedId === p.id
                  ? 'border-ink bg-sunken-2 text-ink-strong'
                  : 'border-rule bg-paper text-muted hover:text-ink'
              }`}
              data-testid={`btn-select-profile-${p.id}`}
            >
              {p.name} ({p.status === 'proposed' ? 'Proposed' : structure.formattingProfileId === p.id ? 'Active' : 'Confirmed'})
            </button>
          ))}
        </div>
      )}

      {inspected && draftRules && (
        <div className="mt-3 p-3 rounded-[2px] border border-rule bg-paper flex flex-col gap-3" data-testid="formatting-profile-editor">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="font-serif text-[15px] font-medium text-ink-strong">{inspected.name}</span>
              <span
                className={`font-mono text-[9px] uppercase px-1.5 py-0.5 rounded-[2px] ${
                  inspected.status === 'proposed'
                    ? 'bg-warning-soft text-warning border border-warning/30'
                    : 'bg-sunken text-accent'
                }`}
                data-testid="formatting-profile-status"
              >
                {inspected.status === 'proposed' ? 'Proposed candidate — review before applying' : 'Confirmed'}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setPendingRemove(inspected)}
              className="font-mono text-[9.5px] text-muted hover:text-danger cursor-pointer"
              data-testid="btn-delete-formatting-profile"
            >
              Remove
            </button>
          </div>

          {inspected.anchors.length > 0 && (
            <div className="p-2 rounded-[2px] bg-sunken flex flex-col gap-1" data-testid="proposed-rule-anchors">
              <span className="font-mono text-[9px] uppercase tracking-[0.06em] text-muted">
                Extracted Guideline Passages (verify against uploaded PDF)
              </span>
              {inspected.anchors.map((a, idx) => (
                <div key={idx} className="font-serif text-[12.5px] text-ink-read" data-testid="proposed-rule-anchor">
                  <span className="font-mono text-[9.5px] text-accent mr-1.5">[{a.field} · p. {a.page}]</span>
                  “{a.quote}”
                </div>
              ))}
            </div>
          )}

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-[10px]">
            <label className="flex flex-col gap-1 text-muted">
              <span>Page Size</span>
              <select
                value={draftRules.pageSize}
                onChange={(e) => setDraftRules({ ...draftRules, pageSize: e.target.value as 'A4' | 'Letter' })}
                className="h-7 px-1.5 rounded-[2px] border border-rule bg-panel text-ink"
                data-testid="input-fmt-page-size"
              >
                <option value="A4">A4</option>
                <option value="Letter">Letter</option>
              </select>
            </label>

            <label className="flex flex-col gap-1 text-muted">
              <span>Font</span>
              <select
                value={draftRules.fontFamily}
                onChange={(e) => setDraftRules({ ...draftRules, fontFamily: e.target.value as FormattingFontFamily })}
                className="h-7 px-1.5 rounded-[2px] border border-rule bg-panel text-ink"
                data-testid="input-fmt-font"
              >
                {FORMATTING_FONTS.map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex flex-col gap-1 text-muted">
              <span>Body Size (pt)</span>
              <input
                type="number"
                min={9}
                max={16}
                value={draftRules.bodyFontSizePt}
                onChange={(e) => setDraftRules({ ...draftRules, bodyFontSizePt: Number(e.target.value) || 12 })}
                className="h-7 px-2 rounded-[2px] border border-rule bg-panel text-ink"
                data-testid="input-fmt-font-size"
              />
            </label>

            <label className="flex flex-col gap-1 text-muted">
              <span>Line Spacing</span>
              <select
                value={String(draftRules.lineSpacing)}
                onChange={(e) => setDraftRules({ ...draftRules, lineSpacing: Number(e.target.value) })}
                className="h-7 px-1.5 rounded-[2px] border border-rule bg-panel text-ink"
                data-testid="input-fmt-line-spacing"
              >
                <option value="1">1.0 (Single)</option>
                <option value="1.15">1.15</option>
                <option value="1.5">1.5</option>
                <option value="2">2.0 (Double)</option>
              </select>
            </label>

            <label className="flex flex-col gap-1 text-muted">
              <span>Left Margin (mm)</span>
              <input
                type="number"
                min={10}
                max={80}
                value={draftRules.marginsMm.left}
                onChange={(e) =>
                  setDraftRules({
                    ...draftRules,
                    marginsMm: { ...draftRules.marginsMm, left: Number(e.target.value) || 25 },
                  })
                }
                className="h-7 px-2 rounded-[2px] border border-rule bg-panel text-ink"
                data-testid="input-fmt-margin-left"
              />
            </label>

            <label className="flex flex-col gap-1 text-muted">
              <span>Other Margins (mm)</span>
              <input
                type="number"
                min={10}
                max={80}
                value={draftRules.marginsMm.top}
                onChange={(e) => {
                  const v = Number(e.target.value) || 25;
                  setDraftRules({
                    ...draftRules,
                    marginsMm: { ...draftRules.marginsMm, top: v, right: v, bottom: v },
                  });
                }}
                className="h-7 px-2 rounded-[2px] border border-rule bg-panel text-ink"
                data-testid="input-fmt-margin-other"
              />
            </label>

            <label className="flex flex-col gap-1 text-muted">
              <span>Referencing Style</span>
              <select
                value={draftRules.citationStyle}
                onChange={(e) => setDraftRules({ ...draftRules, citationStyle: e.target.value as CitationStyle })}
                className="h-7 px-1.5 rounded-[2px] border border-rule bg-panel text-ink"
                data-testid="input-fmt-citation-style"
              >
                {CITATION_STYLES.map((s) => (
                  <option key={s.style} value={s.style}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex flex-col gap-1 text-muted">
              <span>Abstract Max Words</span>
              <input
                type="number"
                min={50}
                max={2000}
                value={draftRules.abstractMaxWords ?? ''}
                placeholder="None"
                onChange={(e) =>
                  setDraftRules({
                    ...draftRules,
                    abstractMaxWords: e.target.value === '' ? null : Number(e.target.value),
                  })
                }
                className="h-7 px-2 rounded-[2px] border border-rule bg-panel text-ink"
                data-testid="input-fmt-abstract-max"
              />
            </label>
          </div>

          <div className="flex items-center justify-end gap-2">
            {structure.formattingProfileId === inspected.id && (
              <button
                type="button"
                onClick={() => onSelectProfile(null)}
                className="h-7 px-2.5 rounded-[2px] border border-rule bg-panel font-mono text-[9.5px] text-muted hover:text-ink cursor-pointer"
                data-testid="btn-detach-formatting-profile"
              >
                Detach from document
              </button>
            )}
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleConfirmOrSave()}
              className="h-7 px-3 rounded-[2px] bg-accent text-on-accent font-mono text-[10px] hover:bg-accent-strong cursor-pointer disabled:opacity-50"
              data-testid="btn-confirm-formatting-profile"
            >
              {inspected.status === 'proposed' ? 'Confirm & Apply Profile' : 'Save & Apply to Document'}
            </button>
          </div>
        </div>
      )}

      <div className="mt-3 pt-2.5 border-t border-rule" data-testid="formatting-validation-section">
        <span className="block font-mono text-[9.5px] uppercase tracking-[0.08em] text-muted mb-1.5">
          Deterministic Compliance Check
        </span>
        {inspected?.status === 'proposed' ? (
          <p className="m-0 font-serif text-[13.5px] italic text-ink-3" data-testid="formatting-unconfirmed-notice">
            Confirm the proposed formatting profile above to activate structural and word-count validation.
          </p>
        ) : validationIssues.length === 0 ? (
          <p className="m-0 font-serif text-[14px] text-accent" data-testid="formatting-validation-clean">
            All structural, heading-hierarchy, word-count, and citation checks pass.
          </p>
        ) : (
          <ul className="m-0 p-0 list-none flex flex-col gap-1.5" data-testid="formatting-validation-list">
            {validationIssues.map((iss) => (
              <li
                key={iss.id}
                className="px-2.5 py-1.5 rounded-[2px] border border-warning/30 bg-warning-soft/40 flex flex-col gap-0.5"
                data-testid={`formatting-issue-${iss.kind}`}
              >
                <span className="font-serif text-[13.5px] font-medium text-ink-strong">{iss.label}</span>
                <span className="font-serif text-[12.5px] text-ink-read">{iss.hint}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {pendingRemove && (
        <ConfirmDialog
          testId="confirm-delete-formatting-profile"
          confirmTestId="btn-confirm-delete-formatting-profile"
          title={`Remove “${pendingRemove.name}”?`}
          description="The document will no longer use this formatting profile for validation. You can upload it again later."
          confirmLabel="Remove profile"
          onCancel={() => setPendingRemove(null)}
          onConfirm={() => {
            const id = pendingRemove.id;
            setPendingRemove(null);
            void handleRemove(id);
          }}
        />
      )}
    </aside>
  );
}
