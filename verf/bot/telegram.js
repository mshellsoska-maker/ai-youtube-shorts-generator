// Связь с Telegram. Программа сама забирает сообщения, поэтому компьютеру не нужны ни внешний адрес, ни открытые порты.
// Владелец один: тот, кто первым открыл одноразовую ссылку из окна Verf. Остальным бот отвечает, только если владелец их пригласил.
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import { createBot, COMMANDS, GUEST_COMMANDS } from './bot.js';
import { esc } from './text.js';
import { where, money } from '../server/shared.js';

const HOST = process.env.VERF_TELEGRAM_URL || 'https://api.telegram.org';
const LINK_LIFE = 15 * 60_000;
const ABOUT = 'Verf пишет и правит код в вашем проекте. Опишите задачу, а агент прочитает файлы, внесёт правки и запустит тесты. Перед каждым изменением он спросит разрешение.';
const sleep = (ms, signal) => new Promise((ok) => { const t = setTimeout(ok, ms); signal?.addEventListener('abort', () => { clearTimeout(t); ok(); }, { once: true }); });

const MAX_IN = 20 * 1024 * 1024, OWN = new Set(['chat.send', 'file.add', 'file.save', 'voice.text', 'git.message']); // вызовы, которым важно, от чьего они имени

export function telegram({ rpc, config, saveConfig, changed, admin, stop, log = (t) => console.error(`Telegram: ${t}`) }) {
  const tg = config.telegram ??= {};
  const token = () => tg.token || process.env.VERF_TELEGRAM_TOKEN || '';
  const PACE = Number(process.env.VERF_TELEGRAM_PACE) || 1000, guests = new Map(); // номер гостя → { person, bot }
  let ctl = null, bot = null, me = null, error = '', pass = null;

  async function api(method, params = {}, { signal = ctl?.signal, tries = 6, timeout = 30_000 } = {}) {
    const key = token();
    for (let n = 0; ; n++) {
      let r;
      try {
        const body = await payload(params), long = body.body instanceof FormData ? 300_000 : timeout; // большой файл уходит дольше
        const res = await fetch(`${HOST}/bot${key}/${method}`, { method: 'POST', signal: AbortSignal.any([signal, AbortSignal.timeout(long)].filter(Boolean)), ...body });
        r = await res.json();
      } catch (e) {
        signal?.throwIfAborted();
        // Текст ошибки сети может содержать адрес с ключом бота, поэтому наружу он не выходит.
        if (n >= tries) throw Object.assign(new Error('Нет связи с Telegram. Проверьте интернет.'), { code: 0 });
        await sleep(Math.min(30_000, 1000 * 2 ** n), signal); continue;
      }
      if (r.ok) return r.result;
      const wait = r.parameters?.retry_after ?? (r.error_code >= 500 ? 2 ** n : 0);
      if (wait && n < tries) { await sleep(wait * 1000, signal); signal?.throwIfAborted(); continue; }
      throw Object.assign(new Error(r.description || 'Telegram ответил ошибкой'), { code: r.error_code });
    }
  }

  // Присланный человеком файл. Адрес содержит ключ бота, поэтому ошибки сети пересказываются своими словами.
  async function download({ file_id, file_size }) {
    if (file_size > MAX_IN) throw new Error('Telegram отдаёт ботам файлы не больше 20 МБ. Положите этот файл в проект на компьютере.');
    const { file_path } = await api('getFile', { file_id }), signal = AbortSignal.any([ctl?.signal, AbortSignal.timeout(120_000)].filter(Boolean));
    try { const r = await fetch(`${HOST}/file/bot${token()}/${file_path}`, { signal }); if (!r.ok) throw 0; return new Uint8Array(await r.arrayBuffer()); }
    catch { throw new Error('Не получилось скачать файл из Telegram. Пришлите его ещё раз.'); }
  }

  const view = () => ({ on: !!token(), fixed: !tg.token && !!token(), username: me?.username || '', owner: tg.owner?.name || '', error, link: me && pass ? `https://t.me/${me.username}?start=${pass.code}` : '' });
  const update = () => changed(view());
  function invite() { if (!tg.owner && me) { pass = { code: crypto.randomBytes(18).toString('base64url'), until: Date.now() + LINK_LIFE }; } }

  function attach() {
    bot = createBot({ api, download, rpc: (m, p) => rpc(m, OWN.has(m) ? { ...p, who: 'owner' } : p), chat: tg.owner.id, memory: tg.memory ??= {}, save: saveConfig, log, pace: PACE });
    commands(tg, tg.owner.id, COMMANDS);
  }
  // У каждого гостя свой бот: со своей очередью сообщений и только с теми вызовами, которые ему открыты.
  function guestBot(p) {
    let g = guests.get(p.id);
    if (g?.person !== p) { g?.bot.close(); guests.set(p.id, g = { person: p, bot: createBot({ api, download, rpc: admin.guestRpc(p.id), chat: p.id, memory: p.memory, save: saveConfig, log, pace: PACE, guest: true }) }); commands(p, p.id, GUEST_COMMANDS); }
    return g.bot;
  }
  // Список команд в меню. Отправляется заново, только когда он изменился, например после обновления программы.
  function commands(who, id, list) {
    const menu = list.map((c) => c.join()).join(';'); if (who.menu === menu) return;
    api('setMyCommands', { commands: list.map(([command, description]) => ({ command, description })), scope: { type: 'chat', chat_id: id } }).then(() => { who.menu = menu; saveConfig(); }, (e) => log(e.message));
  }
  async function welcome(p) {
    await guestBot(p).hello();
    await bot.tell(`<p><b>${esc(p.name)}</b> теперь пользуется ботом. ${p.projects.length > 1 ? 'Проекты' : 'Проект'}: ${esc(p.projects.map(where).join(', '))}. ${p.limit === null ? 'Без дневного лимита.' : `Лимит ${money(p.limit)} в день.`}</p>`, p.id);
  }
  // Оформление ставится, только если у бота ещё нет своего.
  async function dress() {
    const quiet = (p) => p.catch((e) => log(e.message));
    if (!(await quiet(api('getMyDescription')))?.description) await quiet(api('setMyDescription', { description: ABOUT }));
    if ((await quiet(api('getUserProfilePhotos', { user_id: me.id, limit: 1 })))?.total_count === 0) await quiet(api('setMyProfilePhoto', { photo: { type: 'static', photo: { file: 'avatar.jpg' } } }));
  }

  async function onUpdate(u) {
    const from = u.message?.from || u.callback_query?.from, chat = u.message?.chat || u.callback_query?.message?.chat || u.stopped_message_generation?.chat;
    if (chat?.type !== 'private') return;
    const id = from?.id ?? chat.id;
    if (!tg.owner) {
      const given = /^\/start (\S+)$/.exec(u.message?.text || '')?.[1], a = Buffer.from(given || ''), b = Buffer.from(pass?.code || '');
      if (!pass || pass.until < Date.now() || a.length !== b.length || !crypto.timingSafeEqual(a, b)) return;
      pass = null; tg.owner = { id, name: [from.first_name, from.last_name].filter(Boolean).join(' ') }; tg.memory = {}; saveConfig();
      attach(); update(); await bot.hello(); return dress();
    }
    if (chat.id !== id) return;
    if (id === tg.owner.id) return bot.onUpdate(u);
    const code = /^\/start (\S+)$/.exec(u.message?.text || '')?.[1], fresh = code && admin.accept(code, from);
    if (fresh) return welcome(fresh);
    const p = admin.allowed(id); if (p) return guestBot(p).onUpdate(u); // чужим бот не отвечает
  }

  async function run(signal) {
    while (!signal.aborted) {
      try {
        me = await api('getMe'); error = '';
        if (tg.bot !== me.id) { tg.bot = me.id; delete tg.offset; } // счётчик сообщений у каждого бота свой
        if (!tg.owner) invite(); else if (!bot) attach();
        update();
        while (!signal.aborted) {
          const list = await api('getUpdates', { offset: tg.offset || undefined, timeout: 50, allowed_updates: ['message', 'callback_query', 'stopped_message_generation'] }, { timeout: 65_000, tries: 0 });
          if (error) { error = ''; update(); }
          for (const u of list) {
            // Номер запоминается до выполнения: после сбоя команда не должна выполниться второй раз.
            tg.offset = u.update_id + 1; saveConfig();
            onUpdate(u)?.catch?.((e) => log(e.message));
          }
        }
      } catch (e) {
        if (signal.aborted) return;
        const dead = e.code === 401 || e.code === 404;
        const text = dead ? 'Telegram не принял ключ бота. Проверьте его в @BotFather.' : e.code === 409 ? (/webhook/i.test(e.message) ? 'Этот бот уже подключён к другому сервису. Создайте для Verf отдельного.' : 'Этот бот уже запущен в другой программе.') : e.message;
        if (text !== error) { error = text; log(text); update(); }
        if (dead) return;
        await sleep(e.code === 409 ? 15_000 : 5000, signal);
      }
    }
  }
  const halt = () => { ctl?.abort(); bot?.close(); for (const g of guests.values()) g.bot.close(); guests.clear(); ctl = bot = me = pass = null; error = ''; };
  const start = () => { halt(); if (token()) { ctl = new AbortController(); run(ctl.signal); } };

  return {
    view, start, close: halt,
    async save(value) {
      const next = value.trim();
      if (!/^\d+:[\w-]{30,}$/.test(next)) throw new Error('Это не похоже на ключ бота. Он выглядит так: 123456789:AAE…');
      const old = { ...tg }; halt(); tg.token = next;
      try { me = await api('getMe', {}, { tries: 1, timeout: 10_000 }); }
      catch (e) { tg.token = old.token; if (!old.token) delete tg.token; start(); throw e.code === 401 || e.code === 404 ? new Error('Telegram не принял этот ключ. Скопируйте его из @BotFather ещё раз.') : e; }
      if (old.token !== next) for (const k of ['owner', 'offset', 'memory', 'people', 'invites', 'paused', 'menu']) delete tg[k]; // другой бот: владельца нужно подтвердить заново
      saveConfig(); start();
    },
    off() { halt(); for (const k of Object.keys(tg)) delete tg[k]; saveConfig(); start(); update(); },
    invite() { invite(); update(); },
    link: (code) => (me ? `https://t.me/${me.username}?start=${code}` : ''),
    // Каждый бот получает свою копию события и дописывает её сам. Гость узнаёт только о своих сессиях.
    event(e, s) {
      const p = s.by && admin.allowed(s.by);
      bot?.onEvent(structuredClone({ ...e, by: s.by && admin.nameOf(s.by) }));
      if (p && me) guestBot(p).onEvent(structuredClone(e));
      if (e.type === 'usage' && p && s.who === String(p.id) && admin.over(p)) {
        stop(e.session); if (!me) return;
        guestBot(p).tell(`<p>Дневной лимит ${money(p.limit)} исчерпан. Продолжить можно завтра.</p>`);
        bot?.tell(`<p>У <b>${esc(p.name)}</b> закончился дневной лимит ${money(p.limit)}.</p>`, p.id);
      }
    },
  };
}

// Файлы уходят вместе с сообщением отдельными частями: { file, text } это текст, { file, data } байты, { file } картинка из этой папки.
async function payload(params) {
  const files = [];
  const swap = (v) => {
    if (Array.isArray(v)) return v.map(swap);
    if (!v || typeof v !== 'object') return v;
    if (typeof v.file === 'string') { files.push(v); return `attach://f${files.length}`; }
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, swap(x)]));
  };
  const body = swap(params);
  if (!files.length) return { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
  const form = new FormData();
  for (const [k, v] of Object.entries(body)) if (v !== undefined && !params[k]?.file) form.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
  const own = (f) => Object.keys(params).find((k) => params[k] === f);
  for (const [i, f] of files.entries()) form.append(own(f) || `f${i + 1}`, new Blob([f.text ?? f.data ?? await fs.readFile(new URL(f.file, import.meta.url))]), f.file);
  return { body: form };
}
