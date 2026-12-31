import http from 'node:http';
// Сервер моделей для тестов: отдаёт заранее заданные ходы и запоминает запросы.
export async function mockModels(turns) {
  const seen = [], heard = [];
  const srv = http.createServer(async (req, res) => {
    const raw = []; for await (const c of req) raw.push(c); const body = Buffer.concat(raw).toString();
    if (req.url.endsWith('/audio/transcriptions')) { const f = await new Response(Buffer.concat(raw), { headers: { 'content-type': req.headers['content-type'] } }).formData(); heard.push({ model: f.get('model'), name: f.get('file').name, size: f.get('file').size, key: req.headers.authorization }); return res.setHeader('content-type', 'application/json').end(JSON.stringify({ text: heard.say })); }
    if (req.method === 'GET') return res.setHeader('content-type', 'application/json').end(JSON.stringify({ object: 'list', data: [{ id: 'test-coder', object: 'model', pricing: { prompt: '0.000001', completion: '0.000002' } }, { id: 'text-embedding-x', object: 'model' }] }));
    const q = JSON.parse(body); seen.push(q);
    const turn = turns.shift() || { text: 'Готово.' };
    if (turn.status) return res.writeHead(turn.status, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: turn.error || 'плохой запрос' } }));
    res.setHeader('content-type', 'text/event-stream');
    if (turn.hang) { res.write(': ping\n\n'); return; }
    if (req.url.includes('/messages')) return anthropic(res, turn);
    const send = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    if (turn.think) send({ reasoning_content: turn.think });
    for (const w of (turn.text || '').match(/\S+\s*/g) || []) { send({ content: w }); if (turn.slow) await new Promise((r) => setTimeout(r, turn.slow)); }
    (turn.calls || []).forEach(([name, args], index) => {
      const a = typeof args === 'string' ? args : JSON.stringify(args);
      send({ tool_calls: [{ index, id: `c${seen.length}_${index}`, type: 'function', function: { name, arguments: a.slice(0, 5) } }] });
      send({ tool_calls: [{ index, function: { arguments: a.slice(5) } }] });
    });
    send({}, turn.finish || (turn.calls ? 'tool_calls' : 'stop'));
    res.write(`data: ${JSON.stringify({ id: 'x', choices: [], usage: { prompt_tokens: 1000, completion_tokens: 100, prompt_tokens_details: { cached_tokens: 400 } } })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${srv.address().port}`, seen, heard, turns, close: () => { srv.closeAllConnections(); srv.close(); } };
}
function anthropic(res, t) {
  const ev = (type, d = {}) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`);
  ev('message_start', { message: { id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-6', content: [], stop_reason: null, usage: { input_tokens: 1000, output_tokens: 1, cache_read_input_tokens: 500, cache_creation_input_tokens: 0 } } });
  let index = 0;
  const block = (start, ...deltas) => { ev('content_block_start', { index, content_block: start }); deltas.forEach((delta) => ev('content_block_delta', { index, delta })); ev('content_block_stop', { index }); index++; };
  if (t.think) block({ type: 'thinking', thinking: '', signature: '' }, { type: 'thinking_delta', thinking: t.think }, { type: 'signature_delta', signature: 'sig' });
  if (t.text) block({ type: 'text', text: '' }, { type: 'text_delta', text: t.text });
  for (const [name, args] of t.calls || []) block({ type: 'tool_use', id: `tu_${index}`, name, input: {} }, { type: 'input_json_delta', partial_json: JSON.stringify(args) });
  ev('message_delta', { delta: { stop_reason: t.finish || (t.calls ? 'tool_use' : 'end_turn') }, usage: { output_tokens: 100 } });
  ev('message_stop'); res.end();
}
