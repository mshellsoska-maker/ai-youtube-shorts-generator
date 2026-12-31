// Общее для интерфейса и бота: подписи, правила и разбор изменений. Без обращений к странице и к диску.
export const EFFORT = [['', 'Обычно'], ['low', 'Быстро'], ['medium', 'Средне'], ['high', 'Глубоко'], ['xhigh', 'Очень глубоко'], ['max', 'Максимум']];
export const MODES = [['ask', 'Спрашивать обо всём'], ['edits', 'Правки без вопросов'], ['auto', 'Полный доступ']];
export const base = (p) => p.split(/[\\/]/).filter(Boolean).pop() || p;
export const modelName = (id) => id.split('/').pop().replace(/^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?$/, (_, n, a, b) => `Claude ${n[0].toUpperCase()}${n.slice(1)} ${a}${b ? '.' + b : ''}`);
export const where = (w) => (w.type === 'ssh' ? `${base(w.path)} на ${w.host}` : base(w.path));
export const some = (n, one, few, many) => `${n} ${n % 10 === 1 && n % 100 !== 11 ? one : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? few : many}`;
export const IDEAS = [
  ['folder', 'Разобраться в проекте', 'Из чего состоит и с чего начать', 'Расскажи, как устроен этот проект: главные части, как они связаны и с чего начать чтение.'],
  ['search', 'Найти ошибку', 'Опишите, что идёт не так', 'Найди и исправь ошибку: '],
  ['check', 'Написать тесты', 'Для функции, файла или модуля', 'Напиши тесты для '],
  ['diff', 'Проверить изменения', 'Что может сломаться до коммита', 'Посмотри мои незакоммиченные изменения и скажи, что в них может сломаться.'],
];
// Доллары для людей: мелочь не превращается в «$0.00».
export const money = (x) => (!x ? '$0' : x < 0.01 ? 'меньше $0.01' : `$${x.toFixed(2)}`);
export const spent = (x) => (x.rough && x.cost >= 0.01 ? '≈' : '') + money(x.cost);
export const lines = (t) => (t ? String(t).replace(/\n$/, '').split('\n') : []);
export const sizeOf = (i) => (i.name === 'edit_file' ? [lines(i.input.new_text).length, lines(i.input.old_text).length] : i.name === 'write_file' ? [lines(i.input.content).length, 0] : null);

// Разбирает вывод git diff на файлы и участки, чтобы показывать строки с номерами, а не служебный текст.
export function parseDiff(text) {
  const out = []; let f, hunk, a = 0, b = 0;
  for (const l of text.split(/\r?\n/)) {
    if (l.startsWith('diff --git ')) { out.push(f = { path: l.replace(/^diff --git "?a\/.* "?b\/(.*?)"?$/, '$1'), plus: 0, minus: 0, hunks: [] }); hunk = null; continue; }
    if (!f) continue;
    const at = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(l);
    if (at) { a = +at[1]; b = +at[2]; f.hunks.push(hunk = { from: b, lines: [] }); continue; }
    if (!hunk) { if (l.startsWith('new file')) f.note = 'Новый файл'; else if (l.startsWith('deleted')) f.note = 'Файл удалён'; else if (l.startsWith('rename from ')) f.note = `Был ${l.slice(12)}`; else if (l.startsWith('Binary')) f.note = 'Двоичный файл'; continue; }
    if (l[0] === '+') { f.plus++; hunk.lines.push(['add', b++, l.slice(1)]); } else if (l[0] === '-') { f.minus++; hunk.lines.push(['del', a++, l.slice(1)]); } else if (l[0] === ' ') { a++; hunk.lines.push(['', b++, l.slice(1)]); }
  }
  return out;
}
