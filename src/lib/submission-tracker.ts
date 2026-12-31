/**
 * Manuscript submission tracking, status lifecycle audit, reviewer response management,
 * and point-by-point response-to-reviewers rebuttal letter generation.
 *
 * Implements editorial response workflows:
 * - Tracking submissions per manuscript venue (planned, submitted, under review, revision, accepted, rejected, withdrawn).
 * - Finite state machine enforcing valid editorial transitions with immutable audit history.
 * - Ingestion and structuring of reviewer comments, linking responses and manuscript line/section changes.
 * - Production-ready, publication-standard Response to Reviewers rebuttal letter export (Markdown/JSON).
 *
 * Free of external dependencies and AI judgment.
 */

/* -------------------------------------------------------------------------- */
/* Types & States                                                             */
/* -------------------------------------------------------------------------- */

export type SubmissionStatus =
  | 'planned'
  | 'submitted'
  | 'under-review'
  | 'revision'
  | 'accepted'
  | 'rejected'
  | 'withdrawn';

export type ReviewDecisionOutcome =
  | 'accept'
  | 'minor-revision'
  | 'major-revision'
  | 'reject-resubmit'
  | 'reject';

export type CommentStatus = 'todo' | 'addressed' | 'clarified' | 'disagreed';

export interface AuditRecord {
  readonly id: string;
  readonly fromStatus: SubmissionStatus;
  readonly toStatus: SubmissionStatus;
  readonly reason?: string;
  readonly actor: string;
  readonly timestamp: string;
}

export interface ReviewerCommentItem {
  readonly id: string;
  readonly reviewer: string; // e.g. "Reviewer 1", "Associate Editor"
  readonly commentNumber: number;
  readonly originalComment: string;
  readonly authorResponse: string;
  readonly manuscriptChanges?: string; // Specific changes and line/section references
  readonly status: CommentStatus;
}

export interface ReviewRound {
  readonly roundNumber: number;
  readonly decisionDate?: string;
  readonly outcome?: ReviewDecisionOutcome;
  readonly editorNotes?: string;
  readonly comments: readonly ReviewerCommentItem[];
}

