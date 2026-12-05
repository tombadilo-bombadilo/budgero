import { render, screen, within } from '@testing-library/react';
import type { AdminActivityItem } from '@features/admin/model/admin-dashboard';
import { RecentActivityCard } from './RecentActivityCard';

const now = Date.now();
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();

describe('RecentActivityCard', () => {
  it('shows an empty state when there is no activity', () => {
    render(<RecentActivityCard items={[]} />);
    expect(screen.getByText(/No activity yet/)).toBeInTheDocument();
  });

  it('lists events newest first with plain descriptions and the provider', () => {
    const items: AdminActivityItem[] = [
      {
        id: 'c',
        type: 'cancellation',
        user: 'Ana',
        email: 'ana@example.com',
        timestamp: ago(5),
        provider: 'creem',
        interval: 'month',
      },
      {
        id: 's',
        type: 'subscription',
        user: 'Bo',
        timestamp: ago(60),
        provider: 'creem',
        interval: 'year',
        amountCents: 3500,
      },
      {
        id: 'r',
        type: 'refund',
        user: '',
        email: 'cy@example.com',
        timestamp: ago(120),
        provider: 'lemonsqueezy',
        amountCents: 400,
      },
      { id: 'u', type: 'signup', user: '', timestamp: ago(180) },
    ];
    render(<RecentActivityCard items={items} />);
    const rows = within(screen.getByTestId('recent-activity')).getAllByRole('listitem');
    expect(rows).toHaveLength(4);
    expect(rows[0]).toHaveTextContent('Ana');
    expect(rows[0]).toHaveTextContent('ana@example.com');
    expect(rows[0]).toHaveTextContent('Cancelled monthly subscription');
    expect(rows[0]).toHaveTextContent('Creem');
    expect(rows[1]).toHaveTextContent('Subscribed, yearly, $35.00');
    expect(rows[2]).toHaveTextContent('cy@example.com');
    expect(rows[2]).toHaveTextContent('Refunded $4.00');
    expect(rows[2]).toHaveTextContent('Lemon Squeezy');
    expect(rows[3]).toHaveTextContent('Unknown account');
    expect(rows[3]).toHaveTextContent('Signed up');
  });

  it('shows at most the limit', () => {
    const items: AdminActivityItem[] = Array.from({ length: 15 }, (_, i) => ({
      id: String(i),
      type: 'signup' as const,
      user: `User ${i}`,
      timestamp: ago(i),
    }));
    render(<RecentActivityCard items={items} limit={10} />);
    expect(within(screen.getByTestId('recent-activity')).getAllByRole('listitem')).toHaveLength(10);
  });
});
