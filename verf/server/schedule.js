import { config, saveConfig, sessions, newId } from './store.js';
import { send } from './agent.js';

const day = (d) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
const hhmm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
export const isDue = (t, now) => t.enabled && t.days.includes(now.getDay()) && hhmm(now) >= t.time && t.lastRun !== day(now);

export function saveTask(t) {
  if (!t.name?.trim() || !t.prompt?.trim()) throw new Error('Нужны название и задание');
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(t.time)) throw new Error('Время должно быть в виде ЧЧ:ММ');
  if (!t.days?.length) throw new Error('Выберите хотя бы один день');
  if (!t.workspace || !t.model) throw new Error('Сначала откройте проект и выберите модель');
  const now = new Date(), old = config.schedule.find((x) => x.id === t.id);
  const task = { ...old, ...t, id: old?.id || newId() };
  // Время на сегодня уже прошло: первый запуск будет в следующий подходящий день.
  if ((!old || old.time !== t.time || (!old.enabled && t.enabled)) && hhmm(now) >= t.time) task.lastRun = day(now);
  config.schedule = old ? config.schedule.map((x) => (x.id === old.id ? task : x)) : [...config.schedule, task];
  saveConfig();
}
export function tick(onCreate, now = new Date()) {
  for (const t of config.schedule) {
    if (!isDue(t, now)) continue;
    t.lastRun = day(now); saveConfig();
    const s = sessions.create({ title: t.name, workspace: t.workspace, provider: t.provider, model: t.model, effort: t.effort, mode: t.mode, scheduled: true });
    onCreate(s);
    send(s.id, t.prompt, 'schedule');
  }
}
