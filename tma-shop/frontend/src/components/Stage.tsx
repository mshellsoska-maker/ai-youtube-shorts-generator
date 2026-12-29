import { useEffect, useRef, type PointerEvent } from 'react';

import { Good, kindOf, type GoodInfo } from '../goods/Good';
import { useNewYear } from '../season/season';

const WIDTH = { sim: 'w-[156px]', app: 'w-[140px]', card: 'w-[262px]', sms: 'w-[172px]' };
const SMALL = { sim: 'w-[108px]', app: 'w-[104px]', card: 'w-[188px]', sms: 'w-[124px]' };
const TILT = 13; // degrees at the edge of the thing

const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The thing on display. It turns under the finger, lights the dark around it and nods when its label changes. */
export function Stage({ good, label, small }: { good: GoodInfo; label?: string; small?: boolean }) {
  const body = useRef<HTMLDivElement>(null);
  const newYear = useNewYear();
  const width = (small ? SMALL : WIDTH)[kindOf(good)];

  const shown = useRef(label);
  useEffect(() => {
    if (shown.current === label) return;
    const first = shown.current === undefined;
    shown.current = label;
    if (first || calm()) return;
    body.current?.animate(
      [
        { transform: 'rotateY(0deg) scale(1)' },
        { transform: 'rotateY(-22deg) scale(0.96)', offset: 0.35 },
        { transform: 'rotateY(0deg) scale(1)' },
      ],
      { duration: 460, easing: 'cubic-bezier(0.3, 0.7, 0.2, 1)' },
    );
  }, [label]);

  const turn = (event: PointerEvent<HTMLDivElement>) => {
    if (!body.current || calm()) return;
    const box = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - box.left) / box.width - 0.5;
    const y = (event.clientY - box.top) / box.height - 0.5;
    body.current.style.transform = `rotateY(${x * 2 * TILT}deg) rotateX(${-y * 2 * TILT}deg)`;
  };
  const rest = () => {
    if (body.current) body.current.style.transform = '';
  };

  return (
    <div className={`relative flex justify-center ${small ? 'pt-5' : 'pt-7 pb-1'}`}>
      <div
        aria-hidden
        className="pointer-events-none absolute -inset-x-4 inset-y-0 flex items-center justify-center overflow-x-clip"
      >
        <Good good={good} className={`${width} scale-125 opacity-45 blur-[46px] saturate-150`} />
      </div>
      <div
        onPointerMove={turn}
        onPointerLeave={rest}
        onPointerCancel={rest}
        onPointerUp={(event) => event.pointerType !== 'mouse' && rest()}
        className="relative touch-pan-y select-none [perspective:700px]"
        style={{ viewTransitionName: 'good' }}
      >
        <div ref={body} className="transition-transform duration-300 ease-out will-change-transform">
          <Good good={good} label={label} snow={newYear !== null} className={`block ${width}`} />
        </div>
      </div>
    </div>
  );
}
