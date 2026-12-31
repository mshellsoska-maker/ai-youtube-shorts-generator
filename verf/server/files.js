// Файлы, присланные в чат. Лежат в папке настроек, пока жива сессия; в проект попадают только с разрешения.
import fs from 'node:fs';
import path from 'node:path';
import { DIR, sessions, newId } from './store.js';

const HOME = path.join(DIR, 'files'), pending = new Map(); // номер → сведения о файле, который ещё не попал в сессию
fs.mkdirSync(HOME, { recursive: true, mode: 0o700 });
const at = (id) => path.join(HOME, id);
export const MAX_TEXT = 60_000;

// Тип определяется по содержимому: названию файла верить нельзя.
function kindOf(b) {
  const head = b.subarray(0, 12).toString('latin1');
  const image = head.startsWith('\x89PNG') ? 'png' : head.startsWith('\xff\xd8\xff') ? 'jpeg' : head.startsWith('GIF8') ? 'gif' : head.startsWith('RIFF') && head.endsWith('WEBP') ? 'webp' : '';
  if (image) return { kind: b.length < 3.7e6 ? 'image' : 'binary', mime: `image/${image}` };
  if (head.startsWith('%PDF-')) return { kind: b.length < 15e6 ? 'pdf' : 'binary', mime: 'application/pdf' };
  try { if (!b.includes(0)) { new TextDecoder('utf-8', { fatal: true }).decode(b); return { kind: 'text', mime: 'text/plain' }; } } catch { /* не текст */ }
  return { kind: 'binary', mime: 'application/octet-stream' };
}
export function addFile({ name, data }, who) {
  const b = Buffer.from(data), mine = [...pending.values()].filter((f) => f.who === who);
  if (!b.length) throw new Error('Файл пустой');
  if (mine.length >= 20 || mine.reduce((n, f) => n + f.size, b.length) > 100e6) throw new Error('Слишком много файлов ждут отправки. Напишите, что сделать с уже присланными.');
  const clean = String(name || 'файл').split(/[\\/]/).pop().replace(/[\0-\x1f\x7f"<>]/g, '').slice(-120) || 'файл';
  const f = { id: newId(), name: clean, size: b.length, ...kindOf(b) };
  fs.writeFileSync(at(f.id), b, { mode: 0o600 }); pending.set(f.id, { ...f, who }); return f;
}
const waiting = (id, who) => { const f = pending.get(id); if (!f || f.who !== who) throw new Error('Файл больше не доступен. Пришлите его ещё раз.'); return f; };
export const bytesOf = (f) => fs.readFileSync(at(f.id));
export const pendingBytes = (id, who) => { waiting(id, who); return fs.readFileSync(at(id)); };
// Файлы переходят в сессию: теперь их удалит только удаление сессии.
export const claim = (ids, who) => ids.map((id) => waiting(id, who)).map(({ who: _, ...f }) => { pending.delete(f.id); return f; });
export const dropFiles = (s) => { for (const f of s.files || []) fs.rmSync(at(f.id), { force: true }); };
export function sweep() {
  const used = new Set(sessions.list().flatMap((s) => (s.files || []).map((f) => f.id)));
  for (const f of fs.readdirSync(HOME)) if (!used.has(f)) fs.rmSync(at(f), { force: true });
}
// Что увидит модель вместе с текстом задачи. Картинки и PDF добавит providers.js.
export function describe(files, canSave) {
  return files.map((f) => {
    const size = f.size < 1024 ? `${f.size} B` : `${Math.ceil(f.size / 1024)} KB`, text = f.kind === 'text' ? bytesOf(f).toString('utf8') : '';
    return `<attachment name="${f.name}" size="${size}">\n${f.kind === 'text' ? text.slice(0, MAX_TEXT) + (text.length > MAX_TEXT ? `\n… only the first ${MAX_TEXT} of ${text.length} characters are shown …` : '') : f.kind === 'binary' ? 'The contents of this file cannot be shown here.' : 'Shown separately in this message.'}\n</attachment>`;
  }).join('\n') + (canSave ? '\nIf an attached file itself is needed in the project, put it there with save_attachment.' : '');
}
