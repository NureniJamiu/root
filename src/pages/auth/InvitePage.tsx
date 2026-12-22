/**
 * Invitation acceptance (`/invite?token=…`).
 *
 * Signed-out visitors are sent to sign in or create an account first, with the
 * invitation path preserved as `next`. The invitation is email-bound, so a
 * signed-in account with another address sees who it was meant for and can
 * sign out to switch accounts.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';

import { useAuth } from '../../auth';
import { UI_ACTIVE_PROJECT_KEY } from '../../persistence';
import { useRouter } from '../../routing';
import { Button } from '../../ui';
import { acceptInvite, fetchInvite } from '../../lib/collaboration-api';
import type { InvitePreview } from '../../lib/collaboration-api';
import { AuthLayout } from './AuthLayout';

const ROLE_LABEL = {
  editor: 'editor',
  reviewer: 'reviewer',
  supervisor: 'supervisor',
  viewer: 'viewer',
} as const;

const ROLE_ACCESS: Record<keyof typeof ROLE_LABEL, string> = {
  editor: 'You can read the project, edit its canvas and shared documents, and leave feedback.',
  reviewer: 'You can read the project and leave feedback on the research objects shared with you.',
  supervisor: 'You can read the project and leave feedback on the research objects shared with you.',
  viewer: 'You can read the project without making changes.',
};

export function InvitePage(): JSX.Element {
  const { navigate } = useRouter();
  const { user, isAuthenticated, isLoading: authLoading, signOut } = useAuth();
  const token = useMemo(() => new URLSearchParams(window.location.search).get('token'), []);
  const invitePath = `/invite${token ? `?token=${encodeURIComponent(token)}` : ''}`;
  const nextQuery = `next=${encodeURIComponent(invitePath)}`;

  const [preview, setPreview] = useState<InvitePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isAccepting, setIsAccepting] = useState(false);

  const load = useCallback(async () => {
    if (!token) return;
    setIsLoading(true);
    const result = await fetchInvite(token);
    setIsLoading(false);
    if (!result.preview) {
      setError(result.message ?? 'This invitation is not available.');
      return;
    }
    setPreview(result.preview);
  }, [token]);

  useEffect(() => {
    if (!token || !isAuthenticated) return;
    void load();
  }, [token, isAuthenticated, load]);

  const handleAccept = async (): Promise<void> => {
    if (!token || isAccepting) return;
    setIsAccepting(true);
    setError(null);
    const result = await acceptInvite(token);
    setIsAccepting(false);
    if (!result.ok) {
      setError(result.message ?? 'Could not accept the invitation.');
      return;
    }
    if (result.projectId) {
      try {
        localStorage.setItem(UI_ACTIVE_PROJECT_KEY, result.projectId);
      } catch {
        /* the preference is best-effort */
      }
    }
    navigate('/dashboard');
  };

  if (!token) {
    return (
      <AuthLayout title="Invitation Not Found" subtitle="This link is incomplete">
        <div className="flex flex-col gap-4 text-center" data-testid="invite-invalid">
          <p className="text-sm text-ink-2 font-sans">
            Ask the project owner for a fresh invitation link.
          </p>
          <Button type="button" variant="primary" size="md" onClick={() => navigate('/')} className="w-full text-xs uppercase tracking-wider">
            Back to Root
          </Button>
        </div>
      </AuthLayout>
    );
  }

  if (authLoading) {
    return (
      <AuthLayout title="Invitation" subtitle="Checking your account">
        <p className="m-0 text-sm text-muted font-sans" aria-busy="true">
          One moment…
        </p>
      </AuthLayout>
    );
  }

  if (!isAuthenticated) {
    return (
      <AuthLayout title="You're Invited" subtitle="Sign in or create an account to join the project">
        <div className="flex flex-col gap-4" data-testid="invite-signed-out">
          <p className="m-0 text-sm text-ink-2 font-sans">
            This invitation was sent to a specific email address. Use that address when you continue.
          </p>
          <Button
            type="button"
            variant="primary"
            size="md"
            onClick={() => navigate(`/auth/login?${nextQuery}`)}
            className="w-full text-xs uppercase tracking-wider"
          >
            Sign In
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="md"
            onClick={() => navigate(`/auth/register?${nextQuery}`)}
            className="w-full text-xs uppercase tracking-wider"
          >
            Create an Account
          </Button>
        </div>
      </AuthLayout>
    );
  }

  if (isLoading) {
    return (
      <AuthLayout title="Invitation" subtitle="Reading the invitation">
        <p className="m-0 text-sm text-muted font-sans" aria-busy="true">
          One moment…
        </p>
      </AuthLayout>
    );
  }

  if (error || !preview) {
    return (
      <AuthLayout title="Invitation Not Available" subtitle="This link cannot be used">
        <div className="flex flex-col gap-4 text-center" data-testid="invite-error">
          <p className="m-0 text-sm text-ink-2 font-sans">{error ?? 'This invitation is no longer valid.'}</p>
          <Button type="button" variant="primary" size="md" onClick={() => navigate('/dashboard')} className="w-full text-xs uppercase tracking-wider">
            Go to My Projects
          </Button>
        </div>
      </AuthLayout>
    );
  }

  if (!preview.matchesEmail) {
    return (
      <AuthLayout title="Wrong Account" subtitle="This invitation is for another email address">
        <div className="flex flex-col gap-4 text-center" data-testid="invite-wrong-account">
          <p className="m-0 text-sm text-ink-2 font-sans">
            It was sent to <strong>{preview.invitedEmail}</strong>, but you are signed in as{' '}
            <strong>{user?.email}</strong>. Sign out and sign in with the invited address.
          </p>
          <Button
            type="button"
            variant="primary"
            size="md"
            onClick={() => {
              void signOut().then(() => navigate(`/auth/login?${nextQuery}`));
            }}
            className="w-full text-xs uppercase tracking-wider"
          >
            Sign Out and Continue
          </Button>
        </div>
      </AuthLayout>
    );
  }

  if (preview.state !== 'pending') {
    const message =
      preview.state === 'accepted'
        ? 'This invitation has already been accepted.'
        : preview.state === 'revoked'
          ? 'This invitation was revoked by the project owner.'
          : 'This invitation has expired. Ask the project owner for a new one.';
    return (
      <AuthLayout title="Invitation Unavailable" subtitle="This link cannot be used">
        <div className="flex flex-col gap-4 text-center" data-testid="invite-state">
          <p className="m-0 text-sm text-ink-2 font-sans">{message}</p>
          <Button type="button" variant="primary" size="md" onClick={() => navigate('/dashboard')} className="w-full text-xs uppercase tracking-wider">
            Go to My Projects
          </Button>
        </div>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout title="Join the Project" subtitle={preview.projectTitle}>
      <div className="flex flex-col gap-4" data-testid="invite-accept">
        <p className="m-0 text-sm text-ink-2 font-sans">
          You have been invited as a <strong>{ROLE_LABEL[preview.role]}</strong>. {ROLE_ACCESS[preview.role]}
        </p>
        {error && (
          <p className="m-0 text-xs text-danger font-sans" role="alert">
            {error}
          </p>
        )}
        <Button
          type="button"
          variant="primary"
          size="md"
          loading={isAccepting}
          onClick={() => void handleAccept()}
          className="w-full text-xs uppercase tracking-wider"
          data-testid="invite-accept-button"
        >
          Accept Invitation
        </Button>
      </div>
    </AuthLayout>
  );
}
