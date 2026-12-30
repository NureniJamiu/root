// @vitest-environment node
import { describe, expect, test } from 'vitest';

import {
  canTransitionSubmissionStatus,
  createSubmissionRecord,
  transitionSubmissionStatus,
  addReviewerComment,
  updateReviewerComment,
  deleteReviewerComment,
  parsePastedReviewerComments,
  generateResponseToReviewersMarkdown,
  generateResponseToReviewersDoc,
  type SubmissionRecord,
} from '../submissionTracker';

describe('submission status transitions and audit', () => {
  test('permits valid lifecycle transitions and forbids invalid jumps', () => {
    expect(canTransitionSubmissionStatus('planned', 'submitted')).toBe(true);
    expect(canTransitionSubmissionStatus('planned', 'accepted')).toBe(false);

    expect(canTransitionSubmissionStatus('submitted', 'under_review')).toBe(true);
    expect(canTransitionSubmissionStatus('submitted', 'revision')).toBe(true);
    expect(canTransitionSubmissionStatus('submitted', 'rejected')).toBe(true);

    expect(canTransitionSubmissionStatus('under_review', 'revision')).toBe(true);
    expect(canTransitionSubmissionStatus('under_review', 'accepted')).toBe(true);
    expect(canTransitionSubmissionStatus('under_review', 'rejected')).toBe(true);

    expect(canTransitionSubmissionStatus('revision', 'submitted')).toBe(true);
    expect(canTransitionSubmissionStatus('revision', 'accepted')).toBe(true);
  });

  test('creates a submission record with audit log', () => {
    const record = createSubmissionRecord({
      documentId: 'doc-123',
      manuscriptTitle: 'Neural Plasticity After Stroke',
      venue: 'Journal of Neuroscience',
      timestamp: '2026-10-01T10:00:00.000Z',
    });

    expect(record.documentId).toBe('doc-123');
    expect(record.manuscriptTitle).toBe('Neural Plasticity After Stroke');
    expect(record.venue).toBe('Journal of Neuroscience');
    expect(record.status).toBe('planned');
    expect(record.auditLog).toHaveLength(1);
    expect(record.auditLog[0]!.action).toBe('create');
  });

  test('transitions status and updates audit trail and decision timestamps', () => {
    const initial = createSubmissionRecord({
      documentId: 'doc-123',
      manuscriptTitle: 'Neural Plasticity',
      venue: 'Nature Neuroscience',
      timestamp: '2026-10-01T10:00:00.000Z',
    });

    const submitted = transitionSubmissionStatus(initial, 'submitted', {
      timestamp: '2026-10-02T10:00:00.000Z',
      packageVersion: 1,
      packageHash: 'abc1234',
    });

    expect(submitted.status).toBe('submitted');
    expect(submitted.submittedAt).toBe('2026-10-02T10:00:00.000Z');
    expect(submitted.submissionPackageVersion).toBe(1);
    expect(submitted.submissionPackageHash).toBe('abc1234');
    expect(submitted.auditLog).toHaveLength(2);

    const underReview = transitionSubmissionStatus(submitted, 'under_review', {
      timestamp: '2026-10-05T10:00:00.000Z',
    });
    expect(underReview.status).toBe('under_review');

    const revision = transitionSubmissionStatus(underReview, 'revision', {
      notes: 'Major revision requested by Reviewer 1 and 2',
      timestamp: '2026-10-20T10:00:00.000Z',
    });
    expect(revision.status).toBe('revision');
    expect(revision.decisionNotes).toContain('Major revision');

    expect(() => transitionSubmissionStatus(revision, 'planned')).toThrow();
  });
});

