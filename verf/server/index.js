import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';
import { config, saveConfig, sessions, newId, stats, dayKey } from './store.js';
import { openWorkspace, browse, trustHost, closeLinks } from './workspace.js';
import { providerState, listModels, PROVIDERS } from './providers.js';
import * as agent from './agent.js';
import * as mcp from './mcp.js';
import { saveTask, tick } from './schedule.js';
import { telegram } from '../bot/telegram.js';
import { createAdmin } from '../bot/admin.js';

const UI = path.join(path.dirname(fileURLToPath(import.meta.url)), '../ui');
const FILES = { '/': ['index.html', 'text/html'], '/style.css': ['style.css', 'text/css'], '/main.js': ['dist/main.js', 'text/javascript'], '/main.css': ['dist/main.css', 'text/css'], '/icon.svg': ['icon.svg', 'image/svg+xml'] };

export async function startServer({ port = 4317 } = {}) {
  const token = crypto.randomBytes(24).toString('base64url');
  const clients = new Set();
  const all = (e) => { const t = JSON.stringify({ event: e }); for (const c of clients) c.send(t); };
  agent.onEvent((e) => {
    all(e);
    const s = e.session && sessions.has(e.session) ? sessions.get(e.session) : {};
    tg.event({ ...e, scheduled: s.scheduled }, s);
    if (e.type === 'state' || e.type === 'usage') adminChanged();
  });
  agent.repair();

  const brief = (s) => ({ id: s.id, title: s.title, updated: s.updated, workspace: s.workspace, scheduled: s.scheduled, ...(s.by && { by: admin.nameOf(s.by) }), running: agent.isRunning(s.id), waiting: agent.isWaiting(s.id) });
  const full = (s) => ({ ...brief(s), provider: s.provider, model: s.model, effort: s.effort, mode: s.mode, usage: s.usage, log: s.log });
  const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));
  const listChanged = () => all({ type: 'sessions', list: sessions.list().map(brief) });
  const state = () => ({ providers: providerState(), recent: config.recent, last: config.last, plugins: config.mcp, schedule: config.schedule, telegram: tg.view(), admin: adminView(), sessions: sessions.list().map(brief) });
  const cleanSpec = (w) => (w.type === 'ssh' ? { type: 'ssh', ...pick(w, ['host', 'port', 'user', 'keyPath', 'path']) } : { type: 'local', path: w.path });

  const rpc = {
    state,
    'provider.save'({ id, key, url }) {
      const p = PROVIDERS.find((x) => x.id === id);
      if (!p) throw new Error('Неизвестный сервис');
      if (key !== undefined) { if (key) config.keys[id] = key.trim(); else delete config.keys[id]; }
      if (url !== undefined && p.editable) {
        if (url && !/^https?:\/\//.test(url)) throw new Error('Адрес должен начинаться с http:// или https://');
        if (url) config.urls[id] = url.trim(); else delete config.urls[id];
      }
      saveConfig(); return state();
    },
    'models.list': ({ provider }) => listModels(provider),
    'choice.save'(c) { config.last = { ...config.last, ...pick(c, ['provider', 'model', 'effort', 'mode']) }; saveConfig(); },
    browse: ({ spec, secret }) => browse(spec, secret),
    'ssh.trust': ({ host, fingerprint }) => trustHost(host, fingerprint),
    async 'project.open'({ spec, secret }) {
      const w = await openWorkspace(cleanSpec(spec), secret);
      spec = { ...w.spec, path: await w.realpath(spec.path) };
      if (!(await w.lstat(spec.path))?.isDirectory()) throw new Error('Это не папка');
      const key = JSON.stringify(spec);
      config.recent = [spec, ...config.recent.filter((r) => JSON.stringify(r) !== key)].slice(0, 12);
      saveConfig(); return { spec, recent: config.recent };
    },
    'fs.list': async ({ spec, path: p }) => (await openWorkspace(spec)).list(p),
    'fs.read': async ({ spec, path: p }) => (await openWorkspace(spec)).read(p),
    'fs.write': async ({ spec, path: p, text }) => { await (await openWorkspace(spec)).write(p, text); all({ type: 'changed', path: p }); },
    git: async ({ spec, brief }) => (await openWorkspace(spec)).git(brief),

    'session.create'(p) { const s = sessions.create({ workspace: cleanSpec(p.workspace), ...pick(p, ['provider', 'model', 'effort', 'mode', 'by']) }); listChanged(); return full(s); },
    'session.get': ({ id }) => full(sessions.get(id)),
    'session.update'({ id, ...p }) { const s = sessions.get(id); Object.assign(s, pick(p, ['title', 'provider', 'model', 'effort', 'mode'])); sessions.save(s); listChanged(); },
    'session.delete'({ id }) { agent.stop(id); sessions.remove(id); listChanged(); },
    'session.search'({ q }) {
      q = q.toLowerCase();
      return sessions.list().filter((s) => s.title.toLowerCase().includes(q) || s.log.some((i) => i.text?.toLowerCase().includes(q))).map((s) => s.id);
    },
    'chat.send'({ id, text, who }) { agent.send(id, text, who).then(listChanged); listChanged(); },
    'chat.stop': ({ id }) => agent.stop(id),
    'chat.answer': ({ call, ok }) => agent.answer(call, ok === true),

    async 'plugin.save'({ id, name, command, args = [], enabled = true }) {
      if (!name?.trim() || !command?.trim()) throw new Error('Нужны название и команда');
      const old = config.mcp.find((p) => p.id === id);
      if (config.mcp.some((p) => p.name === name && p.id !== id)) throw new Error('Плагин с таким названием уже есть');
      const p = { id: old?.id || newId(), name: name.trim(), command: command.trim(), args, enabled };
      if (old) await mcp.stopPlugin(old.id);
      if (enabled) await mcp.checkPlugin(p);
      config.mcp = old ? config.mcp.map((x) => (x.id === p.id ? p : x)) : [...config.mcp, p];
      saveConfig(); return state();
    },
    async 'plugin.delete'({ id }) { await mcp.stopPlugin(id); config.mcp = config.mcp.filter((p) => p.id !== id); saveConfig(); return state(); },
    'task.save'(t) { saveTask({ ...t, workspace: t.workspace && cleanSpec(t.workspace) }); return state(); },
    'task.delete'({ id }) { config.schedule = config.schedule.filter((t) => t.id !== id); saveConfig(); return state(); },
    async 'telegram.save'({ token: t }) { await tg.save(t); return state(); },
    'telegram.off'() { tg.off(); return state(); },
    'telegram.invite'() { tg.invite(); return state(); },
    'admin.get': () => adminView(),
    'admin.invite'(p) { if (!tg.link('')) throw new Error('Нет связи с Telegram. Подключите бота и попробуйте ещё раз.'); const { id } = admin.invite(p); return adminView().invites.find((i) => i.id === id); },
    'admin.uninvite'({ id }) { admin.uninvite(id); return adminView(); },
    'admin.update'({ id, ...p }) { admin.update(id, p); listChanged(); return adminView(); },
    'admin.remove'({ id }) { admin.remove(id); listChanged(); return adminView(); },
    'admin.pause'({ on }) { admin.pause(on); return adminView(); },
  };
  const call = async (method, params = {}) => structuredClone(await rpc[method](params));
  // Панель пересчитывается не чаще трёх раз в секунду, даже если агент работает в нескольких сессиях.
  let adminTimer;
  const adminView = () => { const v = structuredClone(admin.view()); for (const i of v.invites) { i.link = tg.link(i.code); delete i.code; } return v; };
  const adminChanged = () => { adminTimer ??= setTimeout(() => { adminTimer = null; all({ type: 'admin', admin: adminView() }); }, 300); };
  const admin = createAdmin({ tg: () => config.telegram, save() { saveConfig(); adminChanged(); }, sessions, stats, dayKey, rpc: call, stop: agent.stop, last: () => config.last, recent: () => config.recent });
  const tg = telegram({
    config, saveConfig, admin, stop: agent.stop, rpc: call,
    changed(t) { all({ type: 'telegram', telegram: t }); if (t.fixed && t.link) console.log(`\n  Telegram: откройте ссылку, чтобы стать владельцем бота. Она действует 15 минут.\n  ${t.link}\n`); },
  });

  const hostOk = (req) => ['127.0.0.1', 'localhost'].includes((req.headers.host || '').split(':')[0]);
  const server = http.createServer(async (req, res) => {
    const f = FILES[new URL(req.url, 'http://x').pathname];
    if (!hostOk(req) || !f) return res.writeHead(404).end();
    try {
      const body = await fs.readFile(path.join(UI, f[0]));
      res.writeHead(200, {
        'content-type': `${f[1]}; charset=utf-8`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
        'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self' ws://127.0.0.1:* ws://localhost:*; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      }).end(body);
    } catch { res.writeHead(500).end('Интерфейс не собран: выполните npm run build'); }
  });

  // Доступ к терминалу и файлам даёт только секрет из адреса запуска, и только странице самого приложения.
  const wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024, handleProtocols: () => 'verf' });
  const secret = Buffer.from(`t.${token}`);
  server.on('upgrade', (req, socket, head) => {
    const given = (req.headers['sec-websocket-protocol'] || '').split(',').map((x) => Buffer.from(x.trim()));
    const ok = hostOk(req) && req.headers.origin === `http://${req.headers.host}` && given.some((g) => g.length === secret.length && crypto.timingSafeEqual(g, secret));
    if (!ok) { socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
    wss.handleUpgrade(req, socket, head, (c) => {
      const terms = new Map();
      clients.add(c);
      const local = {
        async 'term.open'({ spec, cols, rows }) {
          const id = newId();
          const push = (e) => c.readyState === 1 && c.send(JSON.stringify({ event: e }));
          terms.set(id, await (await openWorkspace(spec)).shell({ cols, rows, onData: (data) => push({ type: 'term', id, data }), onExit: () => { terms.delete(id); push({ type: 'term-exit', id }); } }));
          return id;
        },
        'term.write': ({ id, data }) => terms.get(id)?.write(data),
        'term.resize': ({ id, cols, rows }) => terms.get(id)?.resize(cols, rows),
        'term.close': ({ id }) => { terms.get(id)?.close(); terms.delete(id); },
      };
      c.on('close', () => { clients.delete(c); for (const t of terms.values()) t.close(); });
      c.on('error', () => {});
      c.on('message', async (raw) => {
        let m;
        try { m = JSON.parse(raw); } catch { return; }
        const fn = Object.hasOwn(local, m.method) ? local[m.method] : Object.hasOwn(rpc, m.method) ? rpc[m.method] : null;
        let answer;
        try { if (!fn) throw new Error(`Нет метода ${m.method}`); answer = { id: m.id, result: (await fn(m.params || {})) ?? null }; }
        catch (e) { answer = { id: m.id, error: { message: e.message, code: e.code, data: e.data } }; }
        if (c.readyState === 1) c.send(JSON.stringify(answer));
      });
    });
  });
  await new Promise((ok, no) => { server.once('error', no); server.listen(port, '127.0.0.1', ok); });
  const timer = setInterval(() => tick(listChanged), 20_000);
  tg.start();
  const url = `http://127.0.0.1:${server.address().port}/#${token}`;
  return { url, token, async close() { clearInterval(timer); clearTimeout(adminTimer); tg.close(); agent.stopAll(); for (const c of clients) c.terminate(); closeLinks(); await mcp.stopPlugins(); await new Promise((r) => server.close(r)); } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const s = await startServer({ port: Number(process.env.PORT) || 4317 });
  console.log(`\n  Verf запущен. Откройте в браузере:\n  ${s.url}\n`);
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { await s.close(); process.exit(0); });
}
