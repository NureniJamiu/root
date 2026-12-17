/**
 * A quiet hint shown in the middle of a blank canvas before the first idea is
 * added. It deliberately has no card, border or shadow so the new project
 * still reads as an empty canvas; only the learning link takes pointer events.
 */
import { LearnLink } from '../ui/LearnLink';

export function EmptyCanvasHint(): JSX.Element {
  return (
    <div
      className="absolute inset-0 z-10 flex items-center justify-center p-4 pointer-events-none"
      data-testid="empty-canvas-hint"
    >
      <div className="flex flex-col items-center gap-1.5 text-center max-w-[340px]">
        <p className="m-0 font-sans text-[13.5px] leading-[21px] text-ink-2">
          Double-click anywhere to add your first idea, or use{' '}
          <span className="font-medium text-ink-strong">+ Add Idea</span> above.
        </p>
        <LearnLink testId="empty-canvas-learn">New to Root? See how it works</LearnLink>
      </div>
    </div>
  );
}
