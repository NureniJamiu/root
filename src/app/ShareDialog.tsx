/**
 * Share a project with collaborators.
 *
 * The owner can invite editors, reviewers/commenters and viewers, change an
 * existing member's role, remove people, and grant access to individual
 * documents. Invitations are email-bound and the pending list is the owner's
 * record of what has been sent.
 */

import { useEffect, useMemo, useState } from 'react';

import { Button } from '../ui/Button';
import { showError, showLoading, showSuccess, showWarning } from './Toasts';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import {
  fetchMembers,
  inviteByEmail,
  removeMember,
  replaceMemberGrants,
  revokeInvite,
  updateMemberRole,
} from '../lib/collaboration-api';
import type {
  GrantCapability,
  MemberAccessRole,
  ProjectGrantInput,
  ProjectMemberInfo,
  ProjectMembers,
} from '../lib/collaboration-api';
import { fetchDocuments } from '../lib/documents-api';
import type { DocumentSummary } from '../lib/documents-api';

export interface ShareDialogProps {
  readonly projectId: string;
  readonly onClose: () => void;
}

const ROLE_LABEL: Record<MemberAccessRole, string> = {
  editor: 'Editor',
  reviewer: 'Reviewer',
  supervisor: 'Supervisor (legacy)',
  viewer: 'Viewer',
};

const INVITE_ROLES: readonly { readonly value: MemberAccessRole; readonly label: string }[] = [
  { value: 'editor', label: 'Editor' },
  { value: 'reviewer', label: 'Reviewer' },
  { value: 'viewer', label: 'Viewer' },
];

function capabilityForRole(role: MemberAccessRole): GrantCapability {
  const allowed = allowedCapabilitiesForRole(role);
  return allowed[allowed.length - 1] ?? 'view';
}

function allowedCapabilitiesForRole(role: MemberAccessRole): readonly GrantCapability[] {
  if (role === 'editor') return ['view', 'comment', 'edit'];
  if (role === 'reviewer' || role === 'supervisor') return ['view', 'comment'];
  return ['view'];
}

/** A grant can never exceed what the member's role permits. */
function effectiveGrantCapability(role: MemberAccessRole, capability: GrantCapability): GrantCapability {
  const allowed = allowedCapabilitiesForRole(role);
  return allowed.includes(capability) ? capability : capabilityForRole(role);
}

const CAPABILITY_LABEL: Record<GrantCapability, string> = {
  view: 'Can view',
  comment: 'Can comment',
  edit: 'Can edit',
};

function roleOptionsFor(role: MemberAccessRole): readonly { readonly value: MemberAccessRole; readonly label: string }[] {
  if (role === 'supervisor') return [...INVITE_ROLES, { value: 'supervisor', label: 'Supervisor (legacy)' }];
  return INVITE_ROLES;
}

type PendingShareAction =
  | { readonly kind: 'remove'; readonly userId: string; readonly label: string }
  | { readonly kind: 'revoke'; readonly id: string; readonly label: string };

