import { createServer } from 'node:http';
import { AuthError, redactSecrets, requireBudgeroUser, requireCursorApiKey } from './auth.js';
import { endConversation, listModels, runChatTurn, runOneShot } from './agent-runner.js';
import { findSessionForTool, getPendingTool, pruneIdleSessions } from './sessions.js';
import { getHeader, matchPath, readJsonBody, sendError, sendJson, startSse } from './http.js';

const PORT = Number(process.env.PORT || 3100);
const BASE = '/cursor-bridge';

type ModelsBody = { cursorApiKey?: string };
type ChatBody = {
  cursorApiKey?: string;
  conversationId: string;
  model: string;
  instructions: string;
  userMessage: string;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  enabledTools?: string[] | null;
  images?: Array<{ data: string; mimeType: string }>;
};
type ToolResultBody = {
  toolCallId: string;
  result: string;
  conversationId?: string;
};
type OneShotBody = {
  cursorApiKey?: string;
  model: string;
  prompt: string;
  image?: { data: string; mimeType: string };
};
type EndBody = { conversationId: string };

const server = createServer(async (req, res) => {
  // CORS for local Vite (same-origin in prod via Caddy).
  res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Cursor-Api-Key');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const { path } = matchPath(req.url, BASE);

  try {
    if (req.method === 'GET' && path === '/health') {
      sendJson(res, 200, { ok: true });
      return;
    }

    const userId = await requireBudgeroUser(getHeader(req, 'authorization'));
    const cursorKeyHeader = getHeader(req, 'x-cursor-api-key');

    if (req.method === 'POST' && path === '/models') {
      const body = await readJsonBody<ModelsBody>(req);
      const cursorApiKey = requireCursorApiKey(cursorKeyHeader, body.cursorApiKey);
      const models = await listModels(cursorApiKey);
      sendJson(res, 200, { models });
      return;
    }

    if (req.method === 'POST' && path === '/chat') {
      const body = await readJsonBody<ChatBody>(req);
      const cursorApiKey = requireCursorApiKey(cursorKeyHeader, body.cursorApiKey);
      if (!body.conversationId?.trim()) {
        sendJson(res, 400, { error: 'conversationId is required' });
        return;
      }
      if (!body.userMessage?.trim()) {
        sendJson(res, 400, { error: 'userMessage is required' });
        return;
      }
      if (!body.model?.trim()) {
        sendJson(res, 400, { error: 'model is required' });
        return;
      }

      const write = startSse(res);
      try {
        await runChatTurn({
          userId,
          conversationId: body.conversationId,
          cursorApiKey,
          model: body.model,
          instructions: body.instructions || '',
          userMessage: body.userMessage,
          history: body.history || [],
          enabledTools: body.enabledTools,
          images: body.images,
          write,
        });
      } catch (error) {
        const message = redactSecrets(error instanceof Error ? error.message : String(error), [
          cursorApiKey,
        ]);
        write('error', { error: message });
      } finally {
        res.end();
      }
      return;
    }

    if (req.method === 'POST' && path === '/tool-result') {
      const body = await readJsonBody<ToolResultBody>(req);
      if (!body.toolCallId?.trim()) {
        sendJson(res, 400, { error: 'toolCallId is required' });
        return;
      }
      const session = findSessionForTool(body.toolCallId);
      if (!session || session.userId !== userId) {
        sendJson(res, 404, { error: 'Unknown tool call' });
        return;
      }
      const pending = getPendingTool(body.toolCallId);
      if (!pending) {
        sendJson(res, 404, { error: 'Unknown tool call' });
        return;
      }
      pending.resolve(typeof body.result === 'string' ? body.result : JSON.stringify(body.result));
      sendJson(res, 200, { ok: true });
      return;
    }

    if (req.method === 'POST' && path === '/oneshot') {
      const body = await readJsonBody<OneShotBody>(req);
      const cursorApiKey = requireCursorApiKey(cursorKeyHeader, body.cursorApiKey);
      if (!body.prompt?.trim()) {
        sendJson(res, 400, { error: 'prompt is required' });
        return;
      }
      if (!body.model?.trim()) {
        sendJson(res, 400, { error: 'model is required' });
        return;
      }

      try {
        let text = await runOneShot({
          cursorApiKey,
          model: body.model,
          prompt: body.prompt,
          image: body.image,
        });

        // Caller may ask for JSON; if parse fails they can retry with validation error.
        sendJson(res, 200, { text });
      } catch (error) {
        const message = redactSecrets(error instanceof Error ? error.message : String(error), [
          cursorApiKey,
        ]);
        sendJson(res, 502, { error: message });
      }
      return;
    }

    if (req.method === 'POST' && path === '/end') {
      const body = await readJsonBody<EndBody>(req);
      if (!body.conversationId?.trim()) {
        sendJson(res, 400, { error: 'conversationId is required' });
        return;
      }
      await endConversation(userId, body.conversationId);
      sendJson(res, 200, { ok: true });
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  } catch (error) {
    if (error instanceof AuthError) {
      sendJson(res, error.status, { error: error.message });
      return;
    }
    sendError(res, error);
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[cursor-bridge] listening on :${PORT}${BASE}`);
});

setInterval(() => {
  void pruneIdleSessions();
}, 15 * 60 * 1000);
