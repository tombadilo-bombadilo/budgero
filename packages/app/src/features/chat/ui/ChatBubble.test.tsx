import { act, render, screen } from '@testing-library/react';

import { useFloatingPanelStore } from '@shared/lib/floating-panels';

import { ChatBubble } from './ChatBubble';

vi.mock('@features/ai/api/useLLMSettings', () => ({
  useLLMSettings: () => ({ data: { Enabled: true } }),
}));

vi.mock('@features/chat/api/useChat', () => ({
  useChatSettings: () => ({ data: { ShowBubble: true } }),
}));

vi.mock('@shared/store/useUiStore', () => ({
  useUiStore: (select: (state: { selectedBudget: { ID: number } }) => unknown) =>
    select({ selectedBudget: { ID: 1 } }),
}));

vi.mock('@features/chat/model/useChatStore', () => ({
  useChatStore: () => ({ isOpen: false, setIsOpen: vi.fn() }),
}));

describe('ChatBubble', () => {
  afterEach(() => {
    useFloatingPanelStore.setState({ open: 0 });
    document.body.removeAttribute('data-scroll-locked');
  });

  const bubble = () => screen.queryByRole('button', { name: 'Open chat assistant' });

  it('shows the bubble when nothing is open', () => {
    render(<ChatBubble />);
    expect(bubble()).toBeInTheDocument();
  });

  it('steps aside while a bottom panel such as the selection toolbar is open', () => {
    render(<ChatBubble />);
    act(() => useFloatingPanelStore.getState().add());
    expect(bubble()).not.toBeInTheDocument();
    act(() => useFloatingPanelStore.getState().remove());
    expect(bubble()).toBeInTheDocument();
  });

  it('steps aside while a dialog or bottom sheet is open', async () => {
    render(<ChatBubble />);
    await act(async () => {
      document.body.setAttribute('data-scroll-locked', '1');
      await Promise.resolve();
    });
    expect(bubble()).not.toBeInTheDocument();
  });
});
