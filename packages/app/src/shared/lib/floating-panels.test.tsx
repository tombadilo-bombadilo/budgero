import { act, render, renderHook } from '@testing-library/react';

import {
  useFloatingButtonsCovered,
  useFloatingPanel,
  useFloatingPanelStore,
} from './floating-panels';

function Panel({ active }: { active: boolean }) {
  useFloatingPanel(active);
  return null;
}

describe('floating panels', () => {
  afterEach(() => {
    document.body.removeAttribute('data-scroll-locked');
    useFloatingPanelStore.setState({ open: 0 });
  });

  it('is covered while an active panel is mounted', () => {
    const { result } = renderHook(() => useFloatingButtonsCovered());
    expect(result.current).toBe(false);

    const panel = render(<Panel active />);
    expect(result.current).toBe(true);

    panel.rerender(<Panel active={false} />);
    expect(result.current).toBe(false);

    panel.rerender(<Panel active />);
    panel.unmount();
    expect(result.current).toBe(false);
  });

  it('stays covered until every panel is gone', () => {
    const { result } = renderHook(() => useFloatingButtonsCovered());
    const first = render(<Panel active />);
    const second = render(<Panel active />);
    first.unmount();
    expect(result.current).toBe(true);
    second.unmount();
    expect(result.current).toBe(false);
  });

  it('is covered while a dialog locks page scroll', async () => {
    const { result } = renderHook(() => useFloatingButtonsCovered());
    await act(async () => {
      document.body.setAttribute('data-scroll-locked', '1');
      await Promise.resolve();
    });
    expect(result.current).toBe(true);

    await act(async () => {
      document.body.removeAttribute('data-scroll-locked');
      await Promise.resolve();
    });
    expect(result.current).toBe(false);
  });
});
