// Собирает демо из настоящего интерфейса: npm run demo
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const out = new URL('./dist/', import.meta.url), ui = new URL('../ui/', import.meta.url);
fs.mkdirSync(out, { recursive: true });
for (const [from, to] of [['style.css', 'style.css'], ['icon.svg', 'icon.svg'], ['dist/main.js', 'main.js'], ['dist/main.css', 'main.css']]) fs.copyFileSync(new URL(from, ui), new URL(to, out));
fs.copyFileSync(new URL('./demo.js', import.meta.url), new URL('demo.js', out));
const swap = (s, a, b) => { if (!s.includes(a)) throw new Error(`Нет в index.html: ${a}`); return s.replace(a, b); };
let html = fs.readFileSync(new URL('index.html', ui), 'utf8');
html = swap(html, '<title>Verf</title>', '<title>Verf демо</title>\n<meta name="claude:search" content="Интерактивное демо Verf, чёрного приложения с ИИ-агентом для разработки и роботом-терминалом: чат, редактор кода, терминал и список изменений в одном окне. Можно отправить задачу, разрешить правку, открыть файлы и настройки. Данные вымышлены, модель имитируется.">');
html = swap(html, '<b>Verf</b>', '<b>Verf <span style="color:var(--dim);font-weight:400;font-size:13px">демо</span></b>');
html = swap(html, '<nav class="tools"', '<div class="none">Данные и ответы вымышлены</div><nav class="tools"');
html = swap(html, '<script type="module"', '<script src="demo.js"></script><script type="module"');
fs.writeFileSync(new URL('index.html', out), html);

// Демо бота: тот же код, что говорит с Telegram, в окне чата на странице.
import { buildSync } from 'esbuild';
const chat = new URL('./bot/', out); fs.mkdirSync(chat, { recursive: true });
for (const [from, to] of [['bot/index.html', 'index.html'], ['demo.js', 'demo.js'], ['../bot/hello.jpg', 'hello.jpg'], ['../bot/avatar.jpg', 'avatar.jpg']]) fs.copyFileSync(new URL(from, import.meta.url), new URL(to, chat));
buildSync({ entryPoints: [fileURLToPath(new URL('./bot/chat.js', import.meta.url))], bundle: true, format: 'iife', charset: 'utf8', outfile: fileURLToPath(new URL('chat.js', chat)) });
