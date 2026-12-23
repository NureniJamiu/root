/**
 * Data Processing Agreement and subprocessor list. Institutions need to know
 * who processes research data and on what terms; this page states the roles,
 * safeguards and current providers, and links to the retention policy for
 * deletion timing. It is a working summary pending legal review.
 */

import { PUBLIC_LINK, PublicRouteLink, PublicSection, StaticPublicPage } from './StaticPublicPage';

const H3 = 'm-0 font-serif text-[24px] font-light';
const BODY = 'm-0 font-serif text-[16px] leading-[1.6] text-ink-2';
const LIST = 'm-0 pl-5 flex flex-col gap-2 font-serif text-[16px] leading-[1.6] text-ink-2';
const TH = 'px-4 py-3 text-left font-mono text-[10px] uppercase tracking-[0.12em] text-muted align-top';
const TD = 'px-4 py-3 font-serif text-[15px] leading-[1.55] text-ink-2 align-top';

interface Subprocessor {
  readonly name: string;
  readonly purpose: string;
  readonly data: string;
}

const SUBPROCESSORS: readonly Subprocessor[] = [
  {
    name: 'Cloudflare',
    purpose: 'Application hosting (Workers), D1 database, R2 object storage, request rate limiting and network delivery.',
    data: 'Account details, research content, uploaded files, datasets, transcripts, usage metadata and request logs needed to run and secure the service.',
  },
  {
    name: 'Stripe',
    purpose: 'Payment processing, subscription billing and the customer billing portal for Pro.',
    data: 'Name, email address, Stripe customer and subscription identifiers, payment status and invoice metadata. Card details go directly to Stripe, not to Root. Research content is not sent.',
  },
  {
    name: 'Resend',
    purpose: 'Transactional email delivery for password resets and project invitations.',
    data: 'Recipient email address, sender name, project title, invitation role and the one-time link. Research content is not sent.',
  },
  {
    name: 'Google Gemini',
    purpose: 'AI model provider for configured AI features, embeddings and semantic search.',
    data: 'The feature-specific prompt: selected text, cards, questions or source passages needed for the requested action. Only sent when you ask for an AI feature or configure Google as the provider.',
  },
  {
    name: 'Anthropic Claude',
    purpose: 'AI model provider for premium drafting and reasoning models when configured or when you add your own key.',
    data: 'The feature-specific prompt needed for the requested AI action. Only sent when you use a Claude model.',
  },
  {
    name: 'OpenRouter',
    purpose: 'AI model gateway for OpenRouter models when configured or when you add your own key.',
    data: 'The feature-specific prompt and model choice. Only sent when you use an OpenRouter model.',
  },
  {
    name: 'Tavily',
    purpose: 'Optional web-search provider for “Research a question” when configured.',
    data: 'The research question and generated search queries. Project content is not sent unless it is part of the question you entered.',
  },
];

