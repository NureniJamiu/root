/**
 * The landing page's core claim: provenance, then the three things that
 * follow from it. Four numbered claims in order, on a hairline-ruled list.
 */

import { Reveal } from './Reveal';
import { ScrubText } from './ScrubText';

interface Claim {
  readonly n: string;
  readonly kicker: string;
  readonly title: string;
  readonly body: string;
  readonly note: string;
  readonly color: string;
}

const CLAIMS: readonly Claim[] = [
  {
    n: '01',
    kicker: 'Provenance',
    title: 'Every claim traces back to its source.',
    body: 'Bring a paper into your Evidence Library and the original document stays intact. Every extracted item is anchored to the exact passage it came from — page, position and quote you can open. Extracted items arrive as candidates; nothing enters your work until you accept it.',
    note: 'Evidence Library · passage anchors · human accept',
    color: 'rgb(var(--finding))',
  },
  {
    n: '02',
    kicker: 'Citations',
    title: 'Citations that can’t be hallucinated.',
    body: 'In your document, a citation is a link to a card or a verified source in your project — not reference text a model typed from memory. Reference lists are built from those links. When AI drafts beside you, every citation is checked against your project and any it made up is dropped.',
    note: 'Inline @ citations · generated reference lists · APA, Harvard, MLA, IEEE, Chicago',
    color: 'rgb(var(--topic))',
  },
  {
    n: '03',
    kicker: 'Deterministic checks',
    title: 'Research-quality checks that never guess.',
    body: 'Structural checks run as deterministic queries over your typed graph, not as AI judgment. A conclusion with no backing finding, a research question with no objective, an analysis that doesn’t fit your design — each is a fact about your work, flagged the same way every time. AI is kept for genuinely semantic judgment, in a separate tier.',
    note: 'Typed cards & connectors · methodology compatibility · Research Review',
    color: 'rgb(var(--framing))',
  },
  {
    n: '04',
    kicker: 'Literature comparison',
    title: 'Your findings, compared against the literature you verified.',
    body: 'Ask Root to compare a finding on your canvas with papers you accepted in your Evidence Library. It proposes consistent-with or conflicts-with links backed by verbatim quotes you can open at the source, alongside an explicit Limitations & caveats section. You accept, edit or dismiss each suggestion — nothing is asserted for you.',
    note: 'Interpretation cards · verbatim quotes · source reader',
    color: 'rgb(var(--evidence))',
  },
];

export function Claims(): JSX.Element {
  return (
    <section id="why-root" className="border-y border-rule bg-panel scroll-mt-16">
      <div className="max-w-6xl mx-auto px-6 md:px-8 py-24 md:py-32">
        <Reveal as="p" variant="fade" className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted mb-8">
          Why Root
        </Reveal>
        <ScrubText
          className="font-serif font-light text-[32px] md:text-[54px] leading-[1.12] tracking-[-0.02em] text-ink max-w-4xl mb-16 md:mb-24"
          text="General-purpose AI can write a paragraph.  It can’t tell you where each claim came from, whether a citation is real, or whether the structure of your research holds.  Root is built on one rule: *every claim knows where it came from.*"
        />

        <ol className="m-0 p-0 list-none border-t border-ink">
          {CLAIMS.map((claim, i) => (
            <Reveal
              as="li"
              key={claim.n}
              delay={i * 70}
              className="grid md:grid-cols-[200px_minmax(0,1fr)] gap-5 md:gap-12 py-10 md:py-14 border-b border-rule last:border-b-0"
            >
              <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted flex items-center gap-2.5 h-fit">
                <span className="w-2 h-2 rounded-[1px] shrink-0" style={{ background: claim.color }} aria-hidden="true" />
                <span>
                  {claim.n} · {claim.kicker}
                </span>
              </p>
              <div className="max-w-2xl">
                <h3 className="font-serif font-light text-[30px] md:text-[40px] leading-[1.08] tracking-[-0.02em] text-ink m-0 mb-4">
                  {claim.title}
                </h3>
                <p className="font-serif text-[17px] md:text-[19px] leading-[1.6] text-ink-2 m-0 mb-6">{claim.body}</p>
                <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-faint m-0 pt-4 border-t border-rule">
                  {claim.note}
                </p>
              </div>
            </Reveal>
          ))}
        </ol>
      </div>
    </section>
  );
}
