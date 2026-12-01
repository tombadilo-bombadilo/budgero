import type { BudgetContext } from '@budgero/core/browser';
import { getGlobalToken } from '@shared/lib/clerk-token-manager';
import type { AIClientConfig, ConnectionTestResult } from './client';
import type { ChatMessage, PendingTool, RunChatResult, TokenUsage, ToolEvent } from './chat-client';
import type { ToolContext } from './tools/types';
import {
  executeConfirmedAddTransaction,
  executeConfirmedEditTransaction,
  executeQueryBudget,
  executeQuerySql,
  executeQueryTransactions,
  executeRenderChart,
  executeSearchDocs,
  failureText,
  prepareConfirmedTool,
} from './tools';
import { CHAT_TOOL_DEFS } from './tools/tool-registry';

const BRIDGE_BASE = '/cursor-bridge';

async function authHeaders(cursorApiKey: string): Promise<HeadersInit> {
  const token = await getGlobalToken();
  if (!token) {
    throw new Error('Not signed in — Budgero JWT required for Cursor bridge');
  }
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    'X-Cursor-Api-Key': cursorApiKey.trim(),
  };
}

export async function testCursorConnection(apiKey: string): Promise<ConnectionTestResult> {
  try {
    if (!apiKey.trim()) {
      return { success: false, error: 'Cursor API key is required' };
    }
    const response = await fetch(`${BRIDGE_BASE}/models`, {
      method: 'POST',
      headers: await authHeaders(apiKey),
      body: JSON.stringify({}),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      return {
        success: false,
        error: (body as { error?: string }).error || `HTTP ${response.status}`,
      };
    }
    const data = (await response.json()) as { models?: string[] };
    return { success: true, models: data.models || [] };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function postToolResult(toolCallId: string, result: string): Promise<void> {
  const token = await getGlobalToken();
  if (!token) throw new Error('Not signed in');
  const response = await fetch(`${BRIDGE_BASE}/tool-result`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ toolCallId, result }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(
      (body as { error?: string }).error || `Tool result failed (${response.status})`
    );
  }
}

function buildInstructions(budgetContext: BudgetContext): string {
  return `You are a helpful budget assistant for Budgero, a zero-based budgeting app.

Budget context (JSON):
${JSON.stringify(budgetContext)}

Tool usage:
- Use query_transactions for transaction questions.
- Use query_budget for ready-to-assign, balances, and category spending.
- Use run_analytics_sql for open-ended analytics.
- Use render_chart when a visualization helps; also summarize in text.
- Use search_docs for questions about Budgero itself.
- Use add_transaction / edit_transaction only when the user asks to change data.
Always use the budget DISPLAY_CURRENCY for monetary amounts.`;
}

async function executeBridgeTool(
  toolName: string,
  args: Record<string, unknown>,
  toolContext: ToolContext,
  executionMode: 'confirm' | 'auto',
  toolCallId: string
): Promise<{ message: string; pending?: PendingTool }> {
  switch (toolName) {
    case 'query_transactions': {
      const result = await executeQueryTransactions(args as never, toolContext);
      return { message: result.message };
    }
    case 'query_budget': {
      const result = await executeQueryBudget(args as never, toolContext);
      return { message: result.message };
    }
    case 'run_analytics_sql': {
      const result = await executeQuerySql(args as never, toolContext);
      return { message: result.message };
    }
    case 'render_chart': {
      const result = await executeRenderChart(args as never, toolContext);
      return { message: result.message };
    }
    case 'search_docs': {
      const result = await executeSearchDocs(args as never);
      return { message: result.message };
    }
    case 'add_transaction':
    case 'edit_transaction': {
      if (executionMode === 'auto') {
        const result =
          toolName === 'edit_transaction'
            ? await executeConfirmedEditTransaction(args, toolContext)
            : await executeConfirmedAddTransaction(args, toolContext);
        return { message: result.success ? result.message : failureText(result) };
      }
      const prepared = prepareConfirmedTool(toolName, args, toolContext);
      if (!prepared.ok) {
        return { message: failureText(prepared.result) };
      }
      return {
        message: `PENDING_CONFIRMATION: ${prepared.preview}`,
        pending: {
          toolCallId,
          toolName,
          args: prepared.args,
        },
      };
    }
    default:
      return { message: `Unknown tool: ${toolName}` };
  }
}

/**
 * Stream a Cursor-backed chat turn through the bridge. Read-only tools run in
 * the browser and POST results back. Mutating tools in confirm mode surface as
 * pendingTool (same UX as the OpenAI-compatible path).
 */
export async function streamChatViaCursor(
  config: AIClientConfig,
  userMessage: string,
  budgetContext: BudgetContext,
  toolContext: ToolContext,
  conversationHistory: ChatMessage[] = [],
  onTextUpdate?: (accumulatedText: string) => void,
  images: string[] = [],
  onActivity?: (events: ToolEvent[]) => void,
  conversationId?: string | number
): Promise<RunChatResult> {
  if (!config.apiKey?.trim()) {
    throw new Error('Cursor API key is required');
  }
  if (conversationId == null) {
    throw new Error('conversationId is required for Cursor chat');
  }

  const executionMode = toolContext.executionMode ?? 'confirm';
  const enabledTools = toolContext.enabledTools ?? CHAT_TOOL_DEFS.map((t) => t.key);

  const response = await fetch(`${BRIDGE_BASE}/chat`, {
    method: 'POST',
    headers: await authHeaders(config.apiKey),
    body: JSON.stringify({
      conversationId: String(conversationId),
      model: config.textModel,
      instructions: buildInstructions(budgetContext),
      userMessage,
      history: conversationHistory.map((m) => ({
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: m.content,
      })),
      enabledTools,
      images: images.map((dataUrl) => {
        const match = /^data:([^;]+);base64,(.+)$/.exec(dataUrl);
        return {
          mimeType: match?.[1] || 'image/jpeg',
          data: match?.[2] || dataUrl,
        };
      }),
    }),
  });

  if (!response.ok || !response.body) {
    const body = await response.json().catch(() => ({}));
    throw new Error(
      (body as { error?: string }).error || `Cursor chat failed (${response.status})`
    );
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let accumulated = '';
  let usage: TokenUsage | undefined;
  let pendingTool: PendingTool | undefined;
  const toolEvents: ToolEvent[] = [];

  const handleEvent = async (event: string, data: unknown) => {
    const payload = data as Record<string, unknown>;
    if (event === 'text_delta' && typeof payload.text === 'string') {
      accumulated = payload.text;
      onTextUpdate?.(accumulated);
    } else if (event === 'tool_request') {
      const toolCallId = String(payload.toolCallId || '');
      const toolName = String(payload.toolName || '');
      const args = (payload.args as Record<string, unknown>) || {};
      const executed = await executeBridgeTool(
        toolName,
        args,
        toolContext,
        executionMode,
        toolCallId
      );

      if (executed.pending) {
        pendingTool = executed.pending;
      }
      toolEvents.push({ toolName, args, resultPreview: executed.message.slice(0, 500) });
      onActivity?.([...toolEvents]);
      await postToolResult(toolCallId, executed.message);
    } else if (event === 'done') {
      if (typeof payload.text === 'string' && payload.text.trim()) {
        accumulated = payload.text;
      }
      if (payload.usage && typeof payload.usage === 'object') {
        usage = payload.usage as TokenUsage;
      }
    } else if (event === 'error') {
      throw new Error(String(payload.error || 'Cursor bridge error'));
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split('\n\n');
    buffer = parts.pop() || '';
    for (const part of parts) {
      const lines = part.split('\n');
      let eventName = 'message';
      let dataLine = '';
      for (const line of lines) {
        if (line.startsWith('event:')) eventName = line.slice(6).trim();
        if (line.startsWith('data:')) dataLine += line.slice(5).trim();
      }
      if (!dataLine) continue;
      await handleEvent(eventName, JSON.parse(dataLine));
    }
  }

  return {
    text: accumulated,
    pendingTool,
    toolEvents,
    usage,
  };
}

function extractJsonObject(text: string): string {
  let result = text.trim();
  if (result.startsWith('```')) {
    result = result.replace(/^```(?:json)?\n?/, '').replace(/\n?```$/, '');
  }
  const match = result.match(/\{[\s\S]*\}/);
  return match?.[0] ?? result;
}

export async function cursorOneShotJson<T>(
  config: AIClientConfig,
  prompt: string,
  parse: (json: unknown) => T,
  image?: { base64: string; mimeType: string }
): Promise<T> {
  const run = async (fullPrompt: string) => {
    const text = await cursorOneShot(config, fullPrompt, image);
    return parse(JSON.parse(extractJsonObject(text)));
  };

  try {
    return await run(prompt);
  } catch (firstError) {
    const detail = firstError instanceof Error ? firstError.message : String(firstError);
    return run(
      `${prompt}\n\nYour previous reply was invalid JSON (${detail}). Reply again with ONLY valid JSON matching the schema.`
    );
  }
}

export async function cursorOneShot(
  config: AIClientConfig,
  prompt: string,
  image?: { base64: string; mimeType: string }
): Promise<string> {
  if (!config.apiKey?.trim()) {
    throw new Error('Cursor API key is required');
  }
  const response = await fetch(`${BRIDGE_BASE}/oneshot`, {
    method: 'POST',
    headers: await authHeaders(config.apiKey),
    body: JSON.stringify({
      model: image ? config.visionModel || config.textModel : config.textModel,
      prompt,
      image: image
        ? {
            data: image.base64.replace(/^data:[^;]+;base64,/, ''),
            mimeType: image.mimeType,
          }
        : undefined,
    }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(
      (body as { error?: string }).error || `Cursor oneshot failed (${response.status})`
    );
  }
  return String((body as { text?: string }).text || '');
}

export async function endCursorConversation(conversationId: number | string): Promise<void> {
  const token = await getGlobalToken();
  if (!token) return;
  await fetch(`${BRIDGE_BASE}/end`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ conversationId: String(conversationId) }),
  }).catch(() => undefined);
}
