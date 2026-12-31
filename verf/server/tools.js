const S = (props, required) => ({ type: 'object', properties: props, required });
const str = (description) => ({ type: 'string', description });
const int = (description) => ({ type: 'integer', description });

export const TOOLS = [
  { name: 'list_dir', description: 'List files and folders in a project directory.', input_schema: S({ path: str('Path relative to the project root; "." for the root') }, ['path']) },
  { name: 'read_file', description: 'Read a text file with line numbers. Long files are returned in parts: use offset to continue.', input_schema: S({ path: str('Path relative to the project root'), offset: int('First line, from 1'), limit: int('Number of lines, 1500 by default') }, ['path']) },
  { name: 'search', description: 'Search file contents with an extended regular expression. Returns path:line:text, up to 200 matches.', input_schema: S({ pattern: str('Extended regular expression'), path: str('Folder or file to search, "." by default') }, ['pattern']) },
  { name: 'edit_file', description: 'Replace a fragment in an existing file. old_text must match exactly and occur once; include surrounding lines to make it unique.', input_schema: S({ path: str('Path relative to the project root'), old_text: str('Exact existing text, without line numbers'), new_text: str('Replacement text') }, ['path', 'old_text', 'new_text']) },
  { name: 'write_file', description: 'Create a file or replace its whole contents. For small changes to an existing file use edit_file.', input_schema: S({ path: str('Path relative to the project root'), content: str('Full file contents') }, ['path', 'content']) },
  { name: 'run_command', description: 'Run a shell command in the project root and return its output and exit code. Each call is a new shell. Not for servers or interactive programs: the command must finish.', input_schema: S({ command: str('Command to run'), timeout: int('Limit in seconds, 120 by default, 600 at most') }, ['command']) },
  { name: 'save_attachment', description: 'Copy a file the user attached to this conversation into the project. Existing files at that path are replaced.', input_schema: S({ name: str('Attachment name, exactly as given in the message'), path: str('Destination path relative to the project root, including the file name') }, ['name', 'path']) },
];
// Есть только в сессиях, начатых в Telegram.
export const SEND_FILE = { name: 'send_file', description: 'Send a file from the project to the user in the Telegram chat, for example a report, an image or a build. Use it when the user asks for a file. Up to 50 MB.', input_schema: S({ path: str('Path relative to the project root'), caption: str('Short caption, optional') }, ['path']) };
const EDITS = new Set(['edit_file', 'write_file', 'save_attachment']);
export const READS = new Set(['list_dir', 'read_file', 'search', 'send_file']);

// Запись в .git меняет то, что git потом сам запускает, поэтому это не простая правка: о ней спрашиваем и в режиме «Правки без вопросов».
const HOOKS = /(^|[\\/])(\.git|git~1)[. ]*([\\/]|$)/i;
export function needsApproval(name, mode, input) {
  if (READS.has(name) || mode === 'auto') return false;
  return !(mode === 'edits' && EDITS.has(name) && !HOOKS.test(input?.path || ''));
}
export function checkInput(name, input) {
  const schema = [...TOOLS, SEND_FILE].find((t) => t.name === name)?.input_schema;
  if (!input || typeof input !== 'object' || Array.isArray(input)) return 'Tool input must be a JSON object';
  if (!schema) return null;
  for (const k of schema.required) if (input[k] === undefined) return `Missing required parameter: ${k}`;
  for (const [k, v] of Object.entries(input)) {
    const type = schema.properties[k]?.type;
    if (type === 'string' && typeof v !== 'string') return `Parameter ${k} must be a string`;
    if (type === 'integer' && !(Number.isInteger(v) && v > 0)) return `Parameter ${k} must be a positive integer`;
  }
  return null;
}
const clip = (t, n = 60_000) => (t.length > n ? `${t.slice(0, n / 2)}\n… ${t.length - n} characters omitted …\n${t.slice(-n / 2)}` : t);

// Возвращает { text, change? }. change нужен интерфейсу, чтобы показать правку.
export async function runTool(ws, name, a, { signal, onData, attachment, sendFile } = {}) {
  switch (name) {
    case 'list_dir': {
      const items = await ws.list(a.path);
      items.sort((x, y) => y.dir - x.dir || x.name.localeCompare(y.name));
      return { text: clip(items.map((i) => i.name + (i.dir ? '/' : '')).join('\n')) || '(empty)' };
    }
    case 'read_file': {
      const lines = (await ws.read(a.path)).split('\n');
      const from = a.offset || 1, part = lines.slice(from - 1, from - 1 + (a.limit || 1500));
      const end = from - 1 + part.length;
      return { text: clip(part.map((l, i) => `${from + i}\t${l}`).join('\n'), 120_000) + (end < lines.length ? `\n(${lines.length} lines in total, shown up to ${end})` : '') };
    }
    case 'search': return { text: clip(await ws.search(a.pattern, a.path || '.', signal)) || 'No matches' };
    case 'edit_file': {
      const src = await ws.read(a.path);
      const n = a.old_text ? src.split(a.old_text).length - 1 : 0;
      if (n !== 1) throw new Error(n ? `old_text occurs ${n} times; add context to make it unique` : 'old_text was not found; read the file again');
      await ws.write(a.path, src.replace(a.old_text, () => a.new_text));
      return { text: `Edited ${a.path}`, change: a.path };
    }
    case 'save_attachment': await ws.write(a.path, attachment(a.name)); return { text: `Saved ${a.name} to ${a.path}`, change: a.path };
    case 'send_file': if (!await ws.bytes(a.path, 50e6)) throw new Error(`File not found: ${a.path}`); sendFile(a); return { text: 'Sent to the user' };
    case 'write_file': await ws.write(a.path, a.content); return { text: `Wrote ${a.path}`, change: a.path };
    case 'run_command': {
      const r = await ws.exec(a.command, { timeout: Math.min(a.timeout || 120, 600) * 1000, signal, onData });
      const note = r.why === 'timeout' ? 'stopped: time limit reached' : r.why === 'aborted' ? 'stopped by the user' : `exit code ${r.code}`;
      return { text: `${clip(r.output)}\n(${note})`.trimStart(), failed: r.code !== 0, change: '*' };
    }
  }
  throw new Error(`Unknown tool: ${name}`);
}
