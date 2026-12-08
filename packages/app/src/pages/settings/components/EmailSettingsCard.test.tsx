import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { EmailSettingsCard } from './EmailSettingsCard';

const mock = vi.hoisted(() => ({
  selfHost: false,
  profile: { id: 'u1', preferences: { product_update_emails: true } } as {
    id: string;
    preferences?: { product_update_emails?: boolean };
  },
  mutate: vi.fn(),
  pending: false,
  variables: undefined as { enabled: boolean } | undefined,
}));
vi.mock('@shared/lib/env', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  get IS_SELF_HOSTABLE_BUILD() {
    return mock.selfHost;
  },
}));
vi.mock('@entities/user/api/useAuth', () => ({
  useProfile: () => ({ data: mock.profile }),
  useSetProductUpdateEmails: () => ({
    mutate: mock.mutate,
    isPending: mock.pending,
    variables: mock.variables,
  }),
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));

afterEach(() => {
  cleanup();
  mock.selfHost = false;
  mock.profile = { id: 'u1', preferences: { product_update_emails: true } };
  mock.mutate.mockReset();
  mock.pending = false;
  mock.variables = undefined;
});

describe('EmailSettingsCard', () => {
  it('shows the saved setting and turns new version emails off', async () => {
    const user = userEvent.setup();
    render(<EmailSettingsCard />);
    const toggle = screen.getByRole('switch', { name: 'Emails about new versions' });
    expect(toggle).toBeChecked();

    await user.click(toggle);
    expect(mock.mutate).toHaveBeenCalledWith({ enabled: false }, expect.any(Object));
  });

  it('shows off for a user who unsubscribed and turns it back on', async () => {
    mock.profile = { id: 'u1', preferences: { product_update_emails: false } };
    const user = userEvent.setup();
    render(<EmailSettingsCard />);
    const toggle = screen.getByRole('switch', { name: 'Emails about new versions' });
    expect(toggle).not.toBeChecked();

    await user.click(toggle);
    expect(mock.mutate).toHaveBeenCalledWith({ enabled: true }, expect.any(Object));
  });

  it('defaults to on when the profile has no value yet', () => {
    mock.profile = { id: 'u1' };
    render(<EmailSettingsCard />);
    expect(screen.getByRole('switch', { name: 'Emails about new versions' })).toBeChecked();
  });

  it('is hidden in self-hosted builds, which send no email', () => {
    mock.selfHost = true;
    const { container } = render(<EmailSettingsCard />);
    expect(container).toBeEmptyDOMElement();
  });
});