describe('reviewer comments recording and editing', () => {
  test('adds, updates, and deletes reviewer comments with audit events', () => {
    let record = createSubmissionRecord({
      documentId: 'doc-1',
      manuscriptTitle: 'Stroke Recovery Study',
      venue: 'Brain',
      initialStatus: 'revision',
    });

    record = addReviewerComment(record, {
      reviewerNumber: 1,
      commentNumber: 1,
      commentText: 'The sample size in group B seems underpowered.',
      authorResponse: 'We have doubled the cohort size in our supplementary analysis.',
      manuscriptChanges: 'Added Table S2 and updated methods on page 8.',
      status: 'addressed',
    });

    expect(record.reviewerComments).toHaveLength(1);
    const comment = record.reviewerComments[0]!;
    expect(comment.reviewerNumber).toBe(1);
    expect(comment.commentNumber).toBe(1);
    expect(comment.status).toBe('addressed');

    // Update comment
    record = updateReviewerComment(record, comment.id, {
      authorResponse: 'Updated response with statistical power calculations.',
      status: 'addressed',
    });
    expect(record.reviewerComments[0]!.authorResponse).toContain('statistical power');

    // Delete comment
    record = deleteReviewerComment(record, comment.id);
    expect(record.reviewerComments).toHaveLength(0);
    expect(record.auditLog.some((a) => a.action === 'comment_delete')).toBe(true);
  });

  test('parses pasted reviewer comments accurately', () => {
    const raw = `
Reviewer 1:
1. Please provide details on the spike-timing-dependent plasticity model parameters.
2. The motor recovery score should be normalized.

Reviewer #2:
Point 1: Did the authors consider homeostatic synaptic scaling?
Point 2: Clarify Figure 3 legend.
`;

    const parsed = parsePastedReviewerComments(raw);
    expect(parsed).toHaveLength(4);
    expect(parsed[0]).toMatchObject({
      reviewerNumber: 1,
      commentNumber: 1,
      commentText: 'Please provide details on the spike-timing-dependent plasticity model parameters.',
    });
    expect(parsed[1]).toMatchObject({
      reviewerNumber: 1,
      commentNumber: 2,
      commentText: 'The motor recovery score should be normalized.',
    });
    expect(parsed[2]).toMatchObject({
      reviewerNumber: 2,
      commentNumber: 1,
      commentText: 'Did the authors consider homeostatic synaptic scaling?',
    });
    expect(parsed[3]).toMatchObject({
      reviewerNumber: 2,
      commentNumber: 2,
      commentText: 'Clarify Figure 3 legend.',
    });
  });
});

describe('response-to-reviewers letter export', () => {
  test('generates formatted Markdown letter with point-by-point responses', () => {
    let record: SubmissionRecord = createSubmissionRecord({
      documentId: 'doc-1',
      manuscriptTitle: 'Neural Plasticity in Post-Stroke SNNs',
      venue: 'Neurobiology of Disease',
      initialStatus: 'revision',
      submissionPackageVersion: 2,
    });

    record = addReviewerComment(record, {
      reviewerNumber: 1,
      commentNumber: 1,
      commentText: 'Explain the lesion boundary assumptions.',
      authorResponse: 'We have clarified that lesions follow a Gaussian density profile.',
      manuscriptChanges: 'Section 2.1, lines 40-45 updated.',
      status: 'addressed',
    });

    record = addReviewerComment(record, {
      reviewerNumber: 1,
      commentNumber: 2,
      commentText: 'Provide simulation runtime benchmark.',
      authorResponse: 'Benchmarks added in Supplementary Note 1.',
      status: 'addressed',
    });

    const md = generateResponseToReviewersMarkdown(record, {
      responseDate: 'December 30, 2026',
    });

    expect(md).toContain('# Response to Reviewers');
    expect(md).toContain('Neural Plasticity in Post-Stroke SNNs');
    expect(md).toContain('Neurobiology of Disease');
    expect(md).toContain('v2');
    expect(md).toContain('## Reviewer 1');
    expect(md).toContain('### Comment 1.1');
    expect(md).toContain('> Explain the lesion boundary assumptions.');
    expect(md).toContain('We have clarified that lesions follow a Gaussian density profile.');
    expect(md).toContain('Section 2.1, lines 40-45 updated.');
    expect(md).toContain('### Comment 1.2');
  });

  test('generates JSONContent document for DOCX and PDF rendering', () => {
    let record = createSubmissionRecord({
      documentId: 'doc-1',
      manuscriptTitle: 'Neural Plasticity in Post-Stroke SNNs',
      venue: 'Neurobiology of Disease',
    });

    record = addReviewerComment(record, {
      reviewerNumber: 1,
      commentNumber: 1,
      commentText: 'Clarify baseline firing rates.',
      authorResponse: 'Baseline rates were calibrated to 5 Hz.',
      manuscriptChanges: 'Page 4, Table 1.',
    });

    const doc = generateResponseToReviewersDoc(record);
    expect(doc.type).toBe('doc');
    expect(doc.content).toBeDefined();

    const titles = (doc.content ?? []).map((c) => ('content' in c && c.content?.[0]?.text) || '');
    expect(titles).toContain('Response to Reviewers');
    expect(titles).toContain('Reviewer 1');
    expect(titles).toContain('Comment 1.1');
  });
});
