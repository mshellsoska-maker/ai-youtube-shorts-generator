// Время словами → { at, rest }: «18:30 проверь тесты», «через 40 минут», «завтра в 9», «2ч». null, если времени в начале нет.
const END = '(?=[\\s,]|$)', WORDS = { 'час': 60, 'полчаса': 30, 'минуту': 1, 'день': 1440 };
export function parseWhen(s, now = new Date()) {
  s = s.trim(); const rest = (m) => s.slice(m[0].length).replace(/^[\s,]+/, '');
  let m = new RegExp(`^через\\s+(${Object.keys(WORDS).join('|')})${END}`, 'i').exec(s);
  if (m) return { at: +now + WORDS[m[1].toLowerCase()] * 6e4, rest: rest(m) };
  m = new RegExp(`^(?:через\\s+)?(\\d{1,3})\\s*(минут[уы]?|мин|м|час(?:а|ов)?|ч|дн(?:я|ей)|день|д)\\.?${END}`, 'i').exec(s);
  if (m) { const u = m[2].toLowerCase()[0]; return Number(m[1]) ? { at: +now + m[1] * (u === 'м' ? 1 : u === 'ч' ? 60 : 1440) * 6e4, rest: rest(m) } : null; }
  m = new RegExp(`^(сегодня|завтра|послезавтра)?\\s*(в\\s+)?(\\d{1,2})(?:[:.](\\d{2}))?${END}`, 'i').exec(s);
  if (!m || !(m[1] || m[2] || m[4]) || m[3] > 23 || m[4] > 59) return null; // просто число в начале это часть задачи, а не время
  const d = new Date(now), word = m[1]?.toLowerCase(); d.setHours(+m[3], +(m[4] || 0), 0, 0);
  if (word === 'завтра' || word === 'послезавтра') d.setDate(d.getDate() + (word === 'завтра' ? 1 : 2));
  else if (d <= now) { if (word) return null; d.setDate(d.getDate() + 1); }
  return { at: +d, rest: rest(m) };
}
