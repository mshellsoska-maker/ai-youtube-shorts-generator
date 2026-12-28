import { useQuery } from '@tanstack/react-query';
import { ChartNoAxesColumn, LifeBuoy } from 'lucide-react';

import { Button, CopyRow, LoadError, Row, Section, Skeleton } from '../components/ui';
import { api, type Me } from '../lib/api';
import { money, plural } from '../lib/format';
import { openExternal, share } from '../lib/telegram';

export function ProfilePage() {
  const query = useQuery({ queryKey: ['me'], queryFn: () => api<Me>('GET', '/me'), staleTime: 0 });
  if (query.error) return <LoadError error={query.error} retry={() => void query.refetch()} />;
  if (query.isPending) return <Skeleton rows={4} />;
  const me = query.data;
  const support = me.support_contact.startsWith('@') ? `https://t.me/${me.support_contact.slice(1)}` : null;
  return (
    <>
      <header className="px-1">
        <p className="text-[16px] text-hint">{me.first_name}, ваш баланс</p>
        <p className="text-[44px] leading-tight font-bold tabular-nums">{money(me.balance, me.currency)}</p>
        <p className="text-[15px] leading-snug text-hint">
          Им можно оплатить любой заказ. Сюда приходят бонусы и возвраты.
        </p>
      </header>

      <Section
        title="Приглашайте друзей"
        footer={`Вы получаете ${me.referral_percent.replace('.', ',')}% с каждой покупки друга за Stars или криптовалюту.`}
      >
        <Row
          title="Приглашено"
          end={<span className="font-medium">{plural(me.invited, 'друг', 'друга', 'друзей')}</span>}
        />
        <Row title="Заработано" end={<span className="font-medium">{money(me.earned, me.currency)}</span>} />
        <CopyRow label="Ваша ссылка" value={me.referral_link} />
        <div className="p-4 pt-2">
          <Button
            onClick={() => share(me.referral_link, 'eSIM для поездок, подписки и пополнение Steam прямо в Telegram')}
          >
            Отправить другу
          </Button>
        </div>
      </Section>

      {(support || me.is_admin) && (
        <Section>
          {support && (
            <Row
              onClick={() => openExternal(support)}
              icon={<LifeBuoy aria-hidden className="size-6 text-accent" />}
              title="Поддержка"
              subtitle={me.support_contact}
            />
          )}
          {me.is_admin && (
            <Row
              to="/admin"
              icon={<ChartNoAxesColumn aria-hidden className="size-6 text-accent" />}
              title="Админ-панель"
            />
          )}
        </Section>
      )}
    </>
  );
}
