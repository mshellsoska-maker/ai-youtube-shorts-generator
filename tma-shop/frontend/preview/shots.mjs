// Finishes `npm run build:preview`: photographs every screen of screens.json and assembles the review page.
// Needs Playwright with Chromium, installed globally or in the project.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT ?? 'playwright');
const screens = JSON.parse(readFileSync(here('screens.json'), 'utf8'));
const out = here('../preview-dist/');
mkdirSync(`${out}screens`, { recursive: true });
mkdirSync(`${out}fonts`, { recursive: true });
for (const script of ['latin', 'cyrillic'])
  copyFileSync(
    here(`../node_modules/@fontsource-variable/onest/files/onest-${script}-wght-normal.woff2`),
    `${out}fonts/${script}.woff2`,
  );

const page = readFileSync(here('index.html'), 'utf8');
writeFileSync(
  `${out}index.html`,
  page.replace('/*SCREENS*/[]', () => JSON.stringify(screens).replaceAll('<', '\\u003c')),
);

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 390, height: 800 }, deviceScaleFactor: 2 });
const problems = [];
async function worker(queue) {
  const tab = await context.newPage();
  tab.on('pageerror', (error) => problems.push(error.message));
  tab.on('console', (message) => message.type() === 'error' && problems.push(message.text()));
  await tab.goto(pathToFileURL(`${out}app.html`).href);
  for (let screen = queue.shift(); screen; screen = queue.shift()) {
    await tab.evaluate((message) => window.postMessage(message, '*'), { type: 'open', ...screen });
    await tab.waitForTimeout(1500);
    await tab.evaluate(() => document.activeElement?.blur());
    const png = `${out}screens/${screen.id}.png`;
    await tab.screenshot({ path: png });
    execFileSync('convert', [png, '-quality', '84', png.replace('.png', '.webp')]);
    execFileSync('rm', [png]);
  }
}
const queue = [...screens];
await Promise.all([worker(queue), worker(queue), worker(queue)]);
await browser.close();
console.log(`${screens.length} screens`, problems.length ? problems : 'no page errors');
