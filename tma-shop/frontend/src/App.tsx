import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode, type ComponentProps } from 'react';
import { RouterProvider, type RouteObject } from 'react-router-dom';

import { Crash } from './components/Crash';
import { Layout } from './components/Layout';
import { Notice } from './components/ui';
import { ApiError } from './lib/api';
import { CategoryPage } from './pages/Category';
import { HomePage } from './pages/Home';
import { OrderPage } from './pages/Order';
import { OrdersPage } from './pages/Orders';
import { ProductPage } from './pages/Product';
import { ProfilePage } from './pages/Profile';

export const routes: RouteObject[] = [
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
];

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      // A 4xx answer will not change by itself.
      retry: (count, error) => count < 2 && !(error instanceof ApiError && error.status >= 400 && error.status < 500),
    },
  },
});

export function App({ router }: { router: ComponentProps<typeof RouterProvider>['router'] }) {
  return (
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </StrictMode>
  );
}
