// Finishes `npm run build:pictures`: photographs the pictures of the bot into the backend.
// Needs Playwright with Chromium, installed globally or in the project.
import { mkdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT ?? 'playwright');
const out = here('../../backend/app/bot/pictures/');

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 600 } });
const problems = [];
page.on('pageerror', (error) => problems.push(error.message));
await page.goto(pathToFileURL(here('../preview-dist/pictures.html')).href);
const names = await page.evaluate('names');
rmSync(out, { recursive: true, force: true });
for (const [folder, snow] of [
  ['snow', true],
  ['plain', false],
]) {
  mkdirSync(out + folder, { recursive: true });
  for (const name of names) {
    await page.evaluate(([name, snow]) => window.draw(name, snow), [name, snow]);
    await page.waitForTimeout(60);
    await page.screenshot({ path: `${out}${folder}/${name}.jpg`, type: 'jpeg', quality: 86 });
  }
}
await browser.close();
if (problems.length) throw new Error(problems.join('\n'));
console.log(`${names.length * 2} pictures`);
