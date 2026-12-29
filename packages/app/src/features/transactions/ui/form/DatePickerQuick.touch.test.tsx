import { useState } from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DatePickerQuick } from './DatePickerQuick';

vi.mock('@shared/hooks/useSheetPickers', () => ({
  useSheetPickers: () => true,
  useTouchFields: () => true,
}));

beforeAll(() => {
  class ResizeObserverStub {
    observe() {}

    unobserve() {}

    disconnect() {}
  }
  vi.stubGlobal('ResizeObserver', ResizeObserverStub);
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
});

const onChange = vi.fn();

function Harness() {
  const [value, setValue] = useState<Date | null>(new Date(2026, 8, 16));
  const [open, setOpen] = useState(false);
  return (
    <DatePickerQuick
      value={value}
      open={open}
      onOpenChange={setOpen}
      onChange={(date) => {
        onChange(date);
        setValue(date);
      }}
    />
  );
}

const pickDay = async (day: string) => {
  await userEvent.click(screen.getByTestId('transaction-date-button'));
  const sheet = await screen.findByRole('dialog');
  await userEvent.click(within(sheet).getByRole('button', { name: new RegExp(day) }));
};

beforeEach(() => onChange.mockClear());

it('has no text field, so picking a day cannot open the keyboard', async () => {
  render(<Harness />);
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();

  await pickDay('September 18th');

  const button = screen.getByTestId('transaction-date-button');
  await waitFor(() => expect(button).toHaveTextContent('Fri, Sep 18, 2026'));
  await waitFor(() => expect(button).toHaveFocus());
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
});

it('keeps the date when the selected day is picked again', async () => {
  render(<Harness />);

  await pickDay('September 16th');

  expect(onChange).not.toHaveBeenCalled();
  expect(screen.getByTestId('transaction-date-button')).toHaveTextContent('Wed, Sep 16, 2026');
});
