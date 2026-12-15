import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MantineProvider } from '@mantine/core';
import { describe, expect, it } from 'vitest';
import { theme } from '../theme';
import { RecentChanges } from './RecentChanges';

const rows = [
  { id: 1, changedAt: '2026-12-14T10:00:00Z', changedBy: 'Sam', summary: 'Changed the A4 batch name' },
  { id: 2, changedAt: '2026-12-13T10:00:00Z', changedBy: 'Alex', summary: 'Added a paper' },
];
const wrap = (limit = 10, r = rows) => render(<MantineProvider theme={theme}><RecentChanges rows={r} limit={limit} /></MantineProvider>);

describe('RecentChanges', () => {
  it('starts collapsed and opens and closes when the heading is clicked', async () => {
    wrap();
    const heading = screen.getByRole('button', { name: 'Recent changes' });
    expect(heading).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Changed the A4 batch name')).toBeNull();
    await userEvent.click(heading);
    expect(heading).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Changed the A4 batch name')).toBeInTheDocument();
    expect(screen.getByText('Added a paper')).toBeInTheDocument();
    await userEvent.click(heading);
    expect(screen.queryByText('Changed the A4 batch name')).toBeNull();
  });
  it('shows no more than the limit', async () => {
    wrap(1);
    await userEvent.click(screen.getByRole('button', { name: 'Recent changes' }));
    expect(screen.getByText('Changed the A4 batch name')).toBeInTheDocument();
    expect(screen.queryByText('Added a paper')).toBeNull();
  });
  it('is not shown when there are no changes', () => {
    wrap(10, []);
    expect(screen.queryByText('Recent changes')).toBeNull();
  });
});
