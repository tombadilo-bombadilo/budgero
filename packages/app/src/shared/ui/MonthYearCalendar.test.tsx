import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { MonthYearCalendar } from './MonthYearCalendar';

const caption = () => screen.getAllByRole('combobox').map((el) => el.textContent);
const go = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

it('steps from December to January of the next year and back', () => {
  render(<MonthYearCalendar selected={new Date(2026, 11, 26)} />);
  expect(caption()).toEqual(['December', '2026']);
  go('Next month');
  expect(caption()).toEqual(['January', '2027']);
  go('Previous month');
  expect(caption()).toEqual(['December', '2026']);
});

it('stops at the first and last allowed month', () => {
  render(
    <MonthYearCalendar
      selected={new Date(2026, 11, 26)}
      startMonth={new Date(2026, 10)}
      endMonth={new Date(2026, 11)}
    />
  );
  expect(screen.getByRole('button', { name: 'Next month' })).toBeDisabled();
  go('Previous month');
  expect(screen.getByRole('button', { name: 'Previous month' })).toBeDisabled();
});
