import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReleaseBroadcastStatus } from '@features/admin/model/admin-dashboard';
import ReleaseEmailSection from './ReleaseEmailSection';

const mock = vi.hoisted(() => ({
  status: vi.fn(),
  preview: vi.fn(),
  test: vi.fn(),
  start: vi.fn(),
}));
vi.mock('@features/admin/api/useAdminApi', () => {
  const api = {
    getReleaseBroadcastStatus: (v?: string) => mock.status(v),
    getReleaseBroadcastPreview: (v: string, s?: string) => mock.preview(v, s),
    sendReleaseBroadcastTest: (v: string, s?: string) => mock.test(v, s),
    startReleaseBroadcast: (v: string, s?: string) => mock.start(v, s),
  };
  return { useAdminApi: () => api };
});
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const status: ReleaseBroadcastStatus = {
  version: 'v1.25.0',
  versions: ['v1.25.0', 'v1.24.3'],
  subject: 'Budgero 1.25.0: Command line tool and MCP server, Access keys and more',
  eligible: 42,
  alreadySent: 0,
  optedOut: 3,
  dryRun: false,
};

beforeEach(() => {
  mock.status.mockResolvedValue(status);
  mock.preview.mockResolvedValue({
    version: 'v1.25.0',
    subject: status.subject,
    html: '<p>hi</p>',
  });
  mock.test.mockResolvedValue({
    to: 'me@example.com',
    subject: status.subject,
    messageId: 'id',
    dryRun: false,
  });
  mock.start.mockResolvedValue({
    version: 'v1.25.0',
    running: true,
    eligible: 42,
    sent: 0,
    skipped: 0,
    failed: 0,
    dryRun: false,
    startedAt: '',
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Object.values(mock).forEach((fn) => fn.mockReset());
});

describe('new version email admin card', () => {
  it('defaults to the latest version, previews it and shows the counts', async () => {
    render(<ReleaseEmailSection />);
    expect(await screen.findByRole('button', { name: 'Send to 42 users' })).toBeEnabled();
    expect(screen.getByLabelText('Subject')).toHaveValue(status.subject);
    expect(screen.getByText(/Recipients 42/)).toHaveTextContent('Opted out 3');
    await waitFor(() => expect(mock.preview).toHaveBeenCalledWith('v1.25.0', status.subject));
    expect(await screen.findByTitle('Email preview')).toBeInTheDocument();
  });

  it('sends a test to the admin with the edited subject', async () => {
    const user = userEvent.setup();
    render(<ReleaseEmailSection />);
    const subject = await screen.findByLabelText('Subject');
    await waitFor(() => expect(subject).toHaveValue(status.subject));
    await user.clear(subject);
    await user.type(subject, 'Hello');
    await user.click(screen.getByRole('button', { name: 'Send test to me' }));
    expect(mock.test).toHaveBeenCalledWith('v1.25.0', 'Hello');
    expect(mock.start).not.toHaveBeenCalled();
  });

  it('sends to everyone only after the confirm', async () => {
    const confirm = vi
      .spyOn(window, 'confirm')
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    const user = userEvent.setup();
    render(<ReleaseEmailSection />);
    const send = await screen.findByRole('button', { name: 'Send to 42 users' });

    await user.click(send);
    expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining('to 42 users'));
    expect(mock.start).not.toHaveBeenCalled();

    await user.click(send);
    expect(mock.start).toHaveBeenCalledWith('v1.25.0', status.subject);
  });

  it('shows all caught up when everyone got this version', async () => {
    mock.status.mockResolvedValue({ ...status, eligible: 0, alreadySent: 42 });
    render(<ReleaseEmailSection />);
    expect(await screen.findByRole('button', { name: 'All caught up' })).toBeDisabled();
  });
});
