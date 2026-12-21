// Meko context layer.
//
// Every agent talks to Meko through this one small interface, so the same
// agents run against the real Meko MCP server (https://mcp.mekodata.ai/mcp)
// or, for offline tests, against a local file-backed stand-in.
//
//   memory.add / get / update / all   -> memory_add, memory_get_by_id, memory_update, memory_get_all
//   search(query)                      -> context_search (memory + knowledge base buckets)
//   conversations.create / add         -> conversation_create, conversation_add_message
//   artifacts.put / get                -> artifact_put, artifact_get (content-addressed JSON)
//
// Every call carries the current conversation id and agent id, so Meko nests
// it under that agent run in its own decision traces.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { tokenize } from './text.js';

export const MEKO_URL = process.env.MEKO_MCP_URL || 'https://mcp.mekodata.ai/mcp';

const parse = (res) => {
  const text = (res?.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = { text };
  }
  if (res?.isError || (body && typeof body === 'object' && !Array.isArray(body) && body.error)) {
    throw new Error(`Meko: ${body.error || ''} ${body.detail || text}`.trim());
  }
  return body;
};

const normalizeMemory = (m) => ({
  id: m.id,
  text: m.memory ?? m.data ?? m.text ?? '',
  metadata: m.metadata || {},
  agent: m.agent_id || null,
  score: m.score ?? null,
  createdAt: m.created_at || null,
});

// ---------------------------------------------------------------------------
// Real Meko over MCP (Streamable HTTP, Bearer API key)
// ---------------------------------------------------------------------------

export class MekoClient {
  constructor({ apiKey = process.env.MEKO_API_KEY, url = MEKO_URL, datapack = process.env.MEKO_DATAPACK, log } = {}) {
    if (!apiKey) throw new Error('MEKO_API_KEY is not set. Create one in Meko: Settings > API Keys.');
    this.apiKey = apiKey;
    this.url = url;
    this.datapack = datapack || null;
    this.log = log || (() => {});
    this.kind = 'meko';
    this.calls = [];
    this.agent = 'dtm';
    this.conversationId = null;
  }

  async connect() {
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
    this.client = new Client({ name: 'decision-trail', version: '0.2.0' });
    await this.client.connect(
      new StreamableHTTPClientTransport(new URL(this.url), {
        requestInit: { headers: { Authorization: `Bearer ${this.apiKey}` } },
      })
    );
    // A session conversation for calls made outside any agent run.
    this.conversationId = await this.conversations.create('dtm', `Decision Trail session ${new Date().toISOString()}`);
    if (!this.datapack) {
      const list = await this.call('datapack_list', { conversation_id: this.conversationId });
      this.datapack = (Array.isArray(list) ? list : list.datapacks || [])[0]?.datapack_id || null;
    }
    return this;
  }

  async close() {
    await this.client?.close();
  }

  async call(tool, args) {
    const full = { ...args };
    if (this.datapack && full.datapack_id === undefined) full.datapack_id = this.datapack;
    const started = Date.now();
    const res = parse(await this.client.callTool({ name: tool, arguments: full }));
    const ms = Date.now() - started;
    this.calls.push({ tool, ms });
    this.log(`meko ${tool} (${ms} ms)`);
    return res;
  }

  ctx(extra = {}) {
    return { conversation_id: this.conversationId, agent_id: this.agent, ...extra };
  }

  memory = {
    add: async (text, metadata = {}) => {
      const r = await this.call('memory_add', this.ctx({ text, metadata: JSON.stringify(metadata) }));
      return { id: r.results?.[0]?.id, event: r.results?.[0]?.event };
    },
    get: async (id, agent) => {
      const r = await this.call('memory_get_by_id', this.ctx({ memory_id: id, agent_id: agent || this.agent }));
      return normalizeMemory(r.memory || r);
    },
    update: async (id, text, agent) => this.call('memory_update', this.ctx({ memory_id: id, text, agent_id: agent || this.agent })),
    // Every memory in the datapack (owner view), newest first.
    all: async () => {
      const out = [];
      for (let page = 1; page < 50; page++) {
        const r = await this.call('memory_get_all', this.ctx({ page, page_size: 100 }));
        out.push(...(r.memories || []).map(normalizeMemory));
        if (page >= (r.total_pages || 1)) break;
      }
      return out;
    },
  };

