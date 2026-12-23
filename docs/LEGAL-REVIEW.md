# Legal review checklist (placeholder)

**Status:** Not yet reviewed. This is a working checklist for counsel, not a
legal opinion and not sign-off. The public legal pages are plain-language
drafts that mirror the current product behaviour; they need review before a
commercial launch or before signing institutional data-processing agreements.

**Owner:** _TBD (founder / operations)_  
**Reviewer:** _TBD (qualified counsel in the operating jurisdiction)_  
**Last reviewed:** _Not yet reviewed — placeholder created 23 December 2026_  
**Next review trigger:** Any material change to data flows, subprocessors,
pricing, retention windows or the operating entity.

## Pages in scope

- `/terms` — Terms of Service (`src/pages/public/TermsPage.tsx`)
- `/privacy` — Privacy page (`src/pages/public/PrivacyPage.tsx`)
- `/dpa` — Data Processing Agreement summary and subprocessor list (`src/pages/public/DpaPage.tsx`)
- `/research-data` — Research-data guidance (`src/pages/public/ResearchDataPage.tsx`)
- `/retention` — Retention policy (`src/pages/public/RetentionPage.tsx`)

## 1. Entity, contact and governing law

- [ ] Confirm the legal entity, registered address and company number to name in the Terms and DPA.
- [ ] Replace placeholder contact addresses (`legal@root.example`, `privacy@root.example`) with monitored addresses on the production domain.
- [ ] Choose governing law, jurisdiction and dispute-resolution/arbitration wording.
- [ ] Confirm consumer-law, distance-selling and cancellation rights for the operating jurisdictions.
- [ ] Confirm age/eligibility wording and any parental-consent requirement.
- [ ] Check trade-name, copyright and trademark notices.

## 2. Terms of Service

- [ ] Confirm licence wording for hosting, processing, backups and exports is sufficient and not broader than needed.
- [ ] Review acceptable-use restrictions and suspension/termination mechanics against the implemented controls.
- [ ] Review subscription, renewal, price-change, refund and tax wording for the Stripe checkout configuration.
- [ ] Set a defensible liability cap, exclusions and carve-outs (including non-excludable liability).
- [ ] Review AI-output disclaimer and whether additional professional-advice disclaimers are needed.
- [ ] Review survival clauses, notices, assignment, force majeure and entire-agreement wording.
- [ ] Confirm how changes to the Terms are notified and accepted, including for existing signed-in users.
- [ ] Confirm link to Terms from the footer and the sign-up flow remains present and accessible.

## 3. Privacy and UK/EU GDPR / data-protection compliance

- [ ] Identify the controller(s), any DPO or representative, and whether UK ICO / EU supervisory-authority registration or fees apply.
- [ ] Verify lawful bases for account, research-content, billing, security and usage processing.
- [ ] Verify international-transfer mechanism statements for each processor (SCCs, UK IDTA/Addendum, adequacy).
- [ ] Confirm cookie/session disclosure and whether a cookie banner/consent is required in any target market.
- [ ] Confirm the retention schedule against `src/lib/retention.ts`, purge sweep and hosting backup settings.
- [ ] Confirm data-subject request workflow and response timelines.
- [ ] Confirm breach-notification process, log retention and incident-response owner.
- [ ] Review whether the service is a "processor" for research content and a "controller" for account data in every target market.
- [ ] Confirm children's-data and special-category-data positions.
- [ ] Confirm whether a Data Protection Impact Assessment (DPIA) is needed for AI features or sensitive research data.

## 4. Data Processing Agreement and subprocessors

- [ ] Convert the `/dpa` summary into a signable DPA template, including annexes for subject matter, duration, data types, security measures and subprocessors.
- [ ] Check required processor clauses: documented instructions, confidentiality, security, assistance, breach notice, deletion/return, audit and liability.
- [ ] Collect and attach current DPAs/terms for each subprocessor:
  - [ ] Cloudflare (Workers, D1, R2, rate limiting)
  - [ ] Stripe (payments and billing portal)
  - [ ] Resend (transactional email)
  - [ ] Google Gemini
  - [ ] Anthropic Claude
  - [ ] OpenRouter
  - [ ] Tavily (when configured)
  - [ ] Wikipedia / OpenAlex (research lookup queries; confirm whether listed as independent services or processors)
- [ ] Confirm subprocessor change-notification and objection mechanism.
- [ ] Confirm data residency options and any customer-region commitments (particularly D1/R2 configuration).
- [ ] Confirm support for customer audits and security questionnaires.
- [ ] Review "no formal certifications" statement and add any certifications actually obtained.

## 5. Research-data guidance and AI disclosures

- [ ] Review consent and ethics guidance with a data-protection specialist; ensure it does not imply Root is an ethics board or approved repository.
- [ ] Confirm AI provider data-use descriptions (free-tier training, retention, user keys) match current provider terms.
- [ ] Confirm AI transparency disclosures and whether any jurisdiction requires additional notices for automated decision-making or model training.
- [ ] Verify the guidance's de-identification checklist and deletion instructions match the shipped UI.
- [ ] Confirm incident-reporting and participant-data-mistake wording.

## 6. Retention and deletion

- [ ] Confirm default 30-day restore window, allowed 1–365-day configuration range and wording about the Trash date.
- [ ] Confirm treatment of provider backups after purges and account erasure; update wording if backup windows are published.
- [ ] Confirm what is retained after account erasure (opaque subject hash, usage/billing rows, erasure proofs) and for how long.
- [ ] Confirm library-original deletion behaviour and project-purge scope against lifecycle code.
- [ ] Confirm invitation/session expiry wording.

## 7. Accessibility, records and launch gate

- [ ] Confirm pages meet WCAG AA colour contrast, heading structure and keyboard navigation.
- [ ] Add effective dates and version history once approved.
- [ ] Record version-controlled approval note with reviewer name, date and jurisdiction.
- [ ] Confirm the public route tests cover all five routes after any wording/layout change.
- [ ] Obtain written sign-off before removing this placeholder status.

## Sign-off

| Role | Name | Date | Version reviewed | Notes |
| --- | --- | --- | --- | --- |
| Founder / operator | _TBD_ | _TBD_ | _Draft_ | _Pending_ |
| Legal counsel | _TBD_ | _TBD_ | _Draft_ | _Pending_ |
