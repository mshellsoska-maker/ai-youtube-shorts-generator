// Демо: настоящий интерфейс Verf, а вместо сервера сценарий с выдуманным проектом. Ничего не отправляется и не сохраняется.
{
  for (const name of ['localStorage', 'sessionStorage']) { try { window[name].getItem('x'); } catch { Object.defineProperty(window, name, { value: {} }); } }
  const spec = { type: 'local', path: '/home/anna/atlas' }, ssh = { type: 'ssh', host: 'shop.example.com', port: 22, user: 'deploy', keyPath: '~/.ssh/id_ed25519', path: '/var/www/shop' };
  const files = {
    'README.md': '# Atlas\n\nМагазин туристического снаряжения.\n\n    npm test\n',
    'package.json': '{\n  "name": "atlas",\n  "type": "module",\n  "scripts": { "test": "node --test" }\n}\n',
    'src/cart.js': "import { total } from './price.js';\n\nexport class Cart {\n  items = [];\n  discount = 0;\n\n  add(product, count = 1) {\n    const line = this.items.find((i) => i.id === product.id);\n    if (line) line.count += count;\n    else this.items.push({ ...product, count });\n  }\n\n  get total() {\n    return total(this.items, this.discount);\n  }\n}\n",
    'src/price.js': '// Итог заказа с учётом скидки\nexport function total(items, discount) {\n  const sum = items.reduce((s, i) => s + i.price * i.count, 0);\n  return sum - discount;\n}\n',
    'test/price.test.js': "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { total } from '../src/price.js';\n\nconst tent = { price: 100, count: 2 };\n\ntest('складывает товары', () => assert.equal(total([tent], 0), 200));\ntest('вычитает скидку', () => assert.equal(total([tent], 50), 150));\n",
  };
  const original = { ...files };
  const hour = 36e5, now = Date.now(); let n = 0; const id = () => `d${++n}`;
  const mk = (title, ago, log, more = {}) => ({ id: id(), title, updated: now - ago, workspace: spec, provider: 'anthropic', model: 'claude-opus-5-6', effort: '', mode: 'ask', usage: { input: 18240, output: 2110, cached: 96400, cost: 0.1344, unpriced: false }, log: log.map((x) => ({ id: id(), ...x })), ...more });
  const T = (name, input, output, status = 'ok') => ({ kind: 'tool', name, input, output, status });
  let sessions = [
    mk('Обновить nginx на сервере', 0.1 * hour, [{ kind: 'user', text: 'Включи сжатие ответов в nginx на этом сервере' }, { kind: 'text', text: 'Сжатие сейчас выключено. Добавлю его в отдельный файл настроек и перед перезагрузкой проверю конфигурацию.' }, T('write_file', { path: 'nginx/gzip.conf', content: 'gzip on;\ngzip_types text/css application/javascript application/json;\ngzip_min_length 1024;\n' }, 'Wrote nginx/gzip.conf'), T('run_command', { command: 'sudo nginx -t && sudo systemctl reload nginx' }, '', 'ask')], { workspace: ssh, running: true, waiting: true, by: 'Олег' }),
    mk('Почему медленно открывается каталог', 26 * hour, [{ kind: 'user', text: 'Почему медленно открывается каталог?' }, { kind: 'thinking', text: 'Сначала посмотрю, сколько запросов уходит в базу на одну страницу.' }, T('search', { pattern: 'db\\.query', path: 'src' }, 'src/catalog.js:14: const photos = await db.query(...)'), { kind: 'text', text: 'Страница делает **отдельный запрос за фотографиями каждого товара**. На 48 товаров выходит 49 запросов.\n\n| Вариант | Запросов |\n|---|---|\n| Сейчас | 49 |\n| Одним запросом | 2 |\n\nМогу переписать загрузку так:\n\n```js\nconst photos = await db.query(\n  \'select * from photos where product_id = any($1)\',\n  [products.map((p) => p.id)],\n);\n```\n\nПереписать?' }], { by: 'Мария' }),
    mk('Утренняя проверка тестов', 30 * hour, [{ kind: 'user', text: 'Запусти тесты и расскажи, что сломалось' }, T('run_command', { command: 'npm test' }, '# pass 2\n# fail 0\n(exit code 0)'), { kind: 'text', text: 'Оба теста прошли, чинить нечего.' }], { scheduled: true, mode: 'edits' }),
    mk('Описание проекта для новичков', 80 * hour, [{ kind: 'user', text: 'Напиши короткий README' }, T('write_file', { path: 'README.md', content: files['README.md'] }, 'Wrote README.md'), { kind: 'text', text: 'README готов: что это за проект и как запустить тесты.' }]),
  ];
  let schedule = [{ id: 't1', name: 'Утренняя проверка тестов', prompt: 'Запусти тесты и расскажи, что сломалось', time: '08:50', days: [1, 2, 3, 4, 5], workspace: spec, model: 'claude-opus-5-6', enabled: true }];
  let plugins = [{ id: 'p1', name: 'docs', command: 'npx', args: ['-y', 'demo-docs-server'], enabled: true }], recent = [spec, ssh], last = { provider: 'anthropic', model: 'claude-opus-5-6', effort: '', mode: 'ask' };
  const P = (pid, name, more) => ({ id: pid, name, url: '', page: 'https://example.com', hasKey: false, ready: false, ...more });
  const providers = [P('anthropic', 'Anthropic', { hasKey: true, ready: true }), P('openai', 'OpenAI'), P('google', 'Google Gemini'), P('deepseek', 'DeepSeek'), P('moonshot', 'Kimi (Moonshot)'), P('openrouter', 'OpenRouter'), P('ollama', 'Ollama', { page: '', editable: true, url: 'http://127.0.0.1:11434/v1', ready: true }), P('custom', 'Свой сервер', { page: '', editable: true })];
  const models = [['claude-opus-5-6', 'Claude Opus 5.6', 4, 20], ['claude-sonnet-5-6', 'Claude Sonnet 5.6', 2, 10], ['claude-haiku-5-5', 'Claude Haiku 5.5', 0.1, 0.5], ['claude-fable-5-2', 'Claude Fable 5.2', 8, 40]].map(([i, name, input, output]) => ({ id: i, name, price: { input, output } }));

  let sock; const answers = new Map(), stops = new Set();
  const send = (event) => sock.onmessage({ data: JSON.stringify({ event }) });
  const brief = (s) => ({ id: s.id, title: s.title, updated: s.updated, workspace: s.workspace, scheduled: s.scheduled, by: s.by, running: s.running, waiting: s.waiting });
  const list = () => [...sessions].sort((a, b) => b.updated - a.updated).map(brief);
  const state = () => ({ providers, recent, last, plugins, schedule, telegram: { on: true, fixed: true, username: '', owner: 'Анна', error: '', link: '' }, admin: adminView(), sessions: list() });
  // Выдуманные люди и расходы для админ-панели.
  let people = [
    { id: 1, name: 'Мария', username: 'maria_demo', projects: [spec], mode: 'ask', limit: 1, blocked: false, added: now - 24 * 24 * hour, seen: now - 2 * hour, today: { tasks: 3, cost: 0.34 }, total: { tasks: 41, cost: 6.12 } },
    { id: 2, name: 'Олег', username: 'oleg_demo', projects: [ssh], mode: 'edits', limit: 3, blocked: false, added: now - 16 * 24 * hour, seen: now - 3 * hour, today: { tasks: 5, cost: 2.61 }, total: { tasks: 58, cost: 19.4 } },
    { id: 3, name: 'Ирина', username: '', projects: [spec, ssh], mode: 'ask', limit: 0.5, blocked: true, added: now - 27 * 24 * hour, seen: now - 200 * hour, today: { tasks: 0, cost: 0 }, total: { tasks: 7, cost: 0.93 } },
  ], invites = [], paused = false;
  const past = [0.4, 1.1, 0.9, 0, 0, 1.7, 2.2, 1.3, 0.8, 2.6, 0, 0.2, 1.9, 2.4, 3.1, 1.2, 0.7, 0, 0.3, 2.8, 4.32, 3.4, 1.6, 2.1, 0, 0, 2.3, 1.8, 2.9];
  const adminView = () => {
    const me = { tasks: 4, cost: 0.62 + sessions.reduce((n, s) => n + (s.turns !== undefined ? s.usage.cost : 0), 0) }, today = people.reduce((r, p) => ({ tasks: r.tasks + p.today.tasks, cost: r.cost + p.today.cost }), me);
    const day = (i) => { const d = new Date(now - (29 - i) * 24 * hour); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
    return { paused, projects: recent, me: { today: me }, people, invites, days: [...past.map((cost, i) => ({ day: day(i), cost, tasks: Math.round(cost * 4) })), { day: day(29), ...today }], recent: [...sessions].sort((a, b) => b.updated - a.updated).filter((s) => s.log.length).map((s) => ({ id: s.id, title: s.title, updated: s.updated, workspace: s.workspace, by: s.by || '', scheduled: !!s.scheduled, cost: s.usage.cost })) };
  };
  const get = (i) => { const s = sessions.find((x) => x.id === i); if (!s) throw new Error('Сессия не найдена'); return s; };
  const no = (t) => { throw new Error(t); };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const status = () => Object.keys(files).filter((f) => files[f] !== original[f]).map((path) => ({ status: original[path] === undefined ? '??' : 'M', path }));
  const diffOf = (f) => {
    const a = original[f].replace(/\n$/, '').split('\n'), b = files[f].replace(/\n$/, '').split('\n'); let i = 0, j = 0;
    while (i < a.length && a[i] === b[i]) i++;
    while (j < a.length - i && j < b.length - i && a.at(-1 - j) === b.at(-1 - j)) j++;
    const from = Math.max(0, i - 3), ctx = (x) => ' ' + x;
    return [`diff --git a/${f} b/${f}`, `@@ -${from + 1} +${from + 1} @@`, ...a.slice(from, i).map(ctx), ...a.slice(i, a.length - j).map((x) => '-' + x), ...b.slice(i, b.length - j).map((x) => '+' + x), ...a.slice(a.length - j).slice(0, 3).map(ctx)].join('\n');
  };

  // Git, отмена правок и команды для бота: всё происходит только на этой странице.
  let branch = 'main', branches = ['main', 'checkout-form'], ahead = 0; const undos = new Map(), shells = new Map();
  const commits = [['c81f0d2', 'Добавить тесты цены', 20], ['5be7a90', 'Скидка в корзине', 45], ['11d3c4e', 'Первая версия корзины', 90]].map(([hash, title, h]) => ({ hash, by: 'Анна', time: now - h * hour, title, diff: 'diff --git a/src/cart.js b/src/cart.js\n@@ -5,2 +5,3 @@\n   items = [];\n+  discount = 0;\n' }));
  const gitDo = ({ action, name, hash, message }) => {
    if (action === 'info') return { repo: true, branch, files: status(), ahead, behind: 0, upstream: true, remote: true, secrets: [] };
    if (action === 'commit') { const c = { hash: Math.random().toString(16).slice(2, 9).padEnd(7, '0'), by: 'Анна', time: Date.now(), title: message.split('\n')[0], diff: status().map((f) => diffOf(f.path)).join('\n') }; commits.unshift(c); Object.assign(original, files); ahead++; send({ type: 'changed' }); return c; }
    if (action === 'push') { ahead = 0; return null; }
    if (action === 'pull') return { text: 'Already up to date.' };
    if (action === 'branches') return branches.map((b) => ({ name: b, on: b === branch }));
    if (action === 'switch' || action === 'create') { name = name.trim().replace(/\s+/g, '-'); if (action === 'create') { if (branches.includes(name)) no('Такая ветка уже есть'); branches.push(name); } branch = name; return { branch }; }
    if (action === 'log') return commits.map(({ diff: _, ...c }) => c);
    return { diff: commits.find((c) => c.hash === hash).diff };
  };

  // Сценарий ответа: думает, читает, предлагает правку, запускает тесты.
  async function play(s, planned) {
    const mark = (p) => { Object.assign(s, p); send({ type: 'state', session: s.id, running: s.running, waiting: s.waiting, title: s.title, usage: s.usage }); };
    const alive = async (ms) => { await wait(ms); if (stops.has(s.id) || !sessions.includes(s)) throw 0; };
    const add = (item) => { item = { id: id(), ...item }; s.log.push(item); send({ type: 'item', session: s.id, item: { ...item } }); return item; };
    const patch = (item, fields) => { Object.assign(item, fields); send({ type: 'patch', session: s.id, id: item.id, fields }); };
    const say = async (kind, text) => { const item = add({ kind, text: '' }); for (const w of text.match(/\s*\S+/g)) { await alive(28); item.text += w; send({ type: 'delta', session: s.id, id: item.id, text: w }); } };
    const act = async (name, input, run) => {
      const item = add({ kind: 'tool', name, input, status: 'run', output: '' });
      const edits = name === 'edit_file';
      if (name !== 'read_file' && s.mode !== 'auto' && !(edits && s.mode === 'edits')) {
        patch(item, { status: 'ask' }); mark({ waiting: true });
        const ok = await new Promise((r) => answers.set(item.id, { s, r }));
        mark({ waiting: false });
        if (!ok) { patch(item, { status: 'denied' }); return false; }
        patch(item, { status: 'run' });
      }
      await alive(700); patch(item, { status: 'ok', output: run() }); send({ type: 'changed' }); return true;
    };
    mark({ running: true });
    try {
      await alive(900);
      const fixed = files['src/price.js'].includes('Math.max');
      if (planned && !fixed) {
        await act('read_file', { path: 'src/price.js' }, () => files['src/price.js']); await act('read_file', { path: 'test/price.test.js' }, () => files['test/price.test.js']);
        return await say('text', 'Причина в `src/price.js`: скидка вычитается без нижней границы. План:\n\n1. Ограничить итог нулём в функции `total`\n2. Запустить тесты\n\nФайлы пока не менял.');
      }
      if (s.turns++ || fixed) { await say('text', 'Это демо, и настоящей модели здесь нет, поэтому ответ заготовлен. Обновите страницу, чтобы пройти сценарий заново.'); return; }
      await say('thinking', 'Проверю, как считается итог заказа и что будет, если скидка больше суммы.');
      await say('text', 'Посмотрю, как считается итог заказа.');
      await act('read_file', { path: 'src/price.js' }, () => files['src/price.js']);
      await say('text', 'Нашёл: скидка вычитается без нижней границы. Если она больше суммы товаров, итог уходит в минус. Исправляю.');
      if (!await act('edit_file', { path: 'src/price.js', old_text: '  return sum - discount;', new_text: '  return Math.max(0, sum - discount);' }, () => { undos.set(s.id, { task: id(), title: s.title, files: { 'src/price.js': files['src/price.js'] } }); files['src/price.js'] = files['src/price.js'].replace('return sum - discount;', 'return Math.max(0, sum - discount);'); return ''; })) return await say('text', 'Хорошо, файл не трогаю. Как лучше поступить: запретить такую скидку в корзине или показывать предупреждение?');
      if (!await act('run_command', { command: 'npm test' }, () => '# pass 2\n# fail 0\n(exit code 0)')) return await say('text', 'Правка в `src/price.js` внесена, тесты я не запускал.');
      await say('text', 'Готово. Итог заказа больше **не опускается ниже нуля**, оба теста проходят.\n\n```js\ntotal([{ price: 100, count: 1 }], 150); // 0\n```\n\nТеста на слишком большую скидку пока нет. Добавить?');
    } catch (e) { if (e) throw e; if (sessions.includes(s)) add({ kind: 'note', text: 'Остановлено' }); }
    finally { stops.delete(s.id); s.usage.input += 5120; s.usage.output += 840; s.usage.cached += 14200; s.usage.cost += 0.0401; mark({ running: false, waiting: false }); }
  }

  const terms = new Map(), prompt = '\x1b[32manna@atlas\x1b[0m $ ';
  const shell = (line) => {
    const [cmd, arg] = line.trim().split(/\s+/);
    if (!cmd) return '';
    if (cmd === 'ls') return [...new Set(Object.keys(files).filter((f) => !arg || f.startsWith(arg.replace(/\/?$/, '/'))).map((f) => (arg ? f.slice(arg.replace(/\/?$/, '/').length) : f.split('/')[0])))].join('  ') + '\n';
    if (cmd === 'cat') return files[arg] ?? `cat: ${arg}: нет такого файла\n`;
    if (line.startsWith('git status')) return status().map((f) => ` \x1b[31m${f.status}\x1b[0m ${f.path}\n`).join('') || 'Изменений нет\n';
    if (line.trim() === 'npm test') return '\x1b[32m✔\x1b[0m складывает товары\n\x1b[32m✔\x1b[0m вычитает скидку\n';
    return 'В демо работают команды: ls, cat, git status, npm test\n';
  };
  const rpc = {
    state,
    'provider.save': () => no('В демо ключи не сохраняются. Не вводите сюда настоящий ключ.'),
    'models.list': ({ provider }) => (provider === 'anthropic' ? models : no('В демо есть только модели Anthropic')),
    'choice.save'(c) { last = { ...last, ...c }; },
    browse: ({ spec: s }) => (s.type === 'ssh' ? no('В демо подключиться к своему серверу нельзя') : { path: s.path || '/home/anna', parent: '/home', dirs: s.path && s.path !== '/home/anna' ? ['src', 'test'] : ['atlas', 'documents', 'projects'] }),
    'project.open': ({ spec: s }) => ({ spec: s.type === 'ssh' ? ssh : spec, recent }),
    'fs.list'({ path }) { const pre = path === '.' ? '' : path + '/', m = new Map(); for (const f of Object.keys(files)) if (f.startsWith(pre)) { const r = f.slice(pre.length).split('/'); m.set(r[0], r.length > 1); } return [...m].map(([name, dir]) => ({ name, dir })); },
    'fs.read': ({ path }) => files[path] ?? no('Файл не найден'),
    'fs.write'({ path, text }) { files[path] = text; setTimeout(() => send({ type: 'changed' })); },
    'fs.bytes': ({ path }) => files[path] ?? no('Файл не найден'), 'fs.find': ({ q }) => Object.keys(files).filter((f) => f.toLowerCase().includes(q.toLowerCase())),
    'fs.search': ({ q }) => Object.entries(files).flatMap(([f, t]) => t.split('\n').map((l, i) => l.toLowerCase().includes(q.toLowerCase()) && `${f}:${i + 1}:${l}`).filter(Boolean)).join('\n'),
    'file.add': ({ name, size, kind }) => ({ id: id(), name, size, kind }), 'file.save'({ path, force }) { if (files[path] !== undefined && !force) throw Object.assign(new Error('Такой файл уже есть'), { code: 'exists' }); files[path] = 'Файл из чата\n'; },
    'voice.text': () => 'Итог заказа уходит в минус, если скидка больше суммы. Исправь и проверь тестами.',
    async 'shell.run'({ command, run }) {
      const t = Date.now(), slow = /^sleep|build/.test(command), why = await Promise.race([wait(slow ? 9000 : 900).then(() => ''), new Promise((r) => shells.set(run, () => r('aborted')))]), output = why || slow ? '' : shell(command).replace(/\x1b\[\d+m/g, '');
      return { code: 0, output, why, ms: Date.now() - t };
    },
    'shell.stop': ({ run }) => shells.get(run)?.(), 'git.do': gitDo,
    async 'git.message'() { await wait(900); return files['src/price.js'].includes('Math.max') && !original['src/price.js'].includes('Math.max') ? 'Не опускать итог заказа ниже нуля\n\nСкидка больше суммы товаров давала отрицательный итог.' : 'Обновить файлы проекта'; },
    'undo.get'({ id: i }) { const u = undos.get(i); return u ? { task: u.task, title: u.title, files: Object.keys(u.files).map((path) => ({ path })) } : null; },
    'undo.run'({ id: i }) { const u = undos.get(i); Object.assign(files, u.files); undos.delete(i); send({ type: 'changed' }); return Object.keys(u.files); },
    machine: () => ({ name: 'anna-pc', up: 52 * hour, own: 7.4 * hour, memory: [6.2 * 2 ** 30, 16 * 2 ** 30], disk: [214 * 2 ** 30, 512 * 2 ** 30] }),
    'task.run'({ id: i }) { const t = schedule.find((x) => x.id === i), s = mk(t.name, 0, [], { ...t, id: id(), scheduled: true, updated: Date.now(), usage: { input: 0, output: 0, cached: 0, cost: 0 }, turns: 1, running: true }); sessions.push(s); play(s); },
    git: () => ({ repo: true, branch, files: status(), diff: status().map((f) => diffOf(f.path)).join('\n') }),
    'session.create'(p) { const s = mk('Новая сессия', 0, [], { ...p, updated: Date.now(), usage: { input: 0, output: 0, cached: 0, cost: 0 }, turns: 0 }); sessions.push(s); return s; },
    'session.get': ({ id: i }) => get(i),
    'session.update'({ id: i, ...p }) { Object.assign(get(i), p); },
    'session.delete'({ id: i }) { get(i); sessions = sessions.filter((s) => s.id !== i); send({ type: 'sessions', list: list() }); },
    'session.search': ({ q }) => sessions.filter((s) => (s.title + s.log.map((x) => x.text || '').join(' ')).toLowerCase().includes(q.toLowerCase())).map((s) => s.id),
    'chat.send'({ id: i, text, plan }) {
      const s = get(i); if (!s.log.length) s.title = text.split('\n')[0].replace(/^(.{59}).{2,}$/u, '$1…');
      s.turns ??= 1; s.updated = Date.now(); s.running = true; send({ type: 'sessions', list: list() });
      const item = { id: id(), kind: 'user', text }; s.log.push(item); send({ type: 'item', session: i, item: { ...item } }); play(s, plan);
    },
    'chat.stop'({ id: i }) { stops.add(i); for (const [k, a] of answers) if (a.s.id === i) { answers.delete(k); a.r(false); } const s = get(i); if (s === seeded) finish(false); },
    'chat.answer'({ call, ok }) { const a = answers.get(call); if (a) { answers.delete(call); a.r(ok); } else if (seeded.log.some((x) => x.id === call)) finish(ok); },
    'plugin.save'(p) { if (!p.id) no('В демо новые плагины не запускаются'); plugins = plugins.map((x) => (x.id === p.id ? p : x)); return state(); },
    'plugin.delete'({ id: i }) { plugins = plugins.filter((p) => p.id !== i); return state(); },
    'task.save'(t) { if (!t.name || !t.prompt) no('Нужны название и задание'); schedule = t.id ? schedule.map((x) => (x.id === t.id ? t : x)) : [...schedule, { ...t, id: id() }]; return state(); },
    'task.delete'({ id: i }) { schedule = schedule.filter((t) => t.id !== i); return state(); },
    'telegram.save': () => no('В демо бот не подключается. Не вводите сюда настоящий ключ.'), 'telegram.off': () => no('В демо бот не отключается'), 'telegram.invite': state,
    'admin.get': adminView,
    'admin.invite'(p) { if (!p.projects.length) no('Выберите хотя бы один проект'); const i = { id: id(), until: Date.now() + 24 * hour, mode: 'ask', limit: 1, ...p, link: 'https://example.com/demo-invite' }; invites.push(i); setTimeout(() => send({ type: 'admin', admin: adminView() })); return i; },
    'admin.uninvite'({ id: i }) { invites = invites.filter((x) => x.id !== i); return adminView(); },
    'admin.update'({ id: i, ...p }) { if (p.projects && !p.projects.length) no('Выберите хотя бы один проект'); people = people.map((x) => (x.id === i ? { ...x, ...p } : x)).sort((a, b) => a.blocked - b.blocked); return adminView(); },
    'admin.remove'({ id: i }) { people = people.filter((x) => x.id !== i); return adminView(); },
    'admin.pause'({ on }) { paused = on; return adminView(); },
    'term.open'() { const i = id(); terms.set(i, ''); setTimeout(() => send({ type: 'term', id: i, data: prompt }), 60); return i; },
    'term.write'({ id: i, data }) {
      let line = terms.get(i), out = '';
      for (const c of data) { if (c === '\r') { out += '\r\n' + shell(line).replaceAll('\n', '\r\n') + prompt; line = ''; } else if (c === '\x7f') { if (line) { line = line.slice(0, -1); out += '\b \b'; } } else if (c >= ' ') { line += c; out += c; } }
      terms.set(i, line); send({ type: 'term', id: i, data: out });
    },
    'term.resize'() {}, 'term.close': ({ id: i }) => { terms.delete(i); },
  };
  const seeded = sessions[0];
  const finish = (ok) => {
    const t = seeded.log.at(-1); if (t.status !== 'ask') return;
    Object.assign(t, ok ? { status: 'ok', output: 'nginx: configuration file /etc/nginx/nginx.conf test is successful\n(exit code 0)' } : { status: 'denied' });
    send({ type: 'patch', session: seeded.id, id: t.id, fields: { status: t.status, output: t.output } });
    const item = { id: id(), kind: 'text', text: ok ? 'Сжатие включено, конфигурация проверена, nginx перезагружен.' : 'Хорошо, nginx не перезагружаю. Файл с настройками уже создан, но пока не действует.' };
    seeded.log.push(item); send({ type: 'item', session: seeded.id, item: { ...item } });
    Object.assign(seeded, { running: false, waiting: false }); send({ type: 'state', session: seeded.id, running: false, title: seeded.title, usage: seeded.usage });
  };
  window.WebSocket = class {
    readyState = 1;
    constructor() { sock = this; setTimeout(() => this.onopen()); }
    async send(raw) {
      const m = JSON.parse(raw); let r;
      await wait(30);
      try { r = { result: structuredClone(await rpc[m.method](m.params || {})) ?? null }; } catch (e) { r = { error: { message: e.message, code: e.code } }; }
      this.onmessage({ data: JSON.stringify({ id: m.id, ...r }) });
    }
  };
}
