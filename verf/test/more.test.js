// Функции бота помимо самой переписки: голос, фото, файлы, команды, Git, отмена правок, расписание.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { mockModels } from './mock.js';
import { mockTelegram } from './telegram.js';
import { parseWhen } from '../bot/when.js';

const KEY = '4242:TESTtestTESTtestTESTtestTESTtest_-x', OWNER = 777;
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'verf-more-'))), root = path.join(tmp, 'atlas'), HOME = path.join(tmp, 'home');
process.env.VERF_HOME = HOME; process.env.VERF_TELEGRAM_PACE = 40;
const tg = await mockTelegram(KEY), m = await mockModels([]), masha = tg.as({ id: 888, first_name: 'Мария' }); Object.assign(process.env, { VERF_TELEGRAM_URL: tg.url, VERF_OPENAI_URL: `${m.url}/v1`, OPENAI_API_KEY: '', OPENROUTER_API_KEY: '', GEMINI_API_KEY: '' });
const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8' }).trim();
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8'), has = (f) => fs.existsSync(path.join(root, f)), put = (f, t) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), t); };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
let srv, store, bot;
const until = async (fn, what) => { for (let i = 0; i < 500; i++) { const r = await fn(); if (r) return r; await new Promise((s) => setTimeout(s, 10)); } throw new Error(`Не дождались: ${what}\n${tg.bad.join('\n')}\n${[...tg.chat.values()].slice(-4).map((x) => x.rich_message?.html || x.text || JSON.stringify(x).slice(0, 200)).join('\n---\n')}`); };
const mine = { ...tg.as(tg.user), all: () => [...tg.chat].filter(([, x]) => x.chat_id === OWNER).map(([id, x]) => ({ id, ...x })) }, html = (x) => x.rich_message?.html || x.text || '';
// Ждёт новое сообщение или правку после отметки, которую ставит act.
let mark = new Set(); const shot = () => new Set(mine.all().map((x) => JSON.stringify(x)));
const act = (fn) => { mark = shot(); fn(); }, say = (t, more) => act(() => tg.text(t, more)), press = (re) => act(() => mine.press(re));
const seen = (re) => until(() => mine.all().findLast((x) => re.test(html(x)) && !mark.has(JSON.stringify(x))), re);
const sent = (kind, re) => until(() => mine.all().findLast((x) => x[kind] && re.test(x[kind].name) && !mark.has(JSON.stringify(x))), `${kind} ${re}`);
const asked = () => { const c = m.seen.at(-1).messages.at(-1).content; return typeof c === 'string' ? c : JSON.stringify(c); };
const idle = () => until(async () => !store.sessions.list().some((s) => agent.isRunning(s.id)), 'конец работы'); let agent;

