// Люди, у которых есть доступ к боту, их права и расходы. Гость работает на компьютере владельца, поэтому
// видит только открытые ему проекты и свои сессии, а разрешения на действия всегда даёт владелец.
import crypto from 'node:crypto';

const DAY = 864e5, INVITE_LIFE = DAY;
const same = (a, b) => ['type', 'path', 'host', 'port', 'user'].every((k) => (a[k] ?? '') === (b[k] ?? ''));

// tg() отдаёт настройки бота: { people, invites, paused }.
export function createAdmin({ tg, save, sessions, stats, dayKey, rpc, stop, last, recent }) {
  const all = () => (tg().people ??= {}), has = (id) => Object.hasOwn(all(), id);
  const invites = () => (tg().invites = (tg().invites || []).filter((i) => i.until > Date.now()));
  const person = (id) => { if (!has(id)) throw new Error('Этого человека нет в списке'); return all()[id]; };
  // Проверяет права, которые владелец выдаёт. Полный доступ гостю дать нельзя.
  const rights = (p, old = []) => {
    const out = {};
    if (p.projects !== undefined) { out.projects = p.projects.map((x) => [...recent(), ...old].find((r) => same(r, x))).filter(Boolean); if (!out.projects.length) throw new Error('Выберите хотя бы один проект'); }
    if (p.mode !== undefined) { if (!['ask', 'edits'].includes(p.mode)) throw new Error('Полный доступ гостям не выдаётся'); out.mode = p.mode; }
    if (p.limit !== undefined) { const n = Number(p.limit); if (p.limit !== null && !(n > 0 && Number.isFinite(n))) throw new Error('Лимит должен быть больше нуля'); out.limit = p.limit === null ? null : n; }
    if (p.blocked !== undefined) out.blocked = p.blocked === true;
    return out;
  };
  const sum = (rows, keep = () => true) => { const r = { tasks: 0, cost: 0, rough: false }; for (const [who, x] of rows) if (keep(who)) { r.tasks += x.tasks; r.cost += x.cost + (x.guess || 0); r.rough ||= x.guess > 0; } return r; };
  const day = (d = dayKey()) => Object.entries(stats[d] || {}), ever = () => Object.values(stats).flatMap((d) => Object.entries(d));
  const today = (id) => sum(day(), (w) => w === String(id)), over = (p) => p.limit !== null && today(p.id).cost >= p.limit;
  const theirs = (id) => sessions.list().filter((s) => s.by === id), halt = (id) => theirs(id).forEach((s) => stop(s.id));
  const nameOf = (id) => (has(id) ? all()[id].name : 'Бывший гость');

  // Вызовы гостя. Всё, чего здесь нет, ему недоступно, в том числе ответы на запросы разрешений.
  function guestRpc(id) {
    const open = (p, spec) => p.projects.find((x) => same(x, spec));
    const own = (sid) => { const s = sessions.get(sid); if (s.by !== id || !open(person(id), s.workspace)) throw new Error('Сессия не найдена'); return s; };
    const ready = () => {
      const p = person(id);
      if (tg().paused) throw new Error('Владелец поставил доступ гостей на паузу. Попробуйте позже.');
      if (over(p)) throw new Error(`Дневной лимит $${p.limit} исчерпан. Продолжить можно завтра.`);
    };
    const project = (spec) => { const p = open(person(id), spec); if (!p) throw new Error('Этот проект вам не открыт'); return p; };
    const can = {
      async state() {
        const p = person(id), s = await rpc('state'), { provider, model, effort } = last() || {};
        const list = s.sessions.filter((x) => sessions.get(x.id).by === id && open(p, x.workspace)).map((x) => ({ ...x, by: undefined }));
        return { providers: s.providers.map((x) => ({ id: x.id, name: x.name, ready: x.ready })), recent: p.projects, last: { provider, model, effort, mode: p.mode }, sessions: list, guest: { limit: p.limit, today: today(id) } };
      },
      'project.open': ({ spec }) => ({ spec: project(spec) }),
      git: ({ spec }) => rpc('git', { spec: project(spec) }),
      ...Object.fromEntries(['fs.list', 'fs.read', 'fs.bytes'].map((m) => [m, ({ spec, path }) => rpc(m, { spec: project(spec), path })])),
      ...Object.fromEntries(['fs.find', 'fs.search'].map((m) => [m, ({ spec, q }) => rpc(m, { spec: project(spec), q })])),
      'file.add': ({ name, data }) => rpc('file.add', { name, data, who: String(id) }),
      'voice.text'({ data, name, mime, seconds }) { ready(); return rpc('voice.text', { data, name, mime, seconds, who: String(id) }); },
      'session.search': async ({ q }) => (await rpc('session.search', { q })).filter((s) => sessions.get(s).by === id),
      'session.update': ({ id: s, title }) => { own(s); return rpc('session.update', { id: s, title }); },
      async 'session.create'({ workspace }) {
        const { provider, model, effort } = last() || {};
        return rpc('session.create', { workspace: project(workspace), provider, model, effort, mode: person(id).mode, by: id, chat: true });
      },
      'session.get': ({ id: s }) => { own(s); return rpc('session.get', { id: s }); },
      'chat.stop': ({ id: s }) => { own(s); return rpc('chat.stop', { id: s }); },
      'chat.send'({ id: sid, text, files, plan }) {
        const p = person(id), s = own(sid); ready();
        s.mode = p.mode; // владелец мог открыть сессию у себя и дать ей больше прав
        p.seen = Date.now(); save(); return rpc('chat.send', { id: sid, text, files, plan, who: String(id) });
      },
    };
    return async (method, params = {}) => {
      if (person(id).blocked) throw new Error('Владелец закрыл вам доступ.');
      if (!Object.hasOwn(can, method)) throw new Error('Это может сделать только владелец.');
      return structuredClone(await can[method](params));
    };
  }

  const self = {
    person, over, nameOf, guestRpc,
    // Кому бот отвечает: человек из списка, которому не закрыли доступ.
    allowed: (id) => (has(id) && !all()[id].blocked ? all()[id] : null),
    view() {
      const mine = (w) => !/^\d+$/.test(w), pick = ({ id, name, username, projects, mode, limit, added, seen }) => ({ id, name, username, projects, mode, limit, added, seen });
      return {
        paused: !!tg().paused, projects: recent(), me: { today: sum(day(), mine), total: sum(ever(), mine) },
        days: [...Array(30)].map((_, i) => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() - 29 + i); return { day: dayKey(d), ...sum(day(dayKey(d))) }; }),
        people: Object.values(all()).map((p) => ({ ...pick(p), blocked: !!p.blocked, today: today(p.id), total: sum(ever(), (w) => w === String(p.id)) })).sort((a, b) => a.blocked - b.blocked || (b.seen || b.added) - (a.seen || a.added)),
        invites: invites().map((i) => ({ ...i })),
        recent: sessions.list().filter((s) => s.log.length).slice(0, 12).map((s) => ({ id: s.id, title: s.title, updated: s.updated, workspace: s.workspace, by: s.by ? nameOf(s.by) : '', scheduled: !!s.scheduled, cost: s.usage.cost })),
      };
    },
    invite(p) {
      const i = { id: crypto.randomUUID(), code: crypto.randomBytes(18).toString('base64url'), until: Date.now() + INVITE_LIFE, mode: 'ask', limit: 1, ...rights({ ...p, projects: p.projects || [], blocked: undefined }) };
      invites().push(i); save(); return i;
    },
    uninvite(id) { tg().invites = invites().filter((i) => i.id !== id); save(); },
    // Код из ссылки → новый человек в списке. Каждая ссылка срабатывает один раз.
    accept(code, from) {
      const a = Buffer.from(code), i = invites().find((x) => { const b = Buffer.from(x.code); return a.length === b.length && crypto.timingSafeEqual(a, b); });
      if (!i || (has(from.id) && all()[from.id].blocked)) return null; // закрытый доступ открывает только владелец, а не новая ссылка
      const p = { added: Date.now(), memory: {}, ...all()[from.id], id: from.id, name: [from.first_name, from.last_name].filter(Boolean).join(' ').slice(0, 60) || 'Без имени', username: from.username || '', projects: i.projects, mode: i.mode, limit: i.limit };
      all()[from.id] = p; self.uninvite(i.id); return p;
    },
    update(id, fields) {
      const p = person(id), next = rights(fields, p.projects); Object.assign(p, next);
      if (p.blocked) halt(id);
      for (const s of theirs(id)) { if (next.mode) s.mode = next.mode; if (!p.projects.some((x) => same(x, s.workspace))) stop(s.id); }
      save();
    },
    remove(id) { person(id); halt(id); delete all()[id]; save(); },
    pause(on) { tg().paused = on === true; if (on === true) for (const id of Object.keys(all())) halt(Number(id)); save(); },
  };
  return self;
}
