import { useRouter } from '../../routing';

import { PublicSection, StaticPublicPage } from './StaticPublicPage';

const STEPS: readonly { n: string; title: string; body: string; color: string }[] = [
  {
    n: '01',
    title: 'Map the question',
    body: 'Start with a topic and let it branch. Mark each card as a topic, finding, question or conclusion — or use research types like objective, hypothesis and source. Connect them the way they actually relate.',
    color: 'rgb(var(--topic))',
  },
  {
    n: '02',
    title: 'Gather the evidence',
    body: 'Bring papers into your Evidence Library. Extracted items arrive anchored to the passage they came from and wait as candidates until you accept them. Notes, links and images live inside the idea they support.',
    color: 'rgb(var(--finding))',
  },
  {
    n: '03',
    title: 'Write it up',
    body: 'Open a document beside the canvas. Cite ideas with @, embed a card, or outline a draft from a branch. Citations link back to their cards, and reference lists are generated from those links.',
    color: 'rgb(var(--question))',
  },
];

const PRINCIPLES: readonly { title: string; body: string }[] = [
  {
    title: 'Every claim knows where it came from.',
    body: 'Provenance is required on every card, connector and extracted item. A finding without a source passage, or an interpretation without the finding it derives from, is flagged as a gap.',
  },
  {
    title: 'Checks don’t guess.',
    body: 'Structural checks are deterministic queries over the typed graph — a conclusion with no backing finding, a question with no objective, a method that conflicts with your design. They flag the same thing every time because no generation is involved.',
  },
  {
    title: 'AI proposes. You decide.',
    body: 'AI suggestions arrive as candidates behind an explicit accept. It can help read a paper, propose a comparison or explain a rule, but nothing it produces becomes authoritative on its own — and the app says plainly that it detects neither plagiarism nor AI authorship.',
  },
];

export function AboutPage(): JSX.Element {
  const { navigate } = useRouter();
  return (
    <StaticPublicPage
      kicker="About Root"
      title="Research that shows its sources."
      lede="Root is a research workspace for students and researchers. You map your question and findings on a canvas, keep papers and their evidence anchored to the passages they came from, and write it up in a document that cites real objects."
    >
      <PublicSection label="How it works">
        <ol className="m-0 p-0 list-none grid md:grid-cols-3 gap-8">
          {STEPS.map((s) => (
            <li key={s.n} className="flex flex-col gap-3">
              <span className="h-[3px] w-10" style={{ background: s.color }} aria-hidden="true" />
              <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted">{s.n}</span>
              <h3 className="font-serif font-light text-[26px] leading-tight m-0">{s.title}</h3>
              <p className="font-serif text-[16px] leading-[1.6] text-ink-2 m-0">{s.body}</p>
            </li>
          ))}
        </ol>
      </PublicSection>

      <PublicSection label="What we believe">
        <div className="flex flex-col gap-10">
          {PRINCIPLES.map((p) => (
            <div key={p.title} className="grid md:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] gap-3 md:gap-10">
              <h3 className="font-serif text-[22px] leading-snug m-0">{p.title}</h3>
              <p className="font-serif text-[17px] leading-[1.65] text-ink-2 m-0">{p.body}</p>
            </div>
          ))}
        </div>
      </PublicSection>

      <PublicSection label="Try it">
        <div className="flex flex-wrap items-center justify-between gap-6">
          <p className="font-serif text-[20px] leading-[1.5] m-0 max-w-xl">
            Root is free to start. Bring one question you are working on and see how it maps.
          </p>
          <button
            type="button"
            onClick={() => navigate('/dashboard')}
            className="inline-flex items-center h-12 px-6 bg-inverse text-on-inverse font-mono text-[12px] uppercase tracking-[0.1em] rounded-[2px] hover:bg-accent hover:text-on-accent transition-colors"
          >
            Open your canvas →
          </button>
        </div>
      </PublicSection>
    </StaticPublicPage>
  );
}
