import { ReceiptText, Store, UserRound } from 'lucide-react';
import { useEffect } from 'react';
import { NavLink, Outlet, ScrollRestoration, useLocation, useNavigate } from 'react-router-dom';

import { backButton, haptic } from '../lib/telegram';
import { useNewYear } from '../season/season';
import { Snow } from '../season/Snow';

const TABS = [
  { to: '/', label: 'Магазин', Icon: Store },
  { to: '/orders', label: 'Заказы', Icon: ReceiptText },
  { to: '/profile', label: 'Профиль', Icon: UserRound },
];

export function Layout() {
  const { pathname, key } = useLocation();
  const navigate = useNavigate();
  const newYear = useNewYear();
  const isTab = TABS.some((tab) => tab.to === pathname);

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
      {newYear && pathname !== '/admin' && <Snow soft={pathname !== '/'} />}
      <main
        className={`relative z-10 mx-auto flex max-w-xl flex-col gap-8 px-4 pt-4 ${isTab ? 'pb-[calc(116px+var(--safe-bottom))]' : 'pb-[calc(132px+var(--safe-bottom))]'}`}
      >
        <Outlet />
      </main>
      {isTab && (
        <nav className="pointer-events-none fixed inset-x-0 bottom-0 z-20 flex justify-center bg-linear-to-t from-black to-transparent px-4 pt-8 pb-[calc(14px+var(--safe-bottom))]">
          <div className="pointer-events-auto flex w-full max-w-[340px] rounded-full bg-s2 p-1.5 shadow-[inset_0_1px_0_rgb(255_255_255/0.08)]">
            {TABS.map(({ to, label, Icon }) => (
              <NavLink
                key={to}
                to={to}
                end
                viewTransition
                onClick={haptic.select}
                className={({ isActive }) =>
                  `flex min-h-[52px] flex-1 flex-col items-center justify-center gap-0.5 rounded-full text-[12px] leading-none font-semibold transition-colors ${isActive ? 'bg-ink text-black' : 'text-mute'}`
                }
              >
                <Icon aria-hidden className="size-[22px]" strokeWidth={2} />
                {label}
              </NavLink>
            ))}
          </div>
        </nav>
      )}
      {/* The first page of a session always has the key `default`: tell such pages apart by their address. */}
      <ScrollRestoration getKey={({ key: id, pathname: path }) => (id === 'default' ? path : id)} />
    </>
  );
}
