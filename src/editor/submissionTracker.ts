/**
 * Submission Tracker and Response-to-Reviewers Workflow (Issue #48).
 *
 * Tracks venue submissions, review status transitions, reviewer comments,
 * and authors' point-by-point responses and manuscript revisions.
 * Generates response-to-reviewers letters exported to Markdown, DOCX and PDF.
 */

import type { JSONContent } from '@tiptap/core';

export type SubmissionStatus =
  | 'planned'
  | 'submitted'
  | 'under_review'
  | 'revision'
  | 'accepted'
  | 'rejected';

export type ReviewerCommentStatus =
  | 'pending'
  | 'addressed'
  | 'deferred'
  | 'disagreed';

export interface ReviewerComment {
  readonly id: string;
  readonly reviewerNumber: number;
  readonly commentNumber: number;
  readonly commentText: string;
  readonly authorResponse: string;
  readonly manuscriptChanges: string;
  readonly status: ReviewerCommentStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type SubmissionAuditAction =
  | 'create'
  | 'status_change'
  | 'comment_add'
  | 'comment_update'
  | 'comment_delete'
  | 'details_update';

export interface SubmissionAuditEntry {
  readonly id: string;
  readonly timestamp: string;
  readonly action: SubmissionAuditAction;
  readonly description: string;
  readonly previousStatus?: SubmissionStatus;
  readonly newStatus?: SubmissionStatus;
}

export interface SubmissionRecord {
  readonly id: string;
  readonly documentId: string;
  readonly manuscriptTitle: string;
  readonly venue: string;
  readonly targetTrack?: string;
  readonly status: SubmissionStatus;
  readonly submissionPackageVersion?: number;
  readonly submissionPackageHash?: string;
  readonly submittedAt?: string;
  readonly decisionAt?: string;
  readonly decisionNotes?: string;
  readonly editorNotes?: string;
  readonly reviewerComments: readonly ReviewerComment[];
  readonly auditLog: readonly SubmissionAuditEntry[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CreateSubmissionInput {
  readonly id?: string;
  readonly documentId: string;
  readonly manuscriptTitle: string;
  readonly venue: string;
  readonly targetTrack?: string;
  readonly submissionPackageVersion?: number;
  readonly submissionPackageHash?: string;
  readonly initialStatus?: SubmissionStatus;
  readonly notes?: string;
  readonly timestamp?: string;
}

const VALID_TRANSITIONS: Readonly<Record<SubmissionStatus, readonly SubmissionStatus[]>> = {
  planned: ['submitted'],
  submitted: ['under_review', 'revision', 'accepted', 'rejected'],
  under_review: ['revision', 'accepted', 'rejected'],
  revision: ['submitted', 'under_review', 'accepted', 'rejected'],
  accepted: ['revision'], // can re-open to revision for proofing/revisions
  rejected: ['planned'],  // can transition to planned for resubmission to new venue
};

function generateId(): string {
  return typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : 'sub-' + Math.random().toString(36).substring(2, 11);
}

function nowIso(): string {
  return new Date().toISOString();
}

/** Check if a status transition is permitted. */
export function canTransitionSubmissionStatus(
  current: SubmissionStatus,
  target: SubmissionStatus,
): boolean {
  if (current === target) return true;
  return VALID_TRANSITIONS[current]?.includes(target) ?? false;
}

/** Create a new submission record with audit entry. */
export function createSubmissionRecord(input: CreateSubmissionInput): SubmissionRecord {
  const ts = input.timestamp ?? nowIso();
  const id = input.id ?? generateId();
  const initialStatus = input.initialStatus ?? 'planned';

  const initialAudit: SubmissionAuditEntry = {
    id: generateId(),
    timestamp: ts,
    action: 'create',
    description: `Created submission record for "${input.venue}" with status "${initialStatus}".`,
    newStatus: initialStatus,
  };

  return {
    id,
    documentId: input.documentId,
    manuscriptTitle: input.manuscriptTitle,
    venue: input.venue,
    targetTrack: input.targetTrack,
    status: initialStatus,
    submissionPackageVersion: input.submissionPackageVersion,
    submissionPackageHash: input.submissionPackageHash,
    submittedAt: initialStatus === 'submitted' ? ts : undefined,
    decisionNotes: input.notes,
    reviewerComments: [],
    auditLog: [initialAudit],
    createdAt: ts,
    updatedAt: ts,
  };
}

/** Perform a status transition and log it in the audit history. */
export function transitionSubmissionStatus(
  record: SubmissionRecord,
  nextStatus: SubmissionStatus,
  options?: {
    readonly notes?: string;
    readonly timestamp?: string;
    readonly packageVersion?: number;
    readonly packageHash?: string;
  },
): SubmissionRecord {
  if (!canTransitionSubmissionStatus(record.status, nextStatus)) {
    throw new Error(
      `Invalid submission status transition from "${record.status}" to "${nextStatus}".`,
    );
  }

  const ts = options?.timestamp ?? nowIso();
  const audit: SubmissionAuditEntry = {
    id: generateId(),
    timestamp: ts,
    action: 'status_change',
    description: `Status changed from "${record.status}" to "${nextStatus}"${
      options?.notes ? `: ${options.notes}` : '.'
    }`,
    previousStatus: record.status,
    newStatus: nextStatus,
  };

  const isTerminalDecision = nextStatus === 'accepted' || nextStatus === 'rejected';

  return {
    ...record,
    status: nextStatus,
    submittedAt: nextStatus === 'submitted' ? ts : record.submittedAt,
    decisionAt: isTerminalDecision ? ts : record.decisionAt,
    decisionNotes: options?.notes !== undefined ? options.notes : record.decisionNotes,
    submissionPackageVersion:
      options?.packageVersion !== undefined
        ? options.packageVersion
        : record.submissionPackageVersion,
    submissionPackageHash:
      options?.packageHash !== undefined ? options.packageHash : record.submissionPackageHash,
    auditLog: [...record.auditLog, audit],
    updatedAt: ts,
  };
}

export interface ReviewerCommentInput {
  readonly id?: string;
  readonly reviewerNumber: number;
  readonly commentNumber: number;
  readonly commentText: string;
  readonly authorResponse?: string;
  readonly manuscriptChanges?: string;
  readonly status?: ReviewerCommentStatus;
  readonly timestamp?: string;
}

/** Add a reviewer comment to a submission. */
export function addReviewerComment(
  record: SubmissionRecord,
  input: ReviewerCommentInput,
): SubmissionRecord {
  const ts = input.timestamp ?? nowIso();
  const comment: ReviewerComment = {
    id: input.id ?? generateId(),
    reviewerNumber: input.reviewerNumber,
    commentNumber: input.commentNumber,
    commentText: input.commentText,
    authorResponse: input.authorResponse ?? '',
    manuscriptChanges: input.manuscriptChanges ?? '',
    status: input.status ?? 'pending',
    createdAt: ts,
    updatedAt: ts,
  };

  const audit: SubmissionAuditEntry = {
    id: generateId(),
    timestamp: ts,
    action: 'comment_add',
    description: `Added Comment ${comment.commentNumber} from Reviewer ${comment.reviewerNumber}.`,
  };

  return {
    ...record,
    reviewerComments: [...record.reviewerComments, comment],
    auditLog: [...record.auditLog, audit],
    updatedAt: ts,
  };
}

/** Update an existing reviewer comment (response, changes, status). */
export function updateReviewerComment(
  record: SubmissionRecord,
  commentId: string,
  updates: Partial<Omit<ReviewerComment, 'id' | 'createdAt'>>,
  timestamp?: string,
): SubmissionRecord {
  const ts = timestamp ?? nowIso();
  let found = false;

  const comments = record.reviewerComments.map((c) => {
    if (c.id !== commentId) return c;
    found = true;
    return {
      ...c,
      ...updates,
      updatedAt: ts,
    };
  });

  if (!found) {
    throw new Error(`Reviewer comment with ID "${commentId}" not found.`);
  }

  const audit: SubmissionAuditEntry = {
    id: generateId(),
    timestamp: ts,
    action: 'comment_update',
    description: `Updated Reviewer comment "${commentId}".`,
  };

  return {
    ...record,
    reviewerComments: comments,
    auditLog: [...record.auditLog, audit],
    updatedAt: ts,
  };
}

/** Delete a reviewer comment. */
export function deleteReviewerComment(
  record: SubmissionRecord,
  commentId: string,
  timestamp?: string,
): SubmissionRecord {
  const ts = timestamp ?? nowIso();
  const comments = record.reviewerComments.filter((c) => c.id !== commentId);

  const audit: SubmissionAuditEntry = {
    id: generateId(),
    timestamp: ts,
    action: 'comment_delete',
    description: `Deleted Reviewer comment "${commentId}".`,
  };

  return {
    ...record,
    reviewerComments: comments,
    auditLog: [...record.auditLog, audit],
    updatedAt: ts,
  };
}

/**
 * Parse pasted reviewer feedback into structured comments.
 * Recognizes patterns like:
 * "Reviewer 1:" / "Reviewer #2:"
 * "1. The introduction is..." or "Point 1: ..."
 */
export function parsePastedReviewerComments(
  rawText: string,
): Array<{ reviewerNumber: number; commentNumber: number; commentText: string }> {
  const lines = rawText.split('\n');
  const results: Array<{ reviewerNumber: number; commentNumber: number; commentText: string }> = [];

  let currentReviewer = 1;
  let currentComment = 1;
  let currentTextParts: string[] = [];

  const flush = (): void => {
    const text = currentTextParts.join('\n').trim();
    if (text) {
      results.push({
        reviewerNumber: currentReviewer,
        commentNumber: currentComment,
        commentText: text,
      });
      currentComment++;
    }
    currentTextParts = [];
  };

  const reviewerRegex = /^(?:###?\s*)?Reviewer\s*(?:#|\s*No\.?)?\s*(\d+)[\s:]*$/i;
  const commentRegex = /^(?:(?:Comment|Point)\s*#?\s*(\d+)[:\s.]*|\((\d+)\)|\b(\d+)\.\s+)(.*)$/i;

  for (const line of lines) {
    const trimmed = line.trim();
    const reviewerMatch = trimmed.match(reviewerRegex);
    if (reviewerMatch) {
      flush();
      currentReviewer = parseInt(reviewerMatch[1]!, 10) || 1;
      currentComment = 1;
      continue;
    }

    const commentMatch = trimmed.match(commentRegex);
    if (commentMatch) {
      flush();
      const numStr = commentMatch[1] || commentMatch[2] || commentMatch[3];
      if (numStr) currentComment = parseInt(numStr, 10);
      const rest = commentMatch[4]?.trim() ?? '';
      if (rest) currentTextParts.push(rest);
      continue;
    }

    if (trimmed) {
      currentTextParts.push(line);
    }
  }

  flush();
  return results;
}

export interface ResponseExportOptions {
  readonly manuscriptTitle?: string;
  readonly venue?: string;
  readonly responseDate?: string;
  readonly introductoryRemarks?: string;
}

/** Generate a point-by-point response to reviewers letter in Markdown format. */
export function generateResponseToReviewersMarkdown(
  record: SubmissionRecord,
  options?: ResponseExportOptions,
): string {
  const title = options?.manuscriptTitle || record.manuscriptTitle || 'Manuscript';
  const venue = options?.venue || record.venue || 'Journal';
  const dateStr = options?.responseDate || new Date().toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });

  const intro =
    options?.introductoryRemarks ||
    `We thank the Editors and Reviewers for their constructive feedback on our manuscript entitled “${title}” submitted to ${venue}. Below, please find our point-by-point responses to each reviewer comment along with details of the modifications made to the manuscript.`;

  const sections: string[] = [
    `# Response to Reviewers`,
    `**Manuscript:** ${title}  `,
    `**Venue:** ${venue}  `,
    `**Date:** ${dateStr}  `,
    ...(record.submissionPackageVersion
      ? [`**Submission Package Version:** v${record.submissionPackageVersion}  `]
      : []),
    '',
    `## Introductory Remarks`,
    intro,
    '',
  ];

  // Group comments by reviewer
  const byReviewer = new Map<number, ReviewerComment[]>();
  for (const comment of record.reviewerComments) {
    const list = byReviewer.get(comment.reviewerNumber) ?? [];
    list.push(comment);
    byReviewer.set(comment.reviewerNumber, list);
  }

  const sortedReviewers = Array.from(byReviewer.keys()).sort((a, b) => a - b);

  if (sortedReviewers.length === 0) {
    sections.push('*(No reviewer comments recorded yet)*\n');
  } else {
    for (const rNum of sortedReviewers) {
      sections.push(`## Reviewer ${rNum}\n`);
      const comments = (byReviewer.get(rNum) ?? []).sort((a, b) => a.commentNumber - b.commentNumber);

      for (const c of comments) {
        sections.push(`### Comment ${c.reviewerNumber}.${c.commentNumber}`);
        sections.push(`> **Reviewer Comment:**  \n> ${c.commentText.split('\n').join('\n> ')}\n`);

        const resp = c.authorResponse.trim() || '*(Response pending)*';
        sections.push(`**Author Response:**  \n${resp}\n`);

        if (c.manuscriptChanges.trim()) {
          sections.push(`**Manuscript Changes:**  \n${c.manuscriptChanges.trim()}\n`);
        }
      }
    }
  }

  return sections.join('\n');
}

/** Generate a JSONContent document representation for DOCX/PDF export. */
export function generateResponseToReviewersDoc(
  record: SubmissionRecord,
  options?: ResponseExportOptions,
): JSONContent {
  const title = options?.manuscriptTitle || record.manuscriptTitle || 'Manuscript';
  const venue = options?.venue || record.venue || 'Journal';
  const dateStr = options?.responseDate || new Date().toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });

