/**
 * Retention policy: the public schedule behind the trash, erasure and usage
 * keeps. It mirrors src/lib/retention.ts and the deletion routes so people
 * can see exactly how long each kind of data waits before it goes.
 */

import { PUBLIC_LINK, PublicRouteLink, PublicSection, StaticPublicPage } from './StaticPublicPage';

const H3 = 'm-0 font-serif text-[24px] font-light';
const BODY = 'm-0 font-serif text-[16px] leading-[1.6] text-ink-2';
const LIST = 'm-0 pl-5 flex flex-col gap-2 font-serif text-[16px] leading-[1.6] text-ink-2';
const TH = 'px-4 py-3 text-left font-mono text-[10px] uppercase tracking-[0.12em] text-muted align-top';
const TD = 'px-4 py-3 font-serif text-[15px] leading-[1.55] text-ink-2 align-top';

interface RetentionRow {
  readonly data: string;
  readonly window: string;
  readonly outcome: string;
}

const SCHEDULE: readonly RetentionRow[] = [
  {
    data: 'Accounts, active projects and library',
    window: 'For as long as the account is active',
    outcome: 'Your projects, documents, comments, history, datasets, transcripts and library files stay available until you delete them or erase your account.',
  },
  {
    data: 'Projects in Trash',
    window: '30 days by default; configurable by the operator',
    outcome: 'Hidden and unopenable, but restorable by the owner. The purge date shown in Trash is the authoritative date. Operators may set a window from 1 to 365 days.',
  },
  {
    data: 'Purged projects',
    window: 'Immediately on “Delete forever”, or when the restore window ends',
    outcome: 'Project rows, documents, datasets, analyses, comments, history and stored files are removed; the sweep runs on a one-minute tick.',
  },
  {
    data: 'Library entries and originals',
    window: 'Until removed or the account is erased',
    outcome: 'Removing an entry deletes its stored file and extracted text. Deleting a project does not delete library originals.',
  },
  {
    data: 'AI prompts and model answers',
    window: 'Not stored',
    outcome: 'Root stores only a usage row — feature, provider, model and time — for monthly allowances and accounting.',
  },
  {
    data: 'Usage, billing and erasure proofs',
    window: 'Until account erasure replaces the identifier with an opaque hash',
    outcome: 'After erasure, usage and billing rows retain only a non-reversible subject hash. An erasure_event proof is kept with no research content.',
  },
  {
    data: 'Project invitations',
    window: '7 days',
    outcome: 'Invitation links expire after seven days and work once. The email address is removed with the account or when the invitation is managed.',
  },
  {
    data: 'Sessions',
    window: 'Until sign-out or session expiry',
    outcome: 'Session and account rows are deleted when you erase the account.',
  },
];

