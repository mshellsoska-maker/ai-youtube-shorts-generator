import '@fontsource-variable/onest'; import '@fontsource-variable/jetbrains-mono'; import '@xterm/xterm/css/xterm.css';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { basicSetup, EditorView } from 'codemirror';
import { keymap } from '@codemirror/view';
import { LanguageDescription, HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { tags as T, highlightTree, classHighlighter } from '@lezer/highlight';
import { icon, hero, robot } from './art.js';
import { adminPage, qr } from './admin.js';
import { EFFORT, MODES, IDEAS, base, modelName, where, some, lines, sizeOf, parseDiff, spent } from '../../server/shared.js';

const $ = (id) => document.getElementById(id);
// Весь текст попадает в страницу как текст; разметкой считаются только собственные значки (html).
function h(tag, props = {}, ...kids) {
  const [name, ...cls] = tag.split('.'), el = document.createElement(name || 'div');
  if (cls.length) el.className = cls.join(' ');
  for (const [k, v] of Object.entries(props)) {
    if (k === 'html') el.innerHTML = v; else if (k in el) el[k] = v; else el.setAttribute(k, v);
  }
  el.append(...kids.flat().filter((x) => x !== null && x !== undefined && x !== false));
  return el;
}
const label = (ic, text) => [h('span', { html: icon(ic), style: 'display:flex' }), h('span', {}, text)];
let toastTimer;
function toast(text) { $('toast').textContent = text; $('toast').className = 'on'; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').className = ''; }, 6000); }
const guard = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { toast(e.message); } };

/* Связь с сервером */
const token = location.hash.slice(1) || sessionStorage.verf || '';
if (location.hash) { sessionStorage.verf = token; history.replaceState(null, '', '/'); }
let sock, seq = 0, opened = false; const calls = new Map();
function connect() {
  sock = new WebSocket(`ws://${location.host}/`, ['verf', `t.${token}`]);
  sock.onopen = () => { if (!opened) { document.body.classList.add('boot'); setTimeout(() => document.body.classList.remove('boot'), 1400); } opened = true; guard(boot)(); };
  sock.onclose = () => {
    for (const c of calls.values()) c.reject(new Error('Связь с Verf потеряна'));
    calls.clear(); term = null; $('term-box').replaceChildren();
    if (opened) setTimeout(connect, 1500);
    else $('log').replaceChildren(h('.hero', {}, h('h2', {}, 'Нет доступа'), h('p', {}, 'Откройте полный адрес, который Verf напечатал при запуске: в нём есть одноразовый ключ.')));
  };
  sock.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.event) return onEvent(d.event);
    const c = calls.get(d.id); calls.delete(d.id);
    if (d.error) c?.reject(Object.assign(new Error(d.error.message), d.error)); else c?.resolve(d.result);
  };
}
const rpc = (method, params) => new Promise((resolve, reject) => {
  if (sock.readyState !== 1) return reject(new Error('Нет связи с Verf'));
  const id = ++seq; calls.set(id, { resolve, reject }); sock.send(JSON.stringify({ id, method, params }));
});

/* Состояние */
const st = { providers: [], recent: [], plugins: [], schedule: [], telegram: {}, admin: null, sessions: [], cur: null, spec: null, choice: { mode: 'ask', effort: '' }, busy: '', found: null, changes: new Map() };
const touch = matchMedia('(pointer: coarse)').matches, phone = matchMedia('(max-width:720px),(pointer:coarse) and (max-height:500px)'), narrow = () => phone.matches;
const SHORT = { ask: 'Спрашивает', edits: 'Правит сам', auto: 'Полный доступ' };

async function boot() {
  Object.assign(st, await rpc('state'));
  if (st.last) Object.assign(st.choice, st.last);
  if (st.cur) { try { st.cur = await rpc('session.get', { id: st.cur.id }); } catch { st.cur = null; } }
  if (!st.spec && st.recent[0]?.type === 'local') await openProject(st.recent[0]).catch(() => {});
  draw();
}
function draw() { drawSessions(); drawBar(); drawLog(); drawPanel(); admin.draw(); }
// Админ-панель занимает место чата; любая открытая сессия возвращает чат обратно.
function showAdmin(on) {
  if (on === !$('admin').hidden) return;
  $('admin').hidden = !on; document.body.classList.toggle('admin', on); $('side').className = ''; $('nav-admin').classList.toggle('here', on);
  drawBar(); if (on) { $('admin').scrollTop = 0; admin.draw(true); } else drawPanel();
}

function onEvent(e) {
  if (e.type === 'admin') { st.admin = e.admin; drawState(); return admin.draw(); }
  if (e.type === 'schedule') { st.schedule = e.schedule; return drawState(); }
  if (e.type === 'telegram') { st.telegram = e.telegram; drawState(); admin.draw(); if (dlg.open && dlg.querySelector('.tg')) telegramBox(true); return; }
  if (e.type === 'sessions') { st.sessions = e.list; admin.draw(); return drawSessions(); }
  if (e.type === 'term') return term?.id === e.id && term.x.write(e.data);
  if (e.type === 'term-exit') { if (term?.id === e.id) { term = null; $('term-box').replaceChildren(h('.empty', {}, h('button.btn', { onclick: guard(openTerm) }, 'Открыть терминал заново'))); } return; }
  if (e.type === 'changed') return changed();
  const c = st.cur;
  if (e.type === 'state') { const s = st.sessions.find((x) => x.id === e.session); if (s) { s.running = e.running; s.waiting = !!e.waiting; s.title = e.title; drawSessions(); admin.draw(); } }
  if (!c || e.session !== c.id) return;
  const item = c.log.find((i) => i.id === e.id);
  switch (e.type) {
    case 'state': c.running = e.running; c.title = e.title; if (e.usage) c.usage = e.usage; st.busy = ''; drawBar(); drawBusy(); break;
    case 'usage': c.usage = e.usage; drawUsage(); break;
    case 'busy': st.busy = e.tool; drawBusy(); break;
    case 'item': st.busy = ''; if (!c.log.length) { $('log').replaceChildren(); $('ideas').replaceChildren(); $('chat').className = ''; } c.log.push(e.item); stick(() => { const el = view(e.item); el.classList.add('in'); $('log').append(el); drawBusy(); }); break;
    case 'delta': if (item) { item.text += e.text; later(item); } break;
    case 'output': if (item) { item.output = (item.output + e.text).slice(-20000); later(item); } break;
    case 'patch': if (item) { Object.assign(item, e.fields); redraw(item); drawBusy(); } break;
    case 'drop': c.log = c.log.filter((i) => i.id !== e.id); $('i-' + e.id)?.remove(); break;
  }
}

