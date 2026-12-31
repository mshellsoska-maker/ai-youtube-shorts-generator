import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

export const DIR = process.env.VERF_HOME || path.join(os.homedir(), '.verf');
const SESSIONS = path.join(DIR, 'sessions');
fs.mkdirSync(SESSIONS, { recursive: true, mode: 0o700 });

// Пишем через временный файл, чтобы сбой посреди записи не испортил данные.
function save(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
  fs.renameSync(tmp, file);
}
function load(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return fallback; throw new Error(`Не читается ${file}: ${e.message}`); }
}

const CONFIG = path.join(DIR, 'config.json');
export const config = { keys: {}, urls: {}, knownHosts: {}, recent: [], mcp: [], schedule: [], ...load(CONFIG, {}) };
export const saveConfig = () => save(CONFIG, config);
export const newId = () => crypto.randomUUID();

// Учёт по дням: кто сколько задач дал и сколько потратил. guess: примерный расход там, где сервис не сообщает цену.
// who: window, owner, schedule или номер гостя бота.
const STATS = path.join(DIR, 'stats.json');
export const stats = load(STATS, {});
export const dayKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export function track(who, add) {
  const row = ((stats[dayKey()] ??= {})[who] ??= { tasks: 0, cost: 0, guess: 0, tokens: 0 });
  for (const [k, v] of Object.entries(add)) row[k] += v || 0;
  for (const d of Object.keys(stats).sort().slice(0, -400)) delete stats[d];
  save(STATS, stats);
}

const cache = new Map();
for (const f of fs.readdirSync(SESSIONS)) {
  if (!f.endsWith('.json')) continue;
  try { const s = load(path.join(SESSIONS, f)); cache.set(s.id, s); }
  catch (e) { console.error(e.message); }
}
export const sessions = {
  list: () => [...cache.values()].sort((a, b) => b.updated - a.updated),
  get(id) { const s = cache.get(id); if (!s) throw new Error('Сессия не найдена'); return s; },
  has: (id) => cache.has(id),
  create(data) {
    const s = { id: newId(), title: 'Новая сессия', created: Date.now(), updated: Date.now(), messages: [], log: [],
      usage: { input: 0, output: 0, cached: 0, cost: 0, unpriced: false }, mode: 'ask', effort: '', ...data };
    cache.set(s.id, s); this.save(s); return s;
  },
  save(s) { if (!cache.has(s.id)) return; s.updated = Date.now(); save(path.join(SESSIONS, `${s.id}.json`), s); },
  remove(id) { this.get(id); cache.delete(id); fs.rmSync(path.join(SESSIONS, `${id}.json`), { force: true }); },
};
