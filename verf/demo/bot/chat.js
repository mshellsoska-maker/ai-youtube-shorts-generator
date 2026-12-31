// Демо бота: настоящий код бота из папки bot, а вместо Telegram и сервера страница и выдуманный проект.
import { createBot, COMMANDS } from '../../bot/bot.js';

const $ = (id) => document.getElementById(id), log = $('log'), input = $('input');
const el = (tag, cls, ...kids) => { const e = document.createElement(tag); if (cls) e.className = cls; e.append(...kids); return e; };
const near = () => log.scrollHeight - log.scrollTop - log.clientHeight < 160, down = () => log.scrollTo({ top: 1e9, behavior: 'smooth' });
let id = 0, draft = null, bot; const user = { id: 1, first_name: 'Вы' }, chat = { id: 1, type: 'private' }, shown = new Map();

// Разметку собирает сам бот и экранирует в ней весь чужой текст, поэтому её можно вставить как есть.
function body(html) {
  const b = el('div', 'b'); b.innerHTML = html.replaceAll('tg://photo?id=hello', 'hello.jpg');
  for (const c of b.querySelectorAll('pre>code')) {
    const lang = /language-(\S+)/.exec(c.className)?.[1]; if (lang) c.parentElement.dataset.lang = lang;
    if (lang === 'diff') c.replaceChildren(...c.textContent.split('\n').flatMap((l, i) => [i ? '\n' : '', el('span', { '+': 'add', '-': 'del', '@': 'at' }[l[0]] || '', l)]));
  }
  for (const a of b.querySelectorAll('a')) { a.target = '_blank'; a.rel = 'noopener'; }
  for (const i of b.querySelectorAll('img')) { i.alt = 'Робот Verf'; i.onload = down; }
  for (const i of b.querySelectorAll('input')) i.disabled = true;
  return b;
}
function fill(box, mid, p, content) {
  const rows = p.reply_markup?.inline_keyboard || [];
  box.replaceChildren(content, ...(rows.length ? [el('div', 'k', ...rows.map((r) => el('div', '', ...r.map((k) => { const b = el('button', k.style || '', k.text); b.onclick = () => bot.onUpdate({ callback_query: { id: String(++id), from: user, message: { message_id: mid, chat }, data: k.callback_data } }); return b; }))))] : []));
  if (p.reply_markup?.force_reply) { input.placeholder = p.reply_markup.input_field_placeholder || 'Сообщение'; input.focus(); }
}
function put(p, content) { drop(); const mid = ++id, box = el('div', 'm'); shown.set(mid, box); fill(box, mid, p, content); log.append(box); down(); return { message_id: mid }; }
function drop() { draft?.remove(); draft = null; $('state').textContent = 'бот'; }
let timer; const toast = (t) => { $('toast').textContent = t; $('toast').className = 'on'; clearTimeout(timer); timer = setTimeout(() => { $('toast').className = ''; }, 3500); };
const text = (t) => el('div', 'b', t), chip = (name, size) => el('div', 'b file', el('i', '', name.split('.').pop().slice(0, 4)), el('div', '', name, el('small', '', `${Math.ceil(size / 1024)} КБ`)));

const methods = {
  sendRichMessage: (p) => put(p, body(p.rich_message.html)), sendMessage: (p) => put(p, text(p.text)),
  sendDocument: (p) => put(p, chip(p.document.file, (p.document.text ?? p.document.data).length)), sendPhoto: (p) => methods.sendDocument({ ...p, document: p.photo }),
  deleteMessage(p) { shown.get(p.message_id)?.remove(); return true; },
  editMessageText(p) { const box = shown.get(p.message_id), stay = near(); if (box) fill(box, p.message_id, p, p.rich_message ? body(p.rich_message.html) : text(p.text)); if (stay) down(); return { message_id: p.message_id }; },
  sendRichMessageDraft(p) {
    const stay = near(); $('state').textContent = 'печатает…';
    if (!draft) { const s = el('button', 'stop', 'Остановить'), d = p.draft_id; s.onclick = () => bot.onUpdate({ stopped_message_generation: { chat, draft_id: d } }); draft = el('div', 'm', el('div', 'b'), s); log.append(draft); }
    draft.firstChild.replaceWith(body(p.rich_message.html)); if (stay) down(); return true;
  },
  answerCallbackQuery: (p) => { if (p.text) toast(p.text); return true; },
};
const api = async (method, p) => { await new Promise((r) => setTimeout(r, 40)); return methods[method]?.(p) ?? true; };

