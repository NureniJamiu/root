import { describe, expect, it } from 'vitest';
import {
  addReviewRound,
  canTransition,
  createSubmissionTracker,
  exportResponseLetterJson,
  generateResponseLetterMarkdown,
  parseRawReviewerComments,
  updateCommentResponse,
  updateSubmissionStatus,
  type ReviewerCommentItem,
} from '../submission-tracker';

describe('Submission Tracker & Response-to-Reviewers Workflow', () => {
  const initialInput = {
    id: 'sub-track-1',
    projectId: 'proj-123',
    documentId: 'doc-456',
    manuscriptTitle: 'Efficacy of SNNs in Post-Stroke Motor Recovery',
    targetVenue: 'Nature Biomedical Engineering',
    linkedPackageVersion: 1,
    actor: 'researcher@uni.edu',
    timestamp: '2026-10-01T10:00:00Z',
  };

  describe('Lifecycle State Machine & Auditing', () => {
    it('creates initial tracker with planned status and initial audit record', () => {
      const tracker = createSubmissionTracker(initialInput);

      expect(tracker.currentStatus).toBe('planned');
      expect(tracker.auditHistory.length).toBe(1);
      expect(tracker.auditHistory[0].fromStatus).toBe('planned');
      expect(tracker.auditHistory[0].toStatus).toBe('planned');
      expect(tracker.auditHistory[0].actor).toBe('researcher@uni.edu');
    });

    it('validates allowed transitions', () => {
      expect(canTransition('planned', 'submitted')).toBe(true);
      expect(canTransition('submitted', 'under-review')).toBe(true);
      expect(canTransition('under-review', 'revision')).toBe(true);
      expect(canTransition('revision', 'submitted')).toBe(true);
      expect(canTransition('under-review', 'accepted')).toBe(true);
      expect(canTransition('under-review', 'rejected')).toBe(true);

      // Disallowed transitions
      expect(canTransition('planned', 'accepted')).toBe(false);
      expect(canTransition('accepted', 'revision')).toBe(false);
      expect(canTransition('rejected', 'accepted')).toBe(false);
    });

    it('updates status and appends audit record', () => {
      let tracker = createSubmissionTracker(initialInput);

      tracker = updateSubmissionStatus(tracker, 'submitted', {
        actor: 'author-1',
        reason: 'Initial manuscript submission via editorial portal',
        timestamp: '2026-10-05T12:00:00Z',
      });

      expect(tracker.currentStatus).toBe('submitted');
      expect(tracker.submittedDate).toBe('2026-10-05T12:00:00Z');
      expect(tracker.auditHistory.length).toBe(2);
      expect(tracker.auditHistory[1].fromStatus).toBe('planned');
      expect(tracker.auditHistory[1].toStatus).toBe('submitted');

      tracker = updateSubmissionStatus(tracker, 'under-review', {
        actor: 'author-1',
        reason: 'Associate editor assigned and sent out to reviewers',
        timestamp: '2026-10-10T09:00:00Z',
      });
      expect(tracker.currentStatus).toBe('under-review');

      tracker = updateSubmissionStatus(tracker, 'revision', {
        actor: 'author-1',
        reason: 'Decision: Major Revision requested',
        decisionNotes: 'Address reviewer 1 comments on statistical power',
        timestamp: '2026-11-15T14:30:00Z',
      });
      expect(tracker.currentStatus).toBe('revision');
      expect(tracker.decisionNotes).toContain('statistical power');
      expect(tracker.auditHistory.length).toBe(4);
    });

    it('throws when attempting an illegal transition', () => {
      const tracker = createSubmissionTracker(initialInput);

      expect(() => {
        updateSubmissionStatus(tracker, 'accepted', { actor: 'cheater' });
      }).toThrow(/Invalid submission status transition/);
    });
  });

  describe('Reviewer Comments Ingestion & Management', () => {
    it('parses raw reviewer comments into structured items', () => {
      const rawText = `
Reviewer 1:
1. The sample size in Figure 2 is too small to draw firm conclusions.
2. Please clarify the plasticity learning rate parameter in the methods.

Reviewer 2:
Point 1: The discussion of prior art misses Smith et al. (2022).
Point 2: Excellent work overall, minor typo in equation 4.
      `;

      const items = parseRawReviewerComments(rawText);

      expect(items.length).toBe(4);
      expect(items[0].reviewer).toBe('Reviewer 1');
      expect(items[0].commentNumber).toBe(1);
      expect(items[0].originalComment).toContain('sample size in Figure 2');
      expect(items[0].status).toBe('todo');

      expect(items[1].reviewer).toBe('Reviewer 1');
      expect(items[1].commentNumber).toBe(2);

      expect(items[2].reviewer).toBe('Reviewer 2');
      expect(items[2].commentNumber).toBe(1);
      expect(items[2].originalComment).toContain('Smith et al. (2022)');

      expect(items[3].reviewer).toBe('Reviewer 2');
      expect(items[3].commentNumber).toBe(2);
    });

    it('attaches review rounds and updates author responses and manuscript diffs', () => {
      let tracker = createSubmissionTracker(initialInput);

      const comments: ReviewerCommentItem[] = [
        {
          id: 'comm-1',
          reviewer: 'Reviewer 1',
          commentNumber: 1,
          originalComment: 'Explain the STDP decay window.',
          authorResponse: '',
          status: 'todo',
        },
      ];

      tracker = addReviewRound(tracker, {
        roundNumber: 1,
        decisionDate: '2026-11-20',
        outcome: 'major-revision',
        editorNotes: 'Please revise within 60 days.',
        comments,
      });

      expect(tracker.reviewRounds.length).toBe(1);
      expect(tracker.reviewRounds[0].comments.length).toBe(1);

      tracker = updateCommentResponse(tracker, 1, 'comm-1', {
        authorResponse: 'We have clarified that tau_minus = 20ms in the Methods section.',
        manuscriptChanges: 'Methods: Page 6, Lines 120-125.',
        status: 'addressed',
      });

      const updatedComment = tracker.reviewRounds[0].comments[0];
      expect(updatedComment.status).toBe('addressed');
      expect(updatedComment.authorResponse).toContain('tau_minus = 20ms');
      expect(updatedComment.manuscriptChanges).toContain('Page 6, Lines 120-125');
    });
  });

  describe('Response Letter Export (Markdown & JSON)', () => {
    it('generates a clean markdown rebuttal letter', () => {
      let tracker = createSubmissionTracker(initialInput);

      tracker = addReviewRound(tracker, {
        roundNumber: 1,
        decisionDate: '2026-11-20',
        outcome: 'minor-revision',
        comments: [
          {
            id: 'c1',
            reviewer: 'Reviewer 1',
            commentNumber: 1,
            originalComment: 'Please fix typo in Abstract.',
            authorResponse: 'We corrected the typo.',
            manuscriptChanges: 'Abstract, line 12.',
            status: 'addressed',
          },
        ],
      });

      const markdown = generateResponseLetterMarkdown(tracker, 1);

      expect(markdown).toContain('# Response to Reviewers');
      expect(markdown).toContain('**Manuscript Title**: Efficacy of SNNs in Post-Stroke Motor Recovery');
      expect(markdown).toContain('**Target Journal / Venue**: Nature Biomedical Engineering');
      expect(markdown).toContain('## Comments from Reviewer 1');
      expect(markdown).toContain('Please fix typo in Abstract.');
      expect(markdown).toContain('We corrected the typo.');
      expect(markdown).toContain('**Manuscript Changes:**\nAbstract, line 12.');
      expect(markdown).toContain('`ADDRESSED`');

      // Test JSON export
      const json = exportResponseLetterJson(tracker, 1);
      const parsed = JSON.parse(json) as { submissionId: string; manuscriptTitle: string };
      expect(parsed.submissionId).toBe('sub-track-1');
      expect(parsed.manuscriptTitle).toBe('Efficacy of SNNs in Post-Stroke Motor Recovery');
    });
  });
});
