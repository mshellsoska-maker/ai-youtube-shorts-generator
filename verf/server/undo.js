// Отмена правок агента. Перед первой правкой файла в каждой задаче запоминается, каким он был.
// Изменения, которые внесли команды, сюда не попадают: заранее неизвестно, что именно команда тронет.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DIR } from './store.js';

const HOME = path.join(DIR, 'undo'), KEEP = 10, MAX = 20e6;
fs.mkdirSync(HOME, { recursive: true, mode: 0o700 });
const at = (id) => path.join(HOME, `${id}.json`), hash = (b) => (b ? crypto.createHash('sha256').update(b).digest('hex') : '');
const load = (id) => { try { return JSON.parse(fs.readFileSync(at(id), 'utf8')); } catch { return []; } };
function save(id, steps) {
  steps = steps.slice(-KEEP);
  while (steps.length > 1 && JSON.stringify(steps).length > MAX) steps.shift();
  if (steps.length) fs.writeFileSync(at(id), JSON.stringify(steps), { mode: 0o600 }); else fs.rmSync(at(id), { force: true });
}
export const dropUndo = (id) => fs.rmSync(at(id), { force: true });

// Возвращает функцию, которую нужно вызвать после удачной правки.
export async function remember(s, ws, rel) {
  const name = await ws.relative(rel), was = await ws.bytes(name, MAX / 4).catch(() => undefined); // undefined: файл слишком большой, вернуть его не выйдет
  return async () => {
    const steps = load(s.id); let step = steps.at(-1);
    if (step?.task !== s.task) steps.push(step = { task: s.task, title: s.ask, files: {} });
    step.files[name] ??= { before: was === undefined ? false : was && was.toString('base64') };
    step.files[name].after = hash(await ws.bytes(name, 50e6).catch(() => null)); save(s.id, steps);
  };
}
export async function lastStep(id, ws) {
  const step = load(id).at(-1); if (!step) return null;
  const files = await Promise.all(Object.entries(step.files).map(async ([name, f]) => ({ path: name, lost: f.before === false, created: f.before === null, touched: hash(await ws.bytes(name, 50e6).catch(() => null)) !== f.after })));
  return { task: step.task, title: step.title, files };
}
export async function revert(id, ws, task) {
  const steps = load(id), step = steps.at(-1);
  if (!step || step.task !== task) throw new Error('Эти правки уже отменены или после них были новые');
  const done = [];
  for (const [name, f] of Object.entries(step.files)) {
    if (f.before === false) continue;
    if (f.before === null) await ws.remove(name); else await ws.write(name, Buffer.from(f.before, 'base64'));
    done.push(name);
  }
  save(id, steps.slice(0, -1)); return done;
}
