import './index.css';

import { createRoot } from 'react-dom/client';
import { createBrowserRouter } from 'react-router-dom';

import { App, routes } from './App';
import { Notice } from './components/ui';
import { initTelegram } from './lib/telegram';

async function start(): Promise<void> {
  const root = createRoot(document.getElementById('root')!);
  const devInitData = import.meta.env.DEV ? import.meta.env.VITE_DEV_INIT_DATA : undefined;
  try {
    if (devInitData) (await import('./lib/devTelegram')).mockTelegram(devInitData);
    initTelegram();
  } catch (error) {
    console.error(error);
    root.render(
      <Notice title="Откройте в Telegram" text="Магазин работает только внутри Telegram. Запустите его через бота." />,
    );
    return;
  }
  root.render(<App router={createBrowserRouter(routes)} />);
}

void start();