export function DpaPage(): JSX.Element {
  return (
    <StaticPublicPage
      kicker="Data Processing Agreement"
      title="Processing research data on your behalf."
      lede="When you upload research to Root, you or your institution decide why and how it is used; Root processes it to provide the service. This page sets out that processing relationship, the safeguards, and the subprocessors we use."
    >
      <PublicSection label="Roles and scope">
        <div className="grid max-w-4xl gap-8 md:grid-cols-2">
          <div className="flex flex-col gap-3">
            <h3 className={H3}>Who is responsible</h3>
            <p className={BODY}>
              For research content you upload — projects, documents, transcripts, datasets, files, comments and
              history — you or your institution are the controller and Root acts as processor. For account
              administration, security and billing, Root determines how that account data is used and acts as
              controller as described on the{' '}
              <PublicRouteLink to="/privacy">Privacy page</PublicRouteLink>.
            </p>
          </div>
          <div className="flex flex-col gap-3">
            <h3 className={H3}>Documented instructions</h3>
            <p className={BODY}>
              Root processes research content only to provide the features you use, to secure and maintain the
              service, and as required by law. We do not sell it, use it for advertising, or use it to train our
              own models. Our instructions are these terms, the Privacy page and your configuration of the
              service.
            </p>
          </div>
          <div className="flex flex-col gap-3">
            <h3 className={H3}>Duration</h3>
            <p className={BODY}>
              Processing continues while your account is active. When you purge a project or erase your account,
              research content is deleted as described in the{' '}
              <PublicRouteLink to="/retention">retention policy</PublicRouteLink>, apart from an opaque erasure
              proof that contains no research content.
            </p>
          </div>
          <div className="flex flex-col gap-3">
            <h3 className={H3}>Research-data limits</h3>
            <p className={BODY}>
              You should not upload special-category or directly identifiable participant data unless you have a
              lawful basis and have minimised it first. The{' '}
              <PublicRouteLink to="/research-data">research-data guidance</PublicRouteLink> covers consent,
              de-identification and deletion.
            </p>
          </div>
        </div>
      </PublicSection>

      <PublicSection label="What is processed">
        <div className="max-w-3xl flex flex-col gap-4">
          <ul className={LIST}>
            <li>
              <span className="text-ink">Account data:</span> name, email address, hashed password, session and
              security records, plan and billing identifiers.
            </li>
            <li>
              <span className="text-ink">Research content:</span> projects, canvases, documents, comments, change
              history, media transcripts, datasets, analysis outputs, library entries and uploaded files, together
              with the metadata needed to store and serve them.
            </li>
            <li>
              <span className="text-ink">Usage data:</span> feature, provider, model and time for each AI call,
              used for allowances and accounting. Prompts and answers are not stored by Root.
            </li>
            <li>
              <span className="text-ink">Technical data:</span> IP address, session cookie and request metadata
              needed to authenticate you, prevent abuse and keep the service available.
            </li>
          </ul>
        </div>
      </PublicSection>

      <PublicSection label="Our obligations">
        <div className="grid max-w-4xl gap-8 md:grid-cols-2">
          <div className="flex flex-col gap-3">
            <h3 className={H3}>Confidentiality and security</h3>
            <p className={BODY}>
              We restrict access to research content to the people and systems that need it to operate and secure
              Root, and we apply appropriate technical and organisational measures, including encrypted transport,
              hashed passwords, encrypted saved API keys, access controls between accounts and projects, and
              per-account data isolation.
            </p>
          </div>
          <div className="flex flex-col gap-3">
            <h3 className={H3}>Breach notification</h3>
            <p className={BODY}>
              If we become aware of a personal-data breach affecting research content, we will notify the affected
              account owner without undue delay and provide the information needed for them to meet their own
              notification duties.
            </p>
          </div>
          <div className="flex flex-col gap-3">
            <h3 className={H3}>Assistance and access</h3>
            <p className={BODY}>
              We help account owners respond to data-subject requests, security reviews and regulator enquiries
              relating to Root. Account owners can export a project themselves from the Export menu and delete
              projects or erase accounts from the product.
            </p>
          </div>
          <div className="flex flex-col gap-3">
            <h3 className={H3}>Subprocessors and transfers</h3>
            <p className={BODY}>
              We use the providers listed below under contracts that impose data-protection obligations. Where
              data is transferred internationally, we rely on the safeguards those providers offer, such as
              standard contractual clauses and the UK addendum where applicable. We will update this page before
              adding a new subprocessor that handles research content.
            </p>
          </div>
        </div>
      </PublicSection>

      <PublicSection label="Subprocessors">
        <div className="max-w-5xl flex flex-col gap-6">
          <div className="overflow-x-auto border border-rule rounded-[2px]" data-testid="subprocessor-table">
            <table className="w-full border-collapse">
              <caption className="sr-only">Current subprocessors of Root and the data each handles</caption>
              <thead className="border-b border-rule bg-subtle">
                <tr>
                  <th scope="col" className={TH}>
                    Provider
                  </th>
                  <th scope="col" className={TH}>
                    Purpose
                  </th>
                  <th scope="col" className={TH}>
                    Data handled
                  </th>
                </tr>
              </thead>
              <tbody>
                {SUBPROCESSORS.map((provider) => (
                  <tr key={provider.name} className="border-t border-rule">
                    <th scope="row" className={`${TD} whitespace-nowrap font-serif text-[17px] text-ink`}>
                      {provider.name}
                    </th>
                    <td className={TD}>{provider.purpose}</td>
                    <td className={TD}>{provider.data}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="max-w-3xl flex flex-col gap-3">
            <p className={BODY}>
              <span className="text-ink">Optional and local providers.</span> Ollama can be configured to run on
              infrastructure you control, in which case prompts do not leave that environment. Wikipedia and
              OpenAlex are queried for research lookups by question text when that feature is used. If you save
              your own AI provider API key, requests go directly to that provider from Root using your key; the key
              is encrypted at rest and Root never displays it in the clear.
            </p>
            <p className={BODY}>
              We are currently a small operator and do not claim formal third-party certifications we do not hold.
              The list above is kept current with the code and configuration in this repository.
            </p>
          </div>
        </div>
      </PublicSection>

      <PublicSection label="Retention, return and deletion">
        <div className="max-w-3xl flex flex-col gap-4">
          <p className={BODY}>
            You can export any project as JSON or ZIP at any time. Deleted projects remain restorable in the trash
            for a configurable window — thirty days by default — and are then purged along with their stored files;
            you can also delete a trashed project permanently straight away. Library originals are removed when you
            delete the library entry or erase your account. Account erasure removes your projects, library,
            memberships and sign-in rows, while usage and billing rows remain only under an opaque subject hash.
          </p>
          <p className={BODY}>
            The <PublicRouteLink to="/retention">retention policy</PublicRouteLink> gives the full schedule and
            step-by-step instructions. Infrastructure providers may keep short-lived backups; contact us if you
            need confirmation about backup copies for an erasure.
          </p>
        </div>
      </PublicSection>

      <PublicSection label="Contact and signing a DPA">
        <div className="max-w-3xl flex flex-col gap-4">
          <p className={BODY}>
            Institutions and researchers can ask questions about this processing relationship or request a
            countersigned Data Processing Agreement by emailing{' '}
            <a className={PUBLIC_LINK} href="mailto:privacy@root.example">
              privacy@root.example
            </a>
            . Include your institution, the data you plan to process and any required security annex; we will
            respond with the details needed for review.
          </p>
          <p className="m-0 font-mono text-[10px] uppercase tracking-[0.12em] text-muted">
            Last updated: 23 December 2026
          </p>
        </div>
      </PublicSection>
    </StaticPublicPage>
  );
}
