import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { WebSocket } from 'ws';
import { mockModels } from './mock.js';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'verf-')));
process.env.VERF_HOME = path.join(tmp, 'home');
delete process.env.SSH_AUTH_SOCK;
const root = path.join(tmp, 'proj'); fs.mkdirSync(path.join(root, 'src'), { recursive: true });
const spec = { type: 'local', path: root };
const sshd = ['/usr/sbin/sshd', '/usr/bin/sshd'].find((p) => fs.existsSync(p));
let srv, m, ws, events = [], n = 0; const wait = new Map();

const call = (method, params) => new Promise((ok, no) => { const id = ++n; wait.set(id, { ok, no }); ws.send(JSON.stringify({ id, method, params })); });
const until = async (fn, what = 'событие') => { for (let i = 0; i < 1000; i++) { const r = fn(); if (r) return r; await new Promise((s) => setTimeout(s, 10)); } throw new Error(`Не дождались: ${what}`); };
const newSession = (p = {}) => call('session.create', { workspace: spec, provider: 'custom', model: 'test-coder', mode: 'auto', ...p });
const idle = (id) => until(() => events.find((e) => e.type === 'state' && e.session === id && !e.running), 'конец работы');
async function run(turns, opts) { m.turns.length = 0; m.seen.length = 0; m.turns.push(...turns); events = []; const s = await newSession(opts); await call('chat.send', { id: s.id, text: 'Сделай' }); return s.id; }

