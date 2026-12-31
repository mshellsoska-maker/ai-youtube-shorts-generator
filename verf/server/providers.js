// Модели. История хранится в формате Anthropic; для остальных сервисов она переводится в Chat Completions.
import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import { config } from './store.js';
import { bytesOf } from './files.js';

export const PROVIDERS = [
  { id: 'anthropic', name: 'Anthropic', env: 'ANTHROPIC_API_KEY', page: 'https://platform.claude.com/settings/keys' },
  { id: 'openai', name: 'OpenAI', env: 'OPENAI_API_KEY', url: 'https://api.openai.com/v1', page: 'https://platform.openai.com/api-keys' },
  { id: 'google', name: 'Google Gemini', env: 'GEMINI_API_KEY', url: 'https://generativelanguage.googleapis.com/v1beta/openai/', page: 'https://aistudio.google.com/apikey' },
  { id: 'deepseek', name: 'DeepSeek', env: 'DEEPSEEK_API_KEY', url: 'https://api.deepseek.com', page: 'https://platform.deepseek.com/api_keys' },
  { id: 'moonshot', name: 'Kimi (Moonshot)', env: 'MOONSHOT_API_KEY', url: 'https://api.moonshot.ai/v1', page: 'https://platform.moonshot.ai/console/api-keys' },
  { id: 'openrouter', name: 'OpenRouter', env: 'OPENROUTER_API_KEY', url: 'https://openrouter.ai/api/v1', page: 'https://openrouter.ai/keys' },
  { id: 'ollama', name: 'Ollama', url: 'http://127.0.0.1:11434/v1', noKey: true, editable: true },
  { id: 'custom', name: 'Свой сервер', url: '', noKey: true, editable: true },
];
const provider = (id) => { const p = PROVIDERS.find((x) => x.id === id); if (!p) throw new Error('Неизвестный сервис моделей'); return p; };
const urlOf = (p) => (p.editable && config.urls[p.id]) || process.env[`VERF_${p.id.toUpperCase()}_URL`] || p.url;
const keyOf = (p) => config.keys[p.id] || (p.env && process.env[p.env]) || '';
export const providerState = () => PROVIDERS.map((p) => ({ ...p, url: urlOf(p), hasKey: !!keyOf(p), ready: p.noKey ? !!urlOf(p) : !!keyOf(p) }));

function client(id) {
  const p = provider(id), key = keyOf(p);
  if (id === 'anthropic') {
    if (!key) throw new Error('Добавьте ключ Anthropic в разделе «Модели»');
    return new Anthropic({ apiKey: key, ...(process.env.VERF_ANTHROPIC_URL && { baseURL: process.env.VERF_ANTHROPIC_URL }) });
  }
  if (!p.noKey && !key) throw new Error(`Добавьте ключ ${p.name} в разделе «Модели»`);
  if (!urlOf(p)) throw new Error('Укажите адрес сервера в разделе «Модели»');
  return new OpenAI({ apiKey: key || 'none', baseURL: urlOf(p) });
}

// $ за 1 млн токенов: вход, выход, чтение кэша. Официальные цены Anthropic на 10.12.2026.
const PRICES = [
  [/^claude-(fable|mythos)-5-2/, 8, 40, 0.2], [/^claude-(fable|mythos)-5/, 10, 50, 1],
  [/^claude-opus-5-[56]/, 4, 20, 0.2], [/^claude-opus-(5|4-[678])/, 5, 25, 0.5],
  [/^claude-sonnet-5-[56]/, 2, 10, 0.1], [/^claude-sonnet-5/, 2, 10, 0.2], [/^claude-sonnet-4-6/, 3, 15, 0.3],
  [/^claude-haiku-5-5/, 0.1, 0.5, 0.01], [/^claude-haiku-4-5/, 1, 5, 0.1],
];
const priceOf = (id) => { const r = PRICES.find(([re]) => re.test(id)); return r && { input: r[1], output: r[2], cached: r[3], write: r[1] * 1.25 }; };