/* Левая колонка */
function drawState() {
  const wait = st.sessions.filter((s) => s.waiting).length, run = st.sessions.filter((s) => s.running && !s.waiting).length, face = wait ? 'ask' : run ? 'work' : 'idle';
  if ($('mark').className !== face) { $('mark').className = face; $('mark').innerHTML = robot(face); }
  $('state').textContent = wait ? `Ждёт вас: ${wait}` : run ? `В работе: ${run}` : 'Готов к работе';
  const on = st.schedule.filter((t) => t.enabled).length, pl = st.plugins.filter((p) => p.enabled).length, keys = st.providers.filter((p) => p.hasKey);
  const tg = st.telegram || {}, today = st.admin?.days.at(-1); $('nav-admin').classList.toggle('day', !!today?.cost);
  for (const [id, note] of [['nav-admin', today?.cost ? spent(today) : 'Люди, расходы'], ['nav-telegram', tg.error ? 'Нет связи' : tg.owner ? 'Подключён' : tg.on ? 'Откройте бота' : 'Подключить'], ['nav-schedule', on ? some(on, 'задание', 'задания', 'заданий') : 'Нет заданий'], ['nav-plugins', pl ? some(pl, 'включён', 'включены', 'включено') : 'Нет'], ['nav-models', keys.length > 1 ? some(keys.length, 'сервис', 'сервиса', 'сервисов') : keys[0]?.name || 'Подключить']]) $(id).lastChild.textContent = note;
}
function drawSessions() {
  drawState();
  const list = st.sessions.filter((s) => !st.found || st.found.has(s.id));
  const mid = new Date().setHours(0, 0, 0, 0), day = (t) => (t >= mid ? 'Сегодня' : t >= mid - 864e5 ? 'Вчера' : t >= mid - 6 * 864e5 ? 'На этой неделе' : 'Раньше');
  const ago = (t) => { const m = Math.max(0, Date.now() - t) / 6e4; return m < 1 ? 'сейчас' : m < 60 ? `${Math.floor(m)} мин` : `${Math.floor(m / 60)} ч`; };
  let seen = '';
  $('sessions').replaceChildren(...(list.length ? list.flatMap((s) => [day(s.updated) !== seen && h('.day', {}, seen = day(s.updated)), h('.s' + (s.id === st.cur?.id ? '.on' : '') + (s.waiting ? '.wait' : s.running ? '.run' : ''), {},
    h('button.t', { onclick: guard(() => openSession(s.id)) }, h('b', {}, s.title), (s.waiting || s.running || s.scheduled || s.by || JSON.stringify(s.workspace) !== JSON.stringify(st.spec)) && h('small', {}, (s.by ? `${s.by}: ` : '') + (s.waiting ? 'ждёт вашего решения' : s.running ? 'работает' : s.scheduled ? 'по расписанию' : where(s.workspace)).replace(/^./, (x) => (s.by || !(s.waiting || s.running || s.scheduled) ? x : x.toUpperCase())))),
    s.updated >= mid && h('time', {}, ago(s.updated)), h('button.x', { html: icon('x'), title: 'Удалить сессию', 'aria-label': 'Удалить сессию', onclick: guard(() => removeSession(s)) }))]).filter(Boolean)
    : [h('.none', {}, st.found ? 'Ничего не найдено' : 'Здесь появятся ваши сессии')]));
}
async function openSession(id) {
  const s = await rpc('session.get', { id });
  $('side').className = ''; showAdmin(false);
  await openProject(s.workspace);
  st.cur = s; st.busy = ''; if (narrow()) tab = ''; draw(); $('log').scrollTop = 1e9;
}
async function removeSession(s) {
  if (!await confirmBox('Удалить сессию?', `«${s.title}» и вся переписка будут удалены. Файлы проекта останутся.`, 'Удалить')) return;
  await rpc('session.delete', { id: s.id });
  if (st.cur?.id === s.id) { st.cur = null; draw(); }
}
function newSession() { showAdmin(false); st.cur = null; st.busy = ''; $('side').className = ''; if (narrow()) tab = ''; draw(); if (!touch) $('input').focus(); }

