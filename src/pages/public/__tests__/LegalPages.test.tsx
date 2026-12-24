import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const navigate = vi.fn();

vi.mock('../../../routing', () => ({
  useRouter: () => ({ navigate, pathname: '/', currentRoute: '/' }),
}));

vi.mock('../../../auth', () => ({
  useOptionalAuth: () => null,
  useAuth: () => ({ user: null }),
}));

import { DpaPage } from '../DpaPage';
import { ResearchDataPage } from '../ResearchDataPage';
import { RetentionPage } from '../RetentionPage';
import { TermsPage } from '../TermsPage';
import { SiteFooter } from '../landing/SiteFooter';

beforeEach(() => {
  navigate.mockReset();
  vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
});

describe('TermsPage', () => {
  it('covers accounts, research ownership, acceptable use, billing and deletion', () => {
    render(<TermsPage />);
    expect(screen.getByRole('heading', { level: 1, name: 'Terms for using Root.' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Your account' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Your research' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Acceptable use' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Plans, payment and cancellation' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Deletion and termination' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'legal@root.example' })).toHaveAttribute(
      'href',
      'mailto:legal@root.example',
    );
  });
});

describe('DpaPage', () => {
  it('lists the processing roles and required subprocessors', () => {
    render(<DpaPage />);
    expect(
      screen.getByRole('heading', { level: 1, name: 'Processing research data on your behalf.' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/you or your institution are the controller/i)).toBeInTheDocument();

    const table = screen.getByTestId('subprocessor-table');
    for (const provider of ['Cloudflare', 'Stripe', 'Resend', 'Google Gemini', 'Anthropic Claude', 'OpenRouter']) {
      expect(within(table).getByRole('rowheader', { name: provider })).toBeInTheDocument();
    }
    expect(table).toHaveTextContent(/payment processing/i);
    expect(table).toHaveTextContent(/transactional email/i);
    expect(table).toHaveTextContent(/D1 database/i);
  });
});

describe('ResearchDataPage', () => {
  it('covers personal and special-category data, consent, de-identification and deletion', () => {
    render(<ResearchDataPage />);
    expect(
      screen.getByRole('heading', { level: 1, name: 'Handle participant data with care.' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Consent and ethics before uploading' })).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'How to avoid uploading identifiable participant data' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/pseudonymisation, not anonymisation/i)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Special-category data' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Retention and deletion instructions' })).toBeInTheDocument();
    expect(screen.getAllByText(/Delete forever/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/type “erase my account” and confirm/i)).toBeInTheDocument();

    const retention = screen.getByRole('link', { name: 'retention policy' });
    expect(retention).toHaveAttribute('href', '/retention');
    fireEvent.click(retention);
    expect(navigate).toHaveBeenCalledWith('/retention');
  });
});

describe('RetentionPage', () => {
  it('publishes the retention schedule and deletion outcomes', () => {
    render(<RetentionPage />);
    expect(screen.getByRole('heading', { level: 1, name: 'How long Root keeps data.' })).toBeInTheDocument();
    const table = screen.getByTestId('retention-table');
    expect(within(table).getByRole('rowheader', { name: 'Projects in Trash' })).toBeInTheDocument();
    expect(within(table).getByRole('rowheader', { name: 'AI prompts and model answers' })).toBeInTheDocument();
    expect(table).toHaveTextContent(/30 days by default/i);
    expect(table).toHaveTextContent(/Not stored/i);
    expect(table).toHaveTextContent(/opaque hash/i);
    expect(screen.getByText(/PROJECT_RETENTION_DAYS/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'What remains after erasure' })).toBeInTheDocument();
  });
});

describe('SiteFooter legal links', () => {
  it('links Terms, Privacy, DPA, research data and retention from the footer', () => {
    render(<SiteFooter />);
    const links: ReadonlyArray<readonly [string, string]> = [
      ['footer-terms', '/terms'],
      ['footer-privacy', '/privacy'],
      ['footer-dpa', '/dpa'],
      ['footer-research-data', '/research-data'],
      ['footer-retention', '/retention'],
    ];
    for (const [testId, href] of links) {
      const link = screen.getByTestId(testId);
      expect(link).toHaveAttribute('href', href);
      fireEvent.click(link);
      expect(navigate).toHaveBeenCalledWith(href);
    }
  });
});