export interface SubmissionVenueTracker {
  readonly id: string;
  readonly projectId: string;
  readonly documentId: string;
  readonly manuscriptTitle: string;
  readonly targetVenue: string;
  readonly currentStatus: SubmissionStatus;
  readonly linkedPackageVersion?: number;
  readonly linkedPackageId?: string;
  readonly plannedDate?: string;
  readonly submittedDate?: string;
  readonly decisionDate?: string;
  readonly decisionNotes?: string;
  readonly auditHistory: readonly AuditRecord[];
  readonly reviewRounds: readonly ReviewRound[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

/* -------------------------------------------------------------------------- */
/* State Machine & Transitions                                                */
/* -------------------------------------------------------------------------- */

const ALLOWED_TRANSITIONS: Record<SubmissionStatus, readonly SubmissionStatus[]> = {
  planned: ['submitted', 'withdrawn'],
  submitted: ['under-review', 'rejected', 'withdrawn'],
  'under-review': ['revision', 'accepted', 'rejected', 'withdrawn'],
  revision: ['submitted', 'under-review', 'withdrawn'],
  accepted: [], // Terminal success
  rejected: ['planned'], // May be recycled to plan a new venue
  withdrawn: ['planned'],
};

export function canTransition(from: SubmissionStatus, to: SubmissionStatus): boolean {
  if (from === to) return true;
  const allowed = ALLOWED_TRANSITIONS[from];
  return allowed ? allowed.includes(to) : false;
}

export function createSubmissionTracker(input: {
  readonly id: string;
  readonly projectId: string;
  readonly documentId: string;
  readonly manuscriptTitle: string;
  readonly targetVenue: string;
  readonly linkedPackageVersion?: number;
  readonly linkedPackageId?: string;
  readonly actor: string;
  readonly timestamp?: string;
}): SubmissionVenueTracker {
  const now = input.timestamp ?? new Date().toISOString();
  return {
    id: input.id,
    projectId: input.projectId,
    documentId: input.documentId,
    manuscriptTitle: input.manuscriptTitle,
    targetVenue: input.targetVenue,
    currentStatus: 'planned',
    linkedPackageVersion: input.linkedPackageVersion,
    linkedPackageId: input.linkedPackageId,
    plannedDate: now,
    auditHistory: [
      {
        id: `audit-${input.id}-0`,
        fromStatus: 'planned',
        toStatus: 'planned',
        reason: 'Initial submission plan created',
        actor: input.actor,
        timestamp: now,
      },
    ],
    reviewRounds: [],
    createdAt: now,
    updatedAt: now,
  };
}

export function updateSubmissionStatus(
  tracker: SubmissionVenueTracker,
  newStatus: SubmissionStatus,
  options: {
    readonly actor: string;
    readonly reason?: string;
    readonly decisionDate?: string;
    readonly decisionNotes?: string;
    readonly timestamp?: string;
  },
): SubmissionVenueTracker {
  if (!canTransition(tracker.currentStatus, newStatus)) {
    throw new Error(
      `Invalid submission status transition from '${tracker.currentStatus}' to '${newStatus}'.`,
    );
  }

  const now = options.timestamp ?? new Date().toISOString();
  const newAudit: AuditRecord = {
    id: `audit-${tracker.id}-${tracker.auditHistory.length}`,
    fromStatus: tracker.currentStatus,
    toStatus: newStatus,
    reason: options.reason,
    actor: options.actor,
    timestamp: now,
  };

  return {
    ...tracker,
    currentStatus: newStatus,
    submittedDate:
      newStatus === 'submitted' && !tracker.submittedDate ? now : tracker.submittedDate,
    decisionDate: options.decisionDate ?? tracker.decisionDate,
    decisionNotes: options.decisionNotes ?? tracker.decisionNotes,
    auditHistory: [...tracker.auditHistory, newAudit],
    updatedAt: now,
  };
}

/* -------------------------------------------------------------------------- */
/* Review Rounds & Comment Management                                         */
/* -------------------------------------------------------------------------- */

export function parseRawReviewerComments(
  rawText: string,
  defaultReviewer: string = 'Reviewer 1',
): readonly ReviewerCommentItem[] {
  if (!rawText.trim()) return [];

  const lines = rawText.split(/\r?\n/);
  const items: ReviewerCommentItem[] = [];

  let currentReviewer = defaultReviewer;
  let currentCommentText = '';
  let commentCounter = 1;

  const flush = () => {
    if (currentCommentText.trim()) {
      items.push({
        id: `comment-${items.length + 1}`,
        reviewer: currentReviewer,
        commentNumber: commentCounter++,
        originalComment: currentCommentText.trim(),
        authorResponse: '',
        status: 'todo',
      });
      currentCommentText = '';
    }
  };

  const reviewerHeadingRegex = /^(?:#+\s*)?(Reviewer\s*#?\d+|Associate Editor|Editor-in-Chief|Editor):?/i;
  const itemNumberedRegex = /^(?:#+\s*)?(?:(?:Major|Minor|General)\s*)?(?:Point|Comment|\bIssue\b)?\s*#?(\d+)[:.)]\s*(.*)$/i;

  for (const line of lines) {
    const reviewerMatch = reviewerHeadingRegex.exec(line.trim());
    if (reviewerMatch) {
      flush();
      currentReviewer = reviewerMatch[1].trim();
      commentCounter = 1;
      continue;
    }

    const itemMatch = itemNumberedRegex.exec(line.trim());
    if (itemMatch) {
      flush();
      currentCommentText = itemMatch[2] ? itemMatch[2].trim() : '';
      continue;
    }

    if (line.trim().length > 0) {
      currentCommentText = currentCommentText ? `${currentCommentText}\n${line}` : line;
    }
  }

  flush();
  return items;
}

export function addReviewRound(
  tracker: SubmissionVenueTracker,
  round: {
    readonly roundNumber: number;
    readonly decisionDate?: string;
    readonly outcome?: ReviewDecisionOutcome;
    readonly editorNotes?: string;
    readonly comments: readonly ReviewerCommentItem[];
  },
): SubmissionVenueTracker {
  const existingRounds = tracker.reviewRounds.filter((r) => r.roundNumber !== round.roundNumber);
  const updatedRounds = [...existingRounds, round].sort((a, b) => a.roundNumber - b.roundNumber);

  return {
    ...tracker,
    reviewRounds: updatedRounds,
    updatedAt: new Date().toISOString(),
  };
}

export function updateCommentResponse(
  tracker: SubmissionVenueTracker,
  roundNumber: number,
  commentId: string,
  update: {
    readonly authorResponse?: string;
    readonly manuscriptChanges?: string;
    readonly status?: CommentStatus;
  },
): SubmissionVenueTracker {
  const updatedRounds = tracker.reviewRounds.map((round) => {
    if (round.roundNumber !== roundNumber) return round;

    const updatedComments = round.comments.map((comment) => {
      if (comment.id !== commentId) return comment;
      return {
        ...comment,
        authorResponse: update.authorResponse !== undefined ? update.authorResponse : comment.authorResponse,
        manuscriptChanges:
          update.manuscriptChanges !== undefined ? update.manuscriptChanges : comment.manuscriptChanges,
        status: update.status !== undefined ? update.status : comment.status,
      };
    });

    return { ...round, comments: updatedComments };
  });

  return {
    ...tracker,
    reviewRounds: updatedRounds,
    updatedAt: new Date().toISOString(),
  };
}

/* -------------------------------------------------------------------------- */
/* Response to Reviewers Letter Export                                        */
/* -------------------------------------------------------------------------- */

export interface ResponseLetterOptions {
  readonly authorsHeading?: string;
  readonly introductoryLetter?: string;
  readonly concludingRemarks?: string;
  readonly includeMetadataHeader?: boolean;
}

export function generateResponseLetterMarkdown(
  tracker: SubmissionVenueTracker,
  roundNumber: number,
  options: ResponseLetterOptions = {},
): string {
  const round = tracker.reviewRounds.find((r) => r.roundNumber === roundNumber);
  if (!round) {
    throw new Error(`Review round ${roundNumber} not found in submission tracker.`);
  }

  const includeHeader = options.includeMetadataHeader ?? true;
  const defaultIntro =
    options.introductoryLetter ??
    `Dear Editor and Reviewers,\n\nThank you for the opportunity to revise our manuscript entitled "${tracker.manuscriptTitle}" for publication in *${tracker.targetVenue}*. We are grateful to the reviewers for their insightful, constructive, and thorough comments. Below, we provide a point-by-point response detailing the revisions made to the manuscript.`;

  const defaultConcluding =
    options.concludingRemarks ??
    `We believe these revisions address all concerns raised by the reviewers and have substantially strengthened the manuscript. We look forward to hearing your decision.\n\nSincerely,\nThe Authors`;

  const parts: string[] = [];

  if (includeHeader) {
    parts.push(`# Response to Reviewers`);
    parts.push(`**Manuscript Title**: ${tracker.manuscriptTitle}`);
    parts.push(`**Target Journal / Venue**: ${tracker.targetVenue}`);
    parts.push(`**Revision Round**: Round ${round.roundNumber}`);
    if (round.decisionDate) parts.push(`**Decision Date**: ${round.decisionDate}`);
    if (tracker.linkedPackageVersion) parts.push(`**Package Version**: v${tracker.linkedPackageVersion}`);
    parts.push(`\n---\n`);
  }

  parts.push(defaultIntro);
  parts.push(`\n---\n`);

  // Group comments by Reviewer
  const byReviewer = new Map<string, ReviewerCommentItem[]>();
  for (const c of round.comments) {
    const list = byReviewer.get(c.reviewer) ?? [];
    list.push(c);
    byReviewer.set(c.reviewer, list);
  }

  for (const [reviewerName, comments] of byReviewer.entries()) {
    parts.push(`## Comments from ${reviewerName}\n`);

    comments.forEach((c) => {
      parts.push(`### Point ${c.commentNumber}`);
      parts.push(`> **Reviewer Comment:**\n> ${c.originalComment.replace(/\n/g, '\n> ')}\n`);
      parts.push(`**Author Response:**\n${c.authorResponse || '_Response pending._'}\n`);
      if (c.manuscriptChanges) {
        parts.push(`**Manuscript Changes:**\n${c.manuscriptChanges}\n`);
      }
      parts.push(`*Status:* \`${c.status.toUpperCase()}\`\n`);
    });
  }

  parts.push(`---\n`);
  parts.push(defaultConcluding);

  return parts.join('\n');
}

export function exportResponseLetterJson(
  tracker: SubmissionVenueTracker,
  roundNumber: number,
): string {
  const round = tracker.reviewRounds.find((r) => r.roundNumber === roundNumber);
  if (!round) {
    throw new Error(`Review round ${roundNumber} not found in submission tracker.`);
  }

  const exportPayload = {
    schemaVersion: 1,
    submissionId: tracker.id,
    manuscriptTitle: tracker.manuscriptTitle,
    targetVenue: tracker.targetVenue,
    currentStatus: tracker.currentStatus,
    linkedPackageVersion: tracker.linkedPackageVersion ?? null,
    round,
    auditHistory: tracker.auditHistory,
    exportedAt: new Date().toISOString(),
  };

  return JSON.stringify(exportPayload, null, 2);
}
