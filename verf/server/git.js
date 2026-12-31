// Действия с Git, которые человек выполняет сам, без агента.
const HASH = /^[0-9a-f]{7,40}$/;
const SECRET = /(^|\/)(\.env(\.(?!example|sample|template)[\w.-]+)?|id_(rsa|ed25519|ecdsa)|[^/]*\.(pem|key|p12|pfx|keystore)|credentials(\.json)?)$/i;

export async function git(ws, { action, message, name, hash }) {
  const run = async (args, timeout = 60_000) => {
    const r = await ws.exec(`git -c core.quotepath=off ${args}`, { timeout });
    if (r.why) throw new Error('Git не успел ответить. Возможно, он ждёт пароль: проверьте вход на компьютере.');
    if (r.code !== 0) throw new Error(r.output.trim().split('\n').slice(-12).join('\n') || `Git завершился с кодом ${r.code}`);
    return r.output.trimEnd();
  };
  const remotes = async () => (await run('remote')).split('\n').filter(Boolean);
  switch (action) {
    case 'info': {
      const st = await ws.git(true); if (!st.repo) return st;
      const [head] = (await run('status --porcelain=v1 -b')).split('\n'), n = (w) => Number(new RegExp(`${w} (\\d+)`).exec(head)?.[1] || 0);
      return { ...st, ahead: n('ahead'), behind: n('behind'), upstream: head.includes('...'), remote: (await remotes()).length > 0, secrets: st.files.filter((f) => f.status !== 'D' && SECRET.test(f.path)).map((f) => f.path) };
    }
    case 'commit': {
      if (!message?.trim()) throw new Error('Нужно описание коммита');
      // Описание уходит через файл: так в нём работают любые кавычки и переносы, и на Windows тоже.
      const file = ws.path.resolve(await ws.realpath(ws.spec.path), await run('rev-parse --git-path VERF_MESSAGE'));
      await run('add -A'); await ws.writeFile(file, `${message.trim()}\n`);
      try { await run(`commit -F ${ws.q(file)}`, 300_000); } finally { await ws.unlink(file).catch(() => {}); }
      return { hash: await run('rev-parse --short HEAD') };
    }
    case 'push': {
      const [head] = (await run('status --porcelain=v1 -b')).split('\n'), [first, ...rest] = await remotes();
      if (!first) throw new Error('У проекта нет удалённого репозитория');
      const to = rest.length && [first, ...rest].includes('origin') ? 'origin' : first;
      await run(head.includes('...') ? 'push' : `push -u ${ws.q(to)} HEAD`, 180_000); return null;
    }
    case 'pull': return { text: (await run('pull --ff-only', 180_000)).split('\n').at(-1).trim() };
    case 'branches': return (await run(`branch --sort=-committerdate ${ws.q('--format=%(HEAD)%(refname:short)')}`)).split('\n').filter(Boolean).map((l) => ({ name: l.slice(1), on: l[0] === '*' })).filter((b) => !b.name.startsWith('('));
    case 'switch': case 'create': {
      const b = String(name || '').trim().replace(/\s+/g, '-');
      if (!b || b.startsWith('-')) throw new Error('Такое название ветки не подойдёт');
      await run(`check-ref-format --branch ${ws.q(b)}`).catch(() => { throw new Error('Такое название ветки не подойдёт'); });
      await run(`switch ${action === 'create' ? '-c ' : ''}${ws.q(b)}`); return { branch: b };
    }
    case 'log': return (await run(`log -20 ${ws.q('--format=%h%x09%an%x09%ct%x09%s')}`).catch(() => '')).split('\n').filter(Boolean).map((l) => { const [h, by, t, ...s] = l.split('\t'); return { hash: h, by, time: t * 1000, title: s.join('\t') }; });
    case 'show': if (!HASH.test(hash)) throw new Error('Коммит не найден'); return { diff: await run(`show --no-color --no-ext-diff --format= ${hash}`) };
  }
  throw new Error('Неизвестное действие с Git');
}
