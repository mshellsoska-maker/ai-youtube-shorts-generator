import './index.css';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router-dom';

import { ErrorBoundary } from './components/ErrorBoundary';
import { Layout } from './components/Layout';
import { Notice } from './components/ui';
import { ApiError } from './lib/api';
import { initTelegram } from './lib/telegram';
import { AdminPage } from './pages/Admin';
import { CategoryPage } from './pages/Category';
import { HomePage } from './pages/Home';
import { OrderPage } from './pages/Order';
import { OrdersPage } from './pages/Orders';
import { ProductPage } from './pages/Product';
import { ProfilePage } from './pages/Profile';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      // A 4xx answer will not change by itself.
      retry: (count, error) => count < 2 && !(error instanceof ApiError && error.status >= 400 && error.status < 500),
    },
  },
});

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
  root.render(
    <StrictMode>
      <ErrorBoundary>
        <QueryClientProvider client={queryClient}>
          <BrowserRouter>
            <Routes>
              <Route element={<Layout />}>
                <Route index element={<HomePage />} />
                <Route path="category/:slug" element={<CategoryPage />} />
                <Route path="product/:slug" element={<ProductPage />} />
                <Route path="orders" element={<OrdersPage />} />
                <Route path="orders/:id" element={<OrderPage />} />
                <Route path="profile" element={<ProfilePage />} />
                <Route path="admin" element={<AdminPage />} />
                <Route
                  path="*"
                  element={<Notice title="Страница не найдена" text="Вернитесь в магазин и попробуйте ещё раз." />}
                />
              </Route>
            </Routes>
          </BrowserRouter>
        </QueryClientProvider>
      </ErrorBoundary>
    </StrictMode>,
  );
}

void start();