before(async () => {
  m = await mockModels([]);
  process.env.VERF_ANTHROPIC_URL = m.url;
  srv = await (await import('../server/index.js')).startServer({ port: 0 });
  const u = new URL(srv.url);
  ws = new WebSocket(`ws://${u.host}/`, ['verf', `t.${srv.token}`], { origin: u.origin });
  ws.on('message', (d) => { const x = JSON.parse(d); if (x.event) return events.push(x.event); const w = wait.get(x.id); if (x.error) w.no(Object.assign(new Error(x.error.message), x.error)); else w.ok(x.result); });
  await new Promise((r) => ws.once('open', r));
  await call('provider.save', { id: 'custom', url: `${m.url}/v1`, key: 'k' });
  await call('provider.save', { id: 'anthropic', key: 'k' });
});
after(async () => { await srv.close(); m.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('без секрета и с чужой страницы подключиться нельзя', async () => {
  const u = new URL(srv.url);
  for (const [proto, origin] of [['t.wrong', u.origin], [`t.${srv.token}`, 'https://evil.example']]) {
    const c = new WebSocket(`ws://${u.host}/`, ['verf', proto], { origin });
    assert.match(await new Promise((r) => { c.on('error', (e) => r(e.message)); c.on('open', () => r('open')); }), /403/);
  }
});
test('пути не выходят из проекта, в том числе через ссылки', async () => {
  fs.writeFileSync(path.join(tmp, 'secret'), 'x'); fs.symlinkSync(tmp, path.join(root, 'link'));
  for (const p of ['../secret', path.join(tmp, 'secret'), 'link/secret', 'link/new/file']) {
    await assert.rejects(call('fs.read', { spec, path: p }), /вне рабочей папки/);
    await assert.rejects(call('fs.write', { spec, path: p, text: 'z' }), /вне рабочей папки/);
  }
  fs.unlinkSync(path.join(root, 'link'));
});
test('изменения Git: русские имена, новые и переименованные файлы', async () => {
  const dir = path.join(tmp, 'репо'), repo = { type: 'local', path: dir }, git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir });
  fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, 'мой файл.js'), 'a\n'); fs.writeFileSync(path.join(dir, 'old.js'), 'раз\nдва\nтри\n');
  git('init', '-q', '-b', 'main'); git('add', '-A'); git('commit', '-qm', 'x');
  fs.writeFileSync(path.join(dir, 'мой файл.js'), 'b\n'); git('mv', 'old.js', 'new.js'); fs.writeFileSync(path.join(dir, 'заметка.txt'), 'x');
  const g = await call('git', { spec: repo }), brief = await call('git', { spec: repo, brief: true });
  assert.deepEqual(g.files.map((f) => `${f.status} ${f.path}`).sort(), ['?? заметка.txt', 'M мой файл.js', 'R new.js']);
  assert.match(g.diff, /diff --git a\/мой файл\.js b\/мой файл\.js/); assert.deepEqual([brief.files, brief.diff], [g.files, '']);
});
test('агент читает, правит и проверяет; история и цена верны', async () => {
  fs.writeFileSync(path.join(root, 'src/a.js'), 'const x = 1;\n');
  await call('models.list', { provider: 'custom' });
  const id = await run([{ think: 'хм', text: 'Смотрю', calls: [['read_file', { path: 'src/a.js' }], ['search', { pattern: 'const' }]] }, { calls: [['edit_file', { path: 'src/a.js', old_text: 'x = 1', new_text: "x = '$&'" }], ['run_command', { command: 'cat src/a.js; exit 3' }]] }, { text: 'Готово' }]);
  await idle(id);
  assert.equal(fs.readFileSync(path.join(root, 'src/a.js'), 'utf8'), "const x = '$&';\n");
  const s = await call('session.get', { id });
  assert.deepEqual(s.log.filter((i) => i.kind === 'tool').map((i) => i.status), ['ok', 'ok', 'ok', 'fail']);
  assert.match(s.log.at(-2).output, /exit code 3/);
  const last = m.seen[2].messages;
  assert.deepEqual(last.map((x) => x.role), ['system', 'user', 'assistant', 'tool', 'tool', 'assistant', 'tool', 'tool']);
  assert.equal(last[2].reasoning_content, 'хм');
  assert.equal(s.usage.input, 1800); assert.equal(s.usage.cached, 1200);
  assert.ok(Math.abs(s.usage.cost - (3000 * 1 + 300 * 2) / 1e6) < 1e-9);
});
test('без разрешения ничего не меняется, отказ доходит до модели', async () => {
  const id = await run([{ calls: [['write_file', { path: 'no.txt', content: '1' }], ['write_file', { path: 'yes.txt', content: '2' }]] }], { mode: 'ask' });
  const asks = () => events.filter((e) => e.type === 'patch' && e.fields.status === 'ask');
  await until(() => asks().length === 1); assert.ok(!fs.existsSync(path.join(root, 'no.txt')));
  await call('chat.answer', { call: asks()[0].id, ok: false });
  await until(() => asks().length === 2); await call('chat.answer', { call: asks()[1].id, ok: true });
  await idle(id);
  assert.ok(!fs.existsSync(path.join(root, 'no.txt'))); assert.ok(fs.existsSync(path.join(root, 'yes.txt')));
  assert.match(m.seen[1].messages.at(-2).content, /declined/);
});
test('остановка убивает команду вместе с потомками, сессию можно продолжить', async () => {
  const id = await run([{ calls: [['run_command', { command: 'sleep 987 & sleep 987; echo no' }], ['list_dir', { path: '.' }]] }]);
  await until(() => events.find((e) => e.type === 'item' && e.item.kind === 'tool')); await new Promise((r) => setTimeout(r, 150));
  await call('chat.stop', { id }); await idle(id);
  assert.throws(() => execFileSync('pgrep', ['-f', '^sleep 987']));
  events = []; await call('chat.send', { id, text: 'дальше' }); await idle(id);
  assert.equal(m.seen.at(-1).messages.filter((x) => x.role === 'tool').length, 2);
  m.turns.push({ hang: true }); events = []; await call('chat.send', { id, text: 'ещё' });
  await new Promise((r) => setTimeout(r, 100)); await call('chat.stop', { id }); await idle(id);
});
test('оборванные и неверные вызовы не выполняются', async () => {
  const id = await run([{ finish: 'length', calls: [['write_file', { path: 'cut.txt', content: 'часть' }]] }, { calls: [['write_file', '{"path": "cut.txt", "con'], ['write_file', { path: 'cut.txt' }]] }]);
  await idle(id);
  assert.ok(!fs.existsSync(path.join(root, 'cut.txt'))); assert.equal(m.seen.length, 3);
});
test('Claude: рассуждения возвращаются без изменений, а от чужой модели не передаются', async () => {
  const id = await run([{ think: 'план', text: 'Смотрю', calls: [['list_dir', { path: '.' }]] }], { provider: 'anthropic', model: 'claude-opus-5-6' });
  await idle(id);
  const [a, b] = m.seen;
  assert.equal(a.fallbacks, 'default'); assert.deepEqual(a.cache_control, { type: 'ephemeral' }); assert.ok(a.tools.every((t) => t.eager_input_streaming));
  assert.deepEqual(b.messages[1].content[0], { type: 'thinking', thinking: 'план', signature: 'sig' });
  assert.equal(b.messages[1].by, undefined);
  await call('session.update', { id, provider: 'custom', model: 'test-coder' });
  m.turns.push({ think: 'моё', text: 'ок' }); events = []; await call('chat.send', { id, text: 'а теперь' }); await idle(id);
  assert.ok(!JSON.stringify(m.seen.at(-1).messages).includes('план'));
  await call('session.update', { id, provider: 'anthropic', model: 'claude-opus-5-6' });
  events = []; await call('chat.send', { id, text: 'обратно' }); await idle(id);
  assert.ok(!JSON.stringify(m.seen.at(-1).messages).includes('x_reasoning'));
});
test('терминал работает', async () => {
  const id = await call('term.open', { spec, cols: 80, rows: 24 });
  await call('term.write', { id, data: 'echo $((20+22))-ok; pwd\r' });
  await until(() => { const t = events.filter((e) => e.type === 'term').map((e) => e.data).join(''); return t.includes('42-ok') && t.includes(root); });
  await call('term.close', { id });
});
test('плагин MCP даёт инструмент', async () => {
  const file = path.join(process.cwd(), 'test/plugin.js');
  await call('plugin.save', { name: 'demo', command: process.execPath, args: [file] });
  const id = await run([{ calls: [['mcp__demo__double', { n: 21 }]] }]); await idle(id);
  assert.equal(m.seen[1].messages.at(-1).content, '42');
  const st = await call('state'); await call('plugin.delete', { id: st.plugins[0].id });
});
test('расписание срабатывает один раз в нужный день', async () => {
  const { isDue, tick } = await import('../server/schedule.js');
  const now = new Date(2026, 11, 30, 10, 0), t = { enabled: true, days: [3], time: '09:00' };
  assert.ok(isDue(t, now)); assert.ok(!isDue({ ...t, days: [4] }, now)); assert.ok(!isDue({ ...t, time: '10:01' }, now));
  await call('task.save', { name: 'Утро', prompt: 'Проверь', time: '00:00', days: [0, 1, 2, 3, 4, 5, 6], workspace: spec, provider: 'custom', model: 'test-coder', mode: 'edits', enabled: true });
  const made = []; tick((s) => made.push(s.id)); assert.equal(made.length, 0, 'время на сегодня прошло');
  const next = new Date(Date.now() + 864e5); events = []; tick((s) => made.push(s.id), next); tick((s) => made.push(s.id), next);
  assert.equal(made.length, 1); await idle(made[0]);
});
test('SSH: проверка сервера, файлы, команды, остановка, терминал', { skip: !sshd && 'нет sshd' }, async () => {
  const d = path.join(tmp, 'ssh'); fs.mkdirSync(d, { mode: 0o700 }); fs.mkdirSync('/run/sshd', { recursive: true });
  for (const k of ['host', 'user', 'other']) execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', path.join(d, k)]);
  fs.copyFileSync(path.join(d, 'user.pub'), path.join(d, 'auth'));
  const port = await new Promise((r) => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
  const start = (key) => spawn(sshd, ['-D', '-e', '-f', '/dev/null', '-p', String(port), '-h', path.join(d, key), '-o', 'ListenAddress=127.0.0.1', '-o', `AuthorizedKeysFile=${path.join(d, 'auth')}`, '-o', 'StrictModes=no', '-o', 'PermitRootLogin=yes', '-o', 'PidFile=none', '-o', 'Subsystem=sftp internal-sftp'], { stdio: 'ignore' });
  const up = () => until(async () => 1).then(async () => { for (let i = 0; i < 100; i++) { if (await new Promise((r) => { const c = net.connect(port, '127.0.0.1', () => { c.destroy(); r(true); }).on('error', () => r(false)); })) return; await new Promise((r) => setTimeout(r, 50)); } });
  let p = start('host'); await up();
  try {
    const rdir = path.join(tmp, "сервер it's"); fs.mkdirSync(rdir);
    const ssh = { type: 'ssh', host: '127.0.0.1', port, user: os.userInfo().username, keyPath: path.join(d, 'user'), path: rdir };
    const e = await call('project.open', { spec: ssh }).catch((x) => x);
    assert.equal(e.code, 'unknown-host');
    assert.equal(e.data.fingerprint, execFileSync('ssh-keygen', ['-lf', path.join(d, 'host.pub')]).toString().split(' ')[1]);
    await call('ssh.trust', e.data); await call('project.open', { spec: ssh });
    const id = await run([{ calls: [['write_file', { path: 'a/b.txt', content: 'привет' }], ['read_file', { path: 'a/b.txt' }], ['search', { pattern: 'при' }], ['run_command', { command: "pwd; echo 'q'; exit 4" }], ['read_file', { path: '../secret' }]] }], { workspace: ssh });
    await idle(id);
    const log = (await call('session.get', { id })).log.filter((i) => i.kind === 'tool');
    assert.deepEqual(log.map((i) => i.status), ['ok', 'ok', 'ok', 'fail', 'fail']);
    assert.equal(fs.readFileSync(path.join(rdir, 'a/b.txt'), 'utf8'), 'привет');
    assert.match(log[2].output, /a\/b\.txt:1:привет/); assert.ok(log[3].output.includes(rdir) && log[3].output.includes('exit code 4')); assert.match(log[4].output, /вне рабочей папки/);
    const id2 = await run([{ calls: [['run_command', { command: 'sleep 986 & sleep 986' }]] }], { workspace: ssh });
    await until(() => events.find((x) => x.type === 'item' && x.item.kind === 'tool')); await new Promise((r) => setTimeout(r, 300));
    await call('chat.stop', { id: id2 }); await idle(id2);
    assert.throws(() => execFileSync('pgrep', ['-f', '^sleep 986']));
    events = []; const t = await call('term.open', { spec: ssh, cols: 80, rows: 24 }); await call('term.write', { id: t, data: 'echo $((40+4))-ssh\r' });
    await until(() => events.filter((x) => x.type === 'term').map((x) => x.data).join('').includes('44-ssh')); await call('term.close', { id: t });
    (await import('../server/workspace.js')).closeLinks(); await new Promise((r) => { p.once('exit', r); p.kill(); });
    p = start('other'); await up();
    await assert.rejects(call('project.open', { spec: ssh }), /изменился/);
  } finally { p.kill(); }
});
