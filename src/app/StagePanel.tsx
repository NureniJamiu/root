/**
 * The post-intake view (product-decisions §4, M0 plan D10): the eight stages
 * as views over the canvas, the one in focus selected, the next steps for it
 * beside them, and the whole canvas one click away ("All stages").
 *
 * Stage state comes from `stageStates` (derived, never stored). Focusing a
 * stage dims the cards outside it; it never hides or moves anything.
 */
import { useState } from 'react';

import { STAGE_IDS, STAGES, stageStates, useCanvasStore } from '../data';
import type { NodeType, StageId, UUID } from '../data';
import { useLibraryStore } from '../library';
import { nextSteps } from './nextSteps';
import type { NextStepAction } from './nextSteps';

/** Short names for the stage list; the full name is the tooltip. */
const SHORT: Record<StageId, string> = {
  topic: 'Topic',
  problem: 'Problem',
  literature: 'Literature',
  framework: 'Framework',
  methodology: 'Methodology',
  data: 'Data',
  interpretation: 'Interpretation',
  documentation: 'Writing',
};

export interface StagePanelProps {
  /** The stage in focus, or null for all stages. */
  readonly focus: StageId | null;
  readonly onFocus: (stage: StageId | null) => void;
  readonly onAdd: (type: NodeType) => void;
  readonly onShow: (nodeId: UUID) => void;
  readonly onWrite: () => void;
  /** Run the intake again. */
  readonly onRerunIntake: () => void;
  /** Open the context-aware methodology diagnostic & candidate proposal drawer. */
  readonly onMethodologyIntake?: () => void;
  /** Open the Stage 7 Interpretation-against-literature drawer. */
  readonly onOpenInterpretation?: () => void;
}

const META = 'font-sans text-[11.5px] text-muted';
const LINK_BUTTON = 'bg-transparent border-0 p-0 font-sans text-[11.5px] cursor-pointer';

export function StagePanel({
  focus,
  onFocus,
  onAdd,
  onShow,
  onWrite,
  onRerunIntake,
  onMethodologyIntake,
  onOpenInterpretation,
}: StagePanelProps): JSX.Element {
  const canvas = useCanvasStore((s) => s.canvas);
  const library = useLibraryStore((s) => s.libraryGraphView);
  const [open, setOpen] = useState(true);
  const states = stageStates(canvas, library);
  const steps = nextSteps(canvas, focus, library);

  const run = (action: NextStepAction): void => {
    if (action.kind === 'add') onAdd(action.type);
    else if (action.kind === 'show') onShow(action.nodeId);
    else if (action.kind === 'methodology-intake') onMethodologyIntake?.();
    else if (action.kind === 'interpret') onOpenInterpretation?.();
    else onWrite();
  };

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={`absolute top-3 left-3 z-10 h-7 px-2.5 bg-panel/95 border border-rule rounded-[8px] text-ink-3 hover:text-ink-strong cursor-pointer font-sans text-[11.5px]`}
        data-testid="stage-panel-open"
      >
        Stages{focus ? ` · ${SHORT[focus]}` : ''}
      </button>
    );
  }

  return (
    <aside
      className="absolute top-3 left-3 z-10 w-[228px] max-h-[calc(100%-96px)] overflow-y-auto bg-panel/95 backdrop-blur-[2px] border border-rule rounded-[10px] flex flex-col"
      style={{ boxShadow: '0 2px 8px rgb(var(--shadow) / 0.04)' }}
      aria-label="Research stages"
      data-testid="stage-panel"
    >
      <div className="flex items-baseline justify-between px-3.5 pt-3 pb-1.5">
        <span className={`${META} font-medium`}>Research stages</span>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className={`${LINK_BUTTON} text-ink-3 hover:text-ink-strong`}
          data-testid="stage-panel-hide"
        >
          Hide
        </button>
      </div>

      <ol className="m-0 px-2 pb-1 list-none flex flex-col gap-0.5">
        {states.map((s) => {
          const selected = focus === s.stage;
          return (
            <li key={s.stage}>
              <button
                type="button"
                onClick={() => onFocus(s.stage)}
                aria-pressed={selected}
                title={STAGES[s.stage].label}
                className={`w-full flex items-center gap-2 px-1.5 h-7 rounded-[7px] border-0 cursor-pointer text-left ${
                  selected ? 'bg-sunken-2 text-ink-strong' : 'bg-transparent text-ink-read hover:bg-subtle'
                }`}
                data-testid={`stage-${s.stage}`}
                data-state={s.state}
              >
                <span className="font-sans text-[11px] text-muted w-3 text-right tabular-nums">{STAGES[s.stage].order}</span>
                <span
                  aria-hidden="true"
                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                    s.state === 'in-progress' ? 'bg-topic' : 'border border-rule-strong'
                  }`}
                />
                <span className="flex-1 font-sans text-[12.5px]">{SHORT[s.stage]}</span>
                {s.issues.length > 0 && (
                  <span className="font-sans text-[11px] text-danger" data-testid={`stage-${s.stage}-issues`}>
                    {s.issues.length}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ol>
      <span className="sr-only">
        {STAGE_IDS.length} stages; a filled dot means the stage has cards.
      </span>

      <div className="flex items-center justify-between px-3.5 py-2">
        <button
          type="button"
          onClick={() => onFocus(null)}
          aria-pressed={focus === null}
          className={`${LINK_BUTTON} ${
            focus === null ? 'text-ink-strong' : 'text-ink-3 hover:text-ink-strong'
          }`}
          data-testid="stage-all"
        >
          All stages
        </button>
        <button
          type="button"
          onClick={onRerunIntake}
          className={`${LINK_BUTTON} text-ink-3 hover:text-ink-strong`}
          data-testid="stage-rerun-intake"
        >
          Starting point
        </button>
      </div>

      <section className="border-t border-rule px-3.5 py-3 flex flex-col gap-2.5" data-testid="next-steps">
        <div className="flex items-baseline justify-between gap-2">
          <span className={`${META} font-medium`}>
            Next steps{focus ? ` · ${SHORT[focus]}` : ''}
          </span>
          {focus === 'methodology' && onMethodologyIntake && (
            <button
              type="button"
              onClick={onMethodologyIntake}
              className={`${LINK_BUTTON} text-accent hover:text-ink-strong`}
              data-testid="stage-methodology-intake"
            >
              Propose
            </button>
          )}
          {focus === 'interpretation' && onOpenInterpretation && (
            <button
              type="button"
              onClick={onOpenInterpretation}
              className={`${LINK_BUTTON} text-accent hover:text-ink-strong`}
              data-testid="stage-interpretation-compare"
            >
              Compare
            </button>
          )}
        </div>
        {steps.length === 0 ? (
          <p className="m-0 font-sans text-[12.5px] leading-[18px] text-muted" data-testid="next-steps-empty">
            {focus ? 'Nothing to do in this stage for now.' : 'No checks need attention.'}
          </p>
        ) : (
          <ul className="m-0 p-0 list-none flex flex-col gap-2.5">
            {steps.map((step) => (
              <li key={step.id} className="flex flex-col gap-1" data-testid={`next-step-${step.id}`}>
                <span className="font-sans text-[12.5px] leading-[19px] text-ink">{step.text}</span>
                {step.action && (
                  <button
                    type="button"
                    onClick={() => run(step.action!)}
                    className={`${LINK_BUTTON} self-start text-accent hover:text-ink-strong hover:underline`}
                    data-testid={`next-step-${step.id}-action`}
                  >
                    {step.action.label}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </aside>
  );
}
