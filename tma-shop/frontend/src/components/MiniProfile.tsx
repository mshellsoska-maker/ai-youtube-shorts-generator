import { useQuery } from '@tanstack/react-query';
import { ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';

import { api, type Me } from '../lib/api';
import { money } from '../lib/format';
import { haptic, userPhoto } from '../lib/telegram';

function Avatar({ name }: { name: string }) {
  const [photo, setPhoto] = useState(userPhoto);
  return (
    <span
      aria-hidden
      className="grid size-12 shrink-0 place-items-center overflow-hidden rounded-full bg-s3 text-[20px] font-bold"
    >
      {photo ? (
        <img src={photo} alt="" className="size-full object-cover" onError={() => setPhoto(undefined)} />
      ) : (
        name.trim().charAt(0).toUpperCase()
      )}
    </span>
  );
}

/** Who is shopping and how much is on the balance; the rest is one tap away in the profile. */
export function MiniProfile() {
  const { data: me, error } = useQuery({ queryKey: ['me'], queryFn: () => api<Me>('GET', '/me'), staleTime: 0 });
  if (!me) return error ? null : <div className="h-12 w-44 animate-pulse rounded-full bg-s1" />;
  return (
    <Link to="/profile" viewTransition onClick={haptic.tap} className="press flex items-center gap-3">
      <Avatar name={me.first_name} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[14px] leading-tight text-mute">{me.first_name}, ваш баланс</span>
        <span className="block pt-0.5 text-[24px] leading-tight font-bold tracking-[-0.03em]">
          {money(me.balance, me.currency)}
        </span>
      </span>
      <ChevronRight aria-hidden className="size-5 shrink-0 text-mute" strokeWidth={2.4} />
    </Link>
  );
}
