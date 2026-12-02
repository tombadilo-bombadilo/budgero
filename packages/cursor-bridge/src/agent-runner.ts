import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Agent, Cursor, type SDKCustomTool, type SDKJsonValue } from '@cursor/sdk';
import { BRIDGE_TOOL_DEFS } from './tool-defs.js';
import { disposeSession, getOrCreateSession, type ChatSession } from './sessions.js';

export type SseWriter = (event: string, data: unknown) => void;

export type ChatHistoryMessage = {
  role: 'user' | 'assistant';
  content: string;
};

const TOOL_WAIT_MS = 10 * 60 * 1000;

// Names must match Cursor SDK tool ids (camelCase). Unknown names make Agent.create fail.
export const DISALLOWED_CODING_TOOLS = [
  'shell',
  'edit',
  'delete',
  'read',
  'grep',
  'glob',
  'ls',
  'task',
  'webSearch',
  'webFetch',
  'semSearch',
  'readLints',
  'applyAgentDiff',
  'generateImage',
  'computerUse',
  'execute',
  'writeShellStdin',
  'writeCanvas',
  'mcp',
] as const;

function buildCustomTools(
  session: ChatSession,
  enabledTools: string[] | null | undefined,
  write: SseWriter
): Record<string, SDKCustomTool> {
  const enabled =
    enabledTools == null ? new Set(BRIDGE_TOOL_DEFS.map((t) => t.name)) : new Set(enabledTools);

  const tools: Record<string, SDKCustomTool> = {};

  for (const def of BRIDGE_TOOL_DEFS) {
    if (!enabled.has(def.name)) continue;
    tools[def.name] = {
      description: def.description,
      inputSchema: def.inputSchema as Record<string, SDKJsonValue>,
      async execute(args, context) {
        const toolCallId = context.toolCallId || crypto.randomUUID();
        write('tool_request', { toolCallId, toolName: def.name, args });
        return new Promise<string>((resolve, reject) => {
          const timer = setTimeout(() => {
            session.pendingTools.delete(toolCallId);
            reject(new Error(`Timed out waiting for browser tool result: ${def.name}`));
          }, TOOL_WAIT_MS);
          session.pendingTools.set(toolCallId, {
            toolName: def.name,
            createdAt: Date.now(),
            resolve: (result) => {
              clearTimeout(timer);
              session.pendingTools.delete(toolCallId);
              resolve(result);
            },
            reject: (error) => {
              clearTimeout(timer);
              session.pendingTools.delete(toolCallId);
              reject(error);
            },
          });
        });
      },
    };
  }

  return tools;
}

function formatHistory(history: ChatHistoryMessage[]): string {
  if (!history.length) return '';
  const lines = history.slice(-20).map((m) => `${m.role.toUpperCase()}: ${m.content}`);
  return `Previous conversation:\n${lines.join('\n\n')}\n\n`;
}

async function createLocalAgent(options: {
  cursorApiKey: string;
  model: string;
  cwd: string;
  customTools: ReturnType<typeof buildCustomTools>;
}) {
  return Agent.create({
    apiKey: options.cursorApiKey,
    model: { id: options.model },
    disallowedTools: [...DISALLOWED_CODING_TOOLS],
    local: {
      cwd: options.cwd,
      settingSources: [],
      customTools: options.customTools,
    },
  });
}

