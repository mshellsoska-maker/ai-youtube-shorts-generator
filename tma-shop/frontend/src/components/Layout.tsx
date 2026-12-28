import { ReceiptText, Store, UserRound } from 'lucide-react';
import { useEffect } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';

import { backButton, haptic } from '../lib/telegram';

const TABS = [
  { to: '/', label: 'Магазин', Icon: Store },
  { to: '/orders', label: 'Заказы', Icon: ReceiptText },
  { to: '/profile', label: 'Профиль', Icon: UserRound },
];

export function Layout() {
  const { pathname, key } = useLocation();
  const navigate = useNavigate();
  const isTab = TABS.some((tab) => tab.to === pathname);

  useEffect(() => {
    // Braces matter: new browsers return a promise from scrollTo, and React would call it as a cleanup.
    window.scrollTo(0, 0);
  }, [pathname]);

  useEffect(() => {
    if (isTab) {
      backButton.hide.ifAvailable();
      return;
    }
    backButton.show.ifAvailable();
    // `default` is the first page of the session: there is no history to go back to.
    const goBack = () => void (key === 'default' ? navigate('/', { replace: true }) : navigate(-1));
    if (!backButton.onClick.isAvailable()) return;
    return backButton.onClick(goBack);
  }, [isTab, key, navigate]);

  return (
    <>
      <main
        className={`mx-auto flex max-w-xl flex-col gap-6 px-4 pt-4 ${isTab ? 'pb-[calc(88px+env(safe-area-inset-bottom))]' : 'pb-36'}`}
      >
        <Outlet />
      </main>
      {isTab && (
        <nav className="fixed inset-x-0 bottom-0 z-20 border-t border-line bg-card pb-[env(safe-area-inset-bottom)]">
          <div className="mx-auto flex max-w-xl">
            {TABS.map(({ to, label, Icon }) => (
              <NavLink
                key={to}
                to={to}
                end
                onClick={haptic.select}
                className={({ isActive }) =>
                  `flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-[13px] font-medium ${isActive ? 'text-accent' : 'text-hint'}`
                }
              >
                <Icon aria-hidden className="size-6" strokeWidth={1.8} />
                {label}
              </NavLink>
            ))}
          </div>
        </nav>
      )}
    </>
  );
}
