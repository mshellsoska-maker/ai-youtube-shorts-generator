// Разделы бота помимо самой переписки: файлы, поиск, команды, Git, отмена правок, расписание, заготовки, статус, уведомления.
import { base, lines, some, spent, money, parseDiff, where, modelName, MODES } from '../server/shared.js';
import { esc, code, details, changes, VERB } from './text.js';
import { parseWhen } from './when.js';

const ext = (p) => /\.(\w+)$/.exec(p)?.[1] || '', folder = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '.');
const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s).toWellFormed();
const pairs = (list) => { const out = []; for (let i = 0; i < list.length; i += 2) out.push(list.slice(i, i + 2)); return out; };
const size = (n) => (n < 1024 ? `${n} Б` : n < 1024 ** 2 ? `${Math.ceil(n / 1024)} КБ` : n < 1024 ** 3 ? `${(n / 1024 ** 2).toFixed(1)} МБ` : `${Math.round(n / 1024 ** 3)} ГБ`);
const lasted = (ms) => { const m = Math.floor(ms / 6e4), h = Math.floor(m / 60); return m < 1 ? `${Math.max(1, Math.round(ms / 1000))} с` : h < 1 ? `${m} мин` : h < 48 ? `${h} ч ${m % 60} мин` : some(Math.floor(h / 24), 'день', 'дня', 'дней'); };
const DAYS = [['Каждый день', [0, 1, 2, 3, 4, 5, 6]], ['По будням', [1, 2, 3, 4, 5]], ['По выходным', [0, 6]]], SHORT = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
const daysOf = (d) => DAYS.find(([, x]) => x.length === d.length && x.every((n) => d.includes(n)))?.[0].toLowerCase() || [1, 2, 3, 4, 5, 6, 0].filter((n) => d.includes(n)).map((n) => SHORT[n]).join(', ');
const moment = (t) => { const d = new Date(t), now = new Date(), days = Math.round((new Date(t).setHours(12, 0, 0, 0) - new Date().setHours(12, 0, 0, 0)) / 864e5); return `${days === 0 ? 'сегодня' : days === 1 ? 'завтра' : d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', ...(d.getFullYear() !== now.getFullYear() && { year: 'numeric' }) })} в ${d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`; };

