import './index.css';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router-dom';

import { Crash } from './components/Crash';
import { Layout } from './components/Layout';
import { Notice } from './components/ui';
import { ApiError } from './lib/api';
import { initTelegram } from './lib/telegram';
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

const router = createBrowserRouter([
  {
    element: <Layout />,
    errorElement: <Crash />,
    hydrateFallbackElement: <></>,
    children: [
      { index: true, element: <HomePage /> },
      { path: 'category/:slug', element: <CategoryPage /> },
      { path: 'product/:slug', element: <ProductPage /> },
      { path: 'orders', element: <OrdersPage /> },
      { path: 'orders/:id', element: <OrderPage /> },
      { path: 'profile', element: <ProfilePage /> },
      // Customers never open the admin panel, so they do not download it either.
      { path: 'admin', lazy: async () => ({ Component: (await import('./pages/Admin')).AdminPage }) },
      {
        path: '*',
        element: <Notice title="Страница не найдена" text="Вернитесь в магазин и попробуйте ещё раз." />,
      },
    ],
  },
]);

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
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </StrictMode>,
  );
}

void start();
