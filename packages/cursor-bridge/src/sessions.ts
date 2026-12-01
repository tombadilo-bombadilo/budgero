import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export type PendingToolResolver = {
  resolve: (result: string) => void;
  reject: (error: Error) => void;
  toolName: string;
  createdAt: number;
};

export type ChatSession = {
  sessionKey: string;
  userId: string;
  conversationId: string;
  agentId?: string;
  cwd: string;
  pendingTools: Map<string, PendingToolResolver>;
  lastUsedAt: number;
};

const sessions = new Map<string, ChatSession>();
const TEMP_ROOT = () =>
  process.env.CURSOR_BRIDGE_TEMP_ROOT?.trim() || path.join(process.cwd(), '.cursor-bridge-tmp');

export function sessionKey(userId: string, conversationId: string): string {
  return `${userId}::${conversationId}`;
}

export async function getOrCreateSession(
  userId: string,
  conversationId: string
): Promise<ChatSession> {
  const key = sessionKey(userId, conversationId);
  const existing = sessions.get(key);
  if (existing) {
    existing.lastUsedAt = Date.now();
    return existing;
  }

  const cwd = path.join(TEMP_ROOT(), key.replace(/[^a-zA-Z0-9_-]/g, '_'), randomUUID());
  await mkdir(cwd, { recursive: true });
  const session: ChatSession = {
    sessionKey: key,
    userId,
    conversationId,
    cwd,
    pendingTools: new Map(),
    lastUsedAt: Date.now(),
  };
  sessions.set(key, session);
  return session;
}

export function getSession(userId: string, conversationId: string): ChatSession | undefined {
  return sessions.get(sessionKey(userId, conversationId));
}

export function getPendingTool(toolCallId: string): PendingToolResolver | undefined {
  for (const session of sessions.values()) {
    const pending = session.pendingTools.get(toolCallId);
    if (pending) return pending;
  }
  return undefined;
}

export function findSessionForTool(toolCallId: string): ChatSession | undefined {
  for (const session of sessions.values()) {
    if (session.pendingTools.has(toolCallId)) return session;
  }
  return undefined;
}

export async function disposeSession(userId: string, conversationId: string): Promise<void> {
  const key = sessionKey(userId, conversationId);
  const session = sessions.get(key);
  if (!session) return;
  for (const pending of session.pendingTools.values()) {
    pending.reject(new Error('Session disposed'));
  }
  sessions.delete(key);
  await rm(session.cwd, { recursive: true, force: true }).catch(() => undefined);
}

/** Drop idle sessions older than maxAgeMs. */
export async function pruneIdleSessions(maxAgeMs = 60 * 60 * 1000): Promise<number> {
  const now = Date.now();
  let removed = 0;
  for (const [key, session] of sessions) {
    if (now - session.lastUsedAt > maxAgeMs) {
      sessions.delete(key);
      for (const pending of session.pendingTools.values()) {
        pending.reject(new Error('Session expired'));
      }
      await rm(session.cwd, { recursive: true, force: true }).catch(() => undefined);
      removed += 1;
    }
  }
  return removed;
}

export function __resetSessionsForTests(): void {
  sessions.clear();
}