/* Чат */
const near = () => { const l = $('log'); return l.scrollHeight - l.scrollTop - l.clientHeight < 80; };
function stick(fn) { const n = near(); fn(); if (n) $('log').scrollTop = 1e9; }
const dirty = new Set();
function later(item) { if (!dirty.size) requestAnimationFrame(() => { const all = [...dirty]; dirty.clear(); all.forEach(redraw); }); dirty.add(item); }
function redraw(item) {
  const old = $('i-' + item.id); if (!old) return;
  stick(() => { const n = view(item); if (old.open !== undefined && item.status !== 'ask' && !old.classList.contains('ask')) n.open = old.open; const scroll = old.querySelector('pre:last-of-type'); old.replaceWith(n); if (scroll && item.status === 'run') { const p = n.querySelector('pre:last-of-type'); if (p) p.scrollTop = 1e9; } });
}
function drawLog() {
  const c = st.cur, log = $('log');
  $('chat').className = c?.log.length ? '' : 'start';
  if (c?.log.length) { $('ideas').replaceChildren(); log.replaceChildren(...c.log.map(view)); return drawBusy(); }
  const ready = st.providers.some((p) => p.ready && p.id !== 'ollama') || !!st.choice.model;
  log.replaceChildren(h('.hero', {}, h('.say', {}, h('h2', {}, 'Что построим сегодня?'),
    !ready ? h('p', {}, 'Подключите модель: подойдёт ключ любого сервиса или свой сервер.') : !st.spec && h('p', {}, 'Откройте папку на этом компьютере или на сервере по SSH.'),
    (!ready || !st.spec) && h('.btns', {}, !ready && h('button.btn.main', { onclick: modelsBox }, 'Подключить модель'), !st.spec && h('button.btn' + (ready ? '.main' : ''), { onclick: () => projectBox() }, 'Открыть проект'))), h('.art', { html: hero })));
  $('ideas').replaceChildren(...(ready && st.spec ? IDEAS : []).map(([ic, t, note, text]) => h('button', { onclick: () => { $('input').value = text; grow(); $('input').focus(); } }, label(ic, t), h('small', {}, note))));
}
// Робот под перепиской: лицо и подпись говорят, чем сейчас занят агент.
function mood(c) {
  const last = c.log.at(-1);
  if (c.log.some((i) => i.status === 'ask')) return ['ask', 'Жду вашего решения'];
  if (!c.running) return last.kind === 'error' ? ['error', 'Не получилось'] : last.kind === 'note' ? ['sleep', ''] : ['happy', ''];
  if (st.busy) return ['work', { write_file: 'Пишу файл', edit_file: 'Готовлю правку' }[st.busy] || 'Готовлю действие'];
  if (last.status === 'run') return ['work', last.name === 'run_command' ? 'Выполняю команду' : 'Работаю'];
  return last.kind === 'text' ? ['work', 'Отвечаю'] : ['think', 'Думаю'];
}
function drawBusy() {
  const c = st.cur, old = $('busy'); $('tabs').classList.toggle('wait', !!c?.log.some((i) => i.status === 'ask')); if (!c?.log.length) return old?.remove();
  const [face, text] = mood(c), sum = !c.running && face === 'happy' ? edited(c) : null, key = face + text + JSON.stringify(sum);
  if (old?.dataset.key === key && !old.nextSibling) return;
  const el = h('.busy.' + face, { id: 'busy' }, h('span', { html: robot(face) }), text && h('span.what', {}, text),
    sum && h('button.done', { onclick: () => { tab = 'diff'; drawPanel(); } }, h('b', {}, some(sum[0], 'файл изменён', 'файла изменено', 'файлов изменено')), h('span.num', {}, h('i', {}, `+${sum[1]}`), sum[2] > 0 && h('s', {}, `−${sum[2]}`)), h('span', { html: icon('right') }))); el.dataset.key = key;
  stick(() => { old?.remove(); $('log').append(el); });
}
// Что агент изменил после последнего сообщения: [файлов, строк добавлено, строк убрано].
function edited(c) {
  const from = c.log.findLastIndex((i) => i.kind === 'user'), done = c.log.slice(from + 1).filter((i) => i.status === 'ok' && (i.name === 'edit_file' || i.name === 'write_file'));
  return done.length ? done.reduce((r, i) => { const [a, b] = sizeOf(i); return [r[0], r[1] + a, r[2] + b]; }, [new Set(done.map((i) => i.input.path)).size, 0, 0]) : null;
}
const NAMES = { list_dir: ['folder', 'Папка'], read_file: ['file', 'Чтение'], search: ['search', 'Поиск'], edit_file: ['pen', 'Правка'], write_file: ['pen', 'Запись'], run_command: ['term', 'Команда'], save_attachment: ['file', 'Вложение'], send_file: ['plane', 'Отправка'] };
const STATUS = { run: 'выполняется', ask: 'ждёт решения', ok: 'готово', fail: 'ошибка', denied: 'не выполнено' };
const langs = new Map();
// Раскрашивает строку кода; marks отмечает изменившиеся куски.
function paint(el, text, lang, marks = []) {
  const cuts = new Set([0, text.length, ...marks.flat()]), spans = [];
  if (lang) highlightTree(lang.language.parser.parse(text), classHighlighter, (a, b, cls) => { spans.push([a, b, cls]); cuts.add(a); cuts.add(b); });
  const p = [...cuts].sort((a, b) => a - b);
  el.replaceChildren(...(text ? p.slice(1).map((b, i) => { const a = p[i], s = h('span', {}, text.slice(a, b)); s.className = (spans.find((x) => x[0] <= a && x[1] >= b)?.[2] || '') + (marks.some(([f, t]) => a >= f && b <= t) ? ' mark' : ''); return s; }) : [' ']));
}
function withLang(desc, fn) {
  if (!desc) return fn(null);
  if (langs.has(desc)) return fn(langs.get(desc));
  fn(null); desc.load().then((l) => { langs.set(desc, l); fn(l); }).catch(() => {});
}
// Какие куски строки l не встречаются в o: сравнение по словам, наибольшая общая последовательность.
function changes(l, o) {
  const a = l.match(/\w+|\s+|./gu) || [], b = o.match(/\w+|\s+|./gu) || [];
  if (a.length * b.length > 4e4) return [];
  const n = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) n[i][j] = a[i] === b[j] ? n[i + 1][j + 1] + 1 : Math.max(n[i + 1][j], n[i][j + 1]);
  const out = []; let i = 0, j = 0, at = 0;
  while (i < a.length) {
    if (a[i] === b[j]) { at += a[i++].length; j++; } else if (j < b.length && n[i][j + 1] >= n[i + 1][j]) j++;
    else { const end = at + a[i++].length; if (out.at(-1)?.[1] === at) out.at(-1)[1] = end; else out.push([at, end]); at = end; }
  }
  const sum = out.reduce((s, [f, t]) => s + t - f, 0);
  return sum > l.length * 0.7 ? [] : out; // строка переписана целиком: отмечать нечего
}
function rows(path, before, after) {
  const a = lines(before), b = lines(after), all = [...a, ...b].filter((l) => l.trim());
  // Общий отступ на узком экране только мешает читать. Для нового файла его нет смысла убирать.
  const cut = a.length ? Math.min(...all.map((l) => l.match(/^\s*/)[0].length), 99) : 0, out = [];
  const add = (list, other, cls, sign) => list.length && h('pre.' + cls, {}, list.map((full, i) => {
    const l = full.slice(cut), el = h('span');
    out.push([el, l, a.length === b.length ? changes(l, other[i].slice(cut)) : []]); return h('span.l', { 'data-s': sign }, el);
  }));
  const nodes = [add(a, b, 'del', '−'), add(b, a, 'add', '+')].filter(Boolean);
  withLang(out.length < 1500 && LanguageDescription.matchFilename(languages, base(path || '')), (lang) => { for (const [el, l, marks] of out) paint(el, l, lang, marks); });
  return nodes;
}
function view(i) {
  const id = 'i-' + i.id;
  if (i.kind === 'text') {
    const el = h('.m-text', { id, html: DOMPurify.sanitize(marked.parse(i.text, { gfm: true }), { FORBID_TAGS: ['style', 'form', 'input', 'button', 'img', 'svg'], FORBID_ATTR: ['style', 'id'] }) });
    for (const pre of el.querySelectorAll('pre')) {
      const lang = /language-([\w+#-]+)/.exec(pre.firstElementChild?.className)?.[1] || 'код', copy = h('button.icon', { html: icon('copy'), title: 'Скопировать', 'aria-label': 'Скопировать' });
      copy.onclick = guard(async () => { await navigator.clipboard.writeText(pre.textContent); copy.innerHTML = icon('check'); setTimeout(() => { copy.innerHTML = icon('copy'); }, 1500); });
      const box = h('.code'); pre.replaceWith(box); box.append(h('header', {}, lang, copy), pre);
      const text = pre.textContent, desc = LanguageDescription.matchLanguageName(languages, lang, false); if (desc && text.length < 2e4) withLang(desc, (l) => { if (l) paint(pre.firstElementChild || pre, text, l); });
    }
    for (const x of el.querySelectorAll('[class]')) if (!x.closest('.code')) x.removeAttribute('class');
    return el;
  }
  if (i.kind === 'thinking') return h('details.m-thinking', { id, hidden: !i.text }, h('summary', {}, 'Ход мысли'), h('div', {}, i.text));
  if (i.kind !== 'tool') return h('.m-' + i.kind, { id }, i.text, i.files && h('small.att', {}, i.files.map((f) => h('span', {}, h('i', { html: icon('file') }), f.name))));
  const a = i.input || {}, [ic, name] = NAMES[i.name] || ['plug', 'Плагин'], size = i.input && sizeOf(i), cmd = i.name === 'run_command';
  // Код возврата нужен модели, человеку хватает отметки в строке.
  const end = cmd && /\n?\((exit code (-?\d+|null)|stopped[^()]*)\)\s*$/.exec(i.output || ''), output = end ? i.output.slice(0, end.index) : i.output;
  const state = i.status === 'ok' ? '' : i.status === 'fail' && end ? (end[2] ? `код ${end[2]}` : 'остановлено') : STATUS[i.status];
  const d = h('details.tool.' + i.status, { id, open: i.status === 'ask' || (i.name === 'run_command' && i.status === 'run') },
    i.status === 'ask' ? h('summary', {}, h('span.tile', { html: icon(ic) }), h('div', {}, h('b', {}, size ? base(a.path) : i.name === 'run_command' ? 'Выполнить команду' : i.name === 'save_attachment' ? 'Сохранить вложение в проект' : i.name.replace(/^mcp__/, '')), h('small', {}, size ? `${name === 'Запись' ? 'Новый текст файла' : 'Правка'}${a.path.includes('/') ? ` в ${a.path.slice(0, a.path.lastIndexOf('/'))}` : ''}` : i.name === 'run_command' ? `в ${where(st.cur.workspace)}` : i.name === 'save_attachment' ? `${a.name} → ${a.path}` : 'Плагин')), size && h('span.num', {}, h('i', {}, `+${size[0]}`), size[1] > 0 && h('s', {}, `−${size[1]}`))) :
    h('summary', {}, h('span', { html: icon(ic), style: 'display:flex' }), name, h('code', {}, a.command || (a.pattern ? `${a.pattern}  ${a.path || ''}` : a.path) || i.name.replace(/^mcp__/, '')),
      size && h('span.num', {}, h('i', {}, `+${size[0]}`), size[1] > 0 && h('s', {}, `−${size[1]}`)), state ? h('em', {}, state) : cmd && h('span.ok', { html: icon('check'), title: 'Команда завершилась успешно' })));
  const out = h('.out');
  if (i.name === 'edit_file') out.append(...rows(a.path, a.old_text, a.new_text));
  else if (i.name === 'write_file') out.append(...rows(a.path, '', a.content));
  else if (cmd) (i.status === 'ask' || /\n/.test(a.command) || a.command.length > 34) && out.append(h('pre.cmd', {}, a.command));
  else if (i.name.startsWith('mcp__')) out.append(h('pre', {}, JSON.stringify(a, null, 2)));
  if (output && !(size && i.status === 'ok')) out.append(h('pre', {}, output));
  if (out.children.length) d.append(out);
  if (i.status === 'ask') d.append(h('.btns', {}, h('button.btn.main', { onclick: guard(() => rpc('chat.answer', { call: i.id, ok: true })) }, h('span', { html: icon('check') }), 'Разрешить'), h('button.btn', { onclick: guard(() => rpc('chat.answer', { call: i.id, ok: false })) }, 'Отклонить')));
  return d;
}

/* Поле ввода */
const choice = () => st.cur || st.choice;
function drawBar() {
  const c = choice();
  $('title').textContent = $('admin').hidden ? st.cur?.title || 'Новая сессия' : 'Админ-панель';
  $('project').replaceChildren(...label(st.spec?.type === 'ssh' ? 'server' : 'folder', st.spec ? where(st.spec) : 'Открыть проект'));
  $('project').title = st.spec?.path || ''; $('project').disabled = !!st.cur;
  $('model').replaceChildren(...label('chip', c.model ? modelName(c.model) : 'Выбрать модель')); $('model').title = c.model || '';
  $('sub').textContent = st.spec ? where(st.spec) : 'Открыть проект';
  $('opts').replaceChildren(...label('tune', SHORT[c.mode])); $('opts').className = c.mode;
  $('mode').value = c.mode; $('mode').className = c.mode; $('effort').value = c.effort || '';
  $('send').innerHTML = icon(st.cur?.running ? 'stop' : 'up'); $('send').setAttribute('aria-label', st.cur?.running ? 'Остановить' : 'Отправить');
  sendState(); drawUsage();
}
function sendState() { $('send').className = st.cur?.running || $('input').value.trim() ? '' : 'off'; }
function drawUsage() {
  const u = st.cur?.usage; if (!u || !(u.input + u.output + u.cached)) { $('usage').textContent = ''; return; }
  const n = (x) => x.toLocaleString('ru-RU');
  const money = u.unpriced ? (u.cost ? `от $${u.cost.toFixed(4)}` : 'цена этой модели неизвестна') : `примерно $${u.cost.toFixed(u.cost < 0.01 ? 4 : 2)} за сессию`;
  $('usage').textContent = money[0].toUpperCase() + money.slice(1); $('usage').title = `Вход ${n(u.input)}, из кэша ${n(u.cached)}, выход ${n(u.output)} токенов`;
}
async function setChoice(p) {
  Object.assign(st.choice, p);
  if (st.cur) { Object.assign(st.cur, p); await rpc('session.update', { id: st.cur.id, ...p }); }
  // Полный доступ не запоминается: новая программа всегда начинает с осторожного режима.
  const keep = { ...p }; if (keep.mode === 'auto') delete keep.mode;
  await rpc('choice.save', keep); drawBar();
}
async function submit() {
  if (st.cur?.running) return rpc('chat.stop', { id: st.cur.id });
  const text = $('input').value.trim(); if (!text) return;
  if (!st.spec) return projectBox();
  if (!choice().model) return modelBox();
  if (!st.cur) { const { provider, model, effort, mode } = st.choice; st.cur = await rpc('session.create', { workspace: st.spec, provider, model, effort, mode }); }
  await rpc('chat.send', { id: st.cur.id, text });
  $('input').value = ''; grow(); if (touch) { $('input').blur(); wide(false); } $('log').scrollTop = 1e9;
}
function grow() { const t = $('input'); t.style.height = 'auto'; t.style.height = t.scrollHeight + 'px'; sendState(); }

/* Правая часть: файлы, терминал, изменения */
let tab = '', term = null, editor = null, file = null;
const TABS = [['files', 'folder', 'Файлы'], ['term', 'term', 'Терминал'], ['diff', 'diff', 'Изменения']], beam = h('i.beam');
$('tabs').append(beam, ...[['', 'chat', 'Чат'], ...TABS].map(([id, ic, t]) => h('button' + (id ? '' : '.chat'), { title: t, 'aria-label': t, value: id, onclick: () => { if (id && !st.spec) return projectBox(); tab = tab === id && !narrow() ? '' : id; drawPanel(); } }, label(ic, t))));
// Какие файлы отличаются от последнего коммита: точки в списке файлов и число на вкладке.
async function loadChanges() {
  const spec = st.spec, g = spec ? await rpc('git', { spec, brief: true }).catch(() => ({})) : {};
  if (spec !== st.spec) return;
  st.changes = new Map((g.files || []).map((f) => [f.path, f.status])); drawMarks();
}
function drawMarks() {
  const n = st.changes.size, b = $('tabs').querySelector('[value=diff]'); let c = b.querySelector('.count');
  if (!n) c?.remove(); else { if (!c) b.append(c = h('span.count')); c.textContent = n > 99 ? '99+' : n; }
  for (const x of $('tree').querySelectorAll('button')) x.classList.toggle('changed', st.changes.has(x.title) || (x.classList.contains('dir') && [...st.changes.keys()].some((p) => p.startsWith(`${x.title}/`))));
  light();
}
function light() {
  const on = $('tabs').querySelector('.on'); beam.style.opacity = on?.offsetWidth ? 1 : 0;
  if (on?.offsetWidth) { beam.style.width = `${on.offsetWidth}px`; beam.style.transform = `translateX(${on.offsetLeft}px)`; }
}
new ResizeObserver(light).observe($('tabs'));
function drawPanel() {
  for (const b of $('tabs').querySelectorAll('button')) b.classList.toggle('on', b.value === tab);
  light();
  $('panel').hidden = !tab || !st.spec;
  for (const [id] of TABS) $('p-' + id).hidden = tab !== id;
  if (!st.spec) return;
  if (tab === 'files' && !$('tree').children.length) guard(drawTree)();
  if (tab === 'term') { if (term) requestAnimationFrame(() => term?.fit.fit()); else guard(openTerm)(); }
  if (tab === 'diff') guard(drawDiff)();
}
let changeTimer;
function changed() {
  clearTimeout(changeTimer);
  changeTimer = setTimeout(guard(async () => {
    loadChanges();
    if ($('tree').children.length) await drawTree();
    if (tab === 'diff') await drawDiff();
    if (file && !file.dirty) { const t = await rpc('fs.read', { spec: st.spec, path: file.path }).catch(() => null); if (t !== null && file && !file.dirty && t !== editor.state.doc.toString()) await openFile(file.path); }
  }), 250);
}
const openDirs = new Set(['.']);
const kind = (n) => (/\.(json|ya?ml|toml|ini|env|conf|lock)$|^\.|^Dockerfile|^Makefile/i.test(n) ? 'braces' : /\.(md|txt|rst|log|csv)$/i.test(n) ? 'text' : /\.(png|jpe?g|gif|svg|webp|ico|avif)$/i.test(n) ? 'image' : LanguageDescription.matchFilename(languages, n) ? 'code' : 'file');
async function drawTree() {
  const spec = st.spec;
  const build = async (dir) => {
    const items = (await rpc('fs.list', { spec, path: dir })).filter((e) => e.name !== '.git').sort((a, b) => b.dir - a.dir || a.name.localeCompare(b.name));
    return Promise.all(items.map(async (e) => {
      const p = dir === '.' ? e.name : `${dir}/${e.name}`, open = openDirs.has(p);
      const b = h('button' + (e.dir ? '.dir' + (open ? '.down' : '') : '') + (file?.path === p ? '.on' : ''), { title: p, onclick: guard(async () => { if (!e.dir) return openFile(p); if (open) openDirs.delete(p); else openDirs.add(p); await drawTree(); }) }, e.dir && h('span.chev', { html: icon('right') }), label(e.dir ? 'folder' : kind(e.name), e.name));
      return e.dir && open ? h('div', {}, b, h('.sub', {}, await build(p).catch(() => []))) : b;
    }));
  };
  const nodes = await build('.');
  if (spec !== st.spec) return;
  $('tree').replaceChildren(nodes.length ? h('.list', {}, nodes) : h('.empty', {}, h('span', { html: robot('sleep') }), 'Папка пуста'));
  drawMarks();
  if (!file) $('code').replaceChildren(h('.empty', {}, h('span', { html: robot('idle') }), 'Выберите файл слева'));
}
const colors = HighlightStyle.define([{ tag: [T.keyword, T.modifier], color: '#8ab4ff' }, { tag: [T.string, T.regexp], color: '#8fdcbf' }, { tag: T.comment, color: '#8a8d96', fontStyle: 'italic' }, { tag: [T.number, T.bool, T.null], color: '#f5c56b' }, { tag: [T.function(T.variableName), T.definition(T.variableName), T.typeName, T.className, T.tagName], color: '#c3b1ff' }]);
async function openFile(path) {
  if (file?.dirty && file.path !== path && !await confirmBox('Не сохранять правки?', `В файле ${file.path} есть несохранённые изменения.`, 'Не сохранять')) return;
  const text = await rpc('fs.read', { spec: st.spec, path });
  const lang = await LanguageDescription.matchFilename(languages, base(path))?.load().catch(() => null);
  editor?.destroy();
  file = { path, dirty: false, crlf: text.includes('\r\n') };
  $('code').replaceChildren();
  editor = new EditorView({ doc: text, parent: $('code'), extensions: [keymap.of([{ key: 'Mod-s', run: () => { guard(saveFile)(); return true; } }]), basicSetup, syntaxHighlighting(colors), lang || [], narrow() ? EditorView.lineWrapping : [],
    EditorView.theme({}, { dark: true }), EditorView.updateListener.of((u) => { if (u.docChanged && !file.dirty) { file.dirty = true; fileBar(); } })] });
  fileBar(); $('p-files').className = 'open';
  for (const b of $('tree').querySelectorAll('button')) b.classList.toggle('on', b.title === path);
}
function fileBar() { $('filebar').replaceChildren(...(file ? [h('button.icon.back', { html: icon('left'), 'aria-label': 'К списку файлов', onclick: () => { $('p-files').className = ''; } }), h('span.path', {}, h('b', {}, base(file.path)), h('small', {}, file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/')) : where(st.spec))), h('button.btn' + (file.dirty ? '.main' : ''), { disabled: !file.dirty, onclick: guard(saveFile) }, file.dirty ? 'Сохранить' : 'Сохранено')] : [])); }
async function saveFile() {
  if (!file) return;
  const f = file, doc = editor.state.doc, text = doc.toString();
  await rpc('fs.write', { spec: st.spec, path: f.path, text: f.crlf ? text.replaceAll('\n', '\r\n') : text });
  if (file === f) { f.dirty = !editor.state.doc.eq(doc); fileBar(); }
}
async function openTerm() {
  const box = $('term-box'); box.replaceChildren();
  const x = new Terminal({ fontFamily: '"JetBrains Mono Variable", monospace', fontSize: 13, lineHeight: 1.25, theme: { background: narrow() ? '#000000' : '#0d0d0f', foreground: '#f2f3f5', cursor: '#6fa1ff', selectionBackground: '#4f8bff66', black: '#27272b', red: '#ff9d9d', green: '#7fd9b6', yellow: '#f5c56b', blue: '#7facff', magenta: '#c9a8ff', cyan: '#86d6f2', white: '#d7d8dc', brightBlack: '#8a8d96', brightRed: '#ffa9a0', brightGreen: '#9adbb9', brightYellow: '#f8cd8a', brightBlue: '#a5cbf0', brightMagenta: '#e4bbe1', brightCyan: '#b0dce9', brightWhite: '#f4f5f2' } }), fit = new FitAddon();
  const t = (term = { x, fit, id: null });
  x.loadAddon(fit); x.open(box); fit.fit();
  t.id = await rpc('term.open', { spec: st.spec, cols: x.cols, rows: x.rows });
  if (term !== t) return rpc('term.close', { id: t.id });
  x.onData((data) => rpc('term.write', { id: t.id, data }).catch(() => {}));
  x.onResize(({ cols, rows }) => rpc('term.resize', { id: t.id, cols, rows }).catch(() => {}));
  if (!touch) x.focus();
}
new ResizeObserver(() => { if (tab === 'term') term?.fit.fit(); }).observe($('term-box'));
async function drawDiff() {
  const g = await rpc('git', { spec: st.spec }), box = $('p-diff');
  if (!g.repo) return box.replaceChildren(h('.empty', {}, 'В этой папке нет репозитория Git, поэтому сравнивать не с чем.'));
  if (!g.files.length) return box.replaceChildren(h('.empty', {}, h('span', { html: robot('happy') }), `Изменений нет. Ветка ${g.branch}.`));
  st.changes = new Map(g.files.map((f) => [f.path, f.status])); drawMarks();
  const list = parseDiff(g.diff), all = [...list, ...g.files.filter((f) => !list.some((d) => d.path === f.path)).map((f) => ({ path: f.path, fresh: f.status === '??', plus: 0, minus: 0, hunks: [] }))];
  const total = all.reduce((r, f) => [r[0] + f.plus, r[1] + f.minus], [0, 0]), num = (a, b) => (a || b) > 0 && h('span.num', {}, a > 0 && h('i', {}, `+${a}`), b > 0 && h('s', {}, `−${b}`));
  let shown = 0;
  box.replaceChildren(h('.dhead', {}, h('b', {}, some(all.length, 'файл изменён', 'файла изменено', 'файлов изменено')), h('small', {}, `Ветка ${g.branch}`), all.length > 1 && num(...total)),
    ...all.map((f) => {
      const count = f.hunks.reduce((k, x) => k + x.lines.length, 0), body = h('.dbody');
      shown += count;
      const gone = f.note === 'Файл удалён' || f.note === 'Двоичный файл', show = guard(async (e) => { e.preventDefault(); e.stopPropagation(); if (gone) return; await openFile(f.path); tab = 'files'; drawPanel(); });
      const d = h('details.fcard', { open: count > 0 && (folded.has(f.path) ? !folded.get(f.path) : shown < 1500) },
        h('summary', { onclick: count ? null : show }, h('span.tile', { html: icon(kind(base(f.path))) }), h('div', {}, h('b', {}, base(f.path)), h('small', {}, f.note || (f.fresh ? 'Новый файл' : f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : where(st.spec)))), num(f.plus, f.minus),
          !gone && h('button.icon', { html: icon('open'), title: 'Открыть файл', 'aria-label': `Открыть ${f.path}`, onclick: show })), body);
      const fill = () => { if (d.open && !body.children.length) body.append(...hunks(f)); };
      d.addEventListener('toggle', () => { folded.set(f.path, !d.open); fill(); }); fill();
      return d;
    }));
}
const folded = new Map();
function hunks(f) {
  const out = [], nodes = [];
  f.hunks.slice(0, 400).forEach((x, k) => {
    if (k || x.from > 1) nodes.push(h('.skip', {}, `Строка ${x.from}`));
    const pre = h('pre');
    x.lines.slice(0, 3000).forEach(([cls, no, text], i) => {
      const el = h('span'); out.push([el, text, pairOf(x.lines, i)]);
      pre.append(h('span.l' + (cls ? '.' + cls : '.same'), { 'data-s': cls === 'add' ? '+' : cls === 'del' ? '−' : '', 'data-n': no }, el));
    });
    nodes.push(pre);
  });
  withLang(out.length < 1500 && LanguageDescription.matchFilename(languages, base(f.path)), (lang) => { for (const [el, text, marks] of out) paint(el, text, lang, marks); });
  return nodes;
}
// Если подряд убрано и добавлено поровну строк, это одни и те же строки до и после: сравниваем их попарно.
function pairOf(all, i) {
  const cls = all[i][0]; if (!cls) return [];
  let from = i, to = i; while (all[from - 1]?.[0]) from--; while (all[to + 1]?.[0]) to++;
  const run = all.slice(from, to + 1), del = run.filter((x) => x[0] === 'del'), add = run.filter((x) => x[0] === 'add');
  if (del.length !== add.length || run.length > 200) return [];
  const mine = cls === 'del' ? del : add, other = cls === 'del' ? add : del;
  return changes(all[i][2], other[mine.indexOf(all[i])][2]);
}

/* Окна */
const dlg = $('dlg'); dlg.tabIndex = -1; dlg.autofocus = touch; // на телефоне окно не должно сразу вызывать клавиатуру
dlg.onclick = (e) => { if (e.target === dlg && e.clientY < dlg.getBoundingClientRect().top) dlg.close(); };
function box(...kids) { drawState(); dlg.replaceChildren(...kids.flat(3).filter(Boolean)); if (!dlg.open) dlg.showModal(); }
const closeBtn = (t = 'Закрыть') => h('button.btn', { type: 'button', onclick: () => dlg.close() }, t);
function confirmBox(title, text, yes, extra) {
  return new Promise((res) => {
    let ok = false;
    box(h('h2', {}, title), h('p', {}, text), extra, h('.foot', {}, closeBtn('Отмена'), h('button.btn.main', { onclick: () => { ok = true; dlg.close(); } }, yes)));
    dlg.addEventListener('close', () => res(ok), { once: true });
  });
}
const field = (name, props = {}) => { const input = h(props.tag || 'input', props); return { input, el: h('label', {}, name, input) }; };

// Подключается к серверу, по пути спрашивая про незнакомый ключ и пароль.
async function withSsh(spec, secret, fn) {
  try { return await fn(secret); }
  catch (e) {
    if (e.code === 'unknown-host') {
      if (!await confirmBox('Доверять этому серверу?', `Первое подключение к ${e.data.host}. Сверьте отпечаток ключа с тем, что выдал хостинг или администратор.`, 'Доверять', h('.fp', {}, e.data.fingerprint))) throw new Error('Подключение отменено');
      await rpc('ssh.trust', e.data); return withSsh(spec, secret, fn);
    }
    if (e.code === 'need-auth' && !secret?.asked) {
      const pw = field('Пароль', { type: 'password', autocomplete: 'off' }), ph = field('Пароль от ключа', { type: 'password', autocomplete: 'off' });
      if (!await confirmBox(`Вход на ${spec.host}`, `${e.message}. Пароль не сохраняется на диск.`, 'Войти', spec.keyPath ? ph.el : pw.el)) throw new Error('Подключение отменено');
      return withSsh(spec, { asked: true, password: pw.input.value, passphrase: ph.input.value }, fn);
    }
    throw e;
  }
}
async function openProject(spec, secret) {
  if (JSON.stringify(st.spec) === JSON.stringify(spec)) return;
  const r = await withSsh(spec, secret, (s) => rpc('project.open', { spec, secret: s }));
  if (term?.id) rpc('term.close', { id: term.id }).catch(() => {});
  term = null; editor?.destroy(); editor = null; file = null; $('p-files').className = ''; openDirs.clear(); openDirs.add('.');
  for (const x of ['term-box', 'tree', 'code', 'filebar', 'p-diff']) $(x).replaceChildren();
  st.spec = r.spec; st.recent = r.recent; st.changes = new Map(); drawMarks(); loadChanges();
}
function projectBox(type = 'local') {
  const bad = h('.bad'), body = h('div');
  const go = async (spec, secret) => { try { await openProject(spec, secret); dlg.close(); draw(); if (!touch) $('input').focus(); } catch (e) { projectBox(type); dlg.querySelector('.bad').textContent = e.message; } };
  const seg = h('.seg', {}, [['local', 'Этот компьютер'], ['ssh', 'Сервер по SSH']].map(([id, t]) => h('button' + (id === type ? '.on' : ''), { onclick: () => projectBox(id) }, t)));
  const recent = st.recent.filter((r) => r.type === type);
  const rec = recent.length ? [h('label', {}, 'Недавние'), h('.pick', {}, recent.map((r) => h('button', { onclick: () => go(r) }, h('span', {}, r.path), r.type === 'ssh' && h('small', {}, `${r.user}@${r.host}`))))] : [];
  const browser = async (spec, secret) => {
    try {
      const r = await rpc('browse', { spec, secret }), nav = (path) => browser({ ...spec, path }, secret), path = field('Папка', { value: r.path });
      path.input.onkeydown = (e) => { if (e.key === 'Enter') nav(path.input.value); };
      body.replaceChildren(path.el, h('.pick', {}, r.parent !== r.path && h('button', { onclick: () => nav(r.parent) }, 'На уровень выше'), r.dirs.map((d) => h('button', { onclick: () => nav(r.path.replace(/[\\/]$/, '') + (r.path.includes('\\') ? '\\' : '/') + d) }, d))),
        h('.foot', {}, closeBtn('Отмена'), h('button.btn.main', { onclick: () => go({ ...spec, path: path.input.value }, secret) }, 'Открыть эту папку')));
      bad.textContent = '';
    } catch (e) { bad.textContent = e.message; }
  };
  box(h('h2', {}, 'Открыть проект'), seg, rec, body, bad);
  if (type === 'local') return browser({ type: 'local' });
  const f = { host: field('Адрес сервера', { placeholder: 'example.com' }), port: field('Порт', { type: 'number', value: 22 }), user: field('Пользователь', { placeholder: 'deploy' }), keyPath: field('Файл ключа', { placeholder: '~/.ssh/id_ed25519' }), password: field('Пароль', { type: 'password', autocomplete: 'off' }) };
  body.replaceChildren(h('.two', {}, f.host.el, f.port.el, f.user.el, f.keyPath.el), f.password.el, h('p', {}, 'Нужен ключ или пароль. Если оставить оба поля пустыми, используется SSH-агент. Пароль на диск не сохраняется.'),
    h('.foot', {}, closeBtn('Отмена'), h('button.btn.main', { onclick: async () => {
      const spec = { type: 'ssh', host: f.host.input.value.trim(), port: Number(f.port.input.value) || 22, user: f.user.input.value.trim(), ...(f.keyPath.input.value.trim() && { keyPath: f.keyPath.input.value.trim() }) };
      if (!spec.host || !spec.user) { bad.textContent = 'Укажите адрес и пользователя'; return; }
      bad.textContent = 'Подключаюсь…';
      try {
        let used = f.password.input.value ? { password: f.password.input.value } : {};
        await withSsh(spec, used, (s) => { used = s; return rpc('browse', { spec, secret: s }); });
        box(h('h2', {}, `Папка на ${spec.host}`), body, bad); await browser(spec, used);
      } catch (e) { projectBox('ssh'); dlg.querySelector('.bad').textContent = e.message; }
    } }, 'Подключиться')));
}
function optsBox() {
  const c = choice(), s = st.cur, go = h('span.go', { html: icon('right') });
  const row = (name, list, value, set) => { const f = field(name, { tag: 'select' }); f.input.append(...list.map(([v, t]) => h('option', { value: v }, t))); f.input.value = value; f.input.onchange = guard(() => set(f.input.value)); return f.el; };
  const link = (name, value, fn) => h('button', { onclick: fn }, h('span', {}, name), h('b', {}, value), go.cloneNode(true));
  box(h('h2', {}, 'Параметры'), h('.group', {}, link('Модель', c.model ? modelName(c.model) : 'Выбрать', $('model').onclick), !s && link('Проект', st.spec ? where(st.spec) : 'Открыть', () => projectBox(st.spec?.type)),
    row('Права', MODES, c.mode, async (v) => { $('mode').value = v; await $('mode').onchange(); if (dlg.open || v === 'auto') optsBox(); }), row('Глубина', EFFORT, c.effort || '', (v) => setChoice({ effort: v }))),
    $('usage').textContent && h('.group', {}, h('.line', {}, h('span', {}, 'Расход'), h('b', {}, $('usage').textContent.replace(' за сессию', ''))), h('.line.fine', {}, $('usage').title)),
    s && h('.group', {}, h('button.danger', { onclick: guard(() => removeSession(s)) }, h('span', {}, 'Удалить сессию'), h('span', { html: icon('trash') }))),
    h('.foot', {}, h('button.btn.main', { onclick: () => dlg.close() }, 'Готово')));
}
function modelsBox() {
  const linked = (p) => p.hasKey || (p.id === 'custom' && !!p.url), on = st.providers.filter(linked), rest = st.providers.filter((p) => !linked(p));
  const drop = (p) => bin(`ключ ${p.name}`, async () => { Object.assign(st, await rpc('provider.save', { id: p.id, key: '' })); modelsBox(); });
  const row = (p, edit) => {
    if (p.hasKey && !p.editable && edit !== true) {
      const el = h('.rowi.list', {}, h('div', {}, h('b', {}, p.name), h('small.yes', {}, h('span', { html: icon('check') }), 'Ключ сохранён')), h('button.btn', { onclick: () => { const n = row(p, true); el.replaceWith(n); n.querySelector('input').focus(); } }, 'Заменить'), drop(p));
      return el;
    }
    const input = h('input', { type: p.editable ? 'text' : 'password', placeholder: p.editable ? 'http://адрес:порт/v1' : p.hasKey ? 'Новый ключ' : 'Вставьте ключ', value: p.editable ? p.url : '', autocomplete: 'off', 'aria-label': p.name });
    const key = p.id === 'custom' && h('input', { type: 'password', placeholder: p.hasKey ? 'Ключ сохранён' : 'Ключ, если нужен', autocomplete: 'off', 'aria-label': 'Ключ своего сервера' });
    const save = guard(async () => { const v = input.value.trim(); if (!p.editable && !v) return; Object.assign(st, await rpc('provider.save', p.editable ? { id: p.id, url: v, ...(key?.value && { key: key.value }) } : { id: p.id, key: v })); lists.delete(p.id); modelsBox(); drawLog(); });
    return h('.rowi', {}, h('div', {}, h('b', {}, p.name), h('small', {}, p.page ? h('a', { href: p.page, target: '_blank', rel: 'noopener' }, 'Где взять ключ') : p.id === 'ollama' ? 'Модели на своём компьютере, бесплатно' : 'Любой сервер с API в формате OpenAI'), input, key), h('button.btn', { onclick: save }, 'Сохранить'));
  };
  box(h('h2', {}, 'Модели'), h('p', {}, 'Ключи хранятся только на этом компьютере. Платите напрямую сервису, по его ценам.'),
    on.map((p) => row(p)), on.length ? h('details.more', {}, h('summary', {}, 'Другие сервисы'), rest.map((p) => row(p))) : rest.map((p) => row(p)),
    h('.foot', {}, closeBtn(), h('button.btn.main', { onclick: () => modelBox() }, 'Выбрать модель')));
}
const lists = new Map();
async function modelBox(pid) {
  const ready = st.providers.filter((p) => p.ready);
  pid ??= ready.find((p) => p.id === choice().provider)?.id || ready[0]?.id;
  const pick = h('.pick'), find = h('input', { type: 'search', placeholder: 'Название модели', 'aria-label': 'Название модели' });
  const show = () => {
    const all = lists.get(pid) || [], q = find.value.toLowerCase(), c = choice();
    const price = (x) => (x < 1 ? x.toFixed(2) : x.toFixed(x % 1 ? 2 : 0));
    const hit = all.filter((m) => (m.name + m.id).toLowerCase().includes(q)).slice(0, 300);
    pick.replaceChildren(...(hit.length ? hit.map((m) => h('button' + (m.id === c.model && pid === c.provider ? '.on' : ''), { onclick: guard(async () => { await setChoice({ provider: pid, model: m.id }); dlg.close(); drawLog(); }) }, h('span', {}, m.name), m.price && h('small', {}, `$${price(m.price.input)} вход, $${price(m.price.output)} выход`), h('span.tick', { html: icon('check') }))) : [h('.empty', {}, 'Нет подходящих моделей')]));
  };
  find.oninput = show;
  box(h('h2', {}, 'Модель'), h('p', {}, 'Список приходит от самого сервиса. Цена, если она известна, указана за миллион токенов.'), h('.seg', {}, ready.map((p) => h('button' + (p.id === pid ? '.on' : ''), { onclick: () => modelBox(p.id) }, p.name))), h('label', {}, find), pick,
    h('.foot', {}, h('button.btn', { onclick: modelsBox }, 'Ключи и сервисы'), closeBtn()));
  if (!lists.has(pid)) {
    pick.replaceChildren(h('.empty', {}, 'Загружаю список…'));
    try { lists.set(pid, await rpc('models.list', { provider: pid })); } catch (e) { return pick.replaceChildren(h('.empty', {}, e.message)); }
  }
  show();
}
function pluginsBox(add = !st.plugins.length) {
  const name = field('Название', { placeholder: 'files' }), cmd = field('Команда запуска', { placeholder: 'npx -y пакет аргумент' }), bad = h('.bad');
  const save = async (p) => { bad.textContent = 'Запускаю…'; try { Object.assign(st, await rpc('plugin.save', p)); pluginsBox(); } catch (e) { bad.textContent = `Не получилось: ${e.message}`; } };
  const split = (s) => (s.match(/"[^"]*"|'[^']*'|\S+/g) || []).map((x) => x.replace(/^(["'])(.*)\1$/, '$2'));
  box(h('h2', {}, 'Плагины'), h('p', {}, 'Серверы MCP дают агенту новые инструменты. Плагин запускается как программа с вашими правами, ставьте только те, которым доверяете. Изменения действуют в новых сессиях.'),
    st.plugins.map((p) => h('.rowi.list', {}, h('div', {}, h('b', {}, p.name), h('small', {}, [p.command, ...p.args].join(' '))), toggle(p.name, p.enabled, () => save({ ...p, enabled: !p.enabled })), bin(p.name, async () => { Object.assign(st, await rpc('plugin.delete', { id: p.id })); pluginsBox(); }))),
    add && [name.el, cmd.el], bad, h('.foot', {}, closeBtn(), h('button.btn.main', { onclick: () => { if (!add) return pluginsBox(true); const [command, ...args] = split(cmd.input.value); save({ name: name.input.value, command, args }); } }, add ? 'Добавить' : 'Новый плагин')));
}
// Бот в Telegram: ключ из @BotFather, затем одноразовая ссылка, по которой бот узнаёт хозяина.
async function telegramBox(quiet) {
  let t = st.telegram || {};
  if (!quiet && t.on && !t.owner) { Object.assign(st, await rpc('telegram.invite').catch(() => ({}))); t = st.telegram; }
  const bad = h('.bad', {}, t.error || ''), key = h('input', { type: 'password', placeholder: '123456789:AAE…', autocomplete: 'off', 'aria-label': 'Ключ бота' });
  const off = async () => { if (await confirmBox('Отключить бота?', 'Он перестанет отвечать, а ключ и список людей удалятся с этого компьютера. Сессии останутся.', 'Отключить')) { Object.assign(st, await rpc('telegram.off')); admin.draw(); } telegramBox(); };
  const save = async () => { bad.textContent = 'Подключаю…'; try { Object.assign(st, await rpc('telegram.save', { token: key.value })); drawState(); telegramBox(true); } catch (e) { bad.textContent = e.message; } };
  const step = (n, ...text) => h('.step', {}, h('i', {}, n), h('div', {}, ...text)), out = (href, text) => h('a', { href, target: '_blank', rel: 'noopener' }, text);
  if (!t.on) return box(h('h2.tg', {}, 'Telegram'), h('p', {}, 'Ставьте задачи с телефона. Бот пришлёт ответ и спросит разрешение на каждую правку.'),
    h('.group.steps', {}, step(1, 'Откройте ', out('https://t.me/BotFather', '@BotFather'), ' и отправьте ему /newbot'), step(2, 'Придумайте боту имя'), step(3, 'Скопируйте сюда ключ, который он пришлёт')), h('label', {}, 'Ключ бота', key), bad,
    h('.foot', {}, closeBtn('Отмена'), h('button.btn.main', { onclick: save }, 'Подключить')));
  if (t.owner) return box(h('h2.tg', {}, 'Telegram'), h('.rowi.list', {}, h('span', { html: robot(t.error ? 'error' : 'happy'), style: 'width:44px' }), h('div', {}, h('b', {}, t.username ? `@${t.username}` : 'Бот'), h('small', {}, `Владелец: ${t.owner}`)), !t.fixed && bin('бота', off)), bad,
    h('p', {}, 'Бот отвечает, пока Verf запущен на этом компьютере. Переписка и фрагменты кода проходят через серверы Telegram.'), h('.foot', {}, closeBtn(), t.username && h('a.btn.main', { href: `https://t.me/${t.username}`, target: '_blank', rel: 'noopener' }, 'Открыть бота')));
  let code = null;
  if (t.link) code = h('.qr', { html: qr(t.link) });
  box(h('h2.tg', {}, 'Остался один шаг'), h('p', {}, 'Наведите камеру телефона на код и нажмите в Telegram «Начать». Бот запомнит вас как владельца. Другие смогут писать ему только по вашему приглашению.'), code || (!t.error && h('.empty', {}, 'Связываюсь с Telegram…')), bad,
    t.link && h('p.fine', {}, 'Код действует 15 минут и только один раз. Никому его не показывайте.'), h('.foot', {}, !t.fixed && h('button.btn', { onclick: off }, 'Отключить'), t.link ? h('a.btn.main', { href: t.link, target: '_blank', rel: 'noopener' }, 'Открыть здесь') : closeBtn()));
}
const toggle = (name, on, fn) => h('input.sw', { type: 'checkbox', checked: on, 'aria-label': `Включить «${name}»`, onchange: fn });
const bin = (name, fn) => h('button.icon', { html: icon('trash'), title: 'Удалить', 'aria-label': `Удалить «${name}»`, onclick: guard(fn) });
const DAYS = [[1, 'пн'], [2, 'вт'], [3, 'ср'], [4, 'чт'], [5, 'пт'], [6, 'сб'], [0, 'вс']];
function scheduleBox(add = !st.schedule.length) {
  const name = field('Название', { placeholder: 'Утренняя проверка' }), prompt = field('Задание', { tag: 'textarea', rows: 3 }), time = field('Время', { type: 'time', value: '09:00' }), mode = field('Права агента', { tag: 'select' }), bad = h('.bad');
  mode.input.append(...MODES.map(([v, t]) => h('option', { value: v }, t))); mode.input.value = 'edits';
  const days = DAYS.map(([d, t]) => h('label', {}, h('input', { type: 'checkbox', value: d, checked: d > 0 && d < 6 }), t));
  const save = async (t) => { try { Object.assign(st, await rpc('task.save', t)); scheduleBox(); } catch (e) { bad.textContent = e.message; } };
  const { provider, model, effort } = choice();
  box(h('h2', {}, 'Расписание'), h('p', {}, 'Задания выполняются, пока Verf запущен. Действия, на которые нужны права, ждут вашего решения в сессии.'),
    st.schedule.map((t) => h('.rowi.list', {}, h('div', {}, h('b', {}, t.name), h('small', {}, `${t.at ? `Один раз, ${new Date(t.at).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}` : `${t.time}, ${DAYS.filter(([d]) => t.days.includes(d)).map((d) => d[1]).join(' ')}`}. ${where(t.workspace)}, ${modelName(t.model)}`)), toggle(t.name, t.enabled, () => save({ ...t, enabled: !t.enabled })), bin(t.name, async () => { Object.assign(st, await rpc('task.delete', { id: t.id })); scheduleBox(); }))),
    add && [name.el, prompt.el, h('.two', {}, time.el, mode.el), h('.days', {}, days), h('p', {}, st.spec && model ? `Проект ${where(st.spec)}, модель ${modelName(model)}` : 'Сначала откройте проект и выберите модель.')], bad,
    h('.foot', {}, closeBtn(), h('button.btn.main', { onclick: () => (!add ? scheduleBox(true) : save({ name: name.input.value, prompt: prompt.input.value, time: time.input.value, mode: mode.input.value, days: days.map((d) => d.querySelector('input')).filter((i) => i.checked).map((i) => Number(i.value)), workspace: st.spec, provider, model, effort, enabled: true })) }, add ? 'Добавить' : 'Новое задание')));
}

/* Запуск */
const admin = adminPage({ st, el: $('admin'), h, rpc, guard, box, closeBtn, confirmBox, openSession, connect: () => telegramBox() });
$('shut').innerHTML = icon('x'); $('shut').onclick = () => showAdmin(false);
for (const [id, ic, t, fn] of [['new', 'plus', 'Новая сессия', newSession], ['nav-admin', 'bars', 'Админ-панель', () => showAdmin(true)], ['nav-telegram', 'plane', 'Telegram', () => telegramBox()], ['nav-schedule', 'clock', 'Расписание', scheduleBox], ['nav-plugins', 'plug', 'Плагины', pluginsBox], ['nav-models', 'chip', 'Модели', modelsBox]]) { $(id).replaceChildren(...label(ic, t), ...(id === 'new' ? [] : [h('small')])); $(id).onclick = () => { if (id !== 'nav-admin') $(id).classList.add('lit'); fn(); }; }
dlg.addEventListener('close', () => { for (const b of document.querySelectorAll('.lit')) b.classList.remove('lit'); });
const fold = (on) => { document.body.classList.toggle('wide', on); localStorage.wide = document.body.classList.contains('wide') ? 1 : ''; };
fold(!!localStorage.wide);
$('fold').innerHTML = $('menu').innerHTML = icon('side'); $('find-i').innerHTML = icon('search'); $('fold').onclick = () => fold(true);
$('menu').onclick = (e) => { e.stopPropagation(); if (narrow()) $('side').classList.toggle('on'); else fold(false); };
addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || dlg.open || e.target.closest?.('.xterm, .cm-editor')) return;
  if (e.code === 'KeyK') { e.preventDefault(); if (!narrow()) fold(false); $('find').focus(); }
  if (e.code === 'KeyB') { e.preventDefault(); fold(); }
});
if (localStorage.panel) $('panel').style.setProperty('--panel', localStorage.panel);
$('grip').onpointerdown = (e) => {
  e.preventDefault(); $('grip').setPointerCapture(e.pointerId);
  $('grip').onpointermove = (m) => { const w = $('work').getBoundingClientRect(), v = `${Math.min(75, Math.max(25, (100 * (w.right - m.clientX)) / w.width)).toFixed(1)}%`; $('panel').style.setProperty('--panel', v); localStorage.panel = v; };
  $('grip').onpointerup = () => { $('grip').onpointermove = null; };
};
document.querySelector('main').addEventListener('click', () => { $('side').className = ''; });
$('mode').append(...MODES.map(([v, t]) => h('option', { value: v }, t))); $('effort').append(...EFFORT.map(([v, t]) => h('option', { value: v }, t)));
$('mode').onchange = guard(async () => {
  const mode = $('mode').value;
  if (mode === 'auto' && !await confirmBox('Дать полный доступ?', 'Агент будет менять файлы и выполнять любые команды без вопросов. Включайте для проектов, которые не страшно потерять, или при наличии копии.', 'Дать доступ')) return drawBar();
  await setChoice({ mode });
});
$('effort').onchange = guard(() => setChoice({ effort: $('effort').value }));
$('opts').onclick = optsBox; $('sub').onclick = () => (st.cur ? optsBox() : projectBox(st.spec?.type)); $('new2').innerHTML = icon('plus'); $('new2').onclick = newSession;
$('project').onclick = () => projectBox(st.spec?.type); $('model').onclick = () => (st.providers.some((p) => p.ready && p.id !== 'ollama') ? modelBox() : modelsBox());
$('composer').onsubmit = (e) => { e.preventDefault(); guard(submit)(); };
$('input').oninput = grow;
$('input').onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !touch) { e.preventDefault(); if (!st.cur?.running) guard(submit)(); } };
let findTimer;
$('find').oninput = () => { clearTimeout(findTimer); findTimer = setTimeout(guard(async () => { const q = $('find').value.trim(); st.found = q ? new Set(await rpc('session.search', { q })) : null; drawSessions(); }), 200); };
DOMPurify.addHook('afterSanitizeAttributes', (n) => { if (n.tagName === 'A') { n.target = '_blank'; n.rel = 'noopener noreferrer'; } });
addEventListener('beforeunload', (e) => { if (file?.dirty) e.preventDefault(); });
for (const [t, data] of [['Esc', '\x1b'], ['Tab', '\t'], ['Ctrl C', '\x03'], ['↑', '\x1b[A'], ['↓', '\x1b[B'], ['←', '\x1b[D'], ['→', '\x1b[C']]) $('keys').append(h('button', { onpointerdown: (e) => e.preventDefault(), onclick: () => { if (term?.id) rpc('term.write', { id: term.id, data }).catch(() => {}); } }, t));
// Телефон: в чате поле ввода свёрнуто в строку и раскрывается по нажатию.
const wide = (on) => $('composer').classList.toggle('full', on);
$('input').addEventListener('focus', () => { wide(true); if (near()) requestAnimationFrame(() => { $('log').scrollTop = 1e9; }); });
$('log').addEventListener('pointerdown', () => { if (narrow() && !$('input').value.trim()) { wide(false); $('input').blur(); } });
// Жесты: окно закрывается движением вниз, меню движением влево.
function swipe(el, axis, sign, ok, done) {
  let from = null, by = 0;
  el.addEventListener('touchstart', (e) => { const t = e.touches[0]; from = narrow() && e.touches.length === 1 && ok(e) ? [t.clientX, t.clientY] : null; by = 0; }, { passive: true });
  el.addEventListener('touchmove', (e) => {
    if (!from) return;
    const t = e.touches[0], d = [t.clientX - from[0], t.clientY - from[1]], main = d[axis] * sign, side = Math.abs(d[1 - axis]);
    if (!by && (main < 8 || side > main)) { if (Math.max(Math.abs(main), side) > 8) from = null; return; }
    by = Math.max(1, main); el.style.transition = 'none'; el.style.transform = axis ? `translateY(${by}px)` : `translateX(${-by}px)`;
  }, { passive: true });
  const end = () => { if (by > 80) done(); if (by) { el.style.transition = by > 80 ? 'none' : 'transform .18s ease-out'; el.style.transform = ''; } from = null; by = 0; };
  el.addEventListener('touchend', end); el.addEventListener('touchcancel', () => { by = Math.min(by, 1); end(); });
}
swipe(dlg, 1, 1, (e) => dlg.scrollTop <= 0 && !e.target.closest('.pick, textarea, select'), () => dlg.close());
swipe($('side'), 0, -1, () => true, () => { $('side').className = ''; });
// Высота без экранной клавиатуры: iOS сам страницу не сжимает.
if (touch && window.visualViewport) {
  const vv = visualViewport, top = {};
  const fit = () => {
    top[innerWidth] = Math.max(top[innerWidth] || 0, vv.height);
    document.documentElement.style.setProperty('--vh', `${vv.height}px`);
    document.body.classList.toggle('kb', top[innerWidth] - vv.height > 120); scrollTo(0, 0);
  };
  vv.addEventListener('resize', fit); fit();
}
// Робот на стартовом экране следит за курсором, а когда вы пишете, смотрит на текст.
const look = (x, y) => { const e = document.querySelector('.hero .look'); if (!e) return; const r = e.getBoundingClientRect(), dx = x - r.left - r.width / 2, dy = y - r.top - r.height / 2, d = Math.hypot(dx, dy) || 1, k = Math.min(1, d / 160); e.style.transform = `translate(${(dx / d * 11 * k).toFixed(1)}px, ${(dy / d * 7 * k).toFixed(1)}px)`; };
if (!matchMedia('(prefers-reduced-motion: reduce)').matches) { addEventListener('pointermove', (e) => look(e.clientX, e.clientY), { passive: true }); $('input').addEventListener('input', () => { const r = $('input').getBoundingClientRect(); look(r.left + Math.min(r.width, $('input').value.length * 9), r.bottom); }); }
connect();
