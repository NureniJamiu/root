/**
 * Share a project with a supervisor or viewer.
 *
 * The dialog only offers whole-project access (object-level grants exist in the
 * API and are exercised by tests); invitations are email-bound and the pending
 * list is the owner's record of what has been sent.
 */

import { useEffect, useState } from 'react';

import { Button } from '../ui/Button';
import { showError, showLoading, showSuccess, showWarning } from './Toasts';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import {
  fetchMembers,
  inviteByEmail,
  removeMember,
  revokeInvite,
} from '../lib/collaboration-api';
import type { MemberRole, ProjectMembers } from '../lib/collaboration-api';

export interface ShareDialogProps {
  readonly projectId: string;
  readonly onClose: () => void;
}

const ROLE_LABEL: Record<Exclude<MemberRole, 'owner'>, string> = {
  supervisor: 'Supervisor',
  viewer: 'Viewer',
};

type PendingShareAction =
  | { readonly kind: 'remove'; readonly userId: string; readonly label: string }
  | { readonly kind: 'revoke'; readonly id: string; readonly label: string };

export function ShareDialog({ projectId, onClose }: ShareDialogProps): JSX.Element {
  const [data, setData] = useState<ProjectMembers | null>(null);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Exclude<MemberRole, 'owner'>>('supervisor');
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
    void fetchMembers(projectId).then((members) => {
      if (cancelled) return;
      if (!members) {
        showError('Could not load the people on this project.', { key: 'share-load' });
        return;
      }
      setData(members);
    });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const handleInvite = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (busy) return;
    const address = email.trim();
    if (!address) {
      showWarning('Enter the email address to invite.');
      return;
    }
    setBusy(true);
    showLoading(`Sending invitation to ${address}…`, { key: 'share-invite' });
    const result = await inviteByEmail(projectId, address, role);
    setBusy(false);
    if (!result.ok) {
      showError(result.message ?? 'Could not send the invitation.', { key: 'share-invite' });
      return;
    }
    setEmail('');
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
        className="root-modal-panel w-[520px] max-w-full max-h-[calc(100vh-32px)] overflow-y-auto bg-panel text-ink border border-rule-2 rounded-[8px]"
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
            A supervisor can read the canvas and documents and leave feedback on research objects. A viewer can read
            them without commenting. Neither can edit the project or run AI features.
          </p>

          <form onSubmit={(e) => void handleInvite(e)} className="flex flex-col gap-2">
            <label className="font-sans text-[12px] font-medium text-muted" htmlFor="share-email">
              Invite by email
            </label>
            <div className="flex gap-2">
              <input
                id="share-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="supervisor@university.edu"
                className="flex-1 min-w-0 text-sm bg-panel text-ink placeholder:text-faint border border-rule-2 px-3 py-2 rounded-[6px] focus:border-ink-strong outline-none font-sans"
                data-testid="share-email"
              />
              <select
                value={role}
                onChange={(e) => setRole(e.target.value === 'viewer' ? 'viewer' : 'supervisor')}
                aria-label="Role"
                className="h-[38px] rounded-[6px] border border-rule-2 bg-panel px-2.5 font-sans text-[12.5px] text-ink outline-none focus:border-ink-strong cursor-pointer"
                data-testid="share-role"
              >
                <option value="supervisor">Supervisor</option>
                <option value="viewer">Viewer</option>
              </select>
              <Button type="submit" size="sm" variant="primary" disabled={busy} data-testid="share-send">
                Invite
              </Button>
            </div>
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
                {data.members.map((member) => (
                  <li
                    key={member.userId}
                    className="flex items-center justify-between gap-2 py-1.5"
                    data-testid={`share-member-${member.userId}`}
                  >
                    <span className="min-w-0">
                      <span className="block font-sans text-[13px] text-ink-strong truncate">
                        {member.name || member.email}
                      </span>
                      <span className="block font-sans text-[11.5px] text-muted truncate">{member.email}</span>
                    </span>
                    <span className="flex items-center gap-2.5 shrink-0">
                      <span className="font-sans text-[11.5px] font-medium text-muted">{ROLE_LABEL[member.role]}</span>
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
                  </li>
                ))}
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
                        {ROLE_LABEL[invite.role]} · expires {new Date(invite.expiresAt).toLocaleDateString()}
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
