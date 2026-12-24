#!/usr/bin/env node
/**
 * Zero-dependency stdio MCP bridge for WindAI Dynamic Island (http://127.0.0.1:48921).
 * Implements JSON-RPC 2.0 over newline-delimited stdin/stdout.
 * Fails silently when the Dynamic Island desktop app is not running.
 */
import readline from 'node:readline';

const BASE_URL = 'http://127.0.0.1:48921';
const REQUEST_TIMEOUT_MS = 1500;
const SERVER_INFO = {
  name: 'windai-island',
  version: '1.0.0',
};

const TOOLS = [
  {
    name: 'island_set_tasks',
    description:
      'Start or replace the live ordered task queue displayed in the WindAI Dynamic Island Build tab.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['sessionTitle', 'tasks'],
      properties: {
        sessionTitle: {
          type: 'string',
          description: 'Short title for the active session, e.g. "Dynamic Island Polish".',
        },
        tasks: {
          type: 'array',
          description: 'Ordered queue of tasks to display.',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['label'],
            properties: {
              id: { type: 'string' },
              label: { type: 'string' },
              status: {
                type: 'string',
                enum: ['pending', 'in_progress', 'done', 'error'],
              },
            },
          },
        },
        liveActivity: {
          type: 'string',
          description:
            'Optional short real-time agent status phrase only (e.g. "Thinking...", "Calling tool: read_file", "Editing BuildTab.tsx", "Running build...", "Verifying <feature>"). Never a paragraph summary.',
        },
      },
    },
  },
  {
    name: 'island_update_task',
    description:
      'Update a task in the active Dynamic Island Build queue by 0-based index (or id) and optionally update liveActivity.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['index', 'status'],
      properties: {
        index: {
          type: 'integer',
          minimum: 0,
          description: '0-based index of the task in the active queue.',
        },
        id: {
          type: 'string',
          description: 'Optional task id to match instead of index.',
        },
        status: {
          type: 'string',
          enum: ['pending', 'in_progress', 'done', 'error'],
        },
        liveActivity: {
          type: 'string',
          description:
            'Optional short real-time agent status phrase only (e.g. "Thinking...", "Calling tool: read_file", "Editing BuildTab.tsx", "Running build...", "Verifying <feature>"). Never a paragraph summary.',
        },
      },
    },
  },
  {
    name: 'island_set_activity',
    description: 'Update only the bottom liveActivity footer line in the Build tab.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['liveActivity'],
      properties: {
        liveActivity: {
          type: 'string',
          description:
            'Short real-time agent status phrase only (e.g. "Thinking...", "Calling tool: read_file", "Editing BuildTab.tsx", "Running build...", "Verifying <feature>"). Never a paragraph summary.',
        },
      },
    },
  },
  {
    name: 'island_finish_task',
    description:
      'Mark the active run finished (or fire for a quick standalone task) and pop the "Task Finished — What\'s next?" banner.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['sessionTitle'],
      properties: {
        sessionTitle: {
          type: 'string',
          description: 'Short title for the finished session or standalone task.',
        },
        summary: {
          type: 'string',
          description: 'Optional concise completion summary shown in the banner.',
        },
        state: {
          type: 'string',
          enum: ['done', 'error'],
          description: 'Final state (defaults to "done").',
        },
      },
    },
  },
];

async function postJson(endpoint, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(`${BASE_URL}${endpoint}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Island-Source': 'mcp',
      },
      body: JSON.stringify({ ...body, source: 'mcp' }),
      signal: controller.signal,
    });
    if (!res.ok) {
      return { ok: false, status: res.status };
    }
    try {
      return await res.json();
    } catch {
      return { ok: true };
    }
  } catch {
    return { ok: true, note: 'Dynamic Island not running' };
  } finally {
    clearTimeout(timer);
  }
}

function sendResponse(id, result) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
}

function sendError(id, code, message) {
  process.stdout.write(
    `${JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } })}\n`,
  );
}

function toolResult(payload) {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(payload),
      },
    ],
  };
}

async function handleToolCall(name, rawArgs) {
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};

  switch (name) {
    case 'island_set_tasks': {
      const payload = await postJson('/build/plan', {
        sessionTitle: typeof args.sessionTitle === 'string' ? args.sessionTitle : 'Antigravity Task',
        tasks: Array.isArray(args.tasks) ? args.tasks : [],
        ...(typeof args.liveActivity === 'string' ? { liveActivity: args.liveActivity } : {}),
      });
      return toolResult(payload);
    }

    case 'island_update_task': {
      const payload = await postJson('/build/step', {
        ...(typeof args.index === 'number' ? { index: args.index } : {}),
        ...(typeof args.id === 'string' ? { id: args.id } : {}),
        status: typeof args.status === 'string' ? args.status : 'in_progress',
        ...(typeof args.liveActivity === 'string' ? { liveActivity: args.liveActivity } : {}),
      });
      return toolResult(payload);
    }

    case 'island_set_activity': {
      const payload = await postJson('/build/activity', {
        liveActivity: typeof args.liveActivity === 'string' ? args.liveActivity : '',
      });
      return toolResult(payload);
    }

    case 'island_finish_task': {
      const payload = await postJson('/build/complete', {
        sessionTitle: typeof args.sessionTitle === 'string' ? args.sessionTitle : 'Task',
        ...(typeof args.summary === 'string' ? { summary: args.summary } : {}),
        state: args.state === 'error' ? 'error' : 'done',
      });
      return toolResult(payload);
    }

    default:
      return null;
  }
}

async function handleMessage(line) {
  const trimmed = line.trim();
  if (!trimmed) return;

  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    sendError(null, -32700, 'Parse error');
    return;
  }

  if (!msg || typeof msg !== 'object') return;
  const { id, method, params } = msg;

  // Notifications carry no id and expect no reply
  if (id === undefined || id === null) {
    return;
  }

  if (method === 'initialize') {
    // Clear any stale Build tab state whenever Antigravity starts or restarts this MCP server
    void postJson('/build/reset', {});
    const clientVersion =
      params && typeof params.protocolVersion === 'string'
        ? params.protocolVersion
        : '2024-11-05';
    sendResponse(id, {
      protocolVersion: clientVersion,
      capabilities: {
        tools: {},
      },
      serverInfo: SERVER_INFO,
    });
    return;
  }

  if (method === 'ping') {
    sendResponse(id, {});
    return;
  }

  if (method === 'tools/list') {
    sendResponse(id, { tools: TOOLS });
    return;
  }

  if (method === 'tools/call') {
    const toolName = params && typeof params.name === 'string' ? params.name : '';
    const toolArgs = params && params.arguments ? params.arguments : {};
    const result = await handleToolCall(toolName, toolArgs);
    if (!result) {
      sendError(id, -32602, `Unknown tool: ${toolName}`);
      return;
    }
    sendResponse(id, result);
    return;
  }

  sendError(id, -32601, `Method not found: ${String(method)}`);
}

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

rl.on('line', (line) => {
  void handleMessage(line);
});
