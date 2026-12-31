// Ненастоящий Telegram для тестов. Проверяет запросы по правилам из документации Bot API 10.5 и запоминает, что видит человек.
import http from 'node:http';
import assert from 'node:assert/strict';

const TAGS = new Set('b i s u code pre a p br h1 h2 h3 h4 h5 h6 ul ol li input blockquote details summary table tr th td hr footer img tg-thinking'.split(' '));
const EMPTY = new Set(['br', 'hr', 'img', 'input']);
export function checkRich(m, draft) {
  assert.equal(['html', 'markdown', 'blocks'].filter((k) => m[k] !== undefined).length, 1);
  const open = []; let blocks = 0;
  for (const [, close, tag, attrs, self] of m.html.matchAll(/<(\/?)([a-z][\w-]*)((?:\s[^>]*?)?)(\/?)>/g)) {
    assert.ok(TAGS.has(tag), `тег ${tag}`);
    if (tag === 'tg-thinking') assert.ok(draft, 'tg-thinking только в черновике');
    if (tag === 'a') assert.match(attrs + close, /^\/$|href="(https?:|mailto:)/);
    if (tag === 'img') assert.match(attrs, /src="tg:\/\/photo\?id=hello"/);
    if (EMPTY.has(tag) || self) continue;
    if (close) assert.equal(open.pop(), tag, 'порядок тегов'); else { open.push(tag); if (/^(p|li|tr|pre|h\d|blockquote|details|table|ul|ol|footer)$/.test(tag)) blocks++; }
    assert.ok(open.length <= 16);
  }
  assert.deepEqual(open, []); assert.ok(blocks <= 500, `блоков ${blocks}`);
  const text = m.html.replace(/<[^>]*>/g, '');
  assert.ok(!/[<>]/.test(text), 'неэкранированные скобки'); assert.ok(!/&(?!(lt|gt|amp|quot|apos|nbsp|#\d+);)/.test(text), 'незнакомая сущность');
  assert.ok(text.length <= 32768, `длина ${text.length}`); assert.ok(text.trim() || m.html.includes('<img'), 'пустое сообщение');
}
export async function mockTelegram(token) {
  const queue = [], log = [], bad = [], chat = new Map(); let id = 100, update = 5000, wake = null, fail = null;
  const user = { id: 777, is_bot: false, first_name: 'Анна' }, room = { id: 777, type: 'private' }, rooms = new Set([777]);
  const store = new Map(); // присланные файлы: file_id → байты
  const methods = {
    getFile: (p) => { assert.ok(store.has(p.file_id)); return { file_id: p.file_id, file_path: `files/${p.file_id}` }; },
    sendPhoto: (p) => { assert.ok(p.photo.size > 0 && p.photo.size < 1e7); return put(p); },
    deleteMessage: (p) => { assert.ok(chat.delete(p.message_id)); return true; },
    getMe: () => ({ id: 42, is_bot: true, first_name: 'Verf', username: 'verf_test_bot' }),
    getMyDescription: () => ({ description: '' }), getUserProfilePhotos: () => ({ total_count: 0, photos: [] }),
    setMyDescription: () => true, setMyCommands: (p) => { for (const c of p.commands) assert.match(c.command, /^[a-z0-9_]{1,32}$/); return true; }, setMyProfilePhoto: (p) => { assert.equal(p.photo.type, 'static'); return true; }, sendChatAction: () => true,
    answerCallbackQuery: () => true,
    async getUpdates(p) {
      while (queue.length && queue[0].update_id < (p.offset || 0)) queue.shift();
      if (!queue.length) await new Promise((r) => { wake = r; setTimeout(r, Math.min(p.timeout * 1000, 3000)).unref(); });
      return queue.slice(0, 100);
    },
    sendMessage: (p) => { assert.ok(p.text.length <= 4096); return put(p); },
    sendRichMessage: (p) => { checkRich(p.rich_message); return put(p); },
    sendRichMessageDraft: (p) => { assert.ok(p.draft_id); checkRich(p.rich_message, true); return true; },
    sendDocument: (p) => { assert.ok(p.document.size > 0, 'пустой файл'); return put(p); },
    editMessageText: (p) => { assert.ok(chat.has(p.message_id)); if (p.rich_message) checkRich(p.rich_message); chat.set(p.message_id, { ...p }); return { message_id: p.message_id }; },
  };
  const put = (p) => { chat.set(++id, p); return { message_id: id, date: 0, chat: { id: p.chat_id, type: 'private' } }; };
  const srv = http.createServer(async (req, res) => {
    const m = new RegExp(`^/bot${token}/(\\w+)$`).exec(req.url), chunksIn = []; for await (const c of req) chunksIn.push(c);
    const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body)); };
    const get = new RegExp(`^/file/bot${token}/files/(\\w+)$`).exec(req.url); if (get) return res.end(store.get(get[1]));
    if (!m) return send(401, { ok: false, error_code: 401, description: 'Unauthorized' });
    let p; const raw = Buffer.concat(chunksIn);
    if ((req.headers['content-type'] || '').includes('multipart')) {
      p = {}; for (const [k, v] of await new Response(raw, { headers: { 'content-type': req.headers['content-type'] } }).formData()) p[k] = typeof v === 'string' ? (/^[[{\d]|^(true|false)$/.test(v) ? JSON.parse(v) : v) : { name: v.name, size: v.size, text: v.size < 1e6 && /\.(diff|sh|json|js|md|txt)$/.test(v.name) ? await v.text() : '' };
    } else p = raw.length ? JSON.parse(raw) : {};
    if (m[1] !== 'getUpdates') log.push([m[1], p]);
    if (fail && m[1] !== 'getUpdates') { const f = fail(m[1], p); if (f) return send(f.error_code, { ok: false, ...f }); }
    try {
      assert.ok(methods[m[1]], `нет метода ${m[1]}`);
      for (const row of p.reply_markup?.inline_keyboard || []) for (const b of row) { assert.ok(b.text); assert.ok(Buffer.byteLength(b.callback_data) <= 64); assert.ok([undefined, 'primary', 'danger', 'success'].includes(b.style)); }
      if (/^send|^edit/.test(m[1])) assert.ok(rooms.has(p.chat_id), `чужой чат ${p.chat_id}`);
      send(200, { ok: true, result: await methods[m[1]](p) });
    } catch (e) { bad.push(`${m[1]}: ${e.message}\n${JSON.stringify(p).slice(0, 600)}`); send(400, { ok: false, error_code: 400, description: `Bad Request: ${e.message}` }); }
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const push = (u) => { queue.push({ update_id: ++update, ...u }); wake?.(); };
  const now = () => Math.floor(Date.now() / 1000);
  // Чат другого человека: видит только свои сообщения и нажимает только свои кнопки.
  const as = (who) => {
    const place = { id: who.id, type: 'private' }, mine = () => [...chat.entries()].filter(([, m]) => m.chat_id === who.id); rooms.add(who.id);
    return {
      all: () => mine().map(([, m]) => m), send: (kind, data, more) => attach(who, place, kind, data, more), text: (text) => push({ message: { message_id: ++id, from: who, chat: place, date: now(), text } }),
      find: (re) => mine().findLast(([, m]) => re.test(m.rich_message?.html || m.text || '')),
      press(re) { for (const [message_id, m] of mine().reverse()) for (const b of (m.reply_markup?.inline_keyboard || []).flat()) if (re.test(b.text)) { push({ callback_query: { id: String(++id), from: who, message: { message_id, chat: place }, data: b.callback_data } }); return b; } throw new Error(`Нет кнопки ${re}`); },
    };
  };
  let files = 0;
  const attach = (from, place, kind, data, { file_name, mime_type, duration, ...more } = {}) => {
    const file_id = `f${++files}`, f = { file_id, file_unique_id: file_id, file_size: data.length, file_name, mime_type, duration }; store.set(file_id, data);
    push({ message: { message_id: ++id, from, chat: place, date: now(), [kind]: kind === 'photo' ? [{ ...f, file_id: 'small', width: 90, height: 90 }, { ...f, width: 900, height: 900 }] : f, ...more } }); return id;
  };
  return {
    as, send: (kind, data, more) => attach(user, room, kind, data, more),
    url: `http://127.0.0.1:${srv.address().port}`, log, bad, chat, push, user,
    fail: (fn) => { fail = fn; },
    text: (text, more) => push({ message: { message_id: ++id, from: user, chat: room, date: now(), text, ...more } }),
    last: () => [...chat.entries()].at(-1),
    find: (re) => [...chat.entries()].findLast(([, m]) => re.test(m.rich_message?.html || m.text || '')),
    // Нажимает кнопку с таким текстом на самом новом сообщении, где она есть.
    press(re) {
      for (const [message_id, m] of [...chat.entries()].reverse()) for (const b of (m.reply_markup?.inline_keyboard || []).flat()) if (re.test(b.text)) { push({ callback_query: { id: String(++id), from: user, message: { message_id, chat: room }, data: b.callback_data } }); return b; }
      throw new Error(`Нет кнопки ${re}: ${[...chat.values()].flatMap((m) => (m.reply_markup?.inline_keyboard || []).flat().map((b) => b.text)).join(' | ')}`);
    },
    close: () => { srv.closeAllConnections(); srv.close(); },
  };
}
