/**
 * Research-data guidance: practical steps for researchers uploading
 * transcripts, datasets and other participant material that may contain
 * personal or special-category data, plus where to find deletion controls.
 */

import { PUBLIC_LINK, PublicRouteLink, PublicSection, StaticPublicPage } from './StaticPublicPage';

const H3 = 'm-0 font-serif text-[24px] font-light';
const BODY = 'm-0 font-serif text-[16px] leading-[1.6] text-ink-2';
const LIST = 'm-0 pl-5 flex flex-col gap-2 font-serif text-[16px] leading-[1.6] text-ink-2';
const CHECK = 'm-0 flex flex-col gap-2 font-serif text-[16px] leading-[1.6] text-ink-2';

export function ResearchDataPage(): JSX.Element {
  return (
    <StaticPublicPage
      kicker="Research data"
      title="Handle participant data with care."
      lede="Transcripts, datasets, images and field notes can identify the people who took part in your research. This guidance explains how to minimise that risk before you upload, how to decide whether an AI feature is appropriate, and how to delete or retain data in Root."
    >
      <PublicSection label="What counts as personal or sensitive data">
        <div className="grid max-w-4xl gap-8 md:grid-cols-2">
          <div className="flex flex-col gap-3">
            <h3 className={H3}>Personal data</h3>
            <p className={BODY}>
              Any information that can identify a participant directly or in combination with other data counts as
              personal data: names, email addresses, phone numbers, addresses, dates of birth, account handles,
              photographs, voices, raw transcripts, free-text responses, IP addresses and signed consent forms.
              Participant codes are still personal data when a key exists somewhere that links the code back to a
              person — that is pseudonymisation, not anonymisation.
            </p>
          </div>
          <div className="flex flex-col gap-3">
            <h3 className={H3}>Special-category data</h3>
            <p className={BODY}>
              Some data needs extra protection under laws such as the UK/EU GDPR: information about health, sex life
              or sexual orientation, ethnicity, religion or belief, political opinions, trade-union membership,
              genetic or biometric data, and criminal allegations or convictions. Uploads that combine participant
              IDs with demographic variables, interviews about sensitive experiences or clinical datasets can fall
              into this category even when names are removed.
            </p>
          </div>
          <div className="flex flex-col gap-3">
            <h3 className={H3}>Where it appears in Root</h3>
            <p className={BODY}>
              Participant data might enter through uploaded transcripts or media, datasets in the Data workspace,
              qualitative coding excerpts, interview notes on cards, comments, images, document quotes or the raw
              files in your library. Review attachments and file metadata as well as visible text.
            </p>
          </div>
          <div className="flex flex-col gap-3">
            <h3 className={H3}>If in doubt, leave it out</h3>
            <p className={BODY}>
              Root is a research workspace, not a clinical record system or an approved repository for
              special-category data. If your ethics approval, consent form, funder or institution does not clearly
              allow cloud storage and the processors listed on the{' '}
              <PublicRouteLink to="/dpa">DPA page</PublicRouteLink>, do not upload that material.
            </p>
          </div>
        </div>
      </PublicSection>

      <PublicSection label="Consent and ethics before uploading">
        <div className="max-w-3xl flex flex-col gap-4">
          <ul className={LIST}>
            <li>
              <span className="text-ink">Check your approval.</span> Confirm your ethics or IRB approval and data
              management plan cover storage in a cloud research workspace and the countries where processors run.
            </li>
            <li>
              <span className="text-ink">Read your consent wording.</span> Consent for a face-to-face interview does
              not automatically cover uploading a full transcript to a third-party AI provider. If your consent
              does not cover a feature, do not use that feature on that material, or go back to your ethics board
              for an amendment.
            </li>
            <li>
              <span className="text-ink">Keep a lawful basis and key separately.</span> If you use participant
              codes, keep the re-identification key offline or in an institutional secure system, not in the same
              project.
            </li>
            <li>
              <span className="text-ink">Decide the retention period in advance.</span> Record when each dataset
              should be deleted and who is responsible, then follow the deletion instructions below.
            </li>
          </ul>
        </div>
      </PublicSection>

      <PublicSection label="How to avoid uploading identifiable participant data">
        <div className="max-w-3xl flex flex-col gap-6">
          <p className={BODY}>
            De-identify as close to the point of collection as your research design allows, and review again
            before uploading. A practical checklist:
          </p>
          <div className="grid gap-6 md:grid-cols-2">
            <div className="flex flex-col gap-3">
              <h3 className="m-0 font-mono text-[10px] uppercase tracking-[0.12em] text-muted">Remove direct identifiers</h3>
              <p className={CHECK}>
                Delete names, initials, contact details, exact addresses, dates of birth, participant numbers,
                institution names, staff names, signatures and unusual job titles. Do the same inside document
                properties, spreadsheet tabs and hidden columns.
              </p>
            </div>
            <div className="flex flex-col gap-3">
              <h3 className="m-0 font-mono text-[10px] uppercase tracking-[0.12em] text-muted">Replace with codes held offline</h3>
              <p className={CHECK}>
                Use a simple code such as P01 consistently across files, and store the mapping in a separate
                secure location outside Root. Avoid codes derived from initials or dates.
              </p>
            </div>
            <div className="flex flex-col gap-3">
              <h3 className="m-0 font-mono text-[10px] uppercase tracking-[0.12em] text-muted">Reduce indirect clues</h3>
              <p className={CHECK}>
                Generalise dates to month or year, coarse-grain geography, group rare roles or diagnoses, and redact
                anecdotes that could identify someone in a small team, family or town. Replace names inside verbatim
                quotes with [participant] or a pseudonym and keep the original quote offline.
              </p>
            </div>
            <div className="flex flex-col gap-3">
              <h3 className="m-0 font-mono text-[10px] uppercase tracking-[0.12em] text-muted">Strip files and media</h3>
              <p className={CHECK}>
                Remove author and location metadata from PDFs, Word files, images and audio, delete tracked changes
                and comments that reveal names, and avoid uploading raw audio, video or clinical images unless the
                research specifically needs them. Check that filenames do not contain names or dates.
              </p>
            </div>
            <div className="flex flex-col gap-3">
              <h3 className="m-0 font-mono text-[10px] uppercase tracking-[0.12em] text-muted">Separate what you need</h3>
              <p className={CHECK}>
                Upload only the variables or transcript excerpts needed for the analysis. Split a sensitive
                identifier table away from the analysis dataset, and remove open-text answers that were not
                consented for sharing.
              </p>
            </div>
            <div className="flex flex-col gap-3">
              <h3 className="m-0 font-mono text-[10px] uppercase tracking-[0.12em] text-muted">Test safely first</h3>
              <p className={CHECK}>
                Try imports, coding and AI features on synthetic or dummy data before using real transcripts, so you
                know what the feature sends and where it appears.
              </p>
            </div>
          </div>
        </div>
      </PublicSection>

      <PublicSection label="Using AI features with participant data">
        <div className="max-w-3xl flex flex-col gap-4">
          <ul className={LIST}>
            <li>
              <span className="text-ink">Send only what the action needs.</span> AI requests include the selected
              text, card, question or matching source passages described on the{' '}
              <PublicRouteLink to="/privacy">Privacy page</PublicRouteLink>. Do not paste a whole transcript when a
              short excerpt or summary will do.
            </li>
            <li>
              <span className="text-ink">Watch free tiers.</span> Free model tiers may use prompts to improve the
              provider&apos;s models. Keep sensitive research on a paid API key, a provider with appropriate data
              terms, or a local Ollama setup where prompts stay on your machine.
            </li>
            <li>
              <span className="text-ink">Avoid special-category data in prompts.</span> Unless your ethics approval
              and provider terms cover it, do not send health, sexuality, ethnicity, religion, political or
              biometric details to an AI model. De-identify before asking for a summary or coding suggestion.
            </li>
            <li>
              <span className="text-ink">Use your own key carefully.</span> With your own provider key, requests go
              directly to that provider under your account. Root stores usage metadata for allowances but not the
              prompt or answer.
            </li>
          </ul>
        </div>
      </PublicSection>

      <PublicSection label="Retention and deletion instructions">
        <div className="max-w-3xl flex flex-col gap-6">
          <p className={BODY}>
            The <PublicRouteLink to="/retention">retention policy</PublicRouteLink> explains every window. To remove
            research data yourself:
          </p>
          <ol className="m-0 pl-5 flex flex-col gap-3 font-serif text-[16px] leading-[1.6] text-ink-2">
            <li>
              <span className="text-ink">Export anything you need first.</span> Open the project and use Export to
              download JSON or ZIP; there is no recovery after a permanent delete.
            </li>
            <li>
              <span className="text-ink">Delete a project.</span> Use the trash control on the project in the rail
              and confirm “Move to trash”. It is hidden and cannot be opened, but the owner can restore it until the
              purge date shown in Trash — thirty days by default.
            </li>
            <li>
              <span className="text-ink">Delete a project permanently.</span> In Trash choose “Delete forever” and
              confirm. Root removes its rows, documents, datasets, analyses, comments, history and stored files, and
              writes an erasure proof containing no research content. The background sweep purges expired projects
              automatically.
            </li>
            <li>
              <span className="text-ink">Delete library files.</span> Removing a library entry deletes its stored
              file and extracted text; a project only ever referred to it.
            </li>
            <li>
              <span className="text-ink">Erase the whole account.</span> Sign in, open the{' '}
              <PublicRouteLink to="/privacy">Privacy page</PublicRouteLink>, type “erase my account” and confirm.
              Projects, library, memberships and sign-in rows go; usage and billing rows remain only under an
              opaque hash.
            </li>
            <li>
              <span className="text-ink">Ask us if you need confirmation.</span> Email{' '}
              <a className={PUBLIC_LINK} href="mailto:privacy@root.example">
                privacy@root.example
              </a>{' '}
              for help with data-subject requests or backup copies after an erasure.
            </li>
          </ol>
          <p className={BODY}>
            If you realise identifiable or special-category data was uploaded by mistake, delete it promptly and
            follow your institution&apos;s incident procedure; contact us as well if there may have been a personal
            data breach.
          </p>
        </div>
      </PublicSection>
    </StaticPublicPage>
  );
}
