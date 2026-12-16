import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { IntegrityDrawer } from '../IntegrityDrawer';

describe('IntegrityDrawer', () => {
  it('states the non-goal and shows the five sections', () => {
    render(<IntegrityDrawer projectId="project-1" open onClose={() => {}} />);

    expect(screen.getByTestId('integrity-non-goal')).toHaveTextContent(/plagiarism/i);
    expect(screen.getByTestId('integrity-non-goal')).toHaveTextContent(/AI-detection/i);
    expect(screen.getByTestId('integrity-ai')).toBeInTheDocument();
    expect(screen.getByTestId('integrity-citations')).toBeInTheDocument();
    expect(screen.getByTestId('integrity-claims')).toBeInTheDocument();
    expect(screen.getByTestId('integrity-consistency')).toBeInTheDocument();
    expect(screen.getByTestId('integrity-limitations')).toBeInTheDocument();
    expect(screen.queryByText(/out of 100/i)).toBeInTheDocument();
  });

  it('renders nothing while closed', () => {
    const { container } = render(<IntegrityDrawer projectId="project-1" open={false} onClose={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });
});