  search = async (query, limit = 8) => {
    const r = await this.call('context_search', this.ctx({ query, limit }));
    const buckets = r.results || {};
    const hits = [
      ...(buckets.memory || []).map((m) => ({ ...normalizeMemory(m), source: 'memory' })),
      ...(buckets.knowledge_base || []).map((k) => ({ id: k.id, text: k.content || k.text || '', metadata: k.metadata || {}, score: k.score ?? null, source: 'knowledge_base' })),
    ];
    hits.matchQuality = r.match_quality || null;
    hits.tokensSaved = r.token_savings?.tokens_saved ?? null;
    return hits;
  };

  conversations = {
    create: async (agent, title, sessionId) => {
      const r = await this.call('conversation_create', { agent_id: agent, title, ...(sessionId ? { session_id: sessionId } : {}) });
      return r.id;
    },
    add: async (conversationId, agent, input, output, reasoning) =>
      this.call('conversation_add_message', {
        conversation_id: conversationId,
        agent_id: agent,
        input,
        output,
        ...(reasoning ? { reasoning } : {}),
      }),
  };

  artifacts = {
    put: async (filename, value) => {
      const r = await this.call(
        'artifact_put',
        this.ctx({ filename, content_base64: Buffer.from(JSON.stringify(value, null, 2)).toString('base64'), content_type: 'application/json' })
      );
      return r.content_hash;
    },
    get: async (hash) => {
      const r = await this.call('artifact_get', this.ctx({ content_hash: hash }));
      if (r.content_base64) return JSON.parse(Buffer.from(r.content_base64, 'base64').toString('utf8'));
      if (r.local_path) return JSON.parse(fs.readFileSync(r.local_path, 'utf8'));
      return null;
    },
  };
}

// ---------------------------------------------------------------------------
// Offline stand-in with the same interface (file-backed). Retrieval is plain
// word overlap, not Meko's hybrid search.
// ---------------------------------------------------------------------------

export class LocalMeko {
  constructor({ file = process.env.MEKO_LOCAL_FILE || '.meko-local.json', log } = {}) {
    this.file = path.resolve(file);
    this.kind = 'local';
    this.log = log || (() => {});
    this.calls = [];
    this.datapack = 'local';
    this.agent = 'dtm';
    this.conversationId = 'local';
  }

  async connect() {
    this.db = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : {};
    this.db.memories ||= {};
    this.db.conversations ||= {};
    this.db.artifacts ||= {};
    return this;
  }

  async close() {}

  save() {
    fs.writeFileSync(this.file, JSON.stringify(this.db, null, 2));
  }

  track(tool) {
    this.calls.push({ tool, ms: 0 });
    this.log(`local ${tool}`);
  }

  memory = {
    add: async (text, metadata = {}) => {
      this.track('memory_add');
      const id = crypto.randomUUID();
      this.db.memories[id] = { id, text, metadata, agent: this.agent, createdAt: new Date().toISOString() };
      this.save();
      return { id, event: 'ADD' };
    },
    get: async (id) => {
      this.track('memory_get_by_id');
      return this.db.memories[id] || null;
    },
    update: async (id, text) => {
      this.track('memory_update');
      this.db.memories[id].text = text;
      this.save();
      return { ok: true };
    },
    all: async () => {
      this.track('memory_get_all');
      return Object.values(this.db.memories).reverse();
    },
  };

  search = async (query, limit = 8) => {
    this.track('context_search');
    const q = new Set(tokenize(query));
    return Object.values(this.db.memories)
      .map((m) => ({ ...m, score: new Set(tokenize(m.text).filter((t) => q.has(t))).size, source: 'memory' }))
      .filter((m) => m.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  };

  conversations = {
    create: async (agent, title) => {
      this.track('conversation_create');
      const id = crypto.randomBytes(16).toString('hex');
      this.db.conversations[id] = { id, agent, title, messages: [] };
      this.save();
      return id;
    },
    add: async (conversationId, agent, input, output, reasoning) => {
      this.track('conversation_add_message');
      this.db.conversations[conversationId]?.messages.push({ input, output, reasoning, at: new Date().toISOString() });
      this.save();
      return { ok: true };
    },
  };

  artifacts = {
    put: async (filename, value) => {
      this.track('artifact_put');
      const body = JSON.stringify(value, null, 2);
      const hash = crypto.createHash('sha256').update(body).digest('hex');
      this.db.artifacts[hash] = { filename, value };
      this.save();
      return hash;
    },
    get: async (hash) => {
      this.track('artifact_get');
      return this.db.artifacts[hash]?.value ?? null;
    },
  };
}

export const openMeko = async (opts = {}) => {
  const useLocal = opts.local ?? (process.env.MEKO_LOCAL === '1' || !process.env.MEKO_API_KEY);
  const m = useLocal ? new LocalMeko(opts) : new MekoClient(opts);
  return m.connect();
};
