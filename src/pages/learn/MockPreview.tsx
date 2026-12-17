import type { MockSpec, TrackColor } from '../../learn/types';

/**
 * A clearly-labelled wireframe shown when a lesson's media block has no real
 * screenshot or video yet. The shapes follow `mock.kind` so each placeholder
 * still suggests the surface it stands for (canvas, split view, drawer…).
 * Every colour comes from theme tokens so it works in light and dark.
 */

const TRACK_STROKE: Record<TrackColor, string> = {
  topic: 'rgb(var(--topic))',
  framing: 'rgb(var(--framing))',
  evidence: 'rgb(var(--evidence))',
  methodology: 'rgb(var(--methodology))',
  finding: 'rgb(var(--finding))',
  question: 'rgb(var(--question))',
  conclusion: 'rgb(var(--conclusion))',
  accent: 'rgb(var(--accent))',
};

export interface MockPreviewProps {
  readonly spec: MockSpec;
  readonly label: string;
  readonly tone: TrackColor;
}

export function MockPreview({ spec, label, tone }: MockPreviewProps): JSX.Element {
  const accent = TRACK_STROKE[tone];
  return (
    <div className="relative overflow-hidden rounded-[8px] border border-rule bg-panel">
      {/* Window chrome */}
      <div className="flex items-center justify-between gap-3 border-b border-rule bg-panel-2 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex shrink-0 gap-1" aria-hidden="true">
            <span className="h-1.5 w-1.5 rounded-full bg-rule-strong" />
            <span className="h-1.5 w-1.5 rounded-full bg-rule-strong" />
            <span className="h-1.5 w-1.5 rounded-full bg-rule-strong" />
          </span>
          <span className="truncate font-mono text-[10px] uppercase tracking-[0.1em] text-muted">
            {spec.title}
          </span>
        </div>
        <span className="inline-flex shrink-0 items-center gap-1 rounded-[4px] border border-rule bg-panel px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-[0.1em] text-muted">
          <span
            className="h-1.5 w-1.5 rounded-full"
            style={{ background: accent }}
            aria-hidden="true"
          />
          {label}
        </span>
      </div>

      <div className="p-3 sm:p-4" aria-hidden="true">
        {spec.kind === 'canvas' && <CanvasMock labels={spec.labels} accent={accent} />}
        {spec.kind === 'split' && <SplitMock labels={spec.labels} accent={accent} />}
        {spec.kind === 'list' && <ListMock labels={spec.labels} accent={accent} />}
        {spec.kind === 'panel' && <PanelMock labels={spec.labels} accent={accent} />}
        {spec.kind === 'modal' && <ModalMock labels={spec.labels} accent={accent} />}
        {spec.kind === 'card' && <CardMock labels={spec.labels} accent={accent} />}
      </div>
    </div>
  );
}

interface VariantProps {
  readonly labels: readonly string[];
  readonly accent: string;
}

function Bar({ w, dim = false }: { readonly w: string; readonly dim?: boolean }): JSX.Element {
  return <span className={`block h-1.5 rounded-full ${dim ? 'bg-sunken-3' : 'bg-rule-2'}`} style={{ width: w }} />;
}

function Dots(): JSX.Element {
  return (
    <div
      className="absolute inset-0 opacity-70"
      style={{
        backgroundImage: 'radial-gradient(rgb(var(--dot)) 1px, transparent 1px)',
        backgroundSize: '14px 14px',
      }}
    />
  );
}

