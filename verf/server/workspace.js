// Рабочая папка: один интерфейс для локального диска и для сервера по SSH.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import pty from 'node-pty';
import ssh2 from 'ssh2';
import { config, saveConfig } from './store.js';

const MAX_FILE = 2 * 1024 * 1024;
const MAX_OUT = 200_000;
const SKIP = ['node_modules', '.git', '.venv', 'venv', '__pycache__', 'dist', 'build', '.next', 'target'];
export const quote = (s) => `'${String(s).replaceAll("'", `'\\''`)}'`;
const err = (message, code, data) => Object.assign(new Error(message), { code, data });

class Workspace {
  constructor(spec) { this.spec = spec; }

  // Абсолютный путь внутри папки. Символические ссылки раскрываются, поэтому выйти через них нельзя.
  async resolve(rel = '.') {
    const p = this.path;
    const root = await this.realpath(this.spec.path);
    let abs = p.resolve(root, rel);
    let probe = abs, tail = '';
    for (;;) {
      const st = await this.lstat(probe);
      if (st) {
        const real = await this.realpath(probe).catch(() => { throw err(`Битая ссылка: ${rel}`); });
        abs = tail ? p.join(real, tail) : real;
        break;
      }
      const up = p.dirname(probe);
      if (up === probe) break;
      tail = p.join(p.basename(probe), tail);
      probe = up;
    }
    const r = p.relative(root, abs);
    if (r === '..' || r.startsWith('..' + p.sep) || p.isAbsolute(r)) throw err(`Путь вне рабочей папки: ${rel}`);
    return abs;
  }
  async list(rel) { return this.readdir(await this.resolve(rel)); }
  async read(rel) {
    const abs = await this.resolve(rel);
    const st = await this.lstat(abs);
    if (!st) throw err(`Файл не найден: ${rel}`, 'ENOENT');
    if (st.isDirectory()) throw err(`Это папка: ${rel}`);
    if (st.size > MAX_FILE) throw err(`Файл больше 2 МБ: ${rel}`);
    const buf = await this.readFile(abs);
    if (buf.includes(0)) throw err(`Двоичный файл: ${rel}`);
    return buf.toString('utf8');
  }
  async write(rel, text) {
    const abs = await this.resolve(rel);
    await this.mkdirp(this.path.dirname(abs));
    await this.writeFile(abs, text);
  }
  // Байты файла; null, если его нет.
  async bytes(rel, max = MAX_FILE) {
    const abs = await this.resolve(rel), st = await this.lstat(abs);
    if (!st) return null;
    if (st.isDirectory()) throw err(`Это папка: ${rel}`);
    if (st.size > max) throw err(`Файл больше ${Math.round(max / 1024 / 1024)} МБ: ${rel}`);
    return this.readFile(abs);
  }
  async remove(rel) { const abs = await this.resolve(rel); if (await this.lstat(abs)) await this.unlink(abs); }
  async relative(rel) { return this.path.relative(await this.realpath(this.spec.path), await this.resolve(rel)); }
  // Файлы, в названии которых есть q.
  async find(q) {
    const out = [], root = await this.resolve('.');
    if (!this.win) {
      const r = await this.exec(`find . -type d \\( ${SKIP.map((d) => `-name ${d}`).join(' -o ')} \\) -prune -o -type f -ipath ${quote(`*${q.replace(/[*?[\]\\]/g, '\\$&')}*`)} -print 2>/dev/null | head -n 60`, { timeout: 20_000 });
      return r.output.split('\n').filter(Boolean).map((l) => l.replace(/^\.\//, ''));
    }
    const walk = async (dir) => { for (const e of await this.readdir(dir)) { if (out.length >= 60) return; const full = this.path.join(dir, e.name); if (e.dir) { if (!SKIP.includes(e.name)) await walk(full); } else { const rel = this.path.relative(root, full); if (rel.toLowerCase().includes(q.toLowerCase())) out.push(rel); } } };
    await walk(root); return out;
  }
  async search(pattern, rel = '.', signal) {
    const abs = await this.resolve(rel);
    if (this.win) return this.searchJs(pattern, abs);
    const ex = SKIP.map((d) => `--exclude-dir=${d}`).join(' ');
    const r = await this.exec(`grep -rnIE ${ex} -e ${quote(pattern)} -- ${quote(this.path.relative(await this.realpath(this.spec.path), abs) || '.')} | cut -c1-400 | head -n 200`, { timeout: 30_000, signal });
    return r.output;
  }
  // brief: только список файлов, без самих изменений.
  async git(brief) {
    const st = await this.exec('git -c core.quotepath=off status --porcelain=v1 -b', { timeout: 15_000 });
    if (st.code !== 0) return { repo: false };
    const [head, ...files] = st.output.trimEnd().split('\n');
    const branch = head.replace(/^## (No commits yet on )?/, '').split('...')[0];
    let diff = '';
    if (files.length && !brief) {
      const d = await this.exec('git -c core.quotepath=off diff --no-color --no-ext-diff HEAD', { timeout: 20_000 });
      diff = d.code === 0 ? d.output : '';
    }
    return { repo: true, branch, files: files.map((l) => ({ status: l.slice(0, 2).trim(), path: l.slice(3).replace(/^.* -> /, '').replace(/^"(.*)"$/, '$1') })), diff };
  }
}

// Собирает вывод, оставляя начало и конец, если он слишком длинный.
function collector(onData) {
  let head = '', tail = '', cut = false;
  return {
    push(t) {
      onData?.(t);
      if (head.length < MAX_OUT / 2) { head += t; return; }
      tail += t;
      if (tail.length > MAX_OUT / 2) { tail = tail.slice(-MAX_OUT / 2); cut = true; }
    },
    get text() { return head + (cut ? '\n… вывод сокращён …\n' : '') + tail; },
  };
}

class LocalWorkspace extends Workspace {
  path = path;
  win = process.platform === 'win32';
  realpath(p) { return fs.realpath(p); }
  lstat(p) { return fs.lstat(p).catch((e) => { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null; throw e; }); }
  readFile(p) { return fs.readFile(p); }
  writeFile(p, t) { return fs.writeFile(p, t); }
  unlink(p) { return fs.unlink(p); }
  q(s) { return this.win ? `'${String(s).replaceAll("'", "''")}'` : quote(s); }
  mkdirp(p) { return fs.mkdir(p, { recursive: true }); }
  async readdir(p) { return (await fs.readdir(p, { withFileTypes: true })).map((d) => ({ name: d.name, dir: d.isDirectory() })); }
  home() { return os.homedir(); }

  exec(command, { timeout = 120_000, signal, onData } = {}) {
    return new Promise((resolve, reject) => {
      const out = collector(onData);
      const [bin, args] = this.win ? ['powershell.exe', ['-NoProfile', '-Command', command]] : ['/bin/bash', ['-c', command]];
      const child = spawn(bin, args, { cwd: this.spec.path, detached: !this.win, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PAGER: 'cat', GIT_PAGER: 'cat' } });
      let why = '';
      const kill = (reason) => {
        why = reason;
        if (this.win) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F']);
        else try { process.kill(-child.pid, 'SIGKILL'); } catch { /* уже завершился */ }
      };
      const timer = setTimeout(() => kill('timeout'), timeout);
      const abort = () => kill('aborted');
      if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, { once: true });
      for (const s of [child.stdout, child.stderr]) { s.setEncoding('utf8'); s.on('data', out.push); }
      const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); };
      child.on('error', (e) => { done(); reject(e); });
      child.on('close', (code) => { done(); resolve({ code, output: out.text, why }); });
    });
  }
  async shell({ cols, rows, onData, onExit }) {
    const t = pty.spawn(this.win ? 'powershell.exe' : process.env.SHELL || '/bin/bash', [], { name: 'xterm-256color', cols, rows, cwd: this.spec.path, env: process.env });
    t.onData(onData); t.onExit(onExit);
    return { write: (d) => t.write(d), resize: (c, r) => t.resize(c, r), close: () => { try { t.kill(); } catch { /* уже закрыт */ } } };
  }
  async searchJs(pattern, root) {
    const re = new RegExp(pattern), hits = [];
    const walk = async (dir) => {
      for (const e of await fs.readdir(dir, { withFileTypes: true })) {
        if (hits.length >= 200) return;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) { if (!SKIP.includes(e.name)) await walk(full); continue; }
        if (!e.isFile() || (await fs.stat(full)).size > MAX_FILE) continue;
        const buf = await fs.readFile(full);
        if (buf.includes(0)) continue;
        buf.toString('utf8').split('\n').forEach((l, i) => { if (hits.length < 200 && re.test(l)) hits.push(`${path.relative(this.spec.path, full)}:${i + 1}:${l.slice(0, 400)}`); });
      }
    };
    await walk(root);
    return hits.join('\n');
  }
}