before(async () => {
  put('src/price.js', 'export const price = 1;\n'); put('package.json', '{"scripts":{"test":"echo ok","build":"echo b","prebuild":"x"}}'); put('логотип [1].txt', 'лого');
  git('init', '-q', '-b', 'main'); git('config', 'user.name', 't'); git('config', 'user.email', 't@t'); git('add', '-A'); git('commit', '-qm', 'Начало');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', path.join(tmp, 'remote.git')]);
  store = await import('../server/store.js'); agent = await import('../server/agent.js');
  Object.assign(store.config, { telegram: { token: KEY, owner: { id: OWNER, name: 'Анна' }, bot: 42 }, recent: [{ type: 'local', path: root }], keys: { custom: 'k' }, urls: { custom: `${m.url}/v1` }, last: { provider: 'custom', model: 'test-coder', effort: '', mode: 'ask' } });
  srv = await (await import('../server/index.js')).startServer({ port: 0 }); bot = store.config.telegram;
});
after(async () => { await srv.close(); m.close(); tg.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
beforeEach(() => { m.turns.length = 0; m.seen.length = 0; });

test('меню обновляется у бота, который был подключён раньше, и только один раз', async () => {
  const [, p] = await until(() => tg.log.find(([k]) => k === 'setMyCommands'), 'команды'); assert.ok(p.commands.some((c) => c.command === 'undo')); assert.equal(p.scope.chat_id, OWNER);
  await until(() => bot.menu, 'отметка'); say('/help'); const h = await seen(/<h3>Что я умею/); assert.equal(h.rich_message.skip_entity_detection, false);
  const known = new Set(p.commands.map((c) => c.command).concat('file')); for (const [, c] of html(h).matchAll(/<li>\/(\w+)/g)) assert.ok(known.has(c), c);
});

test('голосовое: без ключа объясняет, что нужно, с ключом становится задачей', async () => {
  act(() => tg.send('voice', Buffer.from('OggS'), { duration: 60, mime_type: 'audio/ogg' })); await seen(/нужен ключ OpenAI/);
  store.config.keys.openai = 'sk-t'; m.heard.say = 'Покажи, что в проекте'; m.turns.push({ text: 'Слышу.' });
  act(() => tg.send('voice', Buffer.from('OggS'), { duration: 60, mime_type: 'audio/ogg' })); await seen(/<blockquote>Покажи, что в проекте/); await seen(/Слышу/);
  assert.deepEqual({ ...m.heard[0] }, { model: 'gpt-transcribe', name: 'voice.ogg', size: 4, key: 'Bearer sk-t' }); assert.equal(asked(), 'Покажи, что в проекте');
  assert.ok(store.stats[store.dayKey()].owner.cost >= 0.0045, 'расшифровка попала в расходы');
});

test('скриншот с подписью видит модель, а если она не умеет, работа продолжается', async () => {
  await idle(); m.turns.push({ text: 'Вижу кнопку.' }); act(() => tg.send('photo', PNG, { caption: 'Что тут не так?' })); await seen(/Вижу кнопку/);
  let c = m.seen.at(-1).messages.at(-1).content; assert.equal(c[0].image_url.url, `data:image/png;base64,${PNG.toString('base64')}`); assert.match(c[1].text, /^Что тут не так\?[\s\S]*photo-[\s\S]*save_attachment/);
  const s = store.sessions.list()[0]; assert.ok(!JSON.stringify(s.messages).includes('base64'), 'картинка не раздувает сессию'); assert.equal(s.log.findLast((i) => i.kind === 'user').files[0].kind, 'image');
  await idle(); say('/new'); await seen(/Новая сессия/); m.turns.push({ status: 400, error: 'no images' }, { text: 'Отвечаю без картинки.' }); act(() => tg.send('photo', PNG, { caption: 'А это?' }));
  await seen(/Отвечаю без картинки[\s\S]*Модель не открыла вложение: photo-/); assert.match(asked(), /cannot open the attachment/); assert.ok(!asked().includes('image_url'));
  await idle(); m.turns.push({ text: 'Дальше.' }); say('Ок'); await seen(/Дальше/); assert.ok(!JSON.stringify(m.seen.at(-1)).includes('image_url'), 'второй раз не пробует');
});

test('файл без подписи ждёт слов, альбом приходит одной задачей, текст файла попадает в задачу', async () => {
  await idle(); act(() => tg.send('document', Buffer.from('ошибка в строке 7'), { file_name: 'log.txt' })); await seen(/Получил <b>log\.txt/);
  m.turns.push({ text: 'Прочитал.' }); say('Разбери'); await seen(/Прочитал/); assert.match(asked(), /Разбери[\s\S]*<attachment name="log\.txt"[\s\S]*ошибка в строке 7/);
  await idle(); m.turns.push({ text: 'Две картинки.' }); act(() => { tg.send('photo', PNG, { media_group_id: 'g', caption: 'Сравни' }); tg.send('photo', PNG, { media_group_id: 'g' }); }); await seen(/Две картинки/);
  assert.equal(m.seen.length, 2); assert.equal(m.seen.at(-1).messages.at(-1).content.filter((b) => b.type === 'image_url').length, 2);
  act(() => tg.push({ message: { message_id: 1, from: tg.user, chat: { id: OWNER, type: 'private' }, date: Date.now() / 1000, document: { file_id: 'big', file_size: 21 * 1024 * 1024 } } })); await seen(/не больше 20 МБ/);
});

test('файл из чата сохраняется в выбранную папку, замену спрашивает', async () => {
  await idle(); act(() => tg.send('document', PNG, { file_name: '../../logo.png' })); await seen(/Получил <b>logo\.png/); press(/^В проект$/); await seen(/Куда положить logo\.png/); press(/^src\/$/); await seen(/<code>\/src/);
  press(/Сохранить сюда/); await seen(/Сохранил <code>src\/logo\.png/); assert.deepEqual(fs.readFileSync(path.join(root, 'src/logo.png')), PNG); assert.ok(!fs.existsSync(path.join(tmp, 'logo.png')));
  act(() => tg.send('document', Buffer.from('другое'), { file_name: 'price.js' })); await seen(/Получил <b>price\.js/); press(/^В проект$/); await seen(/Куда/); press(/^src\/$/); await seen(/\/src/); press(/Сохранить сюда/); await seen(/Заменить файл/); assert.match(read('src/price.js'), /price = 1/);
  press(/Другая папка/); await seen(/Куда/);
});

test('агент кладёт вложение в проект с разрешения и присылает файл в чат', async () => {
  await idle(); say('/new'); await seen(/Новая сессия/); m.turns.push({ calls: [['save_attachment', { name: 'icon.png', path: 'public/icon.png' }]] }, { calls: [['send_file', { path: 'public/icon.png', caption: 'Вот' }], ['send_file', { path: '../home/config.json' }]] }, { text: 'Поставил.' });
  act(() => tg.send('document', PNG, { file_name: 'icon.png', caption: 'Поставь иконку' })); await seen(/Сохранить вложение в проект[\s\S]*icon\.png → public\/icon\.png/); assert.ok(!has('public/icon.png')); press(/^Разрешить$/);
  const p = await sent('photo', /icon\.png/); assert.equal(p.caption, 'Вот'); assert.ok(has('public/icon.png')); await seen(/Поставил/);
  assert.match(JSON.stringify(store.sessions.list()[0].log), /Путь вне рабочей папки/); assert.ok(!mine.all().some((x) => x.document?.name === 'config.json'));
});

test('отмена правок возвращает файлы, удаляет созданные и предупреждает о чужих изменениях', async () => {
  await idle(); say('/new'); await seen(/Новая сессия/); m.turns.push({ calls: [['edit_file', { path: 'src/price.js', old_text: '= 1', new_text: '= 2' }]] }, { calls: [['write_file', { path: 'new/a.txt', content: 'a' }]] }, { text: 'Поменял оба.' });
  say('Поменяй'); await seen(/Правка в/); press(/Разрешать все правки/); await seen(/Поменял оба/); assert.match(read('src/price.js'), /= 2/); assert.ok(has('new/a.txt'));
  put('new/a.txt', 'моё'); press(/^Отменить правки$/); await seen(/Отменить последние правки[\s\S]*<code>src\/price\.js<\/code><\/li>[\s\S]*new\/a\.txt<\/code>: менялся после агента/); press(/^Отменить правки$/); await seen(/Вернул 2 файла/);
  assert.match(read('src/price.js'), /= 1/); assert.ok(!has('new/a.txt')); m.turns.push({ text: 'Понял.' }); say('Дальше'); await seen(/Понял/); assert.match(asked(), /reverted your last edits[\s\S]*src\/price\.js[\s\S]*Дальше/);
  say('/undo'); await seen(/Отменять нечего/);
});

test('план: агент ничего не меняет, пока план не принят', async () => {
  await idle(); say('/new'); await seen(/Новая сессия/); m.turns.push({ calls: [['read_file', { path: 'src/price.js' }], ['write_file', { path: 'plan.txt', content: 'x' }], ['run_command', { command: 'touch bad' }]] }, { text: 'План: раз, два.' });
  say('/plan Сделай скидки'); await seen(/План: раз, два/); assert.ok(!has('plan.txt') && !has('bad')); assert.match(m.seen[0].messages.at(-1).content, /Сделай скидки[\s\S]*wants a plan first/);
  m.turns.push({ calls: [['write_file', { path: 'plan.txt', content: 'x' }]] }, { text: 'Сделал по плану.' }); press(/^Выполнить план$/); await seen(/Новый текст файла/); press(/^Разрешить$/); await seen(/Сделал по плану/); assert.ok(has('plan.txt'));
});

test('команда без агента: результат, ошибка с кнопкой «Исправить», остановка, длинный вывод', async () => {
  await idle(); say('/run'); const l = await seen(/Выполню сразу/); const names = l.reply_markup.inline_keyboard.flat().map((b) => b.text); assert.ok(names.includes('npm test') && names.includes('npm run build') && !names.some((n) => /prebuild/.test(n)));
  say('/run echo "привет <b>" && seq 1 2000'); const r = await seen(/✓ Выполнено/); assert.match(html(r), /2000/); press(/Весь вывод файлом/); assert.match((await sent('document', /вывод/)).document.text, /^привет <b>\n1\n/);
  say('/run ls нет-такого'); await seen(/Не получилось, код 2/); m.turns.push({ text: 'Файла нет.' }); press(/^Исправить$/); await seen(/Файла нет/); assert.match(asked(), /ls нет-такого[\s\S]*код 2/);
  say('/run sleep 60'); await seen(/Выполняю/); say('/status'); await seen(/Сейчас я свободен[\s\S]*Компьютер/); press(/^Остановить$/); await seen(/Остановлено/);
});

test('файлы и поиск', async () => {
  say('/files'); await seen(/<h3>atlas/); press(/^src\/$/); await seen(/\/src/); press(/^price\.js$/); await seen(/<h4>price\.js[\s\S]*1 строка[\s\S]*export const price/); press(/^Скачать$/); await sent('document', /price\.js/);
  press(/Спросить о файле/); await seen(/Что сделать с/); m.turns.push({ text: 'Это цена.' }); say('Объясни'); await seen(/Это цена/); assert.equal(asked(), 'Файл src/price.js: Объясни');
  say('/file логотип [1]'); await sent('document', /логотип \[1\]/); say('/file нет-такого'); await seen(/в проекте нет/); say('/search const price ='); await seen(/1 файл[\s\S]*src\/price\.js[\s\S]*1 {2}export const price/); say('/search [a-'); await seen(/Ничего не нашлось/);
});

test('git: коммит с описанием от модели, ветка, отправка, история и файл с ключами', async () => {
  await idle(); git('add', '-A'); git('commit', '-qm', 'Всё'); git('remote', 'add', 'origin', path.join(tmp, 'remote.git')); put('src/price.js', 'export const price = 5;\n');
  say('/git'); await seen(/<h3>Git[\s\S]*main[\s\S]*1 файл/); press(/^Закоммитить$/); await seen(/Коммит в main[\s\S]*src\/price\.js/); m.turns.push({ text: '```\nПоднять цену "до 5"\n\nТело `x` $HOME\n```' }); press(/Придумать описание/); await seen(/Описание коммита[\s\S]*до 5/);
  assert.equal(m.seen.at(-1).tools, undefined); assert.match(asked(), /price = 5/); press(/^Закоммитить$/); await seen(/Коммит <code>\w+<\/code> готов/); assert.equal(git('log', '-1', '--format=%B'), 'Поднять цену "до 5"\n\nТело `x` $HOME'); assert.ok(!has('.git/VERF_MESSAGE'));
  press(/^Отправить$/); await seen(/Ветка <code>main<\/code> отправлена/); assert.equal(execFileSync('git', ['--git-dir', path.join(tmp, 'remote.git'), 'log', '-1', '--format=%s', 'main'], { encoding: 'utf8' }).trim(), 'Поднять цену "до 5"');
  put('.env', 'KEY=1'); say('/commit правка'); await seen(/похоже на файл с ключами[\s\S]*\.env/); assert.ok(git('status', '--porcelain').includes('.env')); fs.rmSync(path.join(root, '.env')); say('/commit правка'); await seen(/Коммитить нечего/);
  say('/branch'); await seen(/<h3>Ветки/); press(/Новая ветка/); await seen(/Как назвать/); say('новая скидка'); await seen(/Теперь вы в ветке <code>новая-скидка/); assert.equal(git('branch', '--show-current'), 'новая-скидка');
  say('/branch'); await seen(/<h3>Ветки/); press(/^main/); await seen(/ветке <code>main/); say('/branch'); await seen(/<h3>Ветки/); press(/Новая ветка/); await seen(/Как назвать/); say('--force'); await seen(/не подойдёт/);
  say('/git'); await seen(/<h3>Git/); press(/^История$/); await seen(/Последние коммиты[\s\S]*Поднять цену/); press(/^Поднять цену/); await seen(/коммит <code>[\s\S]*\+export const price = 5/);
  put('src/price.js', 'export const price = 6;\n'); execFileSync('git', ['clone', '-q', path.join(tmp, 'remote.git'), path.join(tmp, 'other')]); const o = (...a) => execFileSync('git', ['-c', 'user.name=o', '-c', 'user.email=o@o', ...a], { cwd: path.join(tmp, 'other') }); fs.writeFileSync(path.join(tmp, 'other/z.txt'), 'z'); o('add', '-A'); o('commit', '-qm', 'Чужой'); o('push', '-q');
  say('/commit Ещё'); await seen(/готов: Ещё/); press(/^Отправить$/); await seen(/Не получилось отправить ветку/); git('reset', '-q', '--hard', 'HEAD~1'); say('/git'); await seen(/<h3>Git/); press(/^Забрать$/); await until(() => has('z.txt'), 'чужой коммит');
});

test('время словами', () => {
  const now = new Date(2026, 0, 15, 14, 30), at = (s) => { const w = parseWhen(s, now); return w && [new Date(w.at).toLocaleString('sv').slice(5, 16), w.rest]; };
  for (const [s, want] of [['18:30 запусти тесты', ['01-15 18:30', 'запусти тесты']], ['в 9 проверь', ['01-16 09:00', 'проверь']], ['завтра в 9, проверь почту', ['01-16 09:00', 'проверь почту']], ['через 40 минут собери', ['01-15 15:10', 'собери']], ['через час собери', ['01-15 15:30', 'собери']], ['через полчаса', ['01-15 15:00', '']], ['2ч тесты', ['01-15 16:30', 'тесты']], ['через 3 дня отчёт', ['01-18 14:30', 'отчёт']], ['послезавтра 8:05 x', ['01-17 08:05', 'x']],
    ['5 тестов поправь', null], ['сегодня в 9 x', null], ['25:00 x', null], ['2 модуля объедини', null], ['3 дома построй', null], ['Запусти в 18:30', null]]) assert.deepEqual(at(s), want, s);
});

test('расписание и задача на один раз', async () => {
  const { tick } = await import('../server/schedule.js'); await idle(); say('/later через 2 часа Запусти тесты'); await seen(/Записал: (сегодня|завтра) в/); let [t] = store.config.schedule; assert.equal(t.prompt, 'Запусти тесты'); assert.ok(Math.abs(t.at - Date.now() - 72e5) < 5000); assert.equal(t.mode, 'ask');
  tick(() => {}); assert.equal(store.config.schedule.length, 1, 'рано'); m.turns.push({ text: 'Тесты прошли.' }); mark = shot(); tick(() => {}, new Date(t.at + 1000)); await seen(/Запусти тесты[\s\S]*Тесты прошли/); assert.equal(store.config.schedule.length, 0, 'одноразовая задача исчезает');
  say('/later Проверь сайт'); await seen(/<h3>Когда/); press(/Другое время/); await seen(/Напишите время/); say('ерунда'); await seen(/Не понял время/); say('завтра в 9'); await seen(/Записал: завтра в 09:00/); say('/schedule'); await seen(/<h3>Расписание[\s\S]*Проверь сайт[\s\S]*завтра в 09:00/);
  press(/^Проверь сайт$/); await seen(/<h3>Проверь сайт/); press(/^Удалить$/); await seen(/Агент может сам/); press(/По расписанию/); await seen(/Что делать/); say('Утренний отчёт\nподробно'); await seen(/Во сколько/); press(/^Другое$/); await seen(/Напишите время/); say('7:05'); await seen(/В какие дни[\s\S]*07:05/); press(/По будням/); await seen(/Записал: 07:05, по будням/);
  [t] = store.config.schedule; assert.deepEqual([t.name, t.time, t.days, t.enabled], ['Утренний отчёт', '07:05', [1, 2, 3, 4, 5], true]); say('/schedule'); await seen(/Утренний отчёт/); press(/^Утренний отчёт$/); await seen(/<h3>Утренний/); press(/^Выключить$/); await until(() => !store.config.schedule[0].enabled, 'выключено'); await seen(/Выключено/);
  m.turns.push({ text: 'Отчёт готов.' }); press(/Запустить сейчас/); await seen(/Отчёт готов/);
});

test('заготовки, уведомления и ответ на старое сообщение', async () => {
  await idle(); say('/presets'); await seen(/<h3>Заготовки/); press(/^Добавить$/); await seen(/Напишите текст задачи/); say('Собери проект'); await seen(/Нажмите, и агент/); say('/new'); await seen(/Новая сессия/); say('/presets'); await seen(/<h3>Заготовки/); m.turns.push({ text: 'Собрал.' }); press(/^Собери проект$/); await seen(/Собрал/);
  const [id] = [...tg.chat.entries()].findLast(([, x]) => /Собрал/.test(html(x))), first = bot.memory.session; await idle(); say('/new'); await seen(/Новая сессия/); m.turns.push({ text: 'Другая.' }); say('Другое'); await seen(/Другая/); assert.notEqual(bot.memory.session, first); await idle();
  m.turns.push({ text: 'Вернулся.' }); say('А что там?', { reply_to_message: { message_id: id } }); await seen(/Вернулся/); assert.equal(bot.memory.session, first); assert.match(JSON.stringify(m.seen.at(-1).messages), /Собери проект/); await idle();
  say('/notify'); await seen(/<h3>Уведомления/); press(/Только когда нужны вы/); await until(() => bot.memory.sound === 'ask', 'звук'); m.turns.push({ calls: [['run_command', { command: 'true' }]] }, { text: 'Тихий ответ.' }); tg.log.length = 0; say('Проверь'); await seen(/Выполнить команду/); press(/^Разрешить$/); await seen(/Тихий ответ/);
  const loud = (re) => !tg.log.findLast(([k, p]) => k === 'sendRichMessage' && re.test(p.rich_message.html))[1].disable_notification; assert.ok(loud(/Выполнить команду/)); assert.ok(!loud(/Тихий ответ/));
  await idle(); say('/notify'); await seen(/<h3>Уведомления/); press(/Писать и о задачах с компьютера/); await until(() => bot.memory.follow, 'слежение'); const s = store.sessions.create({ workspace: { type: 'local', path: root }, provider: 'custom', model: 'test-coder', mode: 'ask' }); m.turns.push({ calls: [['run_command', { command: 'echo с компьютера' }]] }, { text: 'Из окна.' });
  mark = shot(); agent.send(s.id, 'Задача из окна'); await seen(/Задача из окна[\s\S]*echo с компьютера/); press(/^Разрешить$/); await seen(/Из окна/); bot.memory.follow = false; bot.memory.sound = 'all';
});

test('сессии: поиск, название и переписка файлом; удаление стирает вложения и копии', async () => {
  await idle(); say('/sessions Поставь иконку'); await seen(/<h3>Сессии[\s\S]*1 сессия/); press(/^Поставь иконку/); await seen(/<h3>Поставь иконку/); press(/^Скачать$/); assert.match((await sent('document', /Поставь иконку\.md/)).document.text, /\*\*Вы\*\* \(price\.js, icon\.png\)\n\nПоставь иконку[\s\S]*> Вложение `public\/icon\.png`[\s\S]*> Отправка `\.\.\/home\/config\.json`, ошибка/);
  press(/^Переименовать$/); await seen(/Новое название/); say('Иконка'); await seen(/<h3>Иконка/); const s = store.sessions.list().find((x) => x.title === 'Иконка'), f = path.join(HOME, 'files', s.files[0].id), u = path.join(HOME, 'undo', `${s.id}.json`); assert.ok(fs.existsSync(f) && fs.existsSync(u));
  press(/^Удалить$/); await seen(/Удалить «Иконка»/); press(/^Удалить$/); await until(() => !store.sessions.has(s.id), 'удаление'); assert.ok(!fs.existsSync(f) && !fs.existsSync(u)); assert.deepEqual(tg.bad, []);
});

test('гость присылает файлы и смотрит только свой проект, компьютером не управляет', async () => {
  await idle(); bot.people = { 888: { id: 888, name: 'Мария', username: '', projects: [{ type: 'local', path: root }], mode: 'ask', limit: 1, added: 1, memory: {} } };
  const find = (re) => until(() => masha.find(re), re); masha.text('/run ls'); await find(/Такой команды нет/); for (const c of ['git', 'undo', 'schedule', 'later', 'commit']) { const n = masha.all().length; masha.text(`/${c}`); await until(() => masha.all().length > n && /Такой команды нет/.test(html(masha.all().at(-1))), c); }
  masha.text('/files'); await find(/<h3>atlas/); masha.press(/^src\/$/); await find(/\/src/); masha.press(/^price\.js$/); await find(/<h4>price\.js/); masha.press(/^Скачать$/); await until(() => masha.all().find((x) => x.document?.name === 'price.js'), 'файл гостю');
  masha.send('photo', PNG); const [, got] = await find(/Получил <b>photo/); assert.ok(!JSON.stringify(got.reply_markup).includes('Сохранить')); m.turns.push({ calls: [['send_file', { path: 'src/price.js' }]] }, { text: 'Гостю ответ.' }); masha.text('Что это?'); await find(/Гостю ответ/); assert.match(asked() + JSON.stringify(m.seen[0]), /image_url/);
  assert.equal(masha.all().filter((x) => x.document?.name === 'price.js').length, 2); assert.ok(!mine.find(/Гостю ответ/)); masha.text('/status'); await find(/Сейчас я свободен/); assert.ok(!masha.find(/Компьютер|Свободно/)); masha.text('/help'); const [, h] = await find(/Что я умею/); assert.ok(!/\/run|\/git|\/admin|\/undo/.test(html(h)));
  bot.people[888].limit = 0.000001; masha.send('voice', Buffer.from('OggS'), { duration: 5 }); await find(/Дневной лимит/); assert.equal(m.heard.length, 1, 'расшифровка тоже под лимитом'); assert.deepEqual(tg.bad, []);
});
