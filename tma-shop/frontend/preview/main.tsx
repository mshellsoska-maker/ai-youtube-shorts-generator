import '../src/index.css';

import { emitEvent, mockTelegramEnv } from '@telegram-apps/sdk-react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter } from 'react-router-dom';

import { App, queryClient, routes } from '../src/App';
import { initTelegram } from '../src/lib/telegram';
import { setDecorations } from '../src/season/season';
import { installServer, invoiceOf, payOrder, setScenario, type Scenario } from './server';

/** What the page around the phone may ask for. */
interface Open {
  type: 'open';
  path: string;
  scenario?: Scenario;
  decor?: 'on' | 'off';
  fill?: string;
  click?: string[];
  scroll?: number;
}
type Incoming = Open | { type: 'hello' } | { type: 'back' } | { type: 'invoice'; id: number; paid: boolean };

const tell = (message: object) => window.parent.postMessage(message, '*');
const pause = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

mockTelegramEnv({
  launchParams: {
    tgWebAppData: 'user=%7B%22id%22%3A1%2C%22first_name%22%3A%22demo%22%7D&auth_date=1&hash=demo&signature=demo',
    tgWebAppPlatform: 'tdesktop',
    tgWebAppThemeParams: {},
    tgWebAppVersion: '8.0',
  },
  onEvent([name, params]) {
    const values = params as Record<string, unknown> | undefined;
    if (name === 'web_app_setup_back_button') tell({ type: 'back-button', visible: values?.is_visible });
    if (name === 'web_app_open_invoice') {
      const id = Number(String(values?.slug).replace('order-', ''));
      tell({ type: 'invoice', id, ...invoiceOf(id) });
    }
    if (name === 'web_app_open_tg_link' || name === 'web_app_open_link')
      tell({ type: 'outside', url: String(values?.url ?? values?.path_full ?? '') });
  },
});
installServer();
initTelegram();

const router = createMemoryRouter(routes, { initialEntries: [location.hash.slice(1) || '/'] });
router.subscribe(({ location: { pathname } }) => tell({ type: 'path', path: pathname }));
createRoot(document.getElementById('root')!).render(<App router={router} />);

async function find<T extends Element>(get: () => T | undefined | null): Promise<T | undefined> {
  for (let attempt = 0; attempt < 40; attempt++) {
    const element = get();
    if (element) return element;
    await pause(50);
  }
  return undefined;
}

async function open({ path, scenario = 'history', decor = 'on', fill, click = [], scroll = 0 }: Open): Promise<void> {
  setScenario(scenario);
  setDecorations(decor);
  queryClient.removeQueries({ queryKey: ['orders'] });
  await router.navigate('/profile', { replace: true }); // a clean copy of the page even if it is open already
  await router.navigate(path);
  for (const text of click) {
    const button = await find(() =>
      [...document.querySelectorAll<HTMLElement>('main button, main summary')].find((item) =>
        item.textContent?.trim().startsWith(text),
      ),
    );
    button?.click();
    await pause(60);
  }
  if (fill !== undefined) {
    const field = await find(() => document.querySelector<HTMLInputElement>('main input'));
    // React only notices a value written through the native setter.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, fill);
    field?.dispatchEvent(new Event('input', { bubbles: true }));
  }
  if (scroll) {
    await pause(300); // the page has reached its full height by now
    window.scrollTo(0, scroll);
  }
}

window.addEventListener('message', ({ data, source }: MessageEvent<Incoming | null>) => {
  if (source !== window.parent || typeof data !== 'object' || data === null) return;
  if (data.type === 'open') void open(data);
  if (data.type === 'hello') tell({ type: 'ready' });
  if (data.type === 'back') emitEvent('back_button_pressed');
  if (data.type === 'invoice') {
    if (data.paid) payOrder(data.id);
    emitEvent('invoice_closed', { slug: `order-${data.id}`, status: data.paid ? 'paid' : 'cancelled' });
  }
});
tell({ type: 'ready' });