const links = new Map(); // user@host:port → { client, sftp }
const hostId = (s) => `${s.host}:${s.port || 22}`;
const linkId = (s) => `${s.user}@${hostId(s)}`;

async function connect(spec, secret = {}) {
  const id = linkId(spec);
  if (links.has(id)) return links.get(id);
  const opts = { host: spec.host, port: Number(spec.port) || 22, username: spec.user, readyTimeout: 20_000, keepaliveInterval: 15_000 };
  if (secret.password) { opts.password = secret.password; opts.tryKeyboard = true; }
  else if (spec.keyPath) {
    opts.privateKey = await fs.readFile(spec.keyPath.replace(/^~(?=[/\\])/, os.homedir()));
    if (secret.passphrase) opts.passphrase = secret.passphrase;
  } else if (process.env.SSH_AUTH_SOCK) opts.agent = process.env.SSH_AUTH_SOCK;
  else throw err('Для этого сервера нужен пароль или ключ', 'need-auth', { spec });

  // Ключ сервера: незнакомый показываем человеку, изменившийся отвергаем.
  let seen = '';
  opts.hostVerifier = (key) => {
    seen = 'SHA256:' + crypto.createHash('sha256').update(key).digest('base64').replace(/=+$/, '');
    return config.knownHosts[hostId(spec)] === seen;
  };
  const client = new ssh2.Client();
  const link = await new Promise((resolve, reject) => {
    client.on('ready', () => client.sftp((e, sftp) => (e ? reject(e) : resolve({ client, sftp }))));
    client.on('keyboard-interactive', (_n, _i, _l, prompts, finish) => finish(prompts.map(() => secret.password)));
    client.on('error', (e) => {
      const known = config.knownHosts[hostId(spec)];
      if (seen && !known) return reject(err(`Незнакомый сервер ${hostId(spec)}`, 'unknown-host', { host: hostId(spec), fingerprint: seen }));
      if (seen && known !== seen) return reject(err(`Ключ сервера ${hostId(spec)} изменился. Подключение остановлено: возможна подмена. Новый отпечаток: ${seen}`, 'host-changed'));
      if (e.level === 'client-authentication') return reject(err('Сервер не принял ключ или пароль', 'need-auth', { spec }));
      reject(err(`SSH: ${e.message}`));
    });
    client.connect(opts);
  }).catch((e) => { client.end(); throw e; });
  client.on('close', () => links.delete(id));
  links.set(id, link);
  return link;
}
export function trustHost(host, fingerprint) {
  if (config.knownHosts[host]) throw new Error('Для этого сервера уже сохранён ключ');
  config.knownHosts[host] = fingerprint; saveConfig();
}

