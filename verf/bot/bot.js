// Бот Verf: ещё одно лицо того же агента. Говорит с сервером теми же вызовами, что и окно программы,
// а с Telegram через api(метод, поля). Ничего не знает о сети и диске, поэтому работает и в демо в браузере.
import { MODES, EFFORT, IDEAS, modelName, where, some, sizeOf, money, spent } from '../server/shared.js';
import { esc, markdown, details, steps, card, plain, chunks, LIMIT } from './text.js';
import { createScreens } from './screens.js';

export const COMMANDS = [['new', 'Новая сессия'], ['plan', 'Сначала план, потом правки'], ['sessions', 'Прошлые сессии'], ['stop', 'Остановить агента'], ['status', 'Что сейчас в работе'],
  ['changes', 'Что изменилось в проекте'], ['undo', 'Отменить правки агента'], ['git', 'Коммит, отправка и ветки'], ['files', 'Файлы проекта'], ['search', 'Найти текст или файл'], ['run', 'Выполнить команду'],
  ['later', 'Сделать позже'], ['schedule', 'Задачи по расписанию'], ['presets', 'Мои заготовки'], ['settings', 'Проект, модель и права'], ['notify', 'Уведомления'], ['admin', 'Люди, лимиты и расходы'], ['help', 'Что умеет бот']];
export const GUEST_COMMANDS = [['new', 'Новая сессия'], ['plan', 'Сначала план, потом правки'], ['sessions', 'Прошлые сессии'], ['stop', 'Остановить агента'], ['status', 'Что сейчас в работе'],
  ['changes', 'Что изменилось в проекте'], ['files', 'Файлы проекта'], ['search', 'Найти текст или файл'], ['presets', 'Мои заготовки'], ['settings', 'Проект и лимит'], ['notify', 'Уведомления'], ['help', 'Что умеет бот']];
const PAGE = 8, OLD = 600; // сообщения старше десяти минут сами не выполняются
const EDITS = new Set(['edit_file', 'write_file']);
const nameOf = (list, v) => list.find((x) => x[0] === (v || list[0][0]))?.[1];
const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s).toWellFormed();