export function ShareDialog({ projectId, onClose }: ShareDialogProps): JSX.Element {
  const [data, setData] = useState<ProjectMembers | null>(null);
  const [documents, setDocuments] = useState<readonly DocumentSummary[]>([]);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<MemberAccessRole>('reviewer');
  const [scopeKind, setScopeKind] = useState<'project' | 'objects'>('project');
  const [selectedDocuments, setSelectedDocuments] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);
  const [pendingAction, setPendingAction] = useState<PendingShareAction | null>(null);

  const load = async (): Promise<void> => {
    const members = await fetchMembers(projectId);
    if (!members) {
      showError('Could not load the people on this project.', { key: 'share-load' });
      return;
    }
    setData(members);
  };

  useEffect(() => {
    let cancelled = false;
    void Promise.all([fetchMembers(projectId), fetchDocuments(projectId)]).then(([members, docs]) => {
      if (cancelled) return;
      if (!members) {
        showError('Could not load the people on this project.', { key: 'share-load' });
        return;
      }
      setData(members);
      setDocuments(docs ?? []);
    });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const grantsByMember = useMemo(() => {
    const map = new Map<string, ProjectGrantInput[]>();
    for (const grant of data?.grants ?? []) {
      const list = map.get(grant.userId) ?? [];
      list.push({
        objectKind: grant.objectKind,
        objectId: grant.objectId,
        capability: grant.capability,
      });
      map.set(grant.userId, list);
    }
    return map;
  }, [data]);

  const handleInvite = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (busy) return;
    const address = email.trim();
    if (!address) {
      showWarning('Enter the email address to invite.');
      return;
    }
    if (scopeKind === 'objects' && selectedDocuments.length === 0) {
      showWarning('Choose at least one document to share.');
      return;
    }
    setBusy(true);
    showLoading(`Sending invitation to ${address}…`, { key: 'share-invite' });
    const scope: ProjectGrantInput[] = selectedDocuments.map((objectId) => ({
      objectKind: 'document',
      objectId,
      capability: capabilityForRole(role),
    }));
    const result = await inviteByEmail(projectId, address, role, {
      scopeKind,
      ...(scopeKind === 'objects' ? { scope } : {}),
    });
    setBusy(false);
    if (!result.ok) {
      showError(result.message ?? 'Could not send the invitation.', { key: 'share-invite' });
      return;
    }
    setEmail('');
    setSelectedDocuments([]);
    setScopeKind('project');
    showSuccess(`Invitation sent to ${address}.`, { key: 'share-invite' });
    await load();
  };

  const handleRevoke = async (id: string, label: string): Promise<void> => {
    showLoading(`Revoking the invitation to ${label}…`, { key: 'share-action' });
    if (!(await revokeInvite(projectId, id))) {
      showError('Could not revoke that invitation.', { key: 'share-action' });
      return;
    }
    showSuccess(`Invitation to ${label} revoked.`, { key: 'share-action' });
    await load();
  };

  const handleRemove = async (userId: string, label: string): Promise<void> => {
    showLoading(`Removing ${label}…`, { key: 'share-action' });
    if (!(await removeMember(projectId, userId))) {
      showError('Could not remove that person.', { key: 'share-action' });
      return;
    }
    showSuccess(`${label} was removed from the project.`, { key: 'share-action' });
    await load();
  };

  const handleChangeRole = async (userId: string, nextRole: MemberAccessRole): Promise<void> => {
    showLoading('Changing that role…', { key: 'share-action' });
    const result = await updateMemberRole(projectId, userId, nextRole);
    if (!result.ok) {
      showError(result.message ?? 'Could not change that role.', { key: 'share-action' });
      return;
    }
    showSuccess(`Role changed to ${ROLE_LABEL[nextRole]}.`, { key: 'share-action' });
    await load();
  };

  const handleToggleDocumentGrant = async (
    member: ProjectMemberInfo,
    documentId: string,
    capability: GrantCapability | null,
  ): Promise<void> => {
    const existing = grantsByMember.get(member.userId) ?? [];
    const others = existing.filter(
      (grant) => !(grant.objectKind === 'document' && grant.objectId === documentId),
    );
    const next = capability
      ? [...others, { objectKind: 'document' as const, objectId: documentId, capability }]
      : others;
    showLoading('Updating document access…', { key: 'share-action' });
    const result = await replaceMemberGrants(projectId, member.userId, next);
    if (!result.ok) {
      showError(result.message ?? 'Could not update document access.', { key: 'share-action' });
      return;
    }
    showSuccess('Document access updated.', { key: 'share-action' });
    await load();
  };

  const handleChangeDocumentGrant = async (
    member: ProjectMemberInfo,
    documentId: string,
    capability: GrantCapability,
  ): Promise<void> => {
    await handleToggleDocumentGrant(member, documentId, capability);
  };

  return (
    <div
      className="root-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="share-title"
        className="root-modal-panel w-[560px] max-w-full max-h-[calc(100vh-32px)] overflow-y-auto bg-panel text-ink border border-rule-2 rounded-[8px]"
        data-testid="share-dialog"
      >
        <div className="px-6 pt-5 pb-3 flex items-start justify-between gap-4">
          <div>
            <span className="font-sans text-[12px] font-medium text-muted">Access</span>
            <h2 id="share-title" className="m-0 font-sans text-[22px] font-normal text-ink-strong">
              Share this project
            </h2>
          </div>
          <Button size="sm" variant="ghost" onClick={onClose} aria-label="Close" data-testid="share-close">
            Close
          </Button>
        </div>

        <div className="px-6 pb-6 flex flex-col gap-6">
          <p className="m-0 font-sans text-[13px] leading-[19px] text-ink-read">
            An editor can change the canvas and documents and leave feedback. A reviewer can read the project and
            comment without editing. A viewer can read only. Only the owner can manage members, exports, history or
            delete the project.
          </p>

          <form onSubmit={(e) => void handleInvite(e)} className="flex flex-col gap-3">
            <label className="font-sans text-[12px] font-medium text-muted" htmlFor="share-email">
              Invite by email
            </label>
            <div className="flex gap-2">
              <input
                id="share-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="collaborator@university.edu"
                className="flex-1 min-w-0 text-sm bg-panel text-ink placeholder:text-faint border border-rule-2 px-3 py-2 rounded-[6px] focus:border-ink-strong outline-none font-sans"
                data-testid="share-email"
              />
              <select
                value={role}
                onChange={(e) => setRole(e.target.value as MemberAccessRole)}
                aria-label="Role"
                className="h-[38px] rounded-[6px] border border-rule-2 bg-panel px-2.5 font-sans text-[12.5px] text-ink outline-none focus:border-ink-strong cursor-pointer"
                data-testid="share-role"
              >
                {INVITE_ROLES.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              <Button type="submit" size="sm" variant="primary" disabled={busy} data-testid="share-send">
                Invite
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex items-center gap-1.5 font-sans text-[12px] text-ink-read">
                <input
                  type="radio"
                  name="share-scope"
                  checked={scopeKind === 'project'}
                  onChange={() => setScopeKind('project')}
                  data-testid="share-scope-project"
                />
                Whole project
              </label>
              <label className="inline-flex items-center gap-1.5 font-sans text-[12px] text-ink-read">
                <input
                  type="radio"
                  name="share-scope"
                  checked={scopeKind === 'objects'}
                  onChange={() => setScopeKind('objects')}
                  data-testid="share-scope-objects"
                />
                Only selected documents
              </label>
            </div>
            {scopeKind === 'objects' && (
              <div
                className="rounded-[6px] border border-rule-2 p-2.5 flex flex-col gap-1.5"
                data-testid="share-invite-documents"
              >
                {documents.length === 0 ? (
                  <span className="font-sans text-[12px] text-muted">This project has no documents yet.</span>
                ) : (
                  documents.map((document) => {
                    const checked = selectedDocuments.includes(document.id);
                    return (
                      <label
                        key={document.id}
                        className="inline-flex items-center gap-2 font-sans text-[12.5px] text-ink"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setSelectedDocuments((current) =>
                              checked
                                ? current.filter((id) => id !== document.id)
                                : [...current, document.id],
                            )
                          }
                          data-testid={`share-invite-document-${document.id}`}
                        />
                        <span className="truncate">{document.title || 'Untitled document'}</span>
                        <span className="ml-auto text-[11px] text-muted">
                          {ROLE_LABEL[role]} access
                        </span>
                      </label>
                    );
                  })
                )}
              </div>
            )}
          </form>

          <section className="flex flex-col gap-2" aria-label="People with access">
            <h3 className="m-0 font-sans text-[12px] font-medium text-muted">People with access</h3>
            {!data ? (
              <p className="m-0 font-sans text-[13px] text-muted">Loading…</p>
            ) : (
              <ul className="m-0 p-0 list-none flex flex-col gap-1">
                {data.owner && (
                  <li className="flex items-center justify-between gap-2 py-1.5" data-testid="share-owner">
                    <span className="min-w-0">
                      <span className="block font-sans text-[13px] text-ink-strong truncate">
                        {data.owner.name || data.owner.email}
                      </span>
                      <span className="block font-sans text-[11.5px] text-muted truncate">{data.owner.email}</span>
                    </span>
                    <span className="font-sans text-[11.5px] font-medium text-muted">Owner</span>
                  </li>
                )}
                {data.members.map((member) => {
                  const memberGrants = (grantsByMember.get(member.userId) ?? []).filter(
                    (grant) => grant.objectKind === 'document',
                  );
                  return (
                    <li key={member.userId} className="py-1.5 border-b border-rule last:border-b-0" data-testid={`share-member-${member.userId}`}>
                      <div className="flex items-center justify-between gap-2">
                        <span className="min-w-0">
                          <span className="block font-sans text-[13px] text-ink-strong truncate">
                            {member.name || member.email}
                          </span>
                          <span className="block font-sans text-[11.5px] text-muted truncate">
                            {member.email}
                            {member.scopeKind === 'objects' ? ' · selected documents' : ' · whole project'}
                          </span>
                        </span>
                        <span className="flex items-center gap-2 shrink-0">
                          <select
                            value={member.role}
                            onChange={(e) => void handleChangeRole(member.userId, e.target.value as MemberAccessRole)}
                            aria-label={`Role for ${member.name || member.email}`}
                            className="h-7 rounded-[6px] border border-rule-2 bg-panel px-2 font-sans text-[11.5px] text-ink outline-none focus:border-ink-strong cursor-pointer"
                            data-testid={`share-member-role-${member.userId}`}
                          >
                            {roleOptionsFor(member.role).map((option) => (
                              <option key={option.value} value={option.value}>
                                {option.label}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={() =>
                              setPendingAction({
                                kind: 'remove',
                                userId: member.userId,
                                label: member.name || member.email,
                              })
                            }
                            className="font-sans text-[11.5px] font-medium text-danger hover:underline cursor-pointer"
                            data-testid={`share-remove-${member.userId}`}
                          >
                            Remove
                          </button>
                        </span>
                      </div>
                      {member.scopeKind === 'objects' && (
                        <div
                          className="mt-2 ml-3 pl-3 border-l border-rule flex flex-col gap-1.5"
                          data-testid={`share-grants-${member.userId}`}
                        >
                          <span className="font-sans text-[11px] font-medium text-muted">Document access</span>
                          {documents.length === 0 ? (
                            <span className="font-sans text-[11.5px] text-muted">No documents yet.</span>
                          ) : (
                            documents.map((document) => {
                              const grant = memberGrants.find((g) => g.objectId === document.id);
                              const capability = grant
                                ? effectiveGrantCapability(member.role, grant.capability)
                                : null;
                              return (
                                <div key={document.id} className="flex items-center gap-2">
                                  <label className="inline-flex items-center gap-2 min-w-0 flex-1 font-sans text-[12px] text-ink">
                                    <input
                                      type="checkbox"
                                      checked={Boolean(grant)}
                                      onChange={() =>
                                        void handleToggleDocumentGrant(
                                          member,
                                          document.id,
                                          grant ? null : capabilityForRole(member.role),
                                        )
                                      }
                                      data-testid={`share-grant-${member.userId}-${document.id}`}
                                    />
                                    <span className="truncate">{document.title || 'Untitled document'}</span>
                                  </label>
                                  {capability && (
                                    <select
                                      value={capability}
                                      onChange={(e) =>
                                        void handleChangeDocumentGrant(
                                          member,
                                          document.id,
                                          e.target.value as GrantCapability,
                                        )
                                      }
                                      aria-label={`Access to ${document.title || 'Untitled document'}`}
                                      className="h-7 rounded-[6px] border border-rule-2 bg-panel px-2 font-sans text-[11.5px] text-ink outline-none focus:border-ink-strong cursor-pointer"
                                      data-testid={`share-grant-capability-${member.userId}-${document.id}`}
                                    >
                                      {allowedCapabilitiesForRole(member.role).map((option) => (
                                        <option key={option} value={option}>
                                          {CAPABILITY_LABEL[option]}
                                        </option>
                                      ))}
                                    </select>
                                  )}
                                </div>
                              );
                            })
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
                {data.members.length === 0 && !data.owner && (
                  <li className="font-sans text-[13px] text-muted">Only you, so far.</li>
                )}
              </ul>
            )}
          </section>

          {data && data.invites.length > 0 && (
            <section className="flex flex-col gap-2" aria-label="Pending invitations">
              <h3 className="m-0 font-sans text-[12px] font-medium text-muted">Pending invitations</h3>
              <ul className="m-0 p-0 list-none flex flex-col gap-1">
                {data.invites.map((invite) => (
                  <li
                    key={invite.id}
                    className="flex items-center justify-between gap-2 py-1.5"
                    data-testid={`share-invite-${invite.id}`}
                  >
                    <span className="min-w-0">
                      <span className="block font-sans text-[13px] text-ink-strong truncate">{invite.email}</span>
                      <span className="block font-sans text-[11.5px] text-muted">
                        {ROLE_LABEL[invite.role]} · {invite.scopeKind === 'objects' ? 'selected documents' : 'whole project'} · expires{' '}
                        {new Date(invite.expiresAt).toLocaleDateString()}
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => setPendingAction({ kind: 'revoke', id: invite.id, label: invite.email })}
                      className="font-sans text-[11.5px] font-medium text-danger hover:underline cursor-pointer shrink-0"
                      data-testid={`share-revoke-${invite.id}`}
                    >
                      Revoke
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>

      {pendingAction && (
        <ConfirmDialog
          testId="share-confirm"
          confirmTestId={pendingAction.kind === 'remove' ? 'share-remove-confirm' : 'share-revoke-confirm'}
          cancelTestId="share-confirm-cancel"
          title={
            pendingAction.kind === 'remove'
              ? `Remove ${pendingAction.label}?`
              : `Revoke the invitation to ${pendingAction.label}?`
          }
          description={
            pendingAction.kind === 'remove'
              ? 'They will lose access to this project. You can invite them again later.'
              : 'The invitation link in that email will stop working.'
          }
          confirmLabel={pendingAction.kind === 'remove' ? 'Remove' : 'Revoke'}
          onCancel={() => setPendingAction(null)}
          onConfirm={() => {
            const action = pendingAction;
            setPendingAction(null);
            if (action.kind === 'remove') void handleRemove(action.userId, action.label);
            else void handleRevoke(action.id, action.label);
          }}
        />
      )}
    </div>
  );
}
