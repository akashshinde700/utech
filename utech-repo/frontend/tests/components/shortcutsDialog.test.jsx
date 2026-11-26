import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import ShortcutsDialog from '../../src/components/layout/ShortcutsDialog';

describe('ShortcutsDialog (desktop/tablet keyboard discovery)', () => {
  it('shows a real shortcut list and closes with Escape', () => {
    const onClose = vi.fn();
    render(<ShortcutsDialog open onClose={onClose} />);
    expect(screen.getByRole('dialog', { name: /keyboard shortcuts/i })).toBeInTheDocument();
    expect(screen.getByText('Open page search')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('renders nothing when closed', () => {
    const { container } = render(<ShortcutsDialog open={false} onClose={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });
});
