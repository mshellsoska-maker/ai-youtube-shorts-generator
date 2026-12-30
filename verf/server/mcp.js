// Плагины: серверы MCP, запускаемые как локальные программы.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { config } from './store.js';

const live = new Map(); // id → { client, tools }
const slug = (s) => s.replace(/[^a-zA-Z0-9_-]/g, '_');

async function start(p) {
  if (live.has(p.id)) return live.get(p.id);
  const client = new Client({ name: 'verf', version: '0.1.0' });
  await client.connect(new StdioClientTransport({ command: p.command, args: p.args, stderr: 'ignore' }), { timeout: 30_000 });
  const tools = [];
  let cursor;
  do { const r = await client.listTools({ cursor }); tools.push(...r.tools); cursor = r.nextCursor; } while (cursor);
  const item = { client, tools };
  client.onclose = () => live.delete(p.id);
  live.set(p.id, item);
  return item;
}
export async function stopPlugin(id) { const l = live.get(id); live.delete(id); await l?.client.close(); }
export const checkPlugin = async (p) => (await start(p)).tools.map((t) => t.name);
export const stopPlugins = () => Promise.all([...live.keys()].map(stopPlugin));

export async function pluginTools() {
  const tools = [], errors = [];
  for (const p of config.mcp.filter((x) => x.enabled)) {
    try {
      for (const t of (await start(p)).tools) tools.push({ name: `mcp__${slug(p.name)}__${slug(t.name)}`.slice(0, 64), description: t.description || t.name, input_schema: t.inputSchema });
    } catch (e) { errors.push(`Плагин «${p.name}» не запустился: ${e.message}`); }
  }
  return { tools, errors };
}
export async function callPlugin(name, input, signal) {
  for (const p of config.mcp.filter((x) => x.enabled)) {
    if (!name.startsWith(`mcp__${slug(p.name)}__`)) continue;
    const { client, tools } = await start(p);
    const t = tools.find((x) => `mcp__${slug(p.name)}__${slug(x.name)}`.slice(0, 64) === name);
    if (!t) continue;
    const r = await client.callTool({ name: t.name, arguments: input }, undefined, { signal, timeout: 300_000 });
    const text = (r.content || []).map((c) => (c.type === 'text' ? c.text : `[${c.type}]`)).join('\n');
    return { text: text.slice(0, 60_000) || '(no output)', failed: !!r.isError, change: '*' };
  }
  throw new Error('This plugin is turned off or was removed');
}