  const intro =
    options?.introductoryRemarks ||
    `We thank the Editors and Reviewers for their constructive feedback on our manuscript entitled “${title}” submitted to ${venue}. Below, please find our point-by-point responses to each reviewer comment along with details of the modifications made to the manuscript.`;

  const p = (text: string): JSONContent => ({
    type: 'paragraph',
    content: text ? [{ type: 'text', text }] : [],
  });

  const h = (text: string, level = 1): JSONContent => ({
    type: 'heading',
    attrs: { level },
    content: [{ type: 'text', text }],
  });

  const blockquote = (text: string): JSONContent => ({
    type: 'blockquote',
    content: [p(text)],
  });

  const content: JSONContent[] = [
    h('Response to Reviewers', 1),
    p(`Manuscript: ${title}`),
    p(`Venue: ${venue}`),
    p(`Date: ${dateStr}`),
    h('Introductory Remarks', 2),
    p(intro),
  ];

  const byReviewer = new Map<number, ReviewerComment[]>();
  for (const comment of record.reviewerComments) {
    const list = byReviewer.get(comment.reviewerNumber) ?? [];
    list.push(comment);
    byReviewer.set(comment.reviewerNumber, list);
  }

  const sortedReviewers = Array.from(byReviewer.keys()).sort((a, b) => a - b);

  for (const rNum of sortedReviewers) {
    content.push(h(`Reviewer ${rNum}`, 2));
    const comments = (byReviewer.get(rNum) ?? []).sort((a, b) => a.commentNumber - b.commentNumber);

    for (const c of comments) {
      content.push(h(`Comment ${c.reviewerNumber}.${c.commentNumber}`, 3));
      content.push(blockquote(c.commentText));
      content.push(p(`Author Response: ${c.authorResponse.trim() || '(Response pending)'}`));
      if (c.manuscriptChanges.trim()) {
        content.push(p(`Manuscript Changes: ${c.manuscriptChanges.trim()}`));
      }
    }
  }

  return {
    type: 'doc',
    content,
  };
}