// memory: { session, spec, sound, follow, presets, runs, msgs }, save() сохраняет её между запусками. download(файл) отдаёт байты присланного файла. guest: собеседник не владелец, решения за него принимает владелец.
export function createBot({ api, download, rpc, chat, memory = {}, save = () => {}, log = () => {}, pace = 1000, guest = false }) {
  /* Отправка. Сообщения уходят строго по очереди, поэтому порядок в чате всегда верный. */
  let tail = Promise.resolve(), waiting = 0;
  const out = (method, params, loud) => {
    waiting++; const hush = /^send(?!RichMessageDraft|ChatAction)/.test(method) && (memory.sound === 'off' || (memory.sound === 'ask' && !loud));
    const r = tail.then(() => api(method, { chat_id: chat, ...params, ...(hush && { disable_notification: true }) })).finally(() => { waiting--; });
    tail = r.catch(() => {}); return r;
  };
  const acts = new Map(); // код кнопки → действие. Коды случайные: угадать или подставить чужую кнопку нельзя.
  const button = (text, fn, style) => {
    const id = [...crypto.getRandomValues(new Uint8Array(12))].map((x) => x.toString(16).padStart(2, '0')).join('');
    acts.set(id, fn); if (acts.size > 3000) acts.delete(acts.keys().next().value);
    return { text: cut(text, 60), callback_data: id, ...(style && { style }) };
  };
  const keys = (rows) => (rows?.length ? { reply_markup: { inline_keyboard: rows.filter((r) => r.length) } } : {});
  const rich = (html, more) => ({ rich_message: { html, skip_entity_detection: true, ...more } });
  // Показывает сообщение; at меняет уже отправленное. Если разметка не принята, текст уходит простым.
  async function say(html, rows, { at, media, placeholder, loud } = {}) {
    const markup = placeholder ? { reply_markup: { force_reply: true, input_field_placeholder: placeholder } } : keys(rows);
    try { return await out(at ? 'editMessageText' : 'sendRichMessage', { ...(at && { message_id: at }), ...rich(html, media), ...markup }, loud); }
    catch (e) {
      if (/not modified/.test(e.message)) return null;
      if (e.code !== 400) throw e;
      log(`Telegram не принял разметку: ${e.message}`);
      const parts = chunks(plain(html)), send = (text, last, edit) => out(edit ? 'editMessageText' : 'sendMessage', { ...(edit && { message_id: at }), text, link_preview_options: { is_disabled: true }, ...(last && markup) }, loud);
      if (at) return send(parts[0], true, true);
      let m; for (const [i, t] of parts.entries()) m = await send(t, i === parts.length - 1);
      return m;
    }
  }
  const note = (text, rows) => say(`<p>${text}</p>`, rows);
  const ask = (html, placeholder, fn) => { expect = fn; return say(html, [], { placeholder }); };
  // Помнит, к какой сессии относится сообщение: ответ на него продолжает именно её.
  const tie = (m, id) => { if (m?.message_id) { memory.msgs = [...(memory.msgs || []), [m.message_id, id]].slice(-300); save(); } return m; };

  /* Выбор проекта, модели и прав */
  let choice = null, held = null, expect = null; // held: задача, которая ждёт выбора; expect: чего ждём следующим сообщением
  const state = async () => { const s = await rpc('state'); if (guest) { choice = null; if (!s.recent.some((r) => JSON.stringify(r) === JSON.stringify(memory.spec))) memory.spec = null; } choice ??= { mode: 'ask', effort: '', ...s.last }; memory.spec ??= s.recent[0] || null; if (memory.session && !s.sessions.some((x) => x.id === memory.session)) memory.session = null; return s; };
  const current = async () => { await state(); return memory.session ? rpc('session.get', { id: memory.session }) : null; };
  async function choose(p) {
    Object.assign(choice, p);
    if (memory.session) await rpc('session.update', { id: memory.session, ...p });
    // Полный доступ не запоминается: следующая сессия снова начнёт с вопросов.
    const keep = { ...p }; if (keep.mode === 'auto') delete keep.mode;
    await rpc('choice.save', keep);
  }
  const resume = async () => { if (held) { const t = held; held = null; await task(t.text, t); } };
  const pager = (list, page, at, draw) => {
    const pages = Math.ceil(list.length / PAGE), go = (n, t) => button(t, () => draw(at, n));
    return pages > 1 ? [[page > 0 && go(page - 1, '‹ Назад'), page < pages - 1 && go(page + 1, `Дальше ›`)].filter(Boolean)] : [];
  };

  const row = (n, v) => `<tr><td>${n}</td><td align="right"><b>${esc(v)}</b></td></tr>`;
  async function settings(at) {
    if (guest) {
      const { guest: g, last, recent } = await state();
      return say(`<h3>Параметры</h3><table>${row('Проект', memory.spec ? where(memory.spec) : 'не выбран')}${row('Сегодня', spent(g.today) + (g.limit === null ? '' : ` из ${money(g.limit)}`))}</table><p>${last.mode === 'edits' ? 'Правки агент вносит сразу, а команды сначала одобряет владелец.' : 'Каждую правку и команду сначала одобряет владелец.'}</p>`, [[...(recent.length > 1 ? [button('Сменить проект', projects)] : []), button('Уведомления', (m) => screens.notify(m))]], { at });
    }
    const s = await current(), c = s || choice;
    await say(`<h3>Параметры</h3><table>${row('Проект', memory.spec ? where(s?.workspace || memory.spec) : 'не выбран')}${row('Модель', c.model ? modelName(c.model) : 'не выбрана')}${row('Права', nameOf(MODES, c.mode))}${row('Глубина', nameOf(EFFORT, c.effort))}</table>`,
      [[button('Проект', projects), button('Модель', models)], [button('Права', modes), button('Глубина', depth)], [button('Уведомления', (m) => screens.notify(m))]], { at });
  }
  const back = (at) => [button('‹ К параметрам', () => settings(at))];
  async function modes(at) {
    const c = (await current()) || choice;
    const pick = (v) => async () => {
      if (v !== 'auto') { await choose({ mode: v }); return settings(at); }
      await say('<h3>Дать полный доступ?</h3><p>Агент будет менять файлы и выполнять любые команды без вопросов. Включайте для проектов, которые не страшно потерять, или при наличии копии.</p>',
        [[button('Отмена', () => modes(at)), button('Дать доступ', async () => { await choose({ mode: 'auto' }); await settings(at); }, 'danger')]], { at });
    };
    await say('<h3>Права агента</h3><p><b>Спрашивать обо всём</b>: каждая правка и команда ждут вашего решения.</p><p><b>Правки без вопросов</b>: спрашивает только про команды и плагины.</p><p><b>Полный доступ</b>: не спрашивает.</p>',
      [...MODES.map(([v, t]) => [button(t + (v === c.mode ? ' ✓' : ''), pick(v), v === c.mode ? 'primary' : undefined)]), back(at)], { at });
  }
  async function depth(at) {
    const c = (await current()) || choice, b = EFFORT.map(([v, t]) => button(t + (v === (c.effort || '') ? ' ✓' : ''), async () => { await choose({ effort: v }); await settings(at); }, v === (c.effort || '') ? 'primary' : undefined));
    await say('<h3>Глубина размышлений</h3><p>Чем глубже, тем лучше ответы на сложные задачи, но дольше и дороже.</p>', [b.slice(0, 2), b.slice(2, 4), b.slice(4), back(at)], { at });
  }
  async function models(at) {
    if (guest) { held = null; return note('Владелец ещё не подключил модель. Напишите ему, а потом повторите задачу.'); }
    const s = await state(), c = (await current()) || choice;
    // Ollama ключа не требует и поэтому всегда числится готовой: показываем её, только если она запущена.
    const alive = s.providers.some((p) => p.id === 'ollama' && p.ready) && await rpc('models.list', { provider: 'ollama' }).then((l) => l.length > 0, () => false);
    const ready = s.providers.filter((p) => p.ready && (p.id !== 'ollama' || alive));
    if (!ready.length) return say('<h3>Сначала подключите модель</h3><p>Ключ вводится только на компьютере: Verf, раздел «Модели». В чат его присылать не нужно.</p>', [], { at });
    if (ready.length === 1) return modelsOf(ready[0], at);
    await say('<h3>Чья модель?</h3>', [...ready.map((p) => [button(p.name + (p.id === c.provider ? ' ✓' : ''), (m) => modelsOf(p, m))]), ...(at ? [back(at)] : [])], { at });
  }
  async function modelsOf(p, at, page = 0, q = '') {
    const c = (await current()) || choice, all = (await rpc('models.list', { provider: p.id })).filter((m) => (m.name + m.id).toLowerCase().includes(q.toLowerCase()));
    const price = (x) => (x < 1 ? x.toFixed(2) : x.toFixed(x % 1 ? 2 : 0));
    const pick = (m) => async (msg) => { await choose({ provider: p.id, model: m.id }); if (!held) return settings(msg); await say(`<p>Модель: <b>${esc(m.name)}</b></p>`, [], { at: msg }); await resume(); };
    const rows = all.slice(page * PAGE, (page + 1) * PAGE).map((m) => { const on = m.id === c.model && p.id === c.provider; return [button(`${m.name}${on ? ' ✓' : m.price ? `  $${price(m.price.input)} / $${price(m.price.output)}` : ''}`, pick(m), on ? 'primary' : undefined)]; });
    const find = all.length > 20 && !q && [button('Найти по названию', () => ask('<p>Напишите часть названия модели.</p>', 'Например: coder', (t) => modelsOf(p, null, 0, t)))];
    await say(`<h3>${esc(p.name)}</h3><p>${all.length ? 'Цена указана за миллион токенов: на входе и на выходе.' : 'Нет подходящих моделей.'}</p>`, [...rows, ...pager(all, page, at, (m, n) => modelsOf(p, m, n, q)), ...(find ? [find] : []), ...(at ? [back(at)] : [])], { at });
  }
  async function open(spec, at) {
    const r = await rpc('project.open', { spec }); memory.spec = r.spec; memory.session = null; save();
    await say(`<h3>${esc(where(r.spec))}</h3>${guest ? '' : `<p><code>${esc(r.spec.path)}</code></p>`}<p>Проект открыт. ${held ? 'Берусь за задачу.' : 'Опишите, что сделать.'}</p>`, [], { at });
    await resume();
  }
  async function projects(at) {
    const s = await state(), same = (r) => JSON.stringify(r) === JSON.stringify(memory.spec);
    await say(`<h3>Проекты</h3><p>${s.recent.length ? 'Для другого проекта начнётся новая сессия.' : 'Выберите папку на компьютере, где запущен Verf.'}</p>`,
      [...s.recent.slice(0, PAGE).map((r) => [button(where(r) + (same(r) ? ' ✓' : ''), (m) => open(r, m), same(r) ? 'primary' : undefined)]), ...(guest ? [] : [[button('Другая папка', (m) => folder(m))]]), ...(at ? [back(at)] : [])], { at });
  }
  async function folder(at, path, page = 0) {
    const r = await rpc('browse', { spec: { type: 'local', path } }), sep = r.path.includes('\\') ? '\\' : '/', to = (d) => r.path.replace(/[\\/]$/, '') + sep + d;
    const dirs = r.dirs.slice(page * PAGE, (page + 1) * PAGE).map((d) => button(d, (m) => folder(m, to(d)))), rows = [];
    while (dirs.length) rows.push(dirs.splice(0, 2));
    await say(`<h3>Выберите папку</h3><p><code>${esc(r.path)}</code></p>`, [[button('Открыть эту папку', (m) => open({ type: 'local', path: r.path }, m), 'primary')], ...rows, ...pager(r.dirs, page, at, (m, n) => folder(m, path, n)), ...(r.parent !== r.path ? [[button('На уровень выше', (m) => folder(m, r.parent))]] : [])], { at });
  }

  /* Сессии */
  const ago = (t) => { const m = Math.max(0, Date.now() - t) / 6e4; return m < 1 ? 'сейчас' : m < 60 ? `${Math.floor(m)} мин назад` : m < 1440 ? `${Math.floor(m / 60)} ч назад` : new Date(t).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' }); };
  async function list(at, page = 0, q = '') {
    const s = await state();
    if (!s.sessions.length) return note('Сессий пока нет. Опишите первую задачу.');
    if (q) { const ids = await rpc('session.search', { q }); s.sessions = s.sessions.filter((x) => ids.includes(x.id)); if (!s.sessions.length) return note(`Ничего не нашлось: «${esc(cut(q, 60))}».`); }
    const mark = (x) => (x.waiting ? (guest ? 'Ждёт владельца: ' : 'Ждёт вас: ') : x.running ? 'Работает: ' : '') + (x.by ? `${cut(x.by, 14)}: ` : '');
    await say(`<h3>Сессии</h3><p>${some(s.sessions.length, 'сессия', 'сессии', 'сессий')}. Нажмите, чтобы продолжить.</p>`, [...s.sessions.slice(page * PAGE, (page + 1) * PAGE).map((x) => [button(mark(x) + x.title + (x.id === memory.session ? ' ✓' : ''), (m) => enter(x.id, m), x.waiting ? 'primary' : undefined)]), ...pager(s.sessions, page, at, (m, n) => list(m, n, q)), ...(q ? [[button('Все сессии', (m) => list(m))]] : s.sessions.length > 5 ? [[button('Найти', () => ask('<p>Что искать в переписке?</p>', 'Слово из разговора', (t) => list(undefined, 0, t)))]] : [])], { at });
  }
  async function enter(id, at) {
    const s = await rpc('session.get', { id }); memory.session = id; memory.spec = s.workspace; save();
    const last = s.log.findLast((i) => i.kind === 'text' && i.text), open = s.log.find((i) => i.status === 'ask'), body = last ? markdown(cut(last.text, 3000))[0] : '';
    tie(await say(`<h3>${esc(s.title)}</h3><p>${esc(where(s.workspace))}, ${ago(s.updated)}</p>${body ? `<hr/>${body}` : ''}`, [[button('Изменения', () => screens.diff()), button('Скачать', () => screens.exportLog(id))],
      [button('Переименовать', () => ask('<p>Новое название:</p>', cut(s.title, 60), async (t) => { await rpc('session.update', { id, title: cut(t.trim(), 80) }); await enter(id); })), ...(guest ? [] : [button('Удалить', (m) => remove(s, m))])]], { at }), id);
    if (open) { const r = live(s), old = r.tools.find((i) => i.id === open.id); if (!old) r.tools.push(open); await approve(r, old || open); }
    else if (s.running) draw(live(s));
  }
  const remove = (s, at) => say(`<h3>Удалить «${esc(s.title)}»?</h3><p>Переписка исчезнет, файлы проекта не изменятся.</p>`, [[button('Отмена', (m) => enter(s.id, m)), button('Удалить', async (m) => { await rpc('session.delete', { id: s.id }); if (memory.session === s.id) memory.session = null; save(); await list(m); }, 'danger')]], { at });
  async function fresh(at) { await state(); memory.session = null; held = expect = null; save(); await say(`<h3>Новая сессия</h3><p>${memory.spec ? `Проект <b>${esc(where(memory.spec))}</b>. Опишите задачу или выберите готовую.` : 'Опишите задачу или выберите готовую.'}</p>`, ideas(), { at }); }
  const ideas = () => {
    // Кнопки в два ряда узкие, длинные подписи Telegram обрежет.
    const names = ['Обзор проекта', 'Найти ошибку', 'Написать тесты', 'Проверить правки'];
    const b = IDEAS.map(([, title, hint, text], i) => button(names[i], async () => {
      if (!/[ ]$/.test(text)) { await say(`<blockquote>${esc(text)}</blockquote>`); return task(text); }
      await ask(`<p><b>${esc(title)}</b></p><p>${esc(hint)}.</p>`, hint, (t) => task(text + t));
    }));
    return [b.slice(0, 2), b.slice(2)];
  };

  /* Работа агента: пока он занят, в чате живёт черновик, в конце его сменяет готовый ответ. */
  const runs = new Map(); // id сессии → ход работы
  const queue = new Map(); // id сессии → сообщения, пришедшие во время работы
  let drafts = 0;
  function live(s) {
    let r = runs.get(s.id);
    if (!r) runs.set(s.id, r = { id: s.id, title: s.title, draft: ++drafts, items: [], tools: [], cards: new Map(), busy: '', last: '', at: 0, done: false });
    return r;
  }
  const mood = (r) => { const t = r.tools.at(-1); return t?.status === 'run' ? (t.name === 'run_command' ? 'Выполняю команду' : 'Работаю') : r.busy ? { write_file: 'Пишу файл', edit_file: 'Готовлю правку' }[r.busy] || 'Готовлю действие' : 'Думаю'; };
  function preview(r) {
    const text = r.items.filter((i) => i.kind === 'text' && i.text).map((i) => i.text).join('\n\n'), tail = r.tools.slice(-4).filter((i) => i.status !== 'ask');
    const answer = r.items.at(-1)?.kind === 'text' && !r.busy && tail.at(-1)?.status !== 'run';
    return (tail.length ? steps(tail) : '') + (text ? markdown(text.length > 9000 ? `…${text.slice(-9000)}` : text).at(-1) : '') + (answer && text ? '' : `<tg-thinking>${mood(r)}…</tg-thinking>`);
  }
  let noDrafts = false;
  function draw(r) {
    if (r.done || r.timer || r.id !== memory.session || r.waiting) return;
    r.timer = setTimeout(async () => {
      r.timer = null; if (r.done || r.waiting || runs.get(r.id) !== r) return;
      const html = preview(r);
      if (waiting || (html === r.last && Date.now() - r.at < 15_000)) return draw(r); // черновик живёт 30 секунд, поэтому его нужно обновлять
      r.last = html; r.at = Date.now();
      try { await out(...(noDrafts ? ['sendChatAction', { action: 'typing' }] : ['sendRichMessageDraft', { draft_id: r.draft, can_stop: true, keep_on_stop: true, ...rich(html) }])); }
      catch (e) { if (e.code === 400 || e.code === 404) noDrafts = true; log(`Черновик не показан: ${e.message}`); }
      draw(r);
    }, Math.max(pace - (Date.now() - r.at), pace / 2));
    r.timer.unref?.();
  }
  const story = (r) => { const t = r.items.filter((i) => i.kind === 'text' && i.text).map((i) => i.text).join('\n\n'); r.items = r.items.filter((i) => i.kind !== 'text'); return t; };
  const label = (r) => (r.id === memory.session ? '' : `<p><i>${esc(r.title)}</i></p>`);
  async function approve(r, i) {
    r.waiting = true;
    const own = { item: i, head: '', at: null }; r.cards.set(i.id, own);
    const text = story(r), parts = text ? markdown(text) : [], c = card(i), intro = parts.length && parts.at(-1).length + c.html.length < LIMIT ? parts.pop() : '';
    for (const p of parts) await say(p);
    own.head = label(r) + intro;
    if (guest) { const m = await say(`${own.head}${c.html}<p><i>Жду решения владельца, он уже получил запрос.</i></p>`); tie(m, r.id); own.at = m?.message_id; if (own.item.status !== 'ask') settle(own); return; }
    if (c.full) await out('sendDocument', { document: { file: c.full.name, text: c.full.text } }, true);
    const reply = (ok, more) => async () => { if (more) await rpc('session.update', { id: r.id, ...more }); await rpc('chat.answer', { call: i.id, ok }); };
    const s = EDITS.has(i.name) ? await rpc('session.get', { id: r.id }).catch(() => null) : null;
    const m = await say(own.head + c.html, [[button('Отклонить', reply(false)), button('Разрешить', reply(true), 'primary')], ...(s?.mode === 'ask' ? [[button('Разрешать все правки в сессии', reply(true, { mode: 'edits' }))]] : [])], { loud: true });
    tie(m, r.id);
    own.at = m?.message_id; if (own.item.status !== 'ask') settle(own);
  }
  // Гость ждёт разрешения. Владелец видит только сам запрос, а не всю чужую переписку.
  const asks = new Map();
  async function petition(e) {
    const own = { item: { status: 'ask' }, head: '', at: null }; asks.set(e.id, own); if (asks.size > 200) asks.delete(asks.keys().next().value);
    const s = await rpc('session.get', { id: e.session }), i = s.log.find((x) => x.id === e.id); if (!i) return;
    own.item = own.item.status === 'ask' ? i : { ...i, ...own.item }; own.head = `<p><b>${esc(e.by)}</b> просит разрешения. Проект: ${esc(where(s.workspace))}</p>`;
    const c = card(own.item), reply = (ok) => () => rpc('chat.answer', { call: e.id, ok });
    if (c.full) await out('sendDocument', { document: { file: c.full.name, text: c.full.text } });
    const m = await say(own.head + c.html, [[button('Отклонить', reply(false)), button('Разрешить', reply(true), 'primary')], [button('Открыть переписку', () => enter(s.id))]], { loud: true });
    own.at = m?.message_id; if (own.item.status !== 'ask') settle(own);
  }
  // Решение принято здесь или на компьютере: кнопки исчезают, в карточке появляется итог.
  function settle(own) {
    if (own.timer || !own.at) return;
    own.timer = setTimeout(() => { own.timer = null; say(own.head + card(own.item).html, [], { at: own.at }).catch((e) => log(e.message)); }, pace / 4);
  }
  async function finish(r, usage) {
    r.done = true; clearTimeout(r.timer); runs.delete(r.id); await r.sending; // файлы приходят раньше итога
    const bad = r.items.findLast((i) => i.kind === 'error'), notes = r.items.filter((i) => i.kind === 'note').map((i) => i.text), text = story(r), parts = text ? markdown(text) : [];
    const done = r.tools.filter((i) => i.status === 'ok' && EDITS.has(i.name)), size = done.reduce((n, i) => { const [a, b] = sizeOf(i); return [n[0] + a, n[1] + b]; }, [0, 0]), files = new Set(done.map((i) => i.input.path)).size;
    const work = r.tools.length ? details(some(r.tools.length, 'действие', 'действия', 'действий'), steps(r.tools.slice(-60))) : '';
    const end = `${notes.map((t) => `<p><i>${esc(t)}</i></p>`).join('')}${bad ? `<p><b>Не получилось.</b> ${esc(bad.text)}</p>` : ''}${usage?.cost >= 0.01 ? `<footer>Примерно $${usage.cost.toFixed(2)} за сессию</footer>` : ''}`;
    if (!parts.length && !end && !work) return;
    if (!parts.length || parts.at(-1).length + end.length + work.length > LIMIT) parts.push('');
    parts[0] = label(r) + parts[0]; parts[parts.length - 1] += work + end;
    const rows = r.id === memory.session ? [] : [[button('Ответить в этой сессии', () => enter(r.id))]];
    if (files) rows.push([button(`${some(files, 'файл', 'файла', 'файлов')}  +${size[0]}${size[1] ? ` −${size[1]}` : ''}`, () => screens.diff()), ...(guest ? [] : [button('Отменить правки', () => screens.undo(undefined, r.id))])]);
    if (bad || (notes.length && memory.session === r.id)) rows.push([button(bad ? 'Повторить' : 'Продолжить', async () => { memory.session = r.id; await task('Продолжай'); })]);
    if (plans.delete(r.id) && !bad) rows.unshift([button('Выполнить план', async () => { memory.session = r.id; await task('План подходит, выполняй.'); }, 'primary')]);
    for (const [i, p] of parts.entries()) tie(await say(p, i === parts.length - 1 ? rows : []), r.id);
  }

  // Какие сессии видны в чате: открытая здесь, начатая здесь и запущенная по расписанию. О работе за компьютером бот не пишет.
  const mine = new Set(), plans = new Set(); // plans: сессии, где агент сейчас составляет план
  function onEvent(e) {
    if (!e.session) return;
    let r = runs.get(e.session);
    if (e.type === 'patch' && asks.has(e.id)) { const own = asks.get(e.id); Object.assign(own.item, e.fields); settle(own); }
    else if (e.type === 'patch' && e.by && !r && e.fields.status === 'ask') return void petition(e).catch((err) => log(err.message));
    if (e.type === 'state' && e.running && !r) {
      if (e.session === memory.session || mine.has(e.session) || e.scheduled || (memory.follow && !e.by)) { r = live({ id: e.session, title: e.title }); draw(r); }
      return;
    }
    if (!r) return;
    if (e.title) r.title = e.title;
    if (e.type === 'item') {
      r.busy = '';
      if (e.item.kind === 'tool') r.tools.push(e.item); else if (e.item.kind !== 'user' && e.item.kind !== 'thinking') r.items.push(e.item);
    } else if (e.type === 'delta') { const i = r.items.find((x) => x.id === e.id); if (i) i.text += e.text; }
    else if (e.type === 'drop') { r.items = r.items.filter((x) => x.id !== e.id); r.tools = r.tools.filter((x) => x.id !== e.id); }
    else if (e.type === 'busy') r.busy = e.tool;
    else if (e.type === 'file') return void (r.sending = Promise.resolve(r.sending).then(() => rpc('session.get', { id: r.id })).then((s) => screens.send(s.workspace, e.path, e.caption)).catch((err) => note(esc(err.message))));
    else if (e.type === 'patch') {
      const i = r.tools.find((x) => x.id === e.id) || r.cards.get(e.id)?.item; if (!i) return;
      Object.assign(i, e.fields);
      if (e.fields.status === 'ask') return void approve(r, i).catch((err) => log(err.message));
      if (r.cards.has(i.id)) { r.waiting = false; settle(r.cards.get(i.id)); }
    } else if (e.type === 'state' && !e.running) {
      const next = queue.get(r.id); queue.delete(r.id);
      return void finish(r, e.usage).catch((err) => log(err.message)).then(() => next && start(r.id, { text: next.map((x) => x.text).join('\n\n'), files: next.flatMap((x) => x.files), plan: next.every((x) => x.plan) }).catch((err) => note(esc(err.message))));
    }
    draw(r);
  }

  /* Админ-панель: то же, что в окне программы, но короче. Гостю эти вызовы закрыты на сервере. */
  const LIMITS = [0.5, 1, 3, 5, 10, null], perDay = (l) => (l === null ? 'Без лимита' : `${money(l)} в день`);
  async function admin(at, page = 0) {
    const a = await rpc('admin.get'), day = a.days.at(-1), month = { cost: a.days.reduce((n, d) => n + d.cost, 0), rough: a.days.some((d) => d.rough) };
    await say(`<h3>Админ-панель</h3><table>${row('Сегодня', spent(day))}${row('За 30 дней', spent(month))}${row('Задач сегодня', String(day.tasks))}${row('Людей', String(a.people.length))}</table>${month.rough ? '<p>Знак ≈ значит, что сервис не сообщает цену модели и расход посчитан примерно.</p>' : ''}${a.paused ? '<p><b>Доступ гостей на паузе.</b></p>' : a.people.length ? '' : '<p>Пригласите человека, и он сможет ставить задачи в ваших проектах. Разрешения всё равно даёте вы.</p>'}`,
      [...a.people.slice(page * PAGE, (page + 1) * PAGE).map((p) => [button(`${cut(p.name, 24)}  ${p.blocked ? 'доступ закрыт' : spent(p.today) + (p.limit === null ? '' : ` из ${money(p.limit)}`)}`, (m) => person(p.id, m))]), ...pager(a.people, page, at, admin),
        [button('Пригласить', (m) => invite(m), 'primary'), ...(a.people.length ? [button(a.paused ? 'Снять паузу' : 'Пауза для гостей', async (m) => { await rpc('admin.pause', { on: !a.paused }); await admin(m); })] : [])]], { at });
  }
  const toAdmin = () => [button('‹ К панели', (m) => admin(m))];
  async function person(id, at) {
    const p = (await rpc('admin.get')).people.find((x) => x.id === id); if (!p) return admin(at);
    const set = (f) => async (m) => { await rpc('admin.update', { id, ...f }); await person(id, m); };
    await say(`<h3>${esc(p.name)}</h3><table>${row('Проекты', p.projects.map(where).join(', '))}${row('Сегодня', spent(p.today))}${row('Лимит', perDay(p.limit))}${row('Всего', `${spent(p.total)}, ${some(p.total.tasks, 'задача', 'задачи', 'задач')}`)}${row('Правки', p.mode === 'edits' ? 'без вопросов' : 'с вашего разрешения')}</table>${p.blocked ? '<p><b>Доступ закрыт.</b></p>' : ''}`,
      [[button('Лимит', (m) => say(`<h3>Дневной лимит, ${esc(p.name)}</h3><p>Когда деньги закончатся, агент остановится до завтра.</p>`, [...[0, 2, 4].map((n) => LIMITS.slice(n, n + 2).map((l) => button(l === null ? 'Без лимита' : money(l), set({ limit: l }), l === p.limit ? 'primary' : undefined))), [button('‹ Назад', (x) => person(id, x))]], { at: m })), button(p.mode === 'edits' ? 'Спрашивать о правках' : 'Не спрашивать о правках', set({ mode: p.mode === 'edits' ? 'ask' : 'edits' }))],
        [p.blocked ? button('Открыть доступ', set({ blocked: false }), 'primary') : button('Закрыть доступ', set({ blocked: true }), 'danger'), button('Убрать из списка', (m) => say(`<h3>Убрать ${esc(p.name)}?</h3><p>Вернуться можно будет только по новому приглашению. Сессии останутся у вас.</p>`, [[button('Отмена', (x) => person(id, x)), button('Убрать', async (x) => { await rpc('admin.remove', { id }); await admin(x); }, 'danger')]], { at: m }))], toAdmin()], { at });
  }
  async function invite(at) {
    const { projects: list } = await rpc('admin.get');
    if (!list.length) return say('<h3>Сначала откройте проект</h3><p>Человек получает доступ к выбранному проекту, а у вас пока нет ни одного.</p>', [[button('Выбрать проект', projects, 'primary')], toAdmin()], { at });
    await say('<h3>К какому проекту дать доступ?</h3><p>Человек сможет прочитать в нём все файлы, даже файлы с ключами. Каждую правку и команду будете одобрять вы. Расход модели оплачиваете вы, лимит $1 в день, потом его можно изменить.</p>',
      [...list.slice(0, PAGE).map((spec) => [button(where(spec), async (m) => {
        const i = await rpc('admin.invite', { projects: [spec] });
        await say(`<h3>Приглашение в ${esc(where(spec))}</h3><p>Перешлите эту ссылку. Она действует сутки и только для одного человека.</p><pre>${esc(i.link)}</pre>`, [[button('Отменить приглашение', async (x) => { await rpc('admin.uninvite', { id: i.id }); await admin(x); })], toAdmin()], { at: m });
      })]), toAdmin()], { at });
  }

  /* Сообщения пользователя */
  const start = (id, { text, files, plan }) => { plans[plan ? 'add' : 'delete'](id); return rpc('chat.send', { id, text, plan, files: files.map((f) => f.id) }); };
  // files: присланные файлы. plan: сначала план, без правок и команд.
  async function task(text, { files = [], plan = false } = {}) {
    const s = await state(), c = (await current()) || choice, job = { text, files, plan };
    if (!memory.spec) { held = job; return projects(); }
    if (!c.model || !s.providers.some((p) => p.id === c.provider && p.ready)) { held = job; return models(); }
    if (!memory.session) { memory.session = (await rpc('session.create', { workspace: memory.spec, provider: c.provider, model: c.model, effort: c.effort, mode: c.mode, chat: true })).id; save(); }
    const id = memory.session; mine.add(id);
    if (runs.has(id) || s.sessions.find((x) => x.id === id)?.running) {
      if (!runs.has(id)) draw(live(await rpc('session.get', { id })));
      const q = queue.get(id) || []; q.push(job); queue.set(id, q);
      if (q.length === 1) await note(runs.get(id)?.waiting ? (guest ? 'Владелец ещё не ответил на запрос выше. Это сообщение прочитаю сразу после его ответа.' : 'Сначала решите, что делать с действием выше. Это сообщение прочитаю сразу после.') : 'Прочитаю, как только закончу. Остановить сейчас: /stop');
      return;
    }
    await start(id, job);
  }

  /* Голос, фото и файлы */
  let pocket = []; // файлы без пояснения: четверть часа ждут, пока человек напишет, что с ними делать
  const empty = () => { const all = pocket.filter((f) => Date.now() - f.at < 9e5); pocket = []; return all; };
  const dropPocket = (id) => { pocket = pocket.filter((f) => f.id !== id); };
  const speech = (m) => m.voice || m.video_note || m.audio, attached = (m) => m.photo?.at(-1) || m.document || m.video;
  async function listen(m) {
    const v = speech(m), name = m.audio?.file_name || (m.video_note ? 'note.mp4' : m.audio ? 'audio.mp3' : 'voice.ogg');
    await out('sendChatAction', { action: 'typing' }).catch(() => {});
    const text = await rpc('voice.text', { data: await download(v), name, mime: v.mime_type || (m.video_note ? 'video/mp4' : 'audio/ogg'), seconds: v.duration });
    await say(`<blockquote>${esc(cut(text, 3000))}</blockquote>`); return text;
  }
  async function pick(m) {
    const f = attached(m), data = await download(f), stamp = new Date(m.date * 1000).toISOString().slice(0, 19).replace(/[T:]/g, '-');
    return rpc('file.add', { name: f.file_name || (m.photo ? `photo-${stamp}-${m.message_id}.jpg` : `video-${stamp}.mp4`), data });
  }
  async function whatFor(files) {
    pocket.push(...files.map((f) => ({ ...f, at: Date.now() }))); const one = pocket.length === 1 && pocket[0];
    await say(`<p>${one ? `Получил <b>${esc(one.name)}</b>` : `Получил ${some(pocket.length, 'файл', 'файла', 'файлов')}`}. Напишите, что с ${one ? 'ним' : 'ними'} сделать${guest ? '.' : ', или выберите:'}</p>`, [[button('Показать агенту', () => { const all = pocket; pocket = []; if (all.length) return task(all.length > 1 ? 'Посмотри эти файлы.' : 'Посмотри этот файл.', { files: all }); }), ...(guest ? [] : files.length === 1 ? [button('В проект', (m) => { if (!pocket.some((f) => f.id === files[0].id)) return note('Этот файл уже использован. Пришлите его ещё раз.'); return screens.files(m, '.', 0, files[0]); })] : [])]]);
  }
  async function hello() {
    const s = await state(), ready = s.providers.some((p) => p.ready);
    await say(`<img src="tg://photo?id=hello"/><h2>Что построим сегодня?</h2><p>Опишите задачу текстом или голосом, можно приложить скриншот. Я прочитаю проект, внесу правки и запущу тесты, а перед каждым изменением спрошу разрешение${guest ? ' у владельца бота' : ''}.</p><p>${memory.spec ? `Проект <b>${esc(where(memory.spec))}</b>` : 'Проект не выбран'}${choice.model ? `, модель <b>${esc(modelName(choice.model))}</b>` : ''}.</p>`,
      !memory.spec ? [[button('Выбрать проект', () => projects(), 'primary')]] : !guest && (!ready || !choice.model) ? [[button('Выбрать модель', () => models(), 'primary')]] : ideas(), { media: { media: [{ id: 'hello', media: { type: 'photo', media: { file: 'hello.jpg' } } }] } });
  }
  async function stop() {
    const s = await current(); if (!s?.running) return note('Сейчас я ничего не делаю.');
    await rpc('chat.stop', { id: s.id });
  }
  const screens = createScreens({ say, note, button, out, rpc, memory, save, log, guest, page: PAGE, row, pager, ask, state, projects, models, task, enter, dropPocket, chosen: async () => { await state(); return (await current()) || choice; }, stopRun: (id) => rpc('chat.stop', { id }) });
  const planTask = (t) => (t ? task(t, { files: empty(), plan: true }) : ask('<p>Для чего составить план?</p>', 'Например: перевести проект на TypeScript', planTask));
  const RUN = {
    start: hello, help: screens.help, new: () => fresh(), sessions: (t) => list(undefined, 0, t), plan: planTask, stop, status: () => screens.status(), changes: () => screens.diff(), files: () => screens.files(), file: screens.file, search: (t) => screens.search(t),
    presets: () => screens.presets(), settings: () => settings(), notify: () => screens.notify(), project: () => projects(),
    ...(!guest && { undo: () => screens.undo(), git: () => screens.repo(), commit: (t) => screens.commit(undefined, t), push: () => screens.push(), branch: () => screens.branches(), run: screens.run, later: screens.later, schedule: (t) => (t ? screens.plan(t) : screens.schedule()), model: () => models(), admin: () => admin() }),
  };
  // Пользователь мог прислать текст с оформлением: собираем его в обычную строку.
  const flat = (x) => (typeof x === 'string' ? x : Array.isArray(x) ? x.map(flat).join('') : x && typeof x === 'object' ? ('text' in x ? flat(x.text) : '') + (x.blocks || x.items || []).map(flat).join('\n') : '');
  let part = null; // длинный текст и альбом Telegram делит на несколько сообщений
  async function onMessage(m, now) {
    let text = (m.text ?? m.caption ?? (m.rich_message ? m.rich_message.blocks.map(flat).join('\n') : '')).trim(), files = [];
    const voice = speech(m), file = !voice && attached(m);
    if (!text && !voice && !file) { if (!m.pinned_message) await note('Понимаю текст, голосовые, фото и файлы.'); return; }
    const cmd = !file && /^\/([a-z_]+)(?:@\w+)?(?:\s+([\s\S]*))?$/.exec(text);
    if (cmd) { expect = null; const fn = Object.hasOwn(RUN, cmd[1]) && RUN[cmd[1]]; return fn ? fn(cmd[2]?.trim() || undefined) : note('Такой команды нет. Список команд: /help'); }
    if (!now && Date.now() / 1000 - m.date > OLD) return say(`<p>Это сообщение пришло, пока Verf был выключен:</p><blockquote>${voice ? 'Голосовое сообщение' : esc(cut(text || m.document?.file_name || 'Фото', 300))}</blockquote>`, [[button('Выполнить сейчас', () => inTurn(() => onMessage(m, true)), 'primary')]]);
    // Ответ на сообщение другой сессии продолжает её.
    const past = memory.msgs?.find(([n]) => n === m.reply_to_message?.message_id)?.[1];
    if (past && past !== memory.session && !expect) { const s = await rpc('session.get', { id: past }).catch(() => null); if (s) { memory.session = past; memory.spec = s.workspace; save(); } }
    if (voice) text = [text, await listen(m)].filter(Boolean).join('\n\n');
    if (file) files = [await pick(m)];
    if (m.quote?.text) text = `${m.quote.text.replace(/^/gm, '> ')}\n\n${text}`;
    if (part || text.length > 3900 || m.media_group_id) {
      if (part) { clearTimeout(part.timer); part.text = [part.text, text].filter(Boolean).join('\n'); part.files.push(...files); } else part = { text, files };
      part.timer = setTimeout(() => { const p = part; part = null; inTurn(() => take(p.text, p.files)); }, pace); return;
    }
    await take(text, files);
  }
  const take = (text, files = []) => {
    if (!text) return whatFor(files);
    const fn = expect; expect = null;
    return fn && !files.length ? fn(text) : task(text, { files: [...empty(), ...files] });
  };
  // Сообщения обрабатываются по одному, чтобы два подряд не создали две сессии.
  let turn = Promise.resolve();
  const inTurn = (fn) => (turn = turn.then(fn).catch((e) => note(esc(e.message)).catch((x) => log(x.message))));
  async function onCallback(q) {
    const fn = acts.get(q.data); let text;
    // Ответ нужен сразу, иначе кнопка на телефоне крутится, пока загружается список.
    if (!fn) text = 'Эта кнопка устарела. Откройте нужный раздел через меню.';
    const quick = out('answerCallbackQuery', { callback_query_id: q.id, ...(text && { text }) }).catch(() => {});
    try { await fn?.(q.message?.message_id); } catch (e) { await note(esc(e.message)); }
    await quick;
  }
  return {
    onEvent, hello,
    // Короткое известие; id открывает карточку человека.
    tell: (html, id) => say(html, id ? [[button('Права и лимит', () => person(id))]] : []).catch((e) => log(e.message)),
    onUpdate(u) {
      if (u.message) return inTurn(() => onMessage(u.message));
      if (u.callback_query) return onCallback(u.callback_query).catch((e) => log(e.message));
      const r = [...runs.values()].find((x) => x.draft === u.stopped_message_generation?.draft_id);
      if (r) return rpc('chat.stop', { id: r.id }).catch((e) => log(e.message));
    },
    close() { for (const r of runs.values()) { r.done = true; clearTimeout(r.timer); } },
  };
}
