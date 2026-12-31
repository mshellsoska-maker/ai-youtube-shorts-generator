// Связь с Telegram. Программа сама забирает сообщения, поэтому компьютеру не нужны ни внешний адрес, ни открытые порты.
// Боту подчиняется один человек: тот, кто первым открыл одноразовую ссылку из окна Verf.
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import { createBot, COMMANDS } from './bot.js';

const HOST = process.env.VERF_TELEGRAM_URL || 'https://api.telegram.org';
const LINK_LIFE = 15 * 60_000;
const ABOUT = 'Verf пишет и правит код в вашем проекте. Опишите задачу, а агент прочитает файлы, внесёт правки и запустит тесты. Перед каждым изменением он спросит разрешение.';
const sleep = (ms, signal) => new Promise((ok) => { const t = setTimeout(ok, ms); signal?.addEventListener('abort', () => { clearTimeout(t); ok(); }, { once: true }); });

export function telegram({ rpc, config, saveConfig, changed, log = (t) => console.error(`Telegram: ${t}`) }) {
  const tg = config.telegram ??= {};
  const token = () => tg.token || process.env.VERF_TELEGRAM_TOKEN || '';
  let ctl = null, bot = null, me = null, error = '', pass = null;

  async function api(method, params = {}, { signal = ctl?.signal, tries = 6, timeout = 30_000 } = {}) {
    const key = token();
    for (let n = 0; ; n++) {
      let r;
      try {
        const res = await fetch(`${HOST}/bot${key}/${method}`, { method: 'POST', signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)].filter(Boolean)), ...await payload(params) });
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

  const view = () => ({ on: !!token(), fixed: !tg.token && !!token(), username: me?.username || '', owner: tg.owner?.name || '', error, link: me && pass ? `https://t.me/${me.username}?start=${pass.code}` : '' });
  const update = () => changed(view());
  function invite() { if (!tg.owner && me) { pass = { code: crypto.randomBytes(18).toString('base64url'), until: Date.now() + LINK_LIFE }; } }

  function attach() {
    bot = createBot({ api, rpc, chat: tg.owner.id, memory: tg.memory ??= {}, save: saveConfig, log, pace: Number(process.env.VERF_TELEGRAM_PACE) || 1000 });
  }
  // Оформление ставится, только если у бота ещё нет своего. Команды видит один владелец.
  async function dress() {
    const quiet = (p) => p.catch((e) => log(e.message));
    await quiet(api('setMyCommands', { commands: COMMANDS.map(([command, description]) => ({ command, description })), scope: { type: 'chat', chat_id: tg.owner.id } }));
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
    if (id !== tg.owner.id || chat.id !== tg.owner.id) return; // чужим бот не отвечает
    return bot.onUpdate(u);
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
  const halt = () => { ctl?.abort(); bot?.close(); ctl = bot = me = pass = null; error = ''; };
  const start = () => { halt(); if (token()) { ctl = new AbortController(); run(ctl.signal); } };

  return {
    view, start, close: halt,
    async save(value) {
      const next = value.trim();
      if (!/^\d+:[\w-]{30,}$/.test(next)) throw new Error('Это не похоже на ключ бота. Он выглядит так: 123456789:AAE…');
      const old = { ...tg }; halt(); tg.token = next;
      try { me = await api('getMe', {}, { tries: 1, timeout: 10_000 }); }
      catch (e) { tg.token = old.token; if (!old.token) delete tg.token; start(); throw e.code === 401 || e.code === 404 ? new Error('Telegram не принял этот ключ. Скопируйте его из @BotFather ещё раз.') : e; }
      if (old.token !== next) { delete tg.owner; delete tg.offset; delete tg.memory; } // другой бот: владельца нужно подтвердить заново
      saveConfig(); start();
    },
    off() { halt(); for (const k of Object.keys(tg)) delete tg[k]; saveConfig(); start(); update(); },
    invite() { invite(); update(); },
    event(e) { bot?.onEvent(e); },
  };
}

// Файлы уходят вместе с сообщением отдельными частями: { file, text } это текст, { file } картинка из этой папки.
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
  for (const [i, f] of files.entries()) form.append(own(f) || `f${i + 1}`, new Blob([f.text ?? await fs.readFile(new URL(f.file, import.meta.url))]), f.file);
  return { body: form };
}
