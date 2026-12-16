import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import BackupReminderManager from './BackupReminderManager';

const { nativeApp } = vi.hoisted(() => ({ nativeApp: { value: false } }));

vi.mock('@shared/lib/native/capacitor', () => ({
  isNativeApp: () => nativeApp.value,
}));

vi.mock('@entities/user/api/useAuth', () => ({
  useProfile: () => ({
    data: {
      id: 'user-1',
      created_at: '2025-01-01T00:00:00Z',
      backup_reminder_frequency_days: 7,
      last_user_db_backup: null,
    },
    isLoading: false,
    isFetching: false,
  }),
}));

vi.mock('@shared/runtime/runtime-provider', () => ({
  useActiveSpace: () => null,
}));

vi.mock('@app/system/BackupReminderDialog', () => ({
  default: () => <div>backup reminder</div>,
}));

function renderManager() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/budget']}>
        <BackupReminderManager />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('BackupReminderManager', () => {
  afterEach(() => {
    nativeApp.value = false;
  });

  it('reminds web users who never made a backup', () => {
    renderManager();
    expect(screen.getByText('backup reminder')).toBeInTheDocument();
  });

  it('never shows the reminder in the Android app', () => {
    nativeApp.value = true;
    renderManager();
    expect(screen.queryByText('backup reminder')).not.toBeInTheDocument();
  });
});