export function RetentionPage(): JSX.Element {
  return (
    <StaticPublicPage
      kicker="Retention policy"
      title="How long Root keeps data."
      lede="Root keeps your research while you need it, then deletes it on a clear schedule. Deleting a project starts a restore window, erasing an account removes its data, and a small opaque proof records that an erasure happened."
    >
      <PublicSection label="At a glance">
        <div className="max-w-5xl flex flex-col gap-6">
          <div className="overflow-x-auto border border-rule rounded-[2px]" data-testid="retention-table">
            <table className="w-full border-collapse">
              <caption className="sr-only">Retention windows for data stored in Root</caption>
              <thead className="border-b border-rule bg-subtle">
                <tr>
                  <th scope="col" className={TH}>
                    Data
                  </th>
                  <th scope="col" className={TH}>
                    How long
                  </th>
                  <th scope="col" className={TH}>
                    What happens
                  </th>
                </tr>
              </thead>
              <tbody>
                {SCHEDULE.map((row) => (
                  <tr key={row.data} className="border-t border-rule">
                    <th scope="row" className={`${TD} font-serif text-[17px] text-ink`}>
                      {row.data}
                    </th>
                    <td className={`${TD} whitespace-normal md:whitespace-nowrap`}>{row.window}</td>
                    <td className={TD}>{row.outcome}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="m-0 font-mono text-[10px] uppercase tracking-[0.12em] text-muted">
            Last updated: 23 December 2026
          </p>
        </div>
      </PublicSection>

      <PublicSection label="Deleted projects and the restore window">
        <div className="max-w-3xl flex flex-col gap-4">
          <p className={BODY}>
            Moving a project to the trash starts a restore window of thirty days by default. While it is in the
            trash the project is hidden from your list and cannot be opened, but the owner can restore it with its
            canvas, documents, comments and history intact. The Trash section in the workspace rail shows the exact
            deletion date for each project.
          </p>
          <p className={BODY}>
            When the window closes, the background sweep permanently purges the project: its rows, documents,
            datasets, analyses, comments, history and stored files are deleted, and the project can no longer be
            recovered. You can also choose Delete forever in Trash to purge it immediately. Library originals are
            never touched by a project purge; a project only referred to them.
          </p>
          <p className={BODY}>
            The operator of this Root deployment can change the default restore window with the{' '}
            <span className="font-mono text-[14px] text-ink">PROJECT_RETENTION_DAYS</span> setting between 1 and
            365 days. Whatever the setting, the date shown in Trash before you confirm is the date that applies to
            that project.
          </p>
        </div>
      </PublicSection>

      <PublicSection label="Deleting or erasing your data">
        <div className="grid max-w-4xl gap-8 md:grid-cols-2">
          <div className="flex flex-col gap-3">
            <h3 className={H3}>Delete a project</h3>
            <p className={BODY}>
              Export it first if you want a copy. Use the trash control on the project in the rail, confirm “Move to
              trash”, then open Trash and choose “Delete forever” to purge it without waiting. The action cannot be
              undone.
            </p>
          </div>
          <div className="flex flex-col gap-3">
            <h3 className={H3}>Erase your account</h3>
            <p className={BODY}>
              Sign in, open the <PublicRouteLink to="/privacy">Privacy page</PublicRouteLink> and type “erase my
              account” to confirm. Erasure deletes your projects, library, memberships and sign-in rows, and stops
              the account from signing in.
            </p>
          </div>
          <div className="flex flex-col gap-3">
            <h3 className={H3}>Remove library files</h3>
            <p className={BODY}>
              Removing a library entry deletes its stored original file and extracted text. Export any project that
              cites it; documents and evidence items keep their own copies only where the product stored content
              separately.
            </p>
          </div>
          <div className="flex flex-col gap-3">
            <h3 className={H3}>Exports are yours to manage</h3>
            <p className={BODY}>
              A JSON or ZIP export is a copy downloaded to your device. Once exported, Root no longer controls that
              copy, so store and delete it according to your data management plan.
            </p>
          </div>
        </div>
      </PublicSection>

      <PublicSection label="What remains after erasure">
        <div className="max-w-3xl flex flex-col gap-4">
          <ul className={LIST}>
            <li>
              <span className="text-ink">Opaque erasure proof.</span> Root writes an erasure event containing a
              non-reversible keyed hash, the scope (project or account), an optional project identifier, the time and
              a short reason. It contains no research content, name or email address.
            </li>
            <li>
              <span className="text-ink">Accounting under a hash.</span> Usage and billing rows are re-keyed to the
              same opaque subject hash so monthly limits and accounting reconcile without identifying you.
            </li>
            <li>
              <span className="text-ink">Provider backups.</span> Hosting and storage providers may keep
              short-lived backups that roll off according to their plans. Contact us if you need confirmation about
              backups following an erasure.
            </li>
          </ul>
          <p className={BODY}>
            Read the <PublicRouteLink to="/privacy">Privacy page</PublicRouteLink> for what Root stores and what AI
            sees, the <PublicRouteLink to="/research-data">research-data guidance</PublicRouteLink> before uploading
            participant material, and the <PublicRouteLink to="/dpa">DPA and subprocessor list</PublicRouteLink>{' '}
            for who processes data.
          </p>
        </div>
      </PublicSection>

      <PublicSection label="Requests and contact">
        <div className="max-w-3xl flex flex-col gap-4">
          <p className={BODY}>
            If you cannot access your account, need help completing an erasure, or are making a data-subject
            request on behalf of someone else, email{' '}
            <a className={PUBLIC_LINK} href="mailto:privacy@root.example">
              privacy@root.example
            </a>
            . We may need to verify your identity before acting on a request.
          </p>
        </div>
      </PublicSection>
    </StaticPublicPage>
  );
}