const catalog = new Map(); // «сервис/модель» → сведения из списка моделей
const NOT_CHAT = /embed|whisper|tts|dall-e|image|audio|moderation|realtime|transcribe|sora|veo|imagen|rerank/i;
export async function listModels(id) {
  const c = client(id), out = [];
  if (id === 'anthropic') {
    for await (const m of c.models.list()) out.push({ id: m.id, name: m.display_name, context: m.max_input_tokens, maxOutput: m.max_tokens, price: priceOf(m.id) });
  } else {
    for await (const m of c.models.list()) {
      const name = m.id.replace(/^models\//, '');
      if (NOT_CHAT.test(name)) continue;
      const q = m.pricing, price = q && Number(q.prompt) >= 0 ? { input: q.prompt * 1e6, output: q.completion * 1e6, cached: (q.input_cache_read ?? q.prompt) * 1e6, write: (q.input_cache_write ?? q.prompt) * 1e6 } : undefined;
      out.push({ id: name, name: m.name || name, context: m.context_length, price });
    }
    out.sort((a, b) => a.name.localeCompare(b.name));
  }
  for (const m of out) catalog.set(`${id}/${m.id}`, m);
  return out;
}

// Цены приходят вместе со списком моделей. После перезапуска его ещё никто не открывал, поэтому запрашиваем сами, один раз.
const listed = new Map();
function prices(id, model) {
  if (id === 'anthropic' || catalog.has(`${id}/${model}`)) return null;
  if (!listed.has(id)) listed.set(id, listModels(id).catch(() => { listed.delete(id); }));
  return Promise.race([listed.get(id), new Promise((r) => { setTimeout(r, 10_000).unref(); })]);
}
// Примерная цена за миллион токенов для сервисов, которые её не сообщают. Нужна, чтобы работали лимиты.
const ROUGH = { input: 3, cached: 0.3, output: 15 };

// Возвращает { content, stop, usage, cost, guess, note }: cost равна null, если цена неизвестна, тогда guess это примерный расчёт. emit получает кусочки ответа по мере появления.
export async function complete({ provider: id, model, effort, system, tools, messages, signal, emit }) {
  if (!model) throw new Error('Выберите модель');
  const known = prices(id, model);
  const via = id === 'anthropic' ? viaAnthropic : viaChat, by = `${id}/${model}`, off = new Set(); let r;
  for (;;) {
    try { r = await via({ id, model, effort, system, tools, messages, signal, emit, off }); break; }
    catch (e) {
      // Модель не открыла картинку или PDF. Повторяем без них, иначе сессия сломалась бы навсегда: сначала без новых, потом без всех.
      const seen = (list) => list.flatMap((m) => (Array.isArray(m.content) ? m.content.filter((b) => b.type === 'x_file' && !off.has(b) && !b.off?.includes(by)) : []));
      const fresh = seen(messages.slice(messages.findLastIndex((m) => m.role === 'assistant') + 1)), hide = fresh.length ? fresh : seen(messages);
      if (![400, 404, 413, 415, 422].includes(e.status) || !hide.length) throw e;
      hide.forEach((b) => off.add(b));
    }
  }
  if (off.size) { for (const b of off) (b.off ??= []).push(by); r.note = [r.note, `Модель не открыла вложение: ${[...off].map((b) => b.name).join(', ')}. Для картинок и PDF выберите модель, которая их понимает.`].filter(Boolean).join(' '); }
  await known;
  const price = catalog.get(`${id}/${model}`)?.price || (id === 'anthropic' ? priceOf(r.model) : undefined);
  const k = price && /^claude-haiku-5-5/.test(r.model || model) && r.usage.input + r.usage.cached + r.usage.write > 100_000 ? 5 : 1;
  r.cost = price ? (k * (r.usage.input * price.input + r.usage.output * price.output + r.usage.cached * price.cached + r.usage.write * price.write)) / 1e6 : null;
  r.guess = price || id === 'ollama' ? 0 : ((r.usage.input + r.usage.write) * ROUGH.input + r.usage.cached * ROUGH.cached + r.usage.output * ROUGH.output) / 1e6;
  return r;
}

// Вложение в виде, который понимает сервис. Скрытое или удалённое заменяется строкой.
function media(b, by, off, form) {
  if (off.has(b) || b.off?.includes(by)) return { type: 'text', text: `[${b.name}: this model cannot open the attachment]` };
  let data; try { data = bytesOf(b).toString('base64'); } catch { return { type: 'text', text: `[${b.name}: the attachment is no longer available]` }; }
  return form(b, data);
}
const forAnthropic = (b, data) => ({ type: b.kind === 'pdf' ? 'document' : 'image', source: { type: 'base64', media_type: b.mime, data } });
const forChat = (b, data) => (b.kind === 'pdf' ? { type: 'file', file: { filename: b.name, file_data: `data:${b.mime};base64,${data}` } } : { type: 'image_url', image_url: { url: `data:${b.mime};base64,${data}` } });

// Речь → текст. Подходит первый сервис, для которого есть ключ.
const SPEECH = { openai: 'gpt-transcribe', openrouter: 'openai/gpt-transcribe', google: 'gemini-flash-latest' };
export const canHear = () => Object.keys(SPEECH).some((x) => keyOf(provider(x)));
export async function transcribe({ data, name, mime }, signal = AbortSignal.timeout(120_000)) {
  const id = Object.keys(SPEECH).find((x) => keyOf(provider(x)));
  if (!id) throw new Error('Чтобы бот понимал голос, нужен ключ OpenAI, OpenRouter или Google Gemini. Добавьте его на компьютере: Verf, раздел «Модели».');
  let text;
  if (id === 'google') {
    const res = await fetch(`${urlOf(provider(id)).replace(/openai\/?$/, '')}models/${SPEECH[id]}:generateContent`, {
      method: 'POST', signal, headers: { 'content-type': 'application/json', 'x-goog-api-key': keyOf(provider(id)) },
      body: JSON.stringify({ contents: [{ parts: [{ text: 'Transcribe the speech word for word in its original language. Reply with the transcript only.' }, { inline_data: { mime_type: mime, data: Buffer.from(data).toString('base64') } }] }] }),
    });
    const r = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Не получилось распознать речь: ${r.error?.message || res.status}`);
    text = (r.candidates?.[0]?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || '').join('');
  } else text = (await client(id).audio.transcriptions.create({ file: new File([data], name, { type: mime }), model: SPEECH[id], response_format: 'json' }, { signal })).text;
  if (!text?.trim()) throw new Error('В записи не слышно слов.');
  return { text: text.trim(), known: id !== 'google' };
}

const ADAPTIVE = /^claude-((fable|mythos|haiku|sonnet|opus)-5|opus-4-[678]|sonnet-4-6)/;
const FALLBACK = /^claude-(fable-5-[12]|opus-5|sonnet-5-[56])/;
async function viaAnthropic({ id, model, effort, system, tools, messages, signal, emit, off }) {
  const c = client(id), shown = (b) => (b.type === 'x_file' ? media(b, `${id}/${model}`, off, forAnthropic) : b);
  const params = {
    model, system, max_tokens: catalog.get(`${id}/${model}`)?.maxOutput || (ADAPTIVE.test(model) ? 128_000 : 32_000),
    cache_control: { type: 'ephemeral' },
    tools: tools.map((t) => ({ ...t, eager_input_streaming: true })),
    messages: messages.map(({ role, content }) => ({ role, content: typeof content === 'string' ? content : content.map(shown).filter((b) => !b.type.startsWith('x_')).map(({ _extra, ...b }) => b) }))
      .filter((m) => m.content.length),
  };
  if (ADAPTIVE.test(model)) params.thinking = { type: 'adaptive', display: 'summarized' };
  if (effort) params.output_config = { effort };
  if (FALLBACK.test(model)) { params.betas = ['server-side-fallback-2026-07-01']; params.fallbacks = 'default'; }
  for (let attempt = 0; ; attempt++) {
    const stream = c.beta.messages.stream(params, { signal });
    stream.on('streamEvent', (e) => {
      if (e.type === 'content_block_start' && e.content_block.type === 'thinking') emit({ type: 'thinking', text: '' });
      if (e.type === 'content_block_start' && e.content_block.type === 'tool_use') emit({ type: 'tool-start', name: e.content_block.name });
      if (e.type !== 'content_block_delta') return;
      if (e.delta.type === 'text_delta') emit({ type: 'text', text: e.delta.text });
      if (e.delta.type === 'thinking_delta') emit({ type: 'thinking', text: e.delta.thinking });
    });
    try {
      const m = await stream.finalMessage(), u = m.usage;
      let note = '';
      if (m.stop_reason === 'refusal') note = `Модель отказалась отвечать${m.stop_details?.category ? ` (${m.stop_details.category})` : ''}.`;
      else if (m.model !== model && !m.model.startsWith(model)) note = `Ответила запасная модель: ${m.model}.`;
      return { model: m.model, content: m.content, stop: m.stop_reason, note, usage: { input: u.input_tokens, output: u.output_tokens, cached: u.cache_read_input_tokens || 0, write: u.cache_creation_input_tokens || 0 } };
    } catch (e) {
      // Обрыв связи или неразборчивый JSON: повторяем ход. Ошибки API SDK уже повторил сам.
      if (signal.aborted || e instanceof Anthropic.APIError || attempt >= 2) throw e;
      emit({ type: 'reset' });
    }
  }
}

export function toChat(system, messages, id, shown = (b) => b) {
  const out = [{ role: 'system', content: system }];
  for (const m of messages) {
    if (typeof m.content === 'string') { out.push({ role: m.role, content: m.content }); continue; }
    if (m.role === 'user') {
      for (const b of m.content) if (b.type === 'tool_result') out.push({ role: 'tool', tool_call_id: b.tool_use_id, content: b.content });
      const text = m.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
      const seen = m.content.filter((b) => b.type === 'x_file').map(shown);
      if (seen.length) out.push({ role: 'user', content: [...seen, { type: 'text', text }] }); else if (text) out.push({ role: 'user', content: text });
      continue;
    }
    const text = m.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    const calls = m.content.filter((b) => b.type === 'tool_use');
    if (!text && !calls.length) continue;
    const msg = { role: 'assistant', content: text || null };
    if (calls.length) msg.tool_calls = calls.map((b) => ({ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input) }, ...(m.by === id && b._extra && { extra_content: b._extra }) }));
    // Рассуждения возвращаем только тому сервису, который их прислал.
    const think = m.by === id && m.content.find((b) => b.type === 'x_reasoning');
    if (think?.text) msg.reasoning_content = think.text;
    if (think?.details) msg.reasoning_details = think.details;
    out.push(msg);
  }
  return out;
}

async function viaChat({ id, model, effort, system, tools, messages, signal, emit, off }) {
  const stream = await client(id).chat.completions.create({
    model, stream: true, stream_options: { include_usage: true }, messages: toChat(system, messages, id, (b) => media(b, `${id}/${model}`, off, forChat)),
    ...(tools.length && { tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } })) }),
    ...(effort && { reasoning_effort: effort }),
  }, { signal });
  let text = '', think = '', finish = '', usage = {};
  const details = [], calls = [];
  for await (const chunk of stream) {
    if (chunk.usage) usage = chunk.usage;
    const ch = chunk.choices?.[0];
    if (!ch) continue;
    const d = ch.delta || {};
    if (d.content) { text += d.content; emit({ type: 'text', text: d.content }); }
    const r = d.reasoning_content || d.reasoning;
    if (r) { if (d.reasoning_content) think += r; emit({ type: 'thinking', text: r }); }
    if (d.reasoning_details) details.push(...d.reasoning_details);
    for (const t of d.tool_calls || []) {
      // Некоторые серверы не присылают index и отдают вызов целиком.
      const i = t.index ?? (t.id ? calls.length : Math.max(calls.length - 1, 0));
      const call = (calls[i] ??= { id: '', name: '', args: '' });
      if (t.id) call.id = t.id;
      if (t.function?.name && !call.name) { call.name = t.function.name; emit({ type: 'tool-start', name: call.name }); }
      if (t.function?.arguments) call.args += t.function.arguments;
      if (t.extra_content) call.extra = t.extra_content;
    }
    if (ch.finish_reason) finish = ch.finish_reason;
  }
  signal.throwIfAborted();
  if (!finish) throw new Error('Соединение с моделью оборвалось до конца ответа');
  const content = [];
  if (think || details.length) content.push({ type: 'x_reasoning', text: think, ...(details.length && { details }) });
  if (text) content.push({ type: 'text', text });
  for (const c of calls.filter(Boolean)) {
    let input = {}, bad = '';
    try { input = JSON.parse(c.args || '{}'); } catch { bad = 'Tool arguments are not valid JSON'; }
    content.push({ type: 'tool_use', id: (c.id || `call_${crypto.randomUUID()}`).replace(/[^\w-]/g, '_'), name: c.name, input, ...(bad && { x_bad: bad }), ...(c.extra && { _extra: c.extra }) });
  }
  const cached = usage.prompt_tokens_details?.cached_tokens ?? usage.prompt_cache_hit_tokens ?? 0;
  const stop = finish === 'length' ? 'max_tokens' : finish === 'content_filter' ? 'refusal' : calls.length ? 'tool_use' : 'end_turn';
  return { model, content, stop, note: stop === 'refusal' ? 'Ответ остановлен фильтром сервиса.' : '', usage: { input: Math.max(0, (usage.prompt_tokens || 0) - cached), output: usage.completion_tokens || 0, cached, write: 0 } };
}
