import type { ReactNode } from 'react';

import { useRouter } from '../../routing';
import { Kbd } from '../../ui/Kbd';
import type {
  CalloutBlock,
  CalloutTone,
  FeaturesBlock,
  LessonBlock,
  ListBlock,
  QuoteBlock,
  ShortcutsBlock,
  StepsBlock,
  TableBlock,
  TrackColor,
  TryBlock,
} from '../../learn/types';

import { renderInline } from './inlineText';
import { MediaFrame } from './MediaFrame';

const CALLOUT_STYLE: Record<
  CalloutTone,
  { readonly label: string; readonly border: string; readonly chip: string }
> = {
  tip: { label: 'Tip', border: 'border-finding', chip: 'text-finding' },
  example: { label: 'Example', border: 'border-framing', chip: 'text-framing' },
  warning: { label: 'Careful', border: 'border-question', chip: 'text-question' },
  note: { label: 'Note', border: 'border-rule-strong', chip: 'text-muted' },
};

const TRACK_TEXT: Record<TrackColor, string> = {
  topic: 'text-topic',
  framing: 'text-framing',
  evidence: 'text-evidence',
  methodology: 'text-methodology',
  finding: 'text-finding',
  question: 'text-question',
  conclusion: 'text-conclusion',
  accent: 'text-accent',
};

export function trackTextClass(tone: TrackColor): string {
  return TRACK_TEXT[tone];
}

interface LessonBlocksProps {
  readonly blocks: readonly LessonBlock[];
  readonly tone: TrackColor;
}

export function LessonBlocks({ blocks, tone }: LessonBlocksProps): JSX.Element {
  return (
    <>
      {blocks.map((block, index) => (
        <Block key={index} block={block} tone={tone} />
      ))}
    </>
  );
}

function Block({ block, tone }: { readonly block: LessonBlock; readonly tone: TrackColor }): JSX.Element {
  switch (block.type) {
    case 'p':
      return (
        <p className="m-0 font-serif text-[17.5px] leading-[1.68] text-ink-read">{renderInline(block.text)}</p>
      );
    case 'list':
      return <ListBlockView block={block} />;
    case 'steps':
      return <StepsBlockView block={block} tone={tone} />;
    case 'callout':
      return <CalloutBlockView block={block} />;
    case 'media':
      return <MediaFrame block={block} tone={tone} />;
    case 'features':
      return <FeaturesBlockView block={block} tone={tone} />;
    case 'shortcuts':
      return <ShortcutsBlockView block={block} />;
    case 'table':
      return <TableBlockView block={block} />;
    case 'try':
      return <TryBlockView block={block} tone={tone} />;
    case 'quote':
      return <QuoteBlockView block={block} />;
  }
}

function ListBlockView({ block }: { readonly block: ListBlock }): JSX.Element {
  const Tag = block.ordered ? 'ol' : 'ul';
  return (
    <Tag
      className={`m-0 flex flex-col gap-2 pl-5 font-serif text-[17px] leading-[1.62] text-ink-read ${
        block.ordered ? 'list-decimal' : 'list-disc'
      } marker:text-muted`}
    >
      {block.items.map((item, i) => (
        <li key={i} className="pl-1">
          {renderInline(item)}
        </li>
      ))}
    </Tag>
  );
}