export function createScreens({ say, note, button, out, rpc, memory, save, log, guest, page: PAGE, row, pager, ask, state, chosen, projects, models, task, enter, dropPocket, stopRun }) {
  const project = async () => { await state(); if (memory.spec) return memory.spec; await projects(); return null; };
  const slice = (list, page) => list.slice(page * PAGE, (page + 1) * PAGE);

  /* Файлы проекта */
  // put: присланный файл, для которого выбирают папку.
  async function files(at, path = '.', page = 0, put = null) {
    const spec = await project(); if (!spec) return;
    const all = (await rpc('fs.list', { spec, path })).filter((f) => f.name !== '.git' && (f.dir || !put)).sort((a, b) => b.dir - a.dir || a.name.localeCompare(b.name));
    const to = (n) => (path === '.' ? n : `${path}/${n}`);
    await say(`<h3>${put ? `Куда положить ${esc(put.name)}?` : esc(where(spec))}</h3><p><code>${esc(path === '.' ? '/' : `/${path}`)}</code>${all.length || put ? '' : ', здесь пусто'}</p>`, [
      ...(put ? [[button('Сохранить сюда', (m) => keep(put, to(put.name), m), 'primary')]] : []),
      ...pairs(slice(all, page).map((f) => button(f.name + (f.dir ? '/' : ''), (m) => (f.dir ? files(m, to(f.name), 0, put) : view(to(f.name), m))))),
      ...pager(all, page, at, (m, n) => files(m, path, n, put)), ...(path === '.' ? [] : [[button('На уровень выше', (m) => files(m, folder(path), 0, put))]])], { at });
  }
  async function keep(f, path, at, force) {
    try { await rpc('file.save', { spec: memory.spec, path, id: f.id, force }); }
    catch (e) {
      if (e.code !== 'exists') throw e;
      return say(`<h3>Заменить файл?</h3><p><code>${esc(path)}</code> уже есть в проекте.</p>`, [[button('Другая папка', (m) => files(m, folder(path), 0, f)), button('Заменить', (m) => keep(f, path, m, true), 'danger')]], { at });
    }
    dropPocket(f.id); await say(`<p>Сохранил <code>${esc(path)}</code>. Можно написать, что с ним сделать.</p>`, [], { at });
  }
  async function view(path, at) {
    const spec = await project(); if (!spec) return;
    let text = null, why = ''; try { text = await rpc('fs.read', { spec, path }); } catch (e) { why = e.message; }
    const n = text === null ? 0 : lines(text).length, long = n > 150 || (text || '').length > 6000, part = long ? lines(text).slice(0, 150).join('\n').slice(0, 6000) : text;
    await say(`<h4>${esc(base(path))}</h4><p>${folder(path) === '.' ? '' : `<code>${esc(folder(path))}</code>, `}${text === null ? esc(why) : some(n, 'строка', 'строки', 'строк')}</p>${part ? code(part, ext(path)) : ''}${long ? '<p>Показано начало. Целиком файл можно скачать.</p>' : ''}`, [
      [button('Скачать', () => send(spec, path)), button('Спросить о файле', () => ask(`<p>Что сделать с <code>${esc(path)}</code>?</p>`, 'Например: объясни, как это работает', (t) => task(`Файл ${path}: ${t}`)))],
      [button('‹ К папке', (m) => files(m, folder(path)))]], { at });
  }
  async function send(spec, path, caption = '') {
    const data = await rpc('fs.bytes', { spec, path }), name = base(path), more = caption ? { caption: cut(caption, 1000) } : {};
    if (!data.length) throw new Error(`Файл ${name} пустой, Telegram такие не принимает.`);
    if (/\.(png|jpe?g|webp)$/i.test(name) && data.length < 10e6) try { return await out('sendPhoto', { photo: { file: name, data }, ...more }); } catch (e) { if (e.code !== 400) throw e; }
    return out('sendDocument', { document: { file: name, data }, ...more });
  }
  async function file(q) {
    if (!q) return files();
    const spec = await project(); if (!spec) return;
    q = q.replace(/^\/+/, ''); const found = await rpc('fs.find', { spec, q }), exact = found.filter((f) => f === q || base(f) === q);
    if (exact.length === 1 || found.length === 1) return send(spec, exact[0] || found[0]);
    if (!found.length) return note(`Файла «${esc(q)}» в проекте нет.`);
    await say(`<p>Подходит ${some(found.length, 'файл', 'файла', 'файлов')}. Какой прислать?</p>`, found.slice(0, PAGE).map((f) => [button(f, () => send(spec, f))]));
  }
  async function search(q, at) {
    if (!q) return ask('<p>Что найти в проекте?</p>', 'Текст или название файла', (t) => search(t));
    const spec = await project(); if (!spec) return;
    const [names, text] = await Promise.all([rpc('fs.find', { spec, q }), rpc('fs.search', { spec, q })]), hits = new Map(names.map((n) => [n, []]));
    for (const l of text.split('\n')) { const m = /^(?:\.[\\/])?(.+?):(\d+):(.*)$/.exec(l); if (m) hits.set(m[1], [...(hits.get(m[1]) || []), `${m[2]}  ${m[3].trim()}`]); }
    const list = [...hits].sort((a, b) => b[1].length - a[1].length);
    await say(list.length ? `<h3>${esc(cut(q, 60))}</h3><p>${some(list.length, 'файл', 'файла', 'файлов')}</p>${list.slice(0, 12).map(([f, l], i) => (l.length ? details(`<b>${esc(base(f))}</b> ${l.length}`, `<p><code>${esc(f)}</code></p>${code(l.slice(0, 12).map((x) => cut(x, 160)).join('\n'))}`, i === 0) : `<p><b>${esc(base(f))}</b> <code>${esc(folder(f))}</code></p>`)).join('')}` : `<p>Ничего не нашлось: «${esc(cut(q, 60))}».</p>`,
      [...pairs(list.slice(0, 6).map(([f]) => button(base(f), () => view(f)))), [button('Искать другое', () => search())]], { at });
  }

  /* Команды на компьютере */
  let turn = 0;
  async function run(command) {
    const spec = await project(); if (!spec) return;
    if (!command) {
      const root = await rpc('fs.list', { spec, path: '.' }).catch(() => []), has = (n) => root.some((f) => f.name === n), pm = has('pnpm-lock.yaml') ? 'pnpm' : has('yarn.lock') ? 'yarn' : has('bun.lock') || has('bun.lockb') ? 'bun' : 'npm';
      let scripts = []; if (has('package.json')) try { scripts = Object.keys(JSON.parse(await rpc('fs.read', { spec, path: 'package.json' })).scripts || {}).filter((s) => !/^(pre|post)/.test(s)).map((s) => (s === 'test' && pm !== 'bun' ? `${pm} test` : `${pm} run ${s}`)); } catch { /* не JSON */ }
      const list = [...new Set([...(memory.runs || []), ...scripts])].slice(0, 10);
      return say(`<h3>Команда в ${esc(where(spec))}</h3><p>Выполню сразу, без агента. ${list.length ? 'Выберите готовую или напишите свою.' : 'Напишите её после /run, например <code>/run git status</code>.'}</p>`, [...pairs(list.map((c) => button(c, () => run(c)))), [button('Своя команда', () => ask('<p>Напишите команду.</p>', 'npm test', run))]]);
    }
    memory.runs = [command, ...(memory.runs || []).filter((c) => c !== command)].slice(0, 6); save();
    const id = `${Date.now()}-${++turn}`, head = `<h4>Команда</h4>${code(command, 'bash')}`;
    const m = await say(`${head}<p><b>Выполняю…</b></p>`, [[button('Остановить', () => rpc('shell.stop', { run: id }), 'danger')]]), at = m?.message_id;
    // Не ждём конца: бот должен отвечать, пока команда работает.
    rpc('shell.run', { spec, command, run: id }).then(async (r) => {
      const text = r.output.trim(), tail = text.length > 3000 ? `…\n${text.slice(-3000)}` : text, bad = r.why !== 'aborted' && r.code !== 0;
      const end = r.why === 'aborted' ? 'Остановлено' : r.why ? 'Остановлено: прошло 10 минут' : bad ? `Не получилось, код ${r.code}` : '✓ Выполнено';
      const rows = [[button('Повторить', () => run(command)), ...(bad ? [button('Исправить', () => task(`Команда \`${command}\` завершилась с ошибкой${r.code ? ` (код ${r.code})` : ''}. Найди причину и исправь.\n\n\`\`\`\n${tail}\n\`\`\``), 'primary')] : [])], ...(text.length > 3000 ? [[button('Весь вывод файлом', () => out('sendDocument', { document: { file: 'вывод.txt', text } }))]] : [])];
      const long = r.ms > 8000; if (long) await out('deleteMessage', { message_id: at }).catch(() => {}); // о долгой команде нужен новый сигнал, а не тихая правка
      await say(`${head}<p><b>${end}</b>, ${lasted(r.ms)}</p>${tail ? details('Вывод', code(tail), true) : ''}`, rows, { at: long ? undefined : at });
    }, (e) => say(`${head}<p><b>Не получилось.</b> ${esc(e.message)}</p>`, [], { at })).catch((e) => log(e.message));
  }

  /* Git */
  const git = (action, more) => rpc('git.do', { spec: memory.spec, action, ...more });
  const failed = (what, e, at) => say(`<p><b>${what}</b></p>${code(e.message)}`, [[button('Пусть агент разберётся', () => task(`${what} Помоги разобраться.\n\n\`\`\`\n${e.message}\n\`\`\``)), button('‹ К Git', repo)]], { at });
  async function repo(at) {
    if (!await project()) return; const g = await git('info');
    if (!g.repo) return say('<p>В этой папке нет репозитория Git.</p>', [[button('Создать репозиторий', () => run('git init'))]], { at });
    await say(`<h3>Git</h3><table>${row('Проект', where(memory.spec))}${row('Ветка', g.branch)}${row('Изменено', some(g.files.length, 'файл', 'файла', 'файлов'))}${g.ahead ? row('Не отправлено', some(g.ahead, 'коммит', 'коммита', 'коммитов')) : ''}${g.behind ? row('Можно забрать', some(g.behind, 'коммит', 'коммита', 'коммитов')) : ''}</table>`, [
      ...(g.files.length ? [[button('Изменения', () => diff()), button('Закоммитить', commit, 'primary')]] : []),
      ...(g.remote ? [[button('Отправить', push, g.ahead && !g.files.length ? 'primary' : undefined), button('Забрать', async (m) => { try { const { text } = await git('pull'); await say(`<p>${esc(text)}</p>`, [[button('‹ К Git', repo)]], { at: m }); } catch (e) { await failed('Не получилось забрать изменения.', e, m); } })]] : []),
      [button('Ветки', branches), button('История', history)]], { at });
  }
  async function diff(at) {
    const spec = await project(); if (!spec) return;
    const g = await rpc('git', { spec }), parts = changes(g, where(spec));
    for (const [i, p] of parts.entries()) await say(p, i === parts.length - 1 && !guest && g.repo && g.files.length ? [[button('Закоммитить', () => commit(), 'primary'), button('Отменить правки агента', () => undo())]] : [], { at: i ? undefined : at });
  }
  async function commit(at, ready) {
    if (!await project()) return; const g = await git('info');
    if (!g.repo || !g.files.length) return say(`<p>${g.repo ? 'Коммитить нечего: изменений нет.' : 'В этой папке нет репозитория Git.'}</p>`, [], { at });
    if (ready && !g.secrets.length) return write(ready, at);
    const own = button('Написать самому', () => ask('<p>Напишите, что сделано.</p>', 'Исправил расчёт скидки', (t) => write(t)));
    await say(`<h3>Коммит в ${esc(g.branch)}</h3><p>Войдут все изменения, ${some(g.files.length, 'файл', 'файла', 'файлов')}:</p><ul>${g.files.slice(0, 15).map((f) => `<li><code>${esc(f.path)}</code></li>`).join('')}${g.files.length > 15 ? `<li>и ещё ${g.files.length - 15}</li>` : ''}</ul>${g.secrets.length ? `<p><b>Осторожно:</b> похоже на файл с ключами: ${g.secrets.map((f) => `<code>${esc(f)}</code>`).join(', ')}. Обычно такие файлы добавляют в <code>.gitignore</code>.</p>` : ''}`,
      ready ? [[button('Отмена', repo), button('Всё равно закоммитить', (m) => write(ready, m), 'danger')]] : [[button('Придумать описание', draft, 'primary'), own], [button('‹ К Git', repo)]], { at });
  }
  async function draft(at) {
    await say('<p>Читаю изменения и придумываю описание…</p>', [], { at });
    let text; try { text = await rpc('git.message', { spec: memory.spec }); } catch (e) { return say(`<p>${esc(e.message)}</p>`, [[button('Написать самому', () => ask('<p>Напишите, что сделано.</p>', 'Исправил расчёт скидки', (t) => write(t)))]], { at }); }
    await say(`<h3>Описание коммита</h3>${code(text)}`, [[button('Другое', draft), button('Закоммитить', (m) => write(text, m), 'primary')], [button('Написать самому', () => ask('<p>Напишите, что сделано.</p>', cut(text.split('\n')[0], 60), (t) => write(t)))]], { at });
  }
  async function write(message, at) {
    try { const { hash } = await git('commit', { message }), g = await git('info'); await say(`<p>Коммит <code>${esc(hash)}</code> готов: ${esc(message.split('\n')[0])}</p>`, g.remote ? [[button('Отправить', push, 'primary')]] : [], { at }); }
    catch (e) { await failed('Не получилось сделать коммит.', e, at); }
  }
  async function push(at) {
    if (!await project()) return;
    try { await git('push'); const g = await git('info'); await say(`<p>Ветка <code>${esc(g.branch)}</code> отправлена.</p>`, [], { at }); }
    catch (e) { await failed('Не получилось отправить ветку.', e, at); }
  }
  async function branches(at, page = 0) {
    const all = await git('branches'), go = (action, name, m) => git(action, { name }).then((r) => say(`<p>Теперь вы в ветке <code>${esc(r.branch)}</code>.</p>`, [[button('‹ К Git', repo)]], { at: m }), (e) => failed('Не получилось сменить ветку.', e, m));
    await say(`<h3>Ветки</h3><p>${all.length ? 'Нажмите, чтобы переключиться.' : 'Веток пока нет.'}</p>`, [...slice(all, page).map((b) => [button(b.name + (b.on ? ' ✓' : ''), (m) => (b.on ? repo(m) : go('switch', b.name, m)), b.on ? 'primary' : undefined)]), ...pager(all, page, at, branches),
      [button('‹ К Git', repo), button('Новая ветка', () => ask('<p>Как назвать ветку?</p>', 'fix-discount', (t) => go('create', t)))]], { at });
  }
  async function history(at, page = 0) {
    const all = await git('log'); if (!all.length) return say('<p>Коммитов пока нет.</p>', [[button('‹ К Git', repo)]], { at });
    await say(`<h3>Последние коммиты</h3><ul>${slice(all, page).map((c) => `<li>${esc(c.title)}<br><i>${esc(c.by)}, ${moment(c.time)}</i></li>`).join('')}</ul>`, [...pairs(slice(all, page).map((c) => button(c.title, async () => {
      const { diff: d } = await git('show', { hash: c.hash }), list = parseDiff(d);
      for (const p of changes({ repo: true, branch: c.hash, files: list.length ? list.map((f) => ({ path: f.path, status: 'M' })) : [], diff: d }, c.title)) await say(p.replace(', ветка <code>', ', коммит <code>'));
    }))), ...pager(all, page, at, history), [button('‹ К Git', repo)]], { at });
  }

  /* Отмена правок агента */
  async function undo(at, id) {
    await state(); id ??= memory.session; const u = id && await rpc('undo.get', { id });
    if (!u) return say('<p>Отменять нечего: в этой сессии агент не менял файлы. То, что сделали команды, отсюда не отменить.</p>', [], { at });
    const kind = (f) => (f.lost ? 'слишком большой, останется как есть' : f.touched ? 'менялся после агента, эти изменения пропадут' : f.created ? 'будет удалён' : '');
    await say(`<h3>Отменить последние правки?</h3><p>Задача: ${esc(u.title)}</p><ul>${u.files.slice(0, 30).map((f) => `<li><code>${esc(f.path)}</code>${kind(f) ? `: ${kind(f)}` : ''}</li>`).join('')}</ul><p>То, что сделали команды, останется.</p>`,
      [[button('Оставить', (m) => say('<p>Правки на месте.</p>', [], { at: m })), button('Отменить правки', async (m) => { const f = await rpc('undo.run', { id, task: u.task }); await say(`<p>Вернул ${some(f.length, 'файл', 'файла', 'файлов')}. Агент узнает об этом из следующего сообщения.</p>`, [], { at: m }); }, 'danger')]], { at });
  }

  /* Расписание и задачи на потом */
  const line = (t) => (t.at ? moment(t.at) : `${t.time}, ${daysOf(t.days)}`), title = (s) => { const t = cut(s.trim().split('\n')[0], 40); return t[0].toUpperCase() + t.slice(1); };
  async function schedule(at, page = 0) {
    const all = (await state()).schedule;
    await say(`<h3>Расписание</h3>${all.length ? `<ul>${all.map((t) => `<li><b>${esc(t.name)}</b><br>${line(t)}${t.enabled ? '' : ', выключено'}</li>`).join('')}</ul>` : '<p>Агент может сам браться за задачи в нужное время: например, каждое утро запускать тесты.</p>'}`,
      [...slice(all, page).map((t) => [button(t.name, (m) => planned(t.id, m))]), ...pager(all, page, at, schedule), [button('По расписанию', () => plan(), 'primary'), button('Один раз', () => later())]], { at });
  }
  async function planned(id, at) {
    const t = (await state()).schedule.find((x) => x.id === id); if (!t) return schedule(at);
    const set = (f) => async (m) => { await rpc('task.save', { ...t, ...f }); await planned(id, m); };
    await say(`<h3>${esc(t.name)}</h3><table>${row('Когда', line(t))}${row('Проект', where(t.workspace))}${row('Модель', modelName(t.model))}${row('Права', MODES.find(([v]) => v === t.mode)?.[1] || '')}</table><blockquote>${esc(cut(t.prompt, 1500))}</blockquote>${t.enabled ? '' : '<p><b>Выключено.</b></p>'}`, [
      [button('Запустить сейчас', async () => { await rpc('task.run', { id }); }), button(t.enabled ? 'Выключить' : 'Включить', set({ enabled: !t.enabled }), t.enabled ? undefined : 'primary')],
      [button('Изменить время', (m) => (t.at ? when(t.prompt, m, t) : clock(t.prompt, m, t))), button('Удалить', async (m) => { await rpc('task.delete', { id }); await schedule(m); }, 'danger')], [button('‹ К расписанию', (m) => schedule(m))]], { at });
  }
  // Кладёт задание в расписание с моделью и правами, выбранными сейчас. Полный доступ в расписание не попадает.
  async function put(prompt, fields, at, old) {
    const c = await chosen(); if (!memory.spec) return projects(); if (!old && !c.model) return models();
    await rpc('task.save', { name: title(prompt), workspace: memory.spec, provider: c.provider, model: c.model, effort: c.effort, mode: c.mode === 'auto' ? 'ask' : c.mode, chat: true, ...old, prompt, enabled: true, ...fields });
    await say(`<p>Записал: ${fields.at ? moment(fields.at) : `${fields.time}, ${daysOf(fields.days)}`}. Компьютер в это время должен быть включён, а Verf запущен.</p><blockquote>${esc(cut(prompt, 600))}</blockquote>`, [[button('Расписание', (m) => schedule(m))]], { at });
  }
  const plan = (text) => (text ? clock(text) : ask('<p>Что делать по расписанию?</p>', 'Запусти тесты и расскажи, что сломалось', (t) => clock(t)));
  async function clock(prompt, at, old) {
    const days = (time) => (m) => say(`<h3>В какие дни?</h3><p>Время: ${time}</p>`, DAYS.map(([t, d]) => [button(t, (x) => put(prompt, { time, days: d }, x, old))]), { at: m });
    const typed = async (t) => { const m = /^(\d{1,2})[:.](\d{2})$/.exec(t.trim()); if (!m || m[1] > 23 || m[2] > 59) return ask('<p>Не понял время. Напишите его так: 08:45</p>', '08:45', typed); await days(`${m[1].padStart(2, '0')}:${m[2]}`)(); };
    await say('<h3>Во сколько?</h3>', [...pairs(['08:00', '09:00', '12:00', '18:00', '21:00'].map((t) => button(t, days(t)))).slice(0, 2), [button('21:00', days('21:00')), button('Другое', () => ask('<p>Напишите время.</p>', '08:45', typed))]], { at });
  }
  async function later(text) {
    if (!text) return ask('<p>Что сделать позже?</p>', 'Например: в 18:30 запусти тесты', later);
    const w = parseWhen(text); if (w?.rest) return put(w.rest, { at: w.at });
    if (w) return ask(`<p>Что сделать ${moment(w.at)}?</p>`, 'Запусти тесты', (t) => put(t, { at: w.at }));
    await when(text);
  }
  async function when(prompt, at, old) {
    const now = new Date(), evening = new Date(now), morning = new Date(now); evening.setHours(20, 0, 0, 0); morning.setDate(morning.getDate() + 1); morning.setHours(9, 0, 0, 0);
    const b = (t, x) => button(t, (m) => put(prompt, { at: x() }, m, old)), typed = async (t) => { const w = parseWhen(t); return w ? put(prompt, { at: w.at }, null, old) : ask('<p>Не понял время. Напишите, например: 18:30, через 2 часа, завтра в 9</p>', 'завтра в 9', typed); };
    await say('<h3>Когда?</h3>', [[b('Через час', () => Date.now() + 36e5), b('Через 3 часа', () => Date.now() + 3 * 36e5)], [...(evening > now ? [b('Сегодня в 20:00', () => +evening)] : []), b('Завтра в 9:00', () => +morning)], [button('Другое время', () => ask('<p>Напишите время.</p>', '18:30 или через 2 часа', typed))]], { at });
  }

  /* Заготовки: тексты, которые часто повторяются */
  async function presets(at, edit) {
    const all = memory.presets ||= [];
    await say(`<h3>Заготовки</h3><p>${edit ? 'Нажмите на ту, которую нужно удалить.' : all.length ? 'Нажмите, и агент возьмётся за задачу.' : 'Сохраните текст, который часто пишете, и запускайте его одной кнопкой.'}</p>`, [
      ...all.map((p, i) => [button((edit ? '✕ ' : '') + p.name, async (m) => { if (edit) { memory.presets = all.filter((_, n) => n !== i); save(); return presets(m, memory.presets.length > 0); } await say(`<blockquote>${esc(cut(p.text, 1000))}</blockquote>`); return task(p.text); })]),
      edit ? [button('Готово', (m) => presets(m))] : [button('Добавить', () => ask('<p>Напишите текст задачи.</p>', 'Собери проект и пришли архив', async (t) => {
        if (memory.presets.length >= 20) return note('Больше двадцати заготовок не поместится. Удалите лишние.');
        memory.presets = [...memory.presets, { name: title(t), text: t }]; save(); await presets();
      }), all.length ? undefined : 'primary'), ...(all.length ? [button('Удалить', (m) => presets(m, true))] : [])]], { at });
  }

  /* Что происходит сейчас */
  async function status(at) {
    const s = await state(), busy = s.sessions.filter((x) => x.running), next = (s.schedule || []).filter((t) => t.at && t.enabled).sort((a, b) => a.at - b.at)[0], pc = guest ? null : await rpc('machine');
    await say(`<h3>${busy.length ? `В работе ${some(busy.length, 'задача', 'задачи', 'задач')}` : 'Сейчас я свободен'}</h3>${busy.length ? `<ul>${busy.map((x) => `<li>${esc((x.by ? `${x.by}: ` : '') + x.title)}${x.waiting ? (guest ? ', ждёт владельца' : ', <b>ждёт вас</b>') : ''}</li>`).join('')}</ul>` : ''}<table>${guest ? row('Сегодня', spent(s.guest.today) + (s.guest.limit === null ? '' : ` из ${money(s.guest.limit)}`)) : row('Потрачено сегодня', spent(s.admin.days.at(-1)))}${next ? row('Следующая задача', moment(next.at)) : ''}${pc ? row('Компьютер', pc.name) + row('Verf работает', lasted(pc.own)) + (pc.disk ? row('Свободно на диске', size(pc.disk[0])) : '') + row('Свободно памяти', `${size(pc.memory[0])} из ${size(pc.memory[1])}`) : ''}</table>`,
      [...busy.slice(0, 5).map((x) => [button(cut(x.title, 30), () => enter(x.id)), button('Остановить', async (m) => { await stopRun(x.id); await status(m); }, 'danger')]), [button('Обновить', status)]], { at });
  }

  /* Уведомления */
  const SOUND = [['all', 'Обо всём'], ['ask', 'Только когда нужны вы'], ['off', 'Без звука']];
  async function notify(at) {
    const now = memory.sound || 'all', set = (f) => async (m) => { Object.assign(memory, f); save(); await notify(m); };
    await say(`<h3>Уведомления</h3><p>Со звуком приходит: <b>${SOUND.find(([v]) => v === now)[1].toLowerCase()}</b>.</p>${guest ? '' : `<p>${memory.follow ? 'Бот пишет и о задачах, начатых на компьютере: можно отойти и решать всё с телефона.' : 'О задачах, начатых на компьютере, бот не пишет.'}</p>`}`,
      [...SOUND.map(([v, t]) => [button(t + (v === now ? ' ✓' : ''), set({ sound: v }), v === now ? 'primary' : undefined)]), ...(guest ? [] : [[button(memory.follow ? 'Не писать о задачах с компьютера' : 'Писать и о задачах с компьютера', set({ follow: !memory.follow }))]])], { at });
  }

  /* Переписка файлом */
  async function exportLog(id) {
    const s = await rpc('session.get', { id }), who = { user: 'Вы', text: 'Verf' };
    const body = s.log.filter((i) => i.kind !== 'thinking').map((i) => (i.kind === 'tool' ? `> ${stepOf(i)}` : who[i.kind] ? `**${who[i.kind]}**${i.files ? ` (${i.files.map((f) => f.name).join(', ')})` : ''}\n\n${i.text}` : `_${i.text}_`)).join('\n\n');
    await out('sendDocument', { document: { file: `${cut(s.title.replace(/[\\/:*?"<>|\n]/g, ' '), 50)}.md`, text: `# ${s.title}\n\n${where(s.workspace)}, ${new Date(s.updated).toLocaleString('ru-RU')}\n\n${body}\n` } });
  }
  const stepOf = (i) => `${VERB[i.name] || i.name} \`${cut(String(i.input?.command ?? i.input?.pattern ?? i.input?.path ?? '').replace(/\s+/g, ' '), 200)}\`${{ denied: ', отклонено', fail: ', ошибка' }[i.status] || ''}`;

  /* Справка */
  const help = () => say(`<h3>Что я умею</h3><p>Опишите задачу текстом или голосом. Можно приложить скриншот, PDF или файл. Чтобы продолжить старый разговор, ответьте на любое сообщение из него.</p>${[
    ['Задачи', [['plan', 'сначала план, правки после вашего согласия'], ['new', 'новая сессия'], ['sessions', 'прошлые сессии, поиск и переписка файлом'], ['presets', 'тексты для запуска одной кнопкой'], ['stop', 'остановить работу']]],
    ['Файлы и код', [['files', 'посмотреть и скачать файлы проекта'], ['file', 'прислать файл: <code>/file price.js</code>'], ['search', 'найти текст или файл'], ['changes', 'что изменилось'], ...(guest ? [] : [['undo', 'отменить последние правки агента'], ['git', 'коммит, отправка, ветки и история']])]],
    ...(guest ? [] : [['Компьютер', [['run', 'выполнить команду: <code>/run npm test</code>'], ['schedule', 'задачи по расписанию'], ['later', 'один раз: <code>/later в 18:30 запусти тесты</code>'], ['status', 'что в работе, место на диске']]]]),
    ['Настройки', [['settings', guest ? 'проект и лимит' : 'проект, модель и права'], ['notify', 'звук и уведомления'], ...(guest ? [['status', 'что в работе']] : [['admin', 'люди, лимиты и расходы']])]],
  ].map(([t, l], i) => details(`<b>${t}</b>`, `<ul>${l.map(([c, d]) => `<li>/${c}: ${d}</li>`).join('')}</ul>`, i === 0)).join('')}`, [], { media: { skip_entity_detection: false } }); // здесь только наш текст, пусть команды нажимаются

  return { files, file, send, search, run, repo, diff, commit, push, branches, undo, schedule, plan, later, presets, status, notify, exportLog, help };
}
