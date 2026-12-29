import { useQuery } from '@tanstack/react-query';
import { ChartNoAxesColumn, LifeBuoy, Snowflake } from 'lucide-react';

import { Button, CopyButton, LoadError, Row, Section, Skeleton } from '../components/ui';
import { api, type Me } from '../lib/api';
import { integer, money } from '../lib/format';
import { haptic, openExternal, share } from '../lib/telegram';
import { newYearSeason, setDecorations, useNewYear } from '../season/season';

const iconClass = 'size-[22px] shrink-0';

export function ProfilePage() {
  const decorated = useNewYear() !== null;
  const query = useQuery({ queryKey: ['me'], queryFn: () => api<Me>('GET', '/me'), staleTime: 0 });
  if (query.error && !query.data) return <LoadError error={query.error} retry={() => void query.refetch()} />;
  if (query.isPending) return <Skeleton rows={4} />;
  const me = query.data;
  const support = me.support_contact.startsWith('@') ? `https://t.me/${me.support_contact.slice(1)}` : null;
  const inSeason = newYearSeason() !== null;
  return (
    <>
      <header className="pt-8 pb-2 text-center">
        <p className="text-[16px] font-medium text-mute">{me.first_name}, ваш баланс</p>
        <p className="pt-1 text-[72px] leading-none font-bold tracking-[-0.055em]">{money(me.balance, me.currency)}</p>
        <p className="mx-auto max-w-[300px] pt-4 text-[15px] leading-snug text-balance text-mute">
          Им можно оплатить любой заказ. Сюда приходят бонусы и возвраты.
        </p>
      </header>

      <section className="rounded-[28px] bg-s1 p-5">
        <h2 className="text-[24px] leading-[1.12] font-bold tracking-[-0.025em] text-balance">
          {me.referral_percent.replace('.', ',')}% с покупок друзей
        </h2>
        <p className="pt-2 text-[15px] leading-snug text-mute">
          Отправьте ссылку. С каждой оплаты друга в Stars или криптовалюте вам придёт бонус.
        </p>
        <dl className="flex gap-10 pt-5">
          <div className="flex flex-col-reverse">
            <dt className="text-[14px] text-mute">Приглашено</dt>
            <dd className="text-[28px] leading-tight font-bold tracking-[-0.03em]">{integer(me.invited)}</dd>
          </div>
          <div className="flex flex-col-reverse">
            <dt className="text-[14px] text-mute">Заработано</dt>
            <dd className="text-[28px] leading-tight font-bold tracking-[-0.03em]">{money(me.earned, me.currency)}</dd>
          </div>
        </dl>
        <div className="mt-5 flex items-center gap-2 rounded-full bg-s2 py-1.5 pr-1.5 pl-5">
          <span className="min-w-0 flex-1 truncate text-[15px] text-mute">
            {me.referral_link.replace('https://', '')}
          </span>
          <CopyButton label="ссылка для друга" value={me.referral_link} />
        </div>
        <Button
          className="mt-3"
          onClick={() => share(me.referral_link, 'eSIM для поездок, подписки и пополнение Steam прямо в Telegram')}
        >
          Отправить другу
        </Button>
      </section>

      {(support || me.is_admin || inSeason) && (
        <Section>
          {inSeason && (
            <button
              type="button"
              role="switch"
              aria-checked={decorated}
              onClick={() => {
                haptic.select();
                setDecorations(decorated ? 'off' : 'on');
              }}
              className="flex min-h-[64px] w-full items-center gap-3.5 border-b border-line px-4 text-left text-[16px] font-medium last:border-b-0"
            >
              <Snowflake aria-hidden className={iconClass} />
              <span className="flex-1">Снег и гирлянда</span>
              <span
                aria-hidden
                className={`flex h-8 w-[52px] rounded-full p-1 transition-colors ${decorated ? 'bg-ink' : 'bg-s3'}`}
              >
                <span
                  className={`size-6 rounded-full transition-transform duration-300 ease-out ${decorated ? 'translate-x-5 bg-black' : 'bg-mute'}`}
                />
              </span>
            </button>
          )}
          {support && (
            <Row
              onClick={() => openExternal(support)}
              icon={<LifeBuoy aria-hidden className={iconClass} />}
              title="Поддержка"
              end={<span className="text-[15px] text-mute">{me.support_contact}</span>}
            />
          )}
          {me.is_admin && (
            <Row
              to="/admin"
              icon={<ChartNoAxesColumn aria-hidden className={iconClass} />}
              title="Управление магазином"
            />
          )}
        </Section>
      )}
    </>
  );
}
