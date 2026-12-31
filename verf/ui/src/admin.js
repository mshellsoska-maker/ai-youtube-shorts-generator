// Админ-панель: кто пользуется ботом, что ему можно и сколько это стоит.
import qrcode from 'qrcode-generator';
import { icon, robot } from './art.js';
import { where, some, money, spent } from '../../server/shared.js';

const LIMITS = [0.5, 1, 3, 5, 10, 25, null], RIGHTS = [['ask', 'Правки с вашего разрешения'], ['edits', 'Правки без вопросов']];
const date = (d, o = { day: 'numeric', month: 'long' }) => new Date(d).toLocaleDateString('ru-RU', o);
export const qr = (text) => { const q = qrcode(0, 'M'); q.addData(text); q.make(); return q.createSvgTag({ cellSize: 4, margin: 0, scalable: true }); };
export const ago = (t) => { const m = Math.max(0, Date.now() - t) / 6e4; return m < 1 ? 'сейчас' : m < 60 ? `${Math.floor(m)} мин` : m < 1440 ? `${Math.floor(m / 60)} ч` : date(t, { day: 'numeric', month: 'short' }).replace('.', ''); };

// st: состояние окна; el: место на странице; остальное: общие части интерфейса.
export function adminPage({ st, el, h, rpc, guard, box, closeBtn, confirmBox, openSession, connect }) {
  let shown = '', table = false;
  const put = (a) => { st.admin = a; draw(); };

  /* Расходы по дням: один столбец на день, подпись у самого высокого, остальное по наведению и в таблице */
  function chart(days) {
    const top = Math.max(...days.map((d) => d.cost));
    if (!top) return h('.empty', {}, h('span', { html: robot('sleep') }), 'Расходов пока нет');
    const unit = 10 ** Math.floor(Math.log10(top)), max = [1, 2, 5, 10].map((k) => k * unit).find((x) => x >= top), digits = max / 2 >= 1 && max % 2 === 0 ? 0 : max < 0.1 ? 3 : 2, tick = (x) => (x ? `$${x.toFixed(digits)}` : '$0');
    const tip = h('.tip', { hidden: true }), peak = days.findLastIndex((d) => d.cost === top); let at = -1;
    const cols = days.map((d, i) => h('.col', {}, i === peak && h('b', {}, spent(d)), h('i', { style: `height:${d.cost ? Math.max(1.5, (d.cost / max) * 100) : 0}%` })));
    const show = (i) => {
      cols[at]?.classList.remove('on'); at = i; tip.hidden = i < 0; if (i < 0) return;
      const d = days[i], x = ((i + 0.5) / days.length) * 100; cols[i].classList.add('on');
      tip.replaceChildren(h('b', {}, spent(d)), h('span', {}, i === days.length - 1 ? 'Сегодня' : date(`${d.day}T12:00`)), h('span', {}, d.tasks ? some(d.tasks, 'задача', 'задачи', 'задач') : 'Без задач')); tip.style.left = `${x}%`; tip.style.translate = `${-x}% 0`;
    };
    const plot = h('.plot', { tabIndex: 0, role: 'img', 'aria-label': `Расходы за 30 дней. Больше всего ${money(top)}, ${date(`${days[peak].day}T12:00`)}. Все значения есть в таблице ниже.` }, cols, tip);
    const find = (e) => { const r = plot.getBoundingClientRect(); show(Math.min(days.length - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * days.length)))); };
    plot.onpointermove = plot.onpointerdown = find; plot.onpointerleave = (e) => { if (e.pointerType === 'mouse') show(-1); };
    plot.onfocus = () => { if (plot.matches(':focus-visible')) show(days.length - 1); }; plot.onblur = () => show(-1);
    plot.onkeydown = (e) => { const s = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (s) { e.preventDefault(); show(Math.min(days.length - 1, Math.max(0, at + s))); } };
    const names = h('.names', {}, [1, 8, 15, 22].map((i) => h('span', { style: `left:${((i + 0.5) / days.length) * 100}%` }, date(`${days[i].day}T12:00`, { day: 'numeric', month: 'short' }).replace('.', ''))), h('span.last', {}, 'Сегодня'));
    const list = h('details.more', { open: table }, h('summary', {}, 'Показать таблицей'), h('table', {}, h('tr', {}, h('th', {}, 'День'), h('th', {}, 'Задачи'), h('th', {}, 'Расход')), days.filter((d) => d.tasks || d.cost).reverse().map((d) => h('tr', {}, h('td', {}, date(`${d.day}T12:00`)), h('td', {}, d.tasks), h('td', {}, spent(d))))));
    list.ontoggle = () => { table = list.open; };
    return h('.chart', {}, h('.ticks', {}, [max, max / 2, 0].map((x) => h('span', {}, tick(x)))), plot, names, list);
  }

  function row(p) {
    const me = !p.id, full = p.limit ? Math.min(1, p.today.cost / p.limit) : 0;
    const inner = [h('.ava', {}, [...p.name][0].toUpperCase()), h('.who', {}, h('b', {}, p.name), h('small', {}, me ? 'Окно Verf, бот и расписание' : [p.username && `@${p.username}`, p.projects.map(where).join(', ')].filter(Boolean).join(', '))),
      h('.can', {}, me ? '' : p.blocked ? 'Доступ закрыт' : p.mode === 'edits' ? 'Правит сам' : 'Спрашивает вас'),
      h('.spent', {}, h('span', {}, h('b', {}, spent(p.today)), p.limit && ` из ${money(p.limit)}`), p.limit ? h('.bar' + (full >= 0.8 ? '.hot' : ''), {}, h('i', { style: `width:${full * 100}%` })) : h('small', {}, 'сегодня')),
      h('span.go', { html: me ? '' : icon('right') })];
    return me ? h('.man', {}, inner) : h('button.man' + (p.blocked ? '.shut' : ''), { onclick: () => personBox(p) }, inner);
  }
  const card = (title, side, ...kids) => h('.card', {}, h('header', {}, h('h3', {}, title), side), ...kids.flat());

  function draw(first) {
    const a = st.admin, tg = st.telegram || {}, wait = st.sessions.filter((s) => s.waiting), key = JSON.stringify([a, tg, wait]);
    if (el.hidden || !a || (key === shown && !first)) return; shown = key;
    const day = a.days.at(-1), before = a.days.at(-2), month = { cost: a.days.reduce((n, d) => n + d.cost, 0), rough: a.days.some((d) => d.rough) }, tasks = a.days.reduce((n, d) => n + d.tasks, 0);
    const tile = (name, value, note) => h('.stat', {}, h('span', {}, name), h('strong', {}, value), h('small', {}, note));
    const on = !!tg.owner, status = tg.error || (on ? (tg.username ? `Бот @${tg.username} на связи` : 'Бот на связи') : 'Бот не подключён');
    const top = el.scrollTop;
    el.replaceChildren(h('.page' + (first ? '.enter' : ''), {},
      h('.top', {}, h('div', {}, h('h2', {}, 'Админ-панель'), h('p' + (tg.error ? '.off' : on ? '.live' : ''), {}, status)), h('.btns', {}, h('button.btn', { onclick: connect }, on ? 'Настройки бота' : 'Подключить бота'), h('button.btn.main', { onclick: () => (on ? inviteBox() : connect()) }, 'Пригласить'))),
      h('.stats', {}, tile('Сегодня', spent(day), `Вчера ${spent(before)}`), tile('За 30 дней', spent(month), `В среднем ${spent({ ...month, cost: month.cost / 30 })} в день`), tile('Задач сегодня', day.tasks, `За 30 дней ${tasks}`),
        h('button.stat' + (wait.length ? '.wait' : ''), { disabled: !wait.length, onclick: guard(() => openSession(wait[0].id)) }, h('span', {}, 'Ждут вас'), h('strong', {}, wait.length), h('small', {}, wait[0] ? `${wait[0].by ? `${wait[0].by}: ` : ''}${wait[0].title}` : 'Всё разобрано'))),
      card('Расходы по дням', null, chart(a.days), month.rough && h('p.fine', {}, 'Знак ≈ значит, что сервис не сообщает цену модели. Тогда расход и лимит считаются примерно: $3 за миллион токенов на входе и $15 на выходе.')),
      card('Люди', a.people.length > 0 && h('label.pause', {}, 'Пауза для гостей', h('input.sw', { type: 'checkbox', checked: a.paused, onchange: guard(async (e) => put(await rpc('admin.pause', { on: e.target.checked }))) })),
        row({ name: 'Вы', today: a.me.today }), a.people.map(row), !a.people.length && h('p.fine', {}, 'Пригласите человека, и он сможет ставить задачи боту в ваших проектах. Разрешения на команды всё равно даёте вы.')),
      a.invites.length > 0 && card('Приглашения', null, a.invites.map((i) => h('.man.inv', {}, h('.ava', { html: icon('plane') }), h('.who', {}, h('b', {}, i.projects.map(where).join(', ')), h('small', {}, `Действует ещё ${Math.max(1, Math.round((i.until - Date.now()) / 36e5))} ч`)), h('button.btn', { onclick: () => linkBox(i) }, 'Ссылка'), h('button.icon', { html: icon('trash'), title: 'Отменить приглашение', 'aria-label': 'Отменить приглашение', onclick: guard(async () => put(await rpc('admin.uninvite', { id: i.id }))) })))),
      a.recent.length > 0 && card('Последние сессии', null, a.recent.map((s) => h('button.man.log', { onclick: guard(() => openSession(s.id)) }, h('.who', {}, h('b', {}, s.title), h('small', {}, `${s.by || (s.scheduled ? 'По расписанию' : 'Вы')}, ${where(s.workspace)}`)), h('span.sum', {}, s.cost ? money(s.cost) : ''), h('time', {}, ago(s.updated)))))));
    el.scrollTop = top;
  }

  /* Права: одна форма и для приглашения, и для человека из списка */
  function rights(p) {
    const list = [...st.admin.projects, ...p.projects.filter((x) => !st.admin.projects.some((y) => JSON.stringify(x) === JSON.stringify(y)))], on = new Set(p.projects.map((x) => JSON.stringify(x)));
    const pick = h('.pick', {}, list.map((x) => { const k = JSON.stringify(x), b = h('button' + (on.has(k) ? '.on' : ''), { type: 'button', role: 'checkbox', 'aria-checked': on.has(k), onclick: () => { const yes = !on.delete(k); if (yes) on.add(k); b.classList.toggle('on', yes); b.setAttribute('aria-checked', yes); } }, h('span', {}, where(x)), h('span.tick', { html: icon('check') })); return b; }));
    const select = (name, opts, value) => { const s = h('select', { 'aria-label': name }, opts.map(([v, t]) => h('option', { value: v }, t))); s.value = value; return [h('label', {}, name, s), s]; };
    const [modeEl, mode] = select('Права', RIGHTS, p.mode), limits = LIMITS.includes(p.limit) ? LIMITS : [p.limit, ...LIMITS];
    const [limitEl, limit] = select('Лимит в день', limits.map((l) => [String(l), l === null ? 'Без лимита' : money(l)]), String(p.limit));
    const hint = h('p.fine'), tell = () => { hint.textContent = mode.value === 'edits' ? 'Человек сможет изменить любой файл проекта, в том числе тот, который потом запустит разрешённая вами команда. Команды по-прежнему ждут вас.' : 'Каждая правка и команда придут вам на подтверждение в бот и в это окно.'; };
    mode.onchange = tell; tell();
    return { kids: [h('label', {}, 'Проекты'), pick, h('.group', {}, modeEl, limitEl), hint], value: () => ({ projects: list.filter((x) => on.has(JSON.stringify(x))), mode: mode.value, limit: limit.value === 'null' ? null : Number(limit.value) }) };
  }
  function inviteBox() {
    if (!st.admin.projects.length) return box(h('h2', {}, 'Сначала откройте проект'), h('p', {}, 'Человек получает доступ к выбранному проекту, а у вас пока нет ни одного.'), h('.foot', {}, closeBtn('Понятно')));
    const f = rights({ projects: st.spec ? st.admin.projects.filter((x) => JSON.stringify(x) === JSON.stringify(st.spec)) : [], mode: 'ask', limit: 1 }), bad = h('.bad');
    box(h('h2', {}, 'Пригласить'), h('p', {}, 'Человек сможет прочитать все файлы выбранных проектов, даже файлы с ключами. Расход модели оплачиваете вы.'), f.kids, bad,
      h('.foot', {}, closeBtn('Отмена'), h('button.btn.main', { onclick: async () => { try { linkBox(await rpc('admin.invite', f.value())); } catch (e) { bad.textContent = e.message; } } }, 'Создать ссылку')));
  }
  function linkBox(i) {
    const copy = h('button.btn.main', { onclick: guard(async () => { await navigator.clipboard.writeText(i.link); copy.textContent = 'Скопировано'; }) }, 'Скопировать');
    box(h('h2', {}, 'Ссылка готова'), h('p', {}, 'Отправьте её человеку или дайте навести камеру на код. Она действует сутки и только для одного человека.'), h('.qr', { html: qr(i.link) }), h('input', { value: i.link, readOnly: true, 'aria-label': 'Ссылка', onfocus: (e) => e.target.select() }), h('.foot', {}, closeBtn('Готово'), copy));
  }
  function personBox(p) {
    const f = rights(p), bad = h('.bad'), open = h('input.sw', { type: 'checkbox', checked: !p.blocked, 'aria-label': 'Доступ к боту' });
    const remove = guard(async () => { if (await confirmBox(`Убрать ${p.name}?`, 'Вернуться можно будет только по новому приглашению. Сессии останутся у вас.', 'Убрать')) put(await rpc('admin.remove', { id: p.id })); });
    box(h('h2', {}, p.name), h('p', {}, `${p.username ? `@${p.username}, д` : 'Д'}оступ с ${date(p.added)}. Всего ${spent(p.total)}, ${some(p.total.tasks, 'задача', 'задачи', 'задач')}.`),
      h('.group', {}, h('label', {}, h('b.left', {}, 'Доступ к боту'), open)), f.kids, h('.group', {}, h('button.danger', { onclick: remove }, h('span', {}, 'Убрать из списка'), h('span', { html: icon('trash') }))), bad,
      h('.foot', {}, closeBtn('Отмена'), h('button.btn.main', { onclick: async (e) => { try { put(await rpc('admin.update', { id: p.id, ...f.value(), blocked: !open.checked })); e.target.closest('dialog').close(); } catch (x) { bad.textContent = x.message; } } }, 'Сохранить')));
  }
  return { draw };
}
