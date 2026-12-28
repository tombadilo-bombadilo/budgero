import { act, renderHook } from '@testing-library/react';
import { useChatStore } from '@features/chat/model/useChatStore';
import type { PendingTool } from '@features/ai/lib/chat-client';
import { useChatPanelState } from './useChatPanelState';

interface SavedMessage {
  role: string;
  content: string;
  toolResult?: { toolCallId: string; success: boolean };
}

const { reply, saved, calls } = vi.hoisted(() => ({
  reply: { text: '', pendingTools: [] as PendingTool[] },
  saved: [] as SavedMessage[],
  calls: { executeMutation: vi.fn(async () => ({ result: 42 })) },
}));

vi.mock('@features/ai/lib/chat-client', () => ({
  streamChat: async () => reply,
  generateConversationTitle: async () => '',
}));
vi.mock('@budgero/core/browser', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@budgero/core/browser')>()),
  buildBudgetContext: () => ({ summary: '' }),
}));
vi.mock('@shared/runtime/runtime-provider', () => ({
  useRuntime: () => ({ services: () => ({}), executeMutation: calls.executeMutation }),
  useActiveSpaceId: () => null,
}));
vi.mock('@shared/store/useUiStore', () => ({
  useUiStore: (select: (state: unknown) => unknown) =>
    select({ selectedBudget: { ID: 1, DisplayCurrency: 'EUR' }, globalLocalizer: null }),
}));
vi.mock('@shared/lib/analytics/track', () => ({ track: () => undefined }));
vi.mock('@features/budget-sharing/api/useBudgetSpaceSharing', () => ({
  useSpaceMembers: () => ({ data: undefined }),
}));
vi.mock('@entities/settlement/api/useSettlementConsent', () => ({
  fetchSettlementApprovals: async () => [],
}));
vi.mock('@features/ai/api/useLLMSettings', () => ({ useLLMSettings: () => ({ data: {} }) }));
vi.mock('@entities/category/api/useCategories', () => ({
  useCategories: () => ({ data: [{ ID: 3, Name: 'Groceries' }] }),
}));
vi.mock('@entities/account/api/useAccounts', () => ({
  useAccounts: () => ({ data: [{ ID: 7, Name: 'Checking', Type: 'checking' }] }),
}));
vi.mock('@features/chat/api/useChat', () => {
  const mutation = { mutate: () => undefined, mutateAsync: async () => undefined };
  return {
    useChatSettings: () => ({ data: null }),
    useChatConversations: () => ({ data: [] }),
    useChatMessages: () => ({ data: [] }),
    useCreateConversation: () => mutation,
    useAddChatMessage: () => ({
      mutateAsync: async (message: SavedMessage) => void saved.push(message),
    }),
    useDeleteConversation: () => mutation,
    useUpdateConversationTitle: () => mutation,
  };
});

const add = (toolCallId: string, extra: Record<string, unknown> = {}): PendingTool => ({
  toolCallId,
  toolName: 'add_transaction',
  args: {
    amount: 4.5,
    isExpense: true,
    accountName: 'Checking',
    categoryName: 'Groceries',
    date: '2026-12-01',
    ...extra,
  },
});

/** Sends a message the assistant answers with these calls. */
async function send(pendingTools: PendingTool[]) {
  reply.pendingTools = pendingTools;
  const hook = renderHook(() => useChatPanelState());
  await act(() => hook.result.current.handleSend());
  return hook;
}

beforeEach(() => {
  saved.length = 0;
  calls.executeMutation.mockClear();
  useChatStore.setState({ activeConversationId: 1, pendingTools: [], inputText: 'Add these' });
});

describe('several changes in one chat message', () => {
  it('shows a confirm card for each and saves each one confirmed', async () => {
    const { result } = await send([add('a'), add('b', { amount: 23.8 })]);
    expect(result.current.pendingTools.map((tool) => tool.id)).toEqual(['a', 'b']);
    // One reply for the turn, not one for each card.
    expect(saved.filter((message) => message.role === 'assistant')).toHaveLength(1);

    await act(() => result.current.handleConfirmTool('a'));
    await act(() => result.current.handleConfirmTool('b'));
    expect(calls.executeMutation).toHaveBeenCalledTimes(2);
    expect(calls.executeMutation).toHaveBeenCalledWith(
      expect.objectContaining({ payload: expect.objectContaining({ outflow: 4_500 }) })
    );
    expect(calls.executeMutation).toHaveBeenCalledWith(
      expect.objectContaining({ payload: expect.objectContaining({ outflow: 23_800 }) })
    );
  });

  it('says what is wrong with one and still shows the card for the other', async () => {
    const { result } = await send([add('a', { categoryName: 'Yachts' }), add('b')]);
    expect(result.current.pendingTools.map((tool) => tool.id)).toEqual(['b']);
    expect(saved.at(-1)).toMatchObject({
      role: 'tool',
      content: expect.stringContaining('"Yachts" not found'),
      toolResult: { toolCallId: 'a', success: false },
    });
  });
});
