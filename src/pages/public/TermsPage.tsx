/**
 * Terms of Service: the agreement for using Root. It is written in the same
 * plain voice as the Privacy page and reflects how the product actually
 * behaves; the legal-review checklist lives in docs/LEGAL-REVIEW.md.
 */

import { PUBLIC_LINK, PublicRouteLink, PublicSection, StaticPublicPage } from './StaticPublicPage';

const H3 = 'm-0 font-serif text-[24px] font-light';
const BODY = 'm-0 font-serif text-[16px] leading-[1.6] text-ink-2';
const LIST = 'm-0 pl-5 flex flex-col gap-2 font-serif text-[16px] leading-[1.6] text-ink-2';

export function TermsPage(): JSX.Element {
  return (
    <StaticPublicPage
      kicker="Terms of Service"
      title="Terms for using Root."
      lede="These terms cover your account, the research you keep in Root, and the AI and third-party services that help you work with it. They are written to be read alongside the Privacy page and the retention policy."
    >
      <PublicSection label="The agreement">
        <div className="flex max-w-3xl flex-col gap-4">
          <p className={BODY}>
            Root is a research workspace for mapping questions, organising evidence and writing up documents. By
            creating an account or using Root, you agree to these terms. If you use Root for an institution or on
            someone else&apos;s behalf, you confirm that you are allowed to accept these terms for them.
          </p>
          <p className={BODY}>
            If you do not agree with these terms, do not use the service. You can stop using Root at any time and
            erase your account from the{' '}
            <PublicRouteLink to="/privacy">Privacy page</PublicRouteLink>.
          </p>
          <p className="m-0 font-mono text-[10px] uppercase tracking-[0.12em] text-muted">
            Last updated: 23 December 2026
          </p>
        </div>
      </PublicSection>

      <PublicSection label="Your account">
        <div className="grid max-w-4xl gap-8 md:grid-cols-2">
          <div className="flex flex-col gap-3">
            <h3 className={H3}>Accurate details</h3>
            <p className={BODY}>
              Give us a working email address and keep your account details accurate. You are responsible for what
              happens under your account, so use a strong password and keep it private.
            </p>
          </div>
          <div className="flex flex-col gap-3">
            <h3 className={H3}>Keep it secure</h3>
            <p className={BODY}>
              Tell us promptly if you think someone else has access to your account. Two-factor authentication is
              available in Settings → Security and is recommended for accounts holding sensitive research.
            </p>
          </div>
          <div className="flex flex-col gap-3">
            <h3 className={H3}>One person, one account</h3>
            <p className={BODY}>
              Accounts are for the person who registered them. Share a project with collaborators by invitation
              rather than sharing sign-in details, so comments and history stay attributed correctly.
            </p>
          </div>
          <div className="flex flex-col gap-3">
            <h3 className={H3}>Eligibility</h3>
            <p className={BODY}>
              You must be old enough to form a binding contract where you live, and old enough to consent to
              processing your own personal data. If you are below that age, use Root only through an institution
              that has agreed to these terms.
            </p>
          </div>
        </div>
      </PublicSection>

      <PublicSection label="Your research">
        <div className="flex max-w-3xl flex-col gap-4">
          <p className={BODY}>
            You keep ownership of the projects, documents, datasets, transcripts, notes, files and comments you
            create or upload. Nothing in these terms transfers that ownership to Root.
          </p>
          <p className={BODY}>
            You give Root the limited permission needed to host, process, back up and display your content solely
            to provide the service you asked for — for example, saving a canvas, rendering a document, exporting a
            project, or sending the part of a request needed for an AI feature. Root does not sell your research or
            use it for advertising.
          </p>
          <p className={BODY}>
            You are responsible for having the rights and permissions needed to upload your research, including
            participant consent and ethics approval where required. The{' '}
            <PublicRouteLink to="/research-data">research-data guidance</PublicRouteLink> explains how to minimise
            personal and special-category data before uploading transcripts or datasets.
          </p>
        </div>
      </PublicSection>

      <PublicSection label="Acceptable use">
        <div className="flex max-w-3xl flex-col gap-4">
          <p className={BODY}>Use Root lawfully and respect other people&apos;s work and privacy. In particular, do not:</p>
          <ul className={LIST}>
            <li>upload or share content you do not have the right to process, or participant data without a lawful basis;</li>
            <li>try to access another person&apos;s account, project, library or files, or probe or bypass security controls;</li>
            <li>interfere with the service, overload it, or automate requests in a way that degrades it for others;</li>
            <li>use AI features to break a provider&apos;s terms, or to generate unlawful, harassing or deceptive content;</li>
            <li>resell, sublicense or misrepresent Root as your own service.</li>
          </ul>
          <p className={BODY}>
            We may suspend or limit access where we reasonably believe this section has been breached or where
            required by law.
          </p>
        </div>
      </PublicSection>

      <PublicSection label="AI features and third parties">
        <div className="flex max-w-3xl flex-col gap-4">
          <p className={BODY}>
            AI features are optional. They send only the content a feature needs to the model provider configured
            for the request, as described on the{' '}
            <PublicRouteLink to="/privacy">Privacy page</PublicRouteLink>. Outputs can be incomplete or wrong;
            review them against your sources before relying on them. Root does not provide professional, legal,
            medical or academic-advice services.
          </p>
          <p className={BODY}>
            Root uses service providers for hosting, payments, email delivery and AI processing. The current list,
            what each provider handles, and the processing terms are on the{' '}
            <PublicRouteLink to="/dpa">Data Processing Agreement and subprocessor list</PublicRouteLink>. If you add
            your own API key, your use of that provider is also governed by your agreement with them.
          </p>
        </div>
      </PublicSection>

      <PublicSection label="Plans, payment and cancellation">
        <div className="flex max-w-3xl flex-col gap-4">
          <p className={BODY}>
            Root has a free plan and an optional Pro plan. Paid subscriptions are billed through Stripe at the price
            and interval shown when you upgrade. Pro renews until you cancel; cancelling stops the next renewal and
            keeps Pro until the end of the period you have already paid for.
          </p>
          <p className={BODY}>
            You can manage or cancel Pro from Settings → Plan &amp; Billing. Except where the law requires
            otherwise, payments already made are non-refundable. We may change plan features or prices with notice
            before a renewal takes effect.
          </p>
        </div>
      </PublicSection>

      <PublicSection label="Availability and changes">
        <div className="flex max-w-3xl flex-col gap-4">
          <p className={BODY}>
            We work to keep Root available and your data safe, but the service is provided as available and may be
            interrupted for maintenance, security or events outside our control. We may add, change or withdraw
            features over time. Where a change materially reduces a paid feature, we will give reasonable notice.
          </p>
          <p className={BODY}>
            Export your work whenever you need it using the project Export menu. Do not rely on Root as your only
            copy of important research.
          </p>
        </div>
      </PublicSection>

      <PublicSection label="Deletion and termination">
        <div className="max-w-3xl flex flex-col gap-4">
          <p className={BODY}>
            You can delete a project to the trash, delete it permanently, or erase your account from the{' '}
            <PublicRouteLink to="/privacy">Privacy page</PublicRouteLink>. The{' '}
            <PublicRouteLink to="/retention">retention policy</PublicRouteLink> explains restore windows, what is
            removed on purge, and the opaque erasure proof that remains.
          </p>
          <p className={BODY}>
            We may end or suspend access if these terms are seriously or repeatedly breached, if required by law,
            or if we discontinue the service with reasonable notice so you can export your work. Sections that by
            their nature should survive termination — including ownership, disclaimers and liability — continue to
            apply.
          </p>
        </div>
      </PublicSection>

      <PublicSection label="Disclaimers and liability">
        <div className="flex max-w-3xl flex-col gap-4">
          <p className={BODY}>
            Root is provided “as is” and “as available”. To the extent permitted by law, we exclude implied
            warranties that content will be error-free or that AI output will be accurate, and we are not liable
            for indirect or consequential loss, lost profits, or loss arising from research decisions made without
            checking your sources.
          </p>
          <p className={BODY}>
            Nothing in these terms limits liability that cannot be limited by law, including liability for death or
            personal injury caused by negligence, or for fraud. Our total liability for a claim relating to the
            service is limited to the amount you paid Root in the twelve months before the claim arose, or the
            minimum amount required by applicable law if greater.
          </p>
        </div>
      </PublicSection>

      <PublicSection label="Changes and contact">
        <div className="flex max-w-3xl flex-col gap-4">
          <p className={BODY}>
            We may update these terms as Root changes or the law requires. We will change the date above and give
            reasonable notice of material changes; continuing to use Root after they take effect means you accept
            the updated terms.
          </p>
          <p className={BODY}>
            Questions about these terms can go to{' '}
            <a className={PUBLIC_LINK} href="mailto:legal@root.example">
              legal@root.example
            </a>
            . For privacy and data-protection requests, use{' '}
            <a className={PUBLIC_LINK} href="mailto:privacy@root.example">
              privacy@root.example
            </a>
            .
          </p>
        </div>
      </PublicSection>
    </StaticPublicPage>
  );
}
