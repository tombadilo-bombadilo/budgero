import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import SubscriptionSuccess from './SubscriptionSuccess';

const { activation } = vi.hoisted(() => ({ activation: { result: true } }));

vi.mock('@features/subscription/lib/wait-for-activation', () => ({
  waitForActiveSubscription: () => Promise.resolve(activation.result),
}));
vi.mock('@features/feedback', () => ({ openQuackback: vi.fn() }));

function renderPage() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <SubscriptionSuccess />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('SubscriptionSuccess', () => {
  it('thanks the buyer and offers the budget, billing and community links', async () => {
    activation.result = true;
    renderPage();
    expect(screen.getByRole('heading', { name: 'Thank you for subscribing!' })).toBeInTheDocument();
    expect(await screen.findByText(/Your subscription is active/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open your budget' })).toHaveAttribute('href', '/');
    expect(screen.getByRole('link', { name: 'Manage subscription' })).toHaveAttribute(
      'href',
      '/settings/subscription'
    );
    expect(screen.getByRole('link', { name: /Star Budgero on GitHub/ })).toHaveAttribute(
      'href',
      'https://github.com/tombadilo-bombadilo/budgero'
    );
    expect(screen.getByRole('button', { name: /Share feedback or ideas/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'hello@budgero.app' })).toHaveAttribute(
      'href',
      'mailto:hello@budgero.app'
    );
  });

  it('says activation is slow instead of claiming it is active', async () => {
    activation.result = false;
    renderPage();
    expect(await screen.findByText(/taking longer than usual/)).toBeInTheDocument();
    expect(screen.queryByText(/Your subscription is active/)).not.toBeInTheDocument();
  });
});
