/**
 * The privacy page: what Root keeps, what the AI sees, how long a deletion
 * waits, and how to take everything out or erase the account.
 *
 * It is written for someone deciding whether to trust Root with their research,
 * not as a legal instrument; the wording matches what the code actually does.
 */

import { useState } from 'react';

import { useOptionalAuth } from '../../auth';
import { eraseAccount } from '../../lib/account-api';
import { useRouter } from '../../routing';

import { PUBLIC_LINK, PublicRouteLink, PublicSection, StaticPublicPage } from './StaticPublicPage';

const LINK = PUBLIC_LINK;

export function PrivacyPage(): JSX.Element {
  return (
    <StaticPublicPage
      kicker="Privacy"
      title="Your research is yours."
      lede="Root stores the work you make and sends a model only what a feature needs. This page says exactly what that means: what is kept, what the AI sees, and how to take it all back out."
    >
      <PublicSection label="What Root keeps">
        <div className="grid md:grid-cols-2 gap-x-12 gap-y-8">
          <div className="flex flex-col gap-3">
            <h3 className="m-0 font-serif text-[24px] font-light">Your work</h3>
            <p className="m-0 font-serif text-[16px] leading-[1.6] text-ink-2">
              Projects, canvases, documents, comments, images and the history of changes are stored against your
              account. Comments and history are part of the project: they show who wrote or changed what, so a
              supervisor&apos;s feedback and an earlier version both remain readable.
            </p>
          </div>
          <div className="flex flex-col gap-3">
            <h3 className="m-0 font-serif text-[24px] font-light">Your library</h3>
            <p className="m-0 font-serif text-[16px] leading-[1.6] text-ink-2">
              Sources you add to the library belong to you alone. Other people you share a project with can see the
              sources a project cites, never your library as a whole. Removing an entry deletes its stored file.
            </p>
          </div>
          <div className="flex flex-col gap-3">
            <h3 className="m-0 font-serif text-[24px] font-light">What Root doesn&apos;t do</h3>
            <p className="m-0 font-serif text-[16px] leading-[1.6] text-ink-2">
              Root doesn&apos;t run advertising or third-party analytics on your research, and doesn&apos;t sell
              anything you write. The only outbound requests are the ones you ask for: an AI feature, a scholarly
              lookup, or an invitation email.
            </p>
          </div>
          <div className="flex flex-col gap-3">
            <h3 className="m-0 font-serif text-[24px] font-light">Sign-in</h3>
            <p className="m-0 font-serif text-[16px] leading-[1.6] text-ink-2">
              Your name, email and a hashed password are used to sign you in. Sessions are cookies that last until
              you sign out or the session expires.
            </p>
          </div>
        </div>
      </PublicSection>

      <PublicSection label="What the AI sees">
        <div className="flex flex-col gap-6 max-w-3xl">
          <p className="m-0 font-serif text-[16px] leading-[1.6] text-ink-2">
            Every AI feature sends a prompt to the model provider you or Root has configured. Nothing is sent until
            you ask for it. What goes out depends on the feature:
          </p>
          <ul className="m-0 pl-5 flex flex-col gap-2 font-serif text-[16px] leading-[1.6] text-ink-2">
            <li>
              <span className="text-ink">Mapping a topic or expanding an idea</span> sends the topic or the card you
              are working on, plus the nearby cards needed for context.
            </li>
            <li>
              <span className="text-ink">Rewriting or drafting</span> sends the selected text, or the branch you asked
              to write up.
            </li>
            <li>
              <span className="text-ink">Asking your project</span> sends the question and the passages that match it
              from your own sources.
            </li>
            <li>
              <span className="text-ink">Researching a question</span> sends the question to the configured search
              providers; their results come back as candidates you choose from.
            </li>
          </ul>
          <p className="m-0 font-serif text-[16px] leading-[1.6] text-ink-2">
            Root stores a usage row for each call — which feature, which provider and model, and when — so monthly
            limits work. It does not store the prompt or the answer. With your own API key the request goes straight
            to that provider, and Root never sees the key in the clear.
          </p>
          <p className="m-0 font-serif text-[16px] leading-[1.6] text-ink-2">
            Free model tiers may use what you send to improve the provider&apos;s models. Keep sensitive research on a
            paid key, and use AI settings to remove a key at any time.
          </p>
        </div>
      </PublicSection>

      <PublicSection label="Deleting, and how long it waits">
        <div className="flex flex-col gap-6 max-w-3xl">
          <p className="m-0 font-serif text-[16px] leading-[1.6] text-ink-2">
            Moving a project to the trash starts a restore window — thirty days by default. Until it closes the
            project is hidden and cannot be opened, but the owner can restore it. When the window ends, a background
            sweep deletes the project&apos;s rows and every file stored under it. Library originals are untouched:
            a project only ever referred to them.
          </p>
          <p className="m-0 font-serif text-[16px] leading-[1.6] text-ink-2">
            Erasing your account deletes your projects, library, memberships and sign-in rows. Usage and billing rows
            are kept only with an opaque subject hash, so accounting and limits still reconcile without identifying
            you. In both cases Root writes an erasure event: an opaque proof that the deletion happened, containing
            no research content. The full schedule and deletion steps are in the{' '}
            <PublicRouteLink to="/retention" testId="privacy-retention-link">
              retention policy
            </PublicRouteLink>
            .
          </p>
        </div>
      </PublicSection>

      <PublicSection label="Take it with you">
        <div className="flex flex-col gap-6 max-w-3xl">
          <p className="m-0 font-serif text-[16px] leading-[1.6] text-ink-2">
            Any project can be downloaded from its <span className="text-ink">Export</span> menu as JSON — the canvas,
            documents, comments, history and cited sources — or as a ZIP with Markdown documents and images. Library
            originals can be included when you ask for them. Open a project, then choose Export beside History.
          </p>
          <p className="m-0 font-serif text-[16px] leading-[1.6] text-ink-2">
            See the <PublicRouteLink to="/dpa">Data Processing Agreement and subprocessor list</PublicRouteLink> for
            who processes data on Root&apos;s behalf, and the{' '}
            <PublicRouteLink to="/research-data">research-data guidance</PublicRouteLink> before uploading
            transcripts or participant datasets.
          </p>
          <p className="m-0 font-serif text-[16px] leading-[1.6] text-ink-2">
            Questions about any of this can go to{' '}
            <a className={LINK} href="mailto:privacy@root.example">
              privacy@root.example
            </a>
            .
          </p>
        </div>
      </PublicSection>

      <ErasureSection />
    </StaticPublicPage>
  );
}

