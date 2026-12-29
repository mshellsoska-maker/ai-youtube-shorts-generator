import { useEffect, useRef } from 'react';

const COLORS = ['#ffc42e', '#ff5a4f', '#38d27f', '#4aa9ff', '#ff8fc6', '#ffffff'];
const PIECES = 54;

/** One burst from behind the top of the screen when the goods arrive. The pieces remove themselves. */
export function Confetti() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const host = ref.current;
    if (!host || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    for (let index = 0; index < PIECES; index++) {
      const piece = document.createElement('span');
      const long = Math.random() < 0.6;
      piece.style.cssText =
        `position:absolute;left:50%;top:130px;width:${long ? 6 : 8}px;height:${long ? 15 : 8}px;` +
        `border-radius:${long ? 2 : 8}px;background:${COLORS[index % COLORS.length]}`;
      host.append(piece);
      const side = (Math.random() - 0.5) * 2;
      const x = side * (80 + Math.random() * 150);
      const up = -(40 + Math.random() * 130);
      const turn = side * 900;
      const flight = piece.animate(
        [
          { transform: 'translate(0, 0) scale(0.3)', opacity: 1, easing: 'cubic-bezier(0.1, 0.8, 0.4, 1)' },
          {
            transform: `translate(${x}px, ${up}px) rotate(${turn / 2}deg)`,
            opacity: 1,
            offset: 0.28,
            easing: 'cubic-bezier(0.45, 0, 0.8, 0.6)',
          },
          { transform: `translate(${x * 1.35}px, ${window.innerHeight}px) rotate(${turn}deg)`, opacity: 0.2 },
        ],
        { duration: 1700 + Math.random() * 1300, fill: 'both' },
      );
      flight.onfinish = () => piece.remove();
    }
    return () => host.replaceChildren();
  }, []);
  return <div ref={ref} aria-hidden className="pointer-events-none fixed inset-0 z-30 overflow-hidden" />;
}
