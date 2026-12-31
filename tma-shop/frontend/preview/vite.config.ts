import { fileURLToPath } from 'node:url';

import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/** `app` is the mock-up of the Mini App, `pictures` draws the pictures of the bot. */
const PAGE = process.env.PAGE ?? 'app';

/** The demo catalogue needs a dozen flags out of 250: they travel inside the page. */
const demoFlags: Plugin = {
  name: 'demo-flags',
  enforce: 'pre',
  transform(code, id) {
    if (!id.endsWith('/src/goods/flags.ts')) return;
    return code.replace('??.svg', '{tr,ae,th,eu,us,jp,ge,gb,id,kz,de}.svg').replace('?url&no-inline', '?url&inline');
  },
};

/** One self-contained page: it opens from a disk, a chat or any page that shows files. */
const singleFile: Plugin = {
  name: 'single-file',
  enforce: 'post',
  generateBundle(_, bundle) {
    const page = Object.values(bundle).find((file) => file.fileName.endsWith('.html'));
    if (page?.type !== 'asset') return;
    let styles = '';
    let script = '';
    for (const [name, file] of Object.entries(bundle)) {
      if (file.type === 'chunk') script += file.code;
      else if (name.endsWith('.css')) styles += String(file.source);
      else continue;
      delete bundle[name];
    }
    // Nothing is left to preload once everything is in one file.
    script = script.replace(/__VITE_PRELOAD__\w*/g, 'void 0');
    page.fileName = `${PAGE}.html`;
    page.source = String(page.source)
      .replace(/\s*<(script type="module"|link rel="stylesheet")[^>]*>(<\/script>)?/g, '')
      .replace('</head>', () => `<style>${styles}</style></head>`)
      .replace('</body>', () => `<script type="module">${script.replaceAll('</script', '<\\/script')}</script></body>`);
  },
};

export default defineConfig({
  // The project's own root, so that styles and flags are found exactly as in the real build.
  root: fileURLToPath(new URL('..', import.meta.url)),
  base: './',
  plugins: [demoFlags, react(), tailwindcss(), singleFile],
  build: {
    outDir: 'preview-dist',
    emptyOutDir: PAGE === 'app',
    assetsInlineLimit: Number.MAX_SAFE_INTEGER,
    chunkSizeWarningLimit: 2000,
    rolldownOptions: {
      input: fileURLToPath(new URL(`${PAGE}.html`, import.meta.url)),
      output: { codeSplitting: false },
    },
  },
});
