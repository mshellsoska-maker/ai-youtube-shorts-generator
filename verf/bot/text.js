// Оформление сообщений Telegram. Текст модели, файлов и команд всегда экранируется целиком:
// иначе чужой файл в проекте мог бы нарисовать в чате свою кнопку «Разрешить» или картинку, адрес которой уносит данные.
import { lexer } from 'marked';
import { base, lines, sizeOf, parseDiff, some } from '../server/shared.js';

export const LIMIT = 28_000; // предел Telegram 32 768 знаков, запас оставлен под разметку
const MAX_BLOCKS = 400;      // предел 500

// Невидимые знаки могут переставить буквы команды на экране, поэтому показываем их кодом.
const clean = (s) => String(s ?? '').toWellFormed().replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\r\n?/g, '\n').replace(/[\0-\x08\x0b-\x1f\x7f]/g, '')
  .replace(/[\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, (c) => `[U+${c.charCodeAt(0).toString(16).toUpperCase()}]`);
export const esc = (s) => clean(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export const code = (text, lang = '') => { const l = /^[\w+#-]{1,30}$/.test(lang) ? ` class="language-${lang}"` : ''; return `<pre><code${l}>${esc(text)}</code></pre>`; };
export const details = (title, body, open) => `<details${open ? ' open' : ''}><summary>${title}</summary>${body}</details>`;

// Модели пишут &lt; и &nbsp; прямо в тексте. Остальные сущности Telegram не знает, они останутся как есть.
const NAMED = { lt: '<', gt: '>', amp: '&', quot: '"', nbsp: '\u00a0' };
const text = (s) => esc(s.replace(/&(lt|gt|amp|quot|nbsp);/g, (_, n) => NAMED[n]));
const link = (href, inner) => (/^(https?:\/\/|mailto:)/i.test(href) ? `<a href="${esc(href)}">${inner}</a>` : inner);
const inline = (list = []) => list.map((t) => {
  switch (t.type) {
    case 'strong': return `<b>${inline(t.tokens)}</b>`;
    case 'em': return `<i>${inline(t.tokens)}</i>`;
    case 'del': return `<s>${inline(t.tokens)}</s>`;
    case 'codespan': return `<code>${esc(t.text)}</code>`;
    case 'br': return '<br>';
    case 'link': return link(t.href, inline(t.tokens));
    case 'image': return link(t.href, text(t.text || t.href));
    case 'html': return /^<br\s*\/?>$/i.test(t.raw.trim()) ? '<br>' : esc(t.raw);
    default: return t.tokens ? inline(t.tokens) : text(t.text ?? t.raw);
  }
}).join('');
const item = (list) => list.map((t) => (t.type === 'text' ? inline(t.tokens || [t]) : t.type === 'checkbox' ? '' : block(t))).join('');
function block(t) {
  switch (t.type) {
    case 'space': case 'def': return '';
    case 'heading': { const n = Math.min(6, t.depth + 2); return `<h${n}>${inline(t.tokens)}</h${n}>`; }
    case 'code': return code(t.text, (t.lang || '').split(/\s/)[0]);
    case 'blockquote': return `<blockquote>${t.tokens.map(block).join('')}</blockquote>`;
    case 'hr': return '<hr/>';
    case 'list': {
      const li = t.items.map((i) => `<li>${i.task ? `<input type="checkbox"${i.checked ? ' checked' : ''}>` : ''}${item(i.tokens)}</li>`).join('');
      return t.ordered ? `<ol${t.start > 1 ? ` start="${Number(t.start)}"` : ''}>${li}</ol>` : `<ul>${li}</ul>`;
    }
    case 'table': {
      if (t.header.length > 20) return code(t.raw);
      const row = (cells, tag) => `<tr>${cells.map((c, i) => `<${tag}${t.align[i] ? ` align="${t.align[i]}"` : ''}>${inline(c.tokens)}</${tag}>`).join('')}</tr>`;
      return `<table bordered striped>${row(t.header, 'th')}${t.rows.map((r) => row(r, 'td')).join('')}</table>`;
    }
    default: return `<p>${t.tokens ? inline(t.tokens) : esc(t.text ?? t.raw)}</p>`;
  }
}
const blocks = (s) => (s.match(/<(p|li|tr|pre|h\d|blockquote|details|table|ul|ol|hr|footer)\b/g) || []).length;
const slices = (s, n) => { const out = []; let part = ''; for (const l of s.split('\n').flatMap((x) => (x.length > n ? x.match(new RegExp(`.{1,${n}}`, 'gsu')) : [x]))) { if (part && part.length + l.length + 1 > n) { out.push(part); part = l; } else part = part ? `${part}\n${l}` : l; } return part ? [...out, part] : out; };
// Markdown модели → список частей, каждая помещается в одно сообщение.
export function markdown(source) {
  const parts = lexer(clean(source).trim(), { gfm: true }).flatMap((t) => {
    const s = block(t);
    if (s.length <= LIMIT && blocks(s) <= MAX_BLOCKS) return [s];
    return slices(t.type === 'code' ? t.text : t.raw, 9000).map((x) => (t.type === 'code' ? code(x, t.lang) : code(x)));
  });
  return join(parts);
}
export function join(parts) {
  const out = []; let now = '', n = 0;
  for (const p of parts.filter(Boolean)) {
    const k = blocks(p);
    if (now && (now.length + p.length > LIMIT || n + k > MAX_BLOCKS)) { out.push(now); now = ''; n = 0; }
    now += p; n += k;
  }
  return now ? [...out, now] : out;
}
// Запасной вид для старых клиентов и на случай, если Telegram не принял разметку.
export const plain = (h) => h.replace(/<br>|<\/(p|li|tr|pre|h\d|blockquote|summary|details|footer)>/g, '\n').replace(/<\/t[dh]>/g, '  ').replace(/<[^>]*>/g, '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\n{3,}/g, '\n\n').trim();
export const chunks = (s) => slices(s, 4000);

const num = (a, b) => [a > 0 && `+${a}`, b > 0 && `−${b}`].filter(Boolean).join(' ');
const dir = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
export const VERB = { list_dir: 'Папка', read_file: 'Чтение', search: 'Поиск', edit_file: 'Правка', write_file: 'Запись', run_command: 'Команда', save_attachment: 'Вложение', send_file: 'Отправка' };
const short = (s, n = 60) => { const l = clean(s).split('\n')[0]; return l.length > n ? `${l.slice(0, n - 1)}…` : l; };
const END = /\n?\((exit code (-?\d+|null)|stopped[^()]*)\)\s*$/;
const result = (i) => { const m = i.name === 'run_command' && END.exec(i.output || ''); return { text: m ? i.output.slice(0, m.index) : i.output || '', code: m?.[2] }; };

// Строка о действии в ходе работы: «Чтение src/price.js».
export function step(i) {
  const a = i.input || {}, size = i.input && i.status !== 'fail' && sizeOf(i), { code: exit } = result(i);
  const what = a.command ?? a.pattern ?? a.path ?? i.name.replace(/^mcp__/, '');
  const state = i.status === 'denied' ? 'отклонено' : i.status === 'fail' ? (exit ? `код ${exit}` : 'ошибка') : size ? num(...size) : '';
  return `${VERB[i.name] || 'Плагин'} <code>${esc(short(what))}</code>${state ? `, ${state}` : ''}`;
}
export const steps = (list) => `<ul>${list.map((i) => `<li>${step(i)}</li>`).join('')}</ul>`;

// Карточка действия, которое ждёт решения или уже выполнено. full приходит, если всё не поместилось.
export function card(i) {
  const a = i.input || {}, edit = i.name === 'edit_file', write = i.name === 'write_file', cmd = i.name === 'run_command';
  const size = sizeOf(i), ext = /\.(\w+)$/.exec(a.path || '')?.[1] || '';
  let body, lang, head;
  if (edit || write) {
    const where = dir(a.path);
    head = `<h4>${esc(base(a.path))}</h4><p>${edit ? 'Правка' : 'Новый текст файла'}${where ? ` в <code>${esc(where)}</code>` : ''}, ${num(...size) || 'пусто'}</p>`;
    [body, lang] = edit ? [[...lines(a.old_text).map((l) => `- ${l}`), ...lines(a.new_text).map((l) => `+ ${l}`)].join('\n'), 'diff'] : [a.content, ext];
  } else if (i.name === 'save_attachment') { head = '<h4>Сохранить вложение в проект</h4>'; [body, lang] = [`${a.name} → ${a.path}`, '']; }
  else if (cmd) { head = '<h4>Выполнить команду</h4>'; [body, lang] = [a.command, 'bash']; }
  else { head = `<h4>${esc(i.name.replace(/^mcp__/, '').replace('__', ': '))}</h4><p>Действие плагина</p>`; [body, lang] = [JSON.stringify(a, null, 2), 'json']; }
  const long = esc(body).length > 12_000, r = result(i);
  let html = head + code(long ? slices(clean(body), 6000)[0] : body, lang) + (long ? '<p>Это только начало. Полный текст в файле выше.</p>' : '');
  const out = r.text.trim(), tail = out.length > 3000 ? `…\n${out.slice(-3000)}` : out;
  if (i.status === 'ok') html += `<p><b>✓ ${cmd ? 'Выполнено' : 'Готово'}</b></p>${out && !size ? details('Вывод', code(tail)) : ''}`;
  if (i.status === 'fail') html += `<p><b>Не получилось${r.code ? `, код ${esc(r.code)}` : ''}</b></p>${out ? details('Вывод', code(tail), true) : ''}`;
  if (i.status === 'denied') html += '<p><b>Отклонено</b></p>';
  if (i.status === 'run') html += '<p><b>Выполняю…</b></p>';
  return { html, full: long ? { name: edit ? 'правка.diff' : write ? base(a.path) : cmd ? 'команда.sh' : 'действие.json', text: String(body) } : null };
}

// Изменения в проекте: файл на строку, внутри раскрывается сам текст правок.
export function changes(g, name) {
  if (!g.repo) return ['<p>В этой папке нет репозитория Git, поэтому сравнивать не с чем.</p>'];
  if (!g.files.length) return [`<p>Изменений нет. Ветка <code>${esc(g.branch)}</code>.</p>`];
  const list = parseDiff(g.diff), all = [...list, ...g.files.filter((f) => !list.some((d) => d.path === f.path)).map((f) => ({ path: f.path, note: f.status === '??' ? 'Новый файл' : '', plus: 0, minus: 0, hunks: [] }))];
  const total = num(all.reduce((s, f) => s + f.plus, 0), all.reduce((s, f) => s + f.minus, 0));
  return join([`<h3>${some(all.length, 'файл изменён', 'файла изменено', 'файлов изменено')}</h3><p>${esc(name)}, ветка <code>${esc(g.branch)}</code>${total ? `, ${total}` : ''}</p>`,
    ...all.map((f) => {
      const title = `<b>${esc(base(f.path))}</b> ${num(f.plus, f.minus) || esc(f.note || '')}`, where = [dir(f.path) && `<code>${esc(dir(f.path))}</code>`, f.note && num(f.plus, f.minus) && esc(f.note)].filter(Boolean).join(', ');
      const text = f.hunks.map((x) => `@@ строка ${x.from} @@\n${x.lines.map(([k, , l]) => (k === 'add' ? '+' : k === 'del' ? '-' : ' ') + l).join('\n')}`).join('\n');
      const cut = text.length > 8000;
      return text ? details(title, (where ? `<p>${where}</p>` : '') + code(cut ? slices(text, 7800)[0] : text, 'diff') + (cut ? '<p>Показано начало, остальное смотрите на компьютере.</p>' : ''), all.length === 1) : `<p>${title}${where ? ` (${where})` : ''}</p>`;
    })]);
}
