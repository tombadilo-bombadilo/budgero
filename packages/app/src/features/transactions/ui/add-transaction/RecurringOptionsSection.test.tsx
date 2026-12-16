import * as React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RecurringOptionsSection } from './RecurringOptionsSection';
import {
  buildRecurringSchedule,
  createRecurringFormSettings,
  type RecurringFormSettings,
} from './recurring-form';

beforeAll(() => {
  // Radix Select needs these in jsdom.
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
});

afterEach(cleanup);

function Harness({
  initial,
  onSettings,
}: {
  initial: RecurringFormSettings;
  onSettings: (settings: RecurringFormSettings) => void;
}) {
  const [settings, setSettings] = React.useState(initial);
  return (
    <RecurringOptionsSection
      firstOccurrence={new Date(2026, 11, 1)}
      settings={settings}
      onChange={(next) => {
        setSettings(next);
        onSettings(next);
      }}
    />
  );
}

describe('RecurringOptionsSection custom cadence', () => {
  it('picking Custom shows the row and saves every 4 weeks', async () => {
    const user = userEvent.setup();
    let latest = createRecurringFormSettings();
    render(<Harness initial={latest} onSettings={(s) => (latest = s)} />);

    expect(screen.queryByTestId('recurring-custom-cadence')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('recurring-frequency-select'));
    await user.click(await screen.findByRole('option', { name: 'Custom' }));

    expect(screen.getByTestId('recurring-custom-cadence')).toBeInTheDocument();
    expect(screen.getByTestId('recurring-frequency-select')).toHaveTextContent('Custom');

    await user.click(screen.getByTestId('recurring-custom-unit-select'));
    await user.click(await screen.findByRole('option', { name: 'week' }));
    const count = screen.getByTestId('recurring-custom-count-input');
    await user.clear(count);
    await user.type(count, '4');

    expect(latest.frequency).toBe('week:4');
    expect(buildRecurringSchedule(new Date(2026, 11, 1), latest)).toMatchObject({
      intervalUnit: 'week',
      intervalCount: 4,
    });
    expect(screen.getByTestId('recurring-custom-unit-select')).toHaveTextContent('weeks');
  });

  it('opens an existing custom template in the custom row', () => {
    const initial = createRecurringFormSettings({
      schedule: { startDate: '2026-12-01', intervalUnit: 'day', intervalCount: 10 },
    });
    render(<Harness initial={initial} onSettings={() => {}} />);

    expect(screen.getByTestId('recurring-frequency-select')).toHaveTextContent('Custom');
    expect(screen.getByTestId('recurring-custom-count-input')).toHaveValue(10);
    expect(screen.getByTestId('recurring-custom-unit-select')).toHaveTextContent('days');
  });

  it('keeps the last valid count while the field is empty, and restores it on blur', () => {
    let latest = createRecurringFormSettings({
      schedule: { startDate: '2026-12-01', intervalUnit: 'week', intervalCount: 4 },
    });
    render(<Harness initial={latest} onSettings={(s) => (latest = s)} />);
    const count = screen.getByTestId('recurring-custom-count-input');

    fireEvent.change(count, { target: { value: '' } });
    expect(latest.frequency).toBe('week:4');
    fireEvent.blur(count);
    expect(count).toHaveValue(4);
  });

  it('going back to a preset hides the custom row', async () => {
    const user = userEvent.setup();
    let latest = createRecurringFormSettings({
      schedule: { startDate: '2026-12-01', intervalUnit: 'week', intervalCount: 4 },
    });
    render(<Harness initial={latest} onSettings={(s) => (latest = s)} />);

    await user.click(screen.getByTestId('recurring-frequency-select'));
    await user.click(await screen.findByRole('option', { name: 'Monthly' }));

    expect(latest.frequency).toBe('month:1');
    expect(screen.queryByTestId('recurring-custom-cadence')).not.toBeInTheDocument();
  });
});