export async function runChatTurn(options: {
  userId: string;
  conversationId: string;
  cursorApiKey: string;
  model: string;
  instructions: string;
  userMessage: string;
  history: ChatHistoryMessage[];
  enabledTools?: string[] | null;
  images?: Array<{ data: string; mimeType: string }>;
  write: SseWriter;
}): Promise<{
  text: string;
  usage?: { promptTokens: number; completionTokens: number; totalTokens: number };
}> {
  const session = await getOrCreateSession(options.userId, options.conversationId);
  session.lastUsedAt = Date.now();
  const customTools = buildCustomTools(session, options.enabledTools, options.write);

  const prompt = `${options.instructions}\n\n${formatHistory(options.history)}USER: ${options.userMessage}`;

  let agent: Awaited<ReturnType<typeof Agent.create>>;

  if (session.agentId) {
    try {
      agent = await Agent.resume(session.agentId, {
        apiKey: options.cursorApiKey,
        model: { id: options.model },
        disallowedTools: [...DISALLOWED_CODING_TOOLS],
        local: {
          cwd: session.cwd,
          settingSources: [],
          customTools,
        },
      });
    } catch {
      session.agentId = undefined;
      agent = await createLocalAgent({
        cursorApiKey: options.cursorApiKey,
        model: options.model,
        cwd: session.cwd,
        customTools,
      });
    }
  } else {
    agent = await createLocalAgent({
      cursorApiKey: options.cursorApiKey,
      model: options.model,
      cwd: session.cwd,
      customTools,
    });
  }

  session.agentId = agent.agentId;

  const message =
    options.images && options.images.length > 0
      ? {
          text: prompt,
          images: options.images.map((img) => ({
            data: img.data.replace(/^data:[^;]+;base64,/, ''),
            mimeType: img.mimeType,
          })),
        }
      : prompt;

  const run = await agent.send(message, {
    local: { customTools },
  });

  let accumulated = '';
  for await (const event of run.stream()) {
    if (event.type === 'assistant') {
      const content = event.message?.content;
      if (Array.isArray(content)) {
        for (const block of content) {
          if (block && typeof block === 'object' && 'type' in block && block.type === 'text') {
            const text = 'text' in block && typeof block.text === 'string' ? block.text : '';
            if (text) {
              // Stream events may include full text or deltas; keep the longest prefix.
              if (text.startsWith(accumulated)) {
                accumulated = text;
              } else {
                accumulated += text;
              }
              options.write('text_delta', { text: accumulated });
            }
          }
        }
      }
    } else if (event.type === 'tool_call') {
      options.write('tool_event', {
        toolName: event.name,
        status: event.status,
        callId: event.call_id,
        args: event.args,
      });
    }
  }

  const result = await run.wait();
  const text = (result.result ?? accumulated).trim();
  const usage = result.usage
    ? {
        promptTokens: result.usage.inputTokens ?? 0,
        completionTokens: result.usage.outputTokens ?? 0,
        totalTokens: (result.usage.inputTokens ?? 0) + (result.usage.outputTokens ?? 0),
      }
    : undefined;

  options.write('done', {
    text,
    usage,
    status: result.status,
  });

  if (result.status === 'error') {
    throw new Error(result.error?.message || 'Cursor agent run failed');
  }

  return { text, usage };
}

export async function runOneShot(options: {
  cursorApiKey: string;
  model: string;
  prompt: string;
  image?: { data: string; mimeType: string };
}): Promise<string> {
  const cwd = await mkdtemp(path.join(tmpdir(), 'cursor-bridge-oneshot-'));

  try {
    await using agent = await Agent.create({
      apiKey: options.cursorApiKey,
      model: { id: options.model },
      tools: [],
      local: {
        cwd,
        settingSources: [],
      },
    });

    const message = options.image
      ? {
          text: options.prompt,
          images: [
            {
              data: options.image.data.replace(/^data:[^;]+;base64,/, ''),
              mimeType: options.image.mimeType,
            },
          ],
        }
      : options.prompt;

    const run = await agent.send(message);
    const result = await run.wait();
    if (result.status === 'error') {
      throw new Error(result.error?.message || 'Cursor one-shot run failed');
    }
    return (result.result ?? '').trim();
  } finally {
    await rm(cwd, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function listModels(cursorApiKey: string): Promise<string[]> {
  const models = await Cursor.models.list({ apiKey: cursorApiKey });
  return models.map((model) => model.id).filter(Boolean);
}

export async function endConversation(userId: string, conversationId: string): Promise<void> {
  await disposeSession(userId, conversationId);
}

export async function runOneShotWithJsonRetry(options: {
  cursorApiKey: string;
  model: string;
  prompt: string;
  image?: { data: string; mimeType: string };
  parse: (text: string) => unknown;
}): Promise<{ text: string; parsed: unknown }> {
  let text = await runOneShot(options);
  try {
    return { text, parsed: options.parse(text) };
  } catch (firstError) {
    const detail = firstError instanceof Error ? firstError.message : String(firstError);
    text = await runOneShot({
      ...options,
      prompt: `${options.prompt}\n\nYour previous reply was invalid JSON (${detail}). Reply again with ONLY valid JSON matching the schema.`,
    });
    return { text, parsed: options.parse(text) };
  }
}