/** Signed-in only: the account erasure control, with its confirmation phrase. */
function ErasureSection(): JSX.Element | null {
  const auth = useOptionalAuth();
  const { navigate } = useRouter();
  const [phrase, setPhrase] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!auth?.user) return null;
  const ready = phrase.trim().toLowerCase() === 'erase my account';

  const erase = async (): Promise<void> => {
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    const result = await eraseAccount(phrase.trim().toLowerCase());
    setBusy(false);
    if (!result.ok) {
      setError(result.error ?? 'Could not erase the account.');
      return;
    }
    navigate('/');
    window.scrollTo(0, 0);
  };

  return (
    <PublicSection label="Erase this account">
      <div className="max-w-3xl flex flex-col gap-4" data-testid="account-erasure">
        <p className="m-0 font-serif text-[16px] leading-[1.6] text-ink-2">
          Signed in as <span className="text-ink">{auth.user.email}</span>. Erasing the account cannot be undone:
          projects, documents, comments, history and library files go, and the sign-in stops working. Export anything
          you want to keep first.
        </p>
        <label className="flex flex-col gap-1.5">
          <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted">
            Type “erase my account” to confirm
          </span>
          <input
            type="text"
            value={phrase}
            onChange={(event) => setPhrase(event.target.value)}
            className="h-9 px-2 border border-rule rounded-[2px] bg-panel font-serif text-[14px] text-ink"
            autoComplete="off"
            spellCheck={false}
            data-testid="erasure-confirm"
          />
        </label>
        {error && (
          <p className="m-0 font-serif text-[13px] text-danger" role="alert">
            {error}
          </p>
        )}
        <div>
          <button
            type="button"
            onClick={() => void erase()}
            disabled={!ready || busy}
            className="h-9 px-3 rounded-[2px] font-mono text-[10px] uppercase tracking-[0.08em] bg-danger text-on-accent disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
            data-testid="erasure-submit"
          >
            {busy ? 'Erasing…' : 'Erase my account'}
          </button>
        </div>
      </div>
    </PublicSection>
  );
}