function StepsBlockView({ block, tone }: { readonly block: StepsBlock; readonly tone: TrackColor }): JSX.Element {
  return (
    <ol className="m-0 flex list-none flex-col gap-4 p-0">
      {block.items.map((item, i) => (
        <li key={i} className="flex gap-3.5">
          <span
            className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-rule bg-panel font-mono text-[10px] font-medium ${TRACK_TEXT[tone]}`}
          >
            {i + 1}
          </span>
          <div className="flex min-w-0 flex-col gap-1">
            <h4 className="m-0 font-sans text-[14px] font-semibold leading-[20px] text-ink-strong">
              {renderInline(item.title)}
            </h4>
            <p className="m-0 font-serif text-[16.5px] leading-[1.62] text-ink-read">{renderInline(item.body)}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}

function CalloutBlockView({ block }: { readonly block: CalloutBlock }): JSX.Element {
  const style = CALLOUT_STYLE[block.tone];
  const bodies = Array.isArray(block.body) ? block.body : [block.body];
  return (
    <aside
      className={`flex flex-col gap-2 rounded-[8px] border border-rule border-l-2 bg-panel-2 py-3.5 pr-4 pl-4 ${style.border}`}
      data-testid={`callout-${block.tone}`}
    >
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className={`font-mono text-[10px] uppercase tracking-[0.12em] ${style.chip}`}>
          {style.label}
        </span>
        <h4 className="m-0 font-sans text-[13.5px] font-semibold text-ink-strong">{renderInline(block.title)}</h4>
      </div>
      <div className="flex flex-col gap-2">
        {bodies.map((body, i) => (
          <p key={i} className="m-0 font-serif text-[16.5px] leading-[1.6] text-ink-read">
            {renderInline(body)}
          </p>
        ))}
      </div>
    </aside>
  );
}

function FeaturesBlockView({
  block,
  tone,
}: {
  readonly block: FeaturesBlock;
  readonly tone: TrackColor;
}): JSX.Element {
  return (
    <div className="grid gap-2.5 sm:grid-cols-2">
      {block.items.map((item, i) => (
        <div
          key={i}
          className="flex flex-col gap-1.5 rounded-[8px] border border-rule bg-panel p-3.5 transition-colors hover:border-rule-strong"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="m-0 font-sans text-[13.5px] font-semibold text-ink-strong">{renderInline(item.name)}</h4>
            {item.tag && (
              <span
                className={`rounded-[4px] border border-rule bg-sunken px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-[0.1em] ${TRACK_TEXT[tone]}`}
              >
                {item.tag}
              </span>
            )}
          </div>
          <p className="m-0 font-serif text-[15.5px] leading-[1.58] text-ink-read">{renderInline(item.text)}</p>
        </div>
      ))}
    </div>
  );
}

function ShortcutsBlockView({ block }: { readonly block: ShortcutsBlock }): JSX.Element {
  return (
    <div className="overflow-hidden rounded-[8px] border border-rule bg-panel">
      {block.items.map((item, i) => (
        <div
          key={i}
          className={`flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 px-3.5 py-2.5 ${
            i > 0 ? 'border-t border-rule' : ''
          }`}
        >
          <span className="font-serif text-[16px] leading-snug text-ink-read">{renderInline(item.label)}</span>
          <span className="flex items-center gap-1">
            {item.keys.map((key, k) => (
              <span key={k} className="flex items-center gap-1">
                {k > 0 && (
                  <span className="font-mono text-[10px] text-faint" aria-hidden="true">
                    +
                  </span>
                )}
                <Kbd>{key}</Kbd>
              </span>
            ))}
          </span>
        </div>
      ))}
    </div>
  );
}

function TableBlockView({ block }: { readonly block: TableBlock }): JSX.Element {
  return (
    <div className="overflow-x-auto rounded-[8px] border border-rule bg-panel">
      <table className="w-full border-collapse text-left">
        <thead>
          <tr className="bg-panel-2">
            {block.headers.map((header, i) => (
              <th
                key={i}
                scope="col"
                className="border-b border-rule px-3.5 py-2.5 font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-muted"
              >
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {block.rows.map((row, r) => (
            <tr key={r} className={r > 0 ? 'border-t border-rule' : ''}>
              {row.map((cell, c) => (
                <td
                  key={c}
                  className={`px-3.5 py-2.5 align-top font-sans text-[13px] leading-[19px] ${
                    c === 0 ? 'font-medium text-ink-strong' : 'text-ink-read'
                  }`}
                >
                  {renderInline(cell)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function TryBlockView({ block, tone }: { readonly block: TryBlock; readonly tone: TrackColor }): JSX.Element {
  const { navigate } = useRouter();
  const action = block.action;
  return (
    <section
      className="flex flex-col gap-3 rounded-[8px] border border-rule-strong bg-panel p-4 sm:flex-row sm:items-center sm:justify-between sm:gap-5"
      data-testid="lesson-try"
    >
      <div className="flex min-w-0 flex-col gap-1.5">
        <span className={`font-mono text-[10px] uppercase tracking-[0.12em] ${TRACK_TEXT[tone]}`}>
          Try it
        </span>
        <h4 className="m-0 font-sans text-[14px] font-semibold text-ink-strong">{block.title}</h4>
        <p className="m-0 font-serif text-[16px] leading-[1.58] text-ink-read">{renderInline(block.body)}</p>
      </div>
      {action && (
        <a
          href={action.to}
          onClick={(e) => {
            e.preventDefault();
            navigate(action.to);
            window.scrollTo(0, 0);
          }}
          className="inline-flex h-9 shrink-0 items-center justify-center self-start rounded-[6px] bg-inverse px-4 font-mono text-[11px] uppercase tracking-[0.08em] text-on-inverse transition-colors hover:bg-accent hover:text-on-accent sm:self-center"
        >
          {action.label} →
        </a>
      )}
    </section>
  );
}

function QuoteBlockView({ block }: { readonly block: QuoteBlock }): JSX.Element {
  return (
    <blockquote className="m-0 border-l-2 border-rule-strong pl-4 font-serif text-[20px] leading-[1.5] text-ink-2">
      {renderInline(block.text)}
    </blockquote>
  );
}

/** Plain list of block elements is useful to callers that need a node wrapper. */
export function BlockStack({ children }: { readonly children: ReactNode }): JSX.Element {
  return <div className="flex flex-col gap-5">{children}</div>;
}