class SshWorkspace extends Workspace {
  path = path.posix;
  constructor(spec, link) { super(spec); this.link = link; }
  sftp(method, ...args) {
    return new Promise((res, rej) => this.link.sftp[method](...args, (e, v) => (e ? rej(e) : res(v))));
  }
  realpath(p) { return this.sftp('realpath', p); }
  lstat(p) { return this.sftp('lstat', p).catch((e) => { if (e.code === 2) return null; throw e; }); }
  readFile(p) { return this.sftp('readFile', p); }
  writeFile(p, t) { return this.sftp('writeFile', p, t); }
  unlink(p) { return this.sftp('unlink', p); }
  q(s) { return quote(s); }
  async mkdirp(p) {
    const r = await this.run(`mkdir -p -- ${quote(p)}`);
    if (r.code !== 0) throw err(r.output);
  }
  async readdir(p) { return (await this.sftp('readdir', p)).map((e) => ({ name: e.filename, dir: e.attrs.isDirectory() })); }
  home() { return this.realpath('.'); }
  exec(command, o) { return this.run(`cd ${quote(this.spec.path)} && ${this.wrap(command)}`, o); }
  wrap(command) { return `PAGER=cat GIT_PAGER=cat bash -c ${quote(command)}`; }
  run(command, { timeout = 120_000, signal, onData } = {}) {
    return new Promise((resolve, reject) => {
      const mark = `VERF_RUN=${crypto.randomUUID()}`;
      const inner = `export ${mark}; ${command}`;
      this.link.client.exec(inner, (e, ch) => {
        if (e) return reject(e);
        const out = collector(onData);
        let why = '', code = null;
        const stop = (reason) => {
          why = reason;
          // Находим процессы по метке в окружении: сигналы через SSH поддерживают не все серверы.
          this.link.client.exec(`for p in /proc/[0-9]*; do tr '\\0' '\\n' < $p/environ 2>/dev/null | grep -qx ${quote(mark)} && kill -9 \${p#/proc/}; done`, (_e, c) => { c?.resume(); c?.on('close', () => ch.close()); });
        };
        const timer = setTimeout(() => stop('timeout'), timeout);
        const abort = () => stop('aborted');
        if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, { once: true });
        ch.setEncoding('utf8'); ch.stderr.setEncoding('utf8');
        ch.on('data', out.push); ch.stderr.on('data', out.push);
        ch.on('exit', (c) => { code = c; });
        ch.on('close', () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); resolve({ code, output: out.text, why }); });
        ch.end();
      });
    });
  }
  shell({ cols, rows, onData, onExit }) {
    return new Promise((res, rej) => this.link.client.shell({ term: 'xterm-256color', cols, rows }, (e, ch) => {
      if (e) return rej(e);
      ch.setEncoding('utf8'); ch.on('data', onData); ch.on('close', onExit);
      ch.write(`cd ${quote(this.spec.path)}\r`);
      res({ write: (d) => ch.write(d), resize: (c, r) => ch.setWindow(r, c, 0, 0), close: () => ch.close() });
    }));
  }
}

export async function openWorkspace(spec, secret) {
  if (spec.type === 'ssh') return new SshWorkspace(spec, await connect(spec, secret));
  return new LocalWorkspace(spec);
}
// Для выбора папки: показывает только подпапки.
export async function browse(spec, secret) {
  const w = await openWorkspace(spec, secret);
  const dir = await w.realpath(spec.path || await w.home());
  const items = (await w.readdir(dir)).filter((e) => e.dir && !e.name.startsWith('.')).map((e) => e.name).sort();
  return { path: dir, parent: w.path.dirname(dir), dirs: items };
}
export const closeLinks = () => { for (const l of links.values()) l.client.end(); links.clear(); };