const sock = new WebSocket('ws://demo/'), calls = new Map(); let n = 0;
// Содержимое файлов остаётся на странице, сценарию хватает названия и размера.
const rpc = async (method, params) => { if (method === 'file.add') { const { name, data } = params, kind = /\.(png|jpe?g|gif|webp)$/i.test(name) ? 'image' : 'text'; params = { name, size: data.length, kind }; } const r = await raw(method, params); return method === 'fs.bytes' ? new TextEncoder().encode(r) : r; };
const raw = (method, params) => new Promise((ok, no) => { calls.set(++n, { ok, no }); sock.send(JSON.stringify({ id: n, method, params })); });
sock.onmessage = (m) => { const d = JSON.parse(m.data); if (d.event) return bot.onEvent(d.event); const c = calls.get(d.id); calls.delete(d.id); if (d.error) c.no(Object.assign(new Error(d.error.message), { code: d.error.code })); else c.ok(d.result); };

function send(t) {
  if (!t.trim()) return;
  menu(false); input.value = ''; input.placeholder = 'Сообщение'; grow(); log.append(el('div', 'm me', text(t.trim()))); down();
  bot.onUpdate({ message: { message_id: ++id, from: user, chat, date: Date.now() / 1000, text: t.trim() } });
}
// Файл с этого устройства: показывается в переписке и никуда не уходит.
const given = new Map(), download = async (f) => given.get(f.file_id) || new Uint8Array();
$('clip').onclick = () => $('pick').click();
$('pick').onchange = async () => {
  const f = $('pick').files[0]; $('pick').value = ''; if (!f) return; if (f.size > 2e7) return toast('Файл больше 20 МБ, Telegram такой боту не отдаст');
  const data = new Uint8Array(await f.arrayBuffer()), file_id = `u${++id}`, caption = input.value.trim(), box = el('div', 'm me', chip(f.name, f.size)); given.set(file_id, data); if (caption) box.append(text(caption)); log.append(box); input.value = ''; grow(); down();
  bot.onUpdate({ message: { message_id: ++id, from: user, chat, date: Date.now() / 1000, document: { file_id, file_name: f.name, file_size: f.size }, ...(caption && { caption }) } });
};
$('mic').onclick = () => {
  toast('Микрофон не включается: это заготовленная запись'); log.append(el('div', 'm me', el('div', 'b voice', el('i', '', '▶'), el('span', '', ...[7, 12, 18, 9, 15, 22, 14, 8, 17, 20, 11, 6, 13, 19, 10, 7].map((h) => { const x = el('s'); x.style.height = `${h}px`; return x; })), '0:06'))); down();
  bot.onUpdate({ message: { message_id: ++id, from: user, chat, date: Date.now() / 1000, voice: { file_id: 'voice', duration: 6 } } });
};
const grow = () => { input.style.height = 'auto'; input.style.height = `${input.scrollHeight}px`; const on = !!input.value.trim(); $('go').hidden = !on; $('mic').hidden = on; };
const menu = (on) => { $('menu').hidden = !on; $('cmd').setAttribute('aria-expanded', on); };
$('menu').append(...COMMANDS.map(([c, t]) => { const b = el('button', '', el('b', '', `/${c}`), el('span', '', t)); b.onclick = () => send(`/${c}`); return b; }));
$('cmd').onclick = () => menu($('menu').hidden); log.onclick = () => menu(false);
input.oninput = grow; input.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !matchMedia('(pointer:coarse)').matches) { e.preventDefault(); send(input.value); } };
document.querySelector('form').onsubmit = (e) => { e.preventDefault(); send(input.value); };
sock.onopen = () => { bot = createBot({ api, download, rpc, chat: 1, pace: 160, log: console.error }); send('/start'); };
