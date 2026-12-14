import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { I18nProvider } from '@lingui/react';
import { i18n } from '@lingui/core';
import { ServerSelector } from './ServerSelector';

type CapacitorWindow = Window & { Capacitor?: unknown };

function renderSelector() {
  i18n.loadAndActivate({ locale: 'en', messages: {} });
  return render(
    <I18nProvider i18n={i18n}>
      <ServerSelector server="budget.example.com" />
    </I18nProvider>
  );
}

describe('ServerSelector', () => {
  afterEach(() => {
    delete (window as CapacitorWindow).Capacitor;
  });

  it('renders nothing in a browser', () => {
    renderSelector();
    expect(screen.queryByTestId('server-selector')).toBeNull();
  });

  it('shows the server and opens the app dialog in the Android app', () => {
    const openServerPicker = vi.fn().mockResolvedValue(undefined);
    (window as CapacitorWindow).Capacitor = {
      isNativePlatform: () => true,
      Plugins: { AppShell: { openServerPicker } },
    };
    renderSelector();
    expect(screen.getByTestId('server-selector').textContent).toContain('budget.example.com');
    fireEvent.click(screen.getByRole('button', { name: 'Change server' }));
    expect(openServerPicker).toHaveBeenCalledTimes(1);
  });
});
