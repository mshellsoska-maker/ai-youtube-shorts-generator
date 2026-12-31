import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { mockModels } from './mock.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'verf-admin-')); process.env.VERF_HOME = tmp;
const m = await mockModels([]), store = await import('../server/store.js'), { complete } = await import('../server/providers.js'), { createAdmin } = await import('../bot/admin.js'), { needsApproval } = await import('../server/tools.js');
store.config.urls.custom = `${m.url}/v1`; store.config.keys.custom = 'k';
after(() => { m.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
const ask = (model) => complete({ provider: 'custom', model, system: '', tools: [], messages: [{ role: 'user', content: 'x' }], signal: new AbortController().signal, emit() {} });

test('цена известна сразу после запуска, а для модели без цены есть примерный расчёт', async () => {
  const a = await ask('test-coder'); assert.ok(a.cost > 0, 'список моделей никто не открывал'); assert.equal(a.guess, 0);
  const b = await ask('без-цены'); assert.equal(b.cost, null); assert.ok(b.guess > 0);
});

test('лимит учитывает примерный расход, а дни складываются по местному времени', () => {
  const tg = { people: { 5: { id: 5, name: 'Гость', projects: [], mode: 'ask', limit: 0.5, added: 1 } } };
  const admin = createAdmin({ tg: () => tg, save() {}, sessions: store.sessions, stats: store.stats, dayKey: store.dayKey, stop() {}, recent: () => [] });
  assert.equal(admin.over(admin.person(5)), false); store.track('5', { tasks: 1, cost: null, guess: 0.6 }); store.track('window', { tasks: 2, cost: 1 });
  assert.equal(admin.over(admin.person(5)), true); const v = admin.view();
  assert.deepEqual(v.people[0].today, { tasks: 1, cost: 0.6, rough: true }); assert.deepEqual(v.me.today, { tasks: 2, cost: 1, rough: false });
  assert.equal(v.days.at(-1).day, store.dayKey()); assert.equal(v.days.at(-1).cost, 1.6); assert.equal(new Set(v.days.map((d) => d.day)).size, 30);
});

test('запись в .git не считается простой правкой', () => {
  for (const p of ['.git/config', 'a/../.git/hooks/x', '.GIT\\config', 'sub/.git', '.git./config']) assert.equal(needsApproval('write_file', 'edits', { path: p }), true, p);
  for (const p of ['.gitignore', '.github/x.yml', 'src/git/a.js']) assert.equal(needsApproval('edit_file', 'edits', { path: p }), false, p);
});