function CanvasMock({ labels, accent }: VariantProps): JSX.Element {
  const first = labels[0] ?? 'Topic';
  const rest = labels.slice(1);
  return (
    <div className="relative min-h-[190px] overflow-hidden rounded-[6px] border border-rule bg-canvas p-3 sm:p-4">
      <Dots />
      <div className="relative flex flex-col gap-3 sm:flex-row sm:items-center">
        <div
          className="max-w-[190px] shrink-0 rounded-[6px] border bg-panel px-2.5 py-2 shadow-[0_2px_6px_rgb(var(--shadow)/0.06)]"
          style={{ borderColor: accent }}
        >
          <span className="block h-1.5 w-8 rounded-full" style={{ background: accent }} />
          <span className="mt-1.5 block truncate font-sans text-[11px] font-medium text-ink-strong">
            {first}
          </span>
        </div>
        <div className="flex flex-1 flex-col gap-2">
          {rest.slice(0, 4).map((item, i) => (
            <div key={i} className="flex items-center gap-2">
              <svg width="22" height="8" viewBox="0 0 22 8" className="shrink-0" aria-hidden="true">
                <line
                  x1="0"
                  y1="4"
                  x2="22"
                  y2="4"
                  stroke={i % 2 === 0 ? accent : 'rgb(var(--rule-strong))'}
                  strokeWidth="1.4"
                  strokeDasharray={i % 2 === 1 ? '3 3' : undefined}
                />
                <circle cx="22" cy="4" r="2.2" fill={i % 2 === 0 ? accent : 'rgb(var(--rule-strong))'} />
              </svg>
              <div
                className={`min-w-0 flex-1 rounded-[6px] border bg-panel px-2.5 py-1.5 ${
                  i % 2 === 1 ? 'border-rule-strong' : 'border-rule'
                }`}
              >
                <span className="block truncate font-sans text-[11.5px] text-ink-read">{item}</span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function SplitMock({ labels, accent }: VariantProps): JSX.Element {
  const left = labels.slice(0, Math.ceil(labels.length / 2));
  const right = labels.slice(Math.ceil(labels.length / 2));
  return (
    <div className="grid min-h-[190px] grid-cols-[1fr_1fr] overflow-hidden rounded-[6px] border border-rule bg-panel">
      <div className="relative border-r border-rule bg-canvas p-3">
        <Dots />
        <div className="relative flex flex-col gap-2">
          {left.map((item, i) => (
            <div
              key={i}
              className={`rounded-[6px] border bg-panel px-2.5 py-1.5 ${
                i === 0 ? 'ml-3 border-rule' : 'mr-2 border-rule'
              }`}
              style={i === 0 ? { borderColor: accent } : undefined}
            >
              <span className="block truncate font-sans text-[11px] text-ink-read">{item}</span>
            </div>
          ))}
        </div>
      </div>
      <div className="flex flex-col gap-2.5 p-3">
        {right.length > 0 ? (
          right.map((item, i) => (
            <div key={i} className="flex flex-col gap-1.5">
              <span
                className={`block font-serif text-[13px] leading-snug ${
                  i === 0 ? 'text-ink-strong' : 'text-ink-read'
                }`}
              >
                {item}
              </span>
              <Bar w={i === 0 ? '62%' : '88%'} dim />
              <Bar w={i === 0 ? '78%' : '54%'} dim />
            </div>
          ))
        ) : (
          <>
            <Bar w="55%" />
            <Bar w="88%" dim />
            <Bar w="72%" dim />
          </>
        )}
      </div>
    </div>
  );
}

function ListMock({ labels, accent }: VariantProps): JSX.Element {
  return (
    <div className="overflow-hidden rounded-[6px] border border-rule bg-panel">
      {labels.map((item, i) => (
        <div
          key={i}
          className={`flex items-center gap-2.5 px-2.5 py-2 ${
            i > 0 ? 'border-t border-rule' : ''
          } ${i === 0 ? 'bg-sunken/60' : ''}`}
        >
          <span
            className="h-2 w-2 shrink-0 rounded-[3px]"
            style={{ background: i === 0 ? accent : 'rgb(var(--rule-strong))' }}
          />
          <span className="min-w-0 flex-1 truncate font-sans text-[11.5px] text-ink-read">{item}</span>
          <span className="hidden shrink-0 gap-1 sm:flex">
            <Bar w="26px" dim />
            <Bar w="14px" dim />
          </span>
        </div>
      ))}
    </div>
  );
}

function PanelMock({ labels, accent }: VariantProps): JSX.Element {
  return (
    <div className="ml-auto flex min-h-[190px] w-full max-w-[330px] flex-col overflow-hidden rounded-[6px] border border-rule bg-panel">
      <div
        className="h-1 w-full shrink-0"
        style={{ background: `linear-gradient(90deg, ${accent}, rgb(var(--rule)) 70%)` }}
      />
      <div className="flex flex-col gap-2 p-3">
        {labels.map((item, i) => (
          <div
            key={i}
            className={`rounded-[6px] border px-2.5 py-2 ${
              i === 0 ? 'bg-sunken/60' : 'bg-canvas'
            } ${i === 0 ? 'border-rule-strong' : 'border-rule'}`}
          >
            <span className="block font-sans text-[11px] leading-[16px] text-ink-read">{item}</span>
            {i < 2 && (
              <span className="mt-1.5 block">
                <Bar w="64%" dim />
              </span>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function ModalMock({ labels, accent }: VariantProps): JSX.Element {
  return (
    <div className="relative flex min-h-[200px] items-center justify-center overflow-hidden rounded-[6px] border border-rule bg-sunken/70 p-4">
      <Dots />
      <div className="relative w-full max-w-[320px] rounded-[8px] border border-rule-strong bg-panel p-4 shadow-[0_8px_24px_rgb(var(--shadow)/0.08)]">
        <div className="mb-3 flex items-center gap-2">
          <span className="h-2 w-2 rounded-full" style={{ background: accent }} />
          <Bar w="44%" />
        </div>
        <div className="flex flex-col gap-1.5">
          <div className="mb-1 h-8 rounded-[6px] border border-rule bg-canvas px-2.5 py-2">
            <span className="block font-sans text-[11px] text-muted">{labels[0] ?? ''}</span>
          </div>
          {labels.slice(1, 5).map((item, i) => (
            <div
              key={i}
              className="flex items-center justify-between gap-2 rounded-[6px] border border-rule px-2.5 py-1.5"
            >
              <span className="min-w-0 truncate font-sans text-[11px] text-ink-read">{item}</span>
              <span className="h-3 w-3 shrink-0 rounded-[4px] border border-rule-strong bg-canvas" />
            </div>
          ))}
          {labels.length > 5 && (
            <span className="mt-1 block font-sans text-[10.5px] text-muted">{labels[5]}</span>
          )}
        </div>
      </div>
    </div>
  );
}

function CardMock({ labels, accent }: VariantProps): JSX.Element {
  return (
    <div className="flex min-h-[170px] items-center justify-center rounded-[6px] border border-rule bg-canvas p-4">
      <div className="w-full max-w-[330px] rounded-[8px] border border-rule-strong bg-panel p-3.5 shadow-[0_4px_14px_rgb(var(--shadow)/0.06)]">
        <div className="mb-3 h-1 w-9 rounded-full" style={{ background: accent }} />
        <div className="flex flex-col gap-2">
          {labels.map((item, i) => (
            <div
              key={i}
              className={`rounded-[6px] px-2.5 py-2 ${
                i === 0 ? 'border border-rule-strong bg-panel-2' : 'border border-rule bg-canvas'
              }`}
            >
              <span
                className={`block font-sans text-[11.5px] leading-[17px] ${
                  i === 0 ? 'font-medium text-ink-strong' : 'text-ink-read'
                }`}
              >
                {item}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
