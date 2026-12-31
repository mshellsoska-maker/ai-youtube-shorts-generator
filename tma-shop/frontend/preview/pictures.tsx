import '../src/index.css';

import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';

import { Good, kindOf, type GoodInfo } from '../src/goods/Good';
import catalog from './catalog.json';

/**
 * Pictures that the bot shows above its messages: the same goods as in the Mini App on the same black.
 * `pictures.mjs` asks for them one by one through `window.draw`.
 */

const WIDTH = 1200;
const HEIGHT = 600;
const products = catalog.products as unknown as GoodInfo[];

/** How wide a thing stands when it is alone in the picture. */
const SOLO = { sim: 270, app: 300, card: 500, sms: 350 };

interface Placed {
  slug: string;
  width: number;
  x: number;
  y: number;
  turn: number;
}
const place = (slug: string, width: number, x: number, y: number, turn: number): Placed => ({
  slug,
  width,
  x,
  y,
  turn,
});

/** Coordinates are the centres of the things, the ones in front come last. */
const GROUPS: Record<string, Placed[]> = {
  home: [
    place('otp-telegram', 230, 985, 330, 11),
    place('esim-tr', 205, 215, 318, -11),
    place('steam', 370, 775, 300, 5),
    place('chatgpt', 255, 465, 318, -4),
  ],
  esim: [
    place('esim-us', 200, 200, 330, -14),
    place('esim-jp', 200, 1000, 330, 14),
    place('esim-ae', 215, 395, 315, -7),
    place('esim-th', 215, 805, 315, 7),
    place('esim-tr', 235, 600, 300, 0),
  ],
  subscriptions: [
    place('midjourney', 200, 195, 335, -13),
    place('youtube', 200, 1005, 335, 13),
    place('claude', 230, 385, 318, -7),
    place('spotify', 230, 815, 318, 7),
    place('chatgpt', 265, 600, 300, 0),
  ],
  giftcards: [
    place('playstation', 350, 270, 330, -11),
    place('roblox', 350, 930, 330, 11),
    place('apple', 380, 440, 300, -5),
    place('steam', 400, 735, 305, 4),
  ],
  otp: [
    place('otp-discord', 235, 205, 340, -12),
    place('otp-google', 235, 995, 340, 12),
    place('otp-whatsapp', 265, 400, 318, -6),
    place('otp-instagram', 265, 800, 318, 6),
    place('otp-telegram', 305, 600, 295, 0),
  ],
};

function generator(name: string): () => number {
  let seed = [...name].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) >>> 0, 11);
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

/** The flakes of the Mini App, stopped in the air. Every picture has its own snowfall. */
function Flakes({ name, count, near }: { name: string; count: number; near?: boolean }) {
  const random = generator(name + (near ? '-near' : ''));
  const flakes = Array.from({ length: count }, () => {
    const depth = near ? 0.75 + random() * 0.25 : random() ** 2 * 0.8;
    const crystal = random() < 0.4;
    return {
      x: random() * WIDTH,
      y: random() * HEIGHT,
      size: crystal ? 16 + depth * 26 : 5 + depth * 10,
      opacity: 0.16 + depth * 0.62,
      turn: random() * 60,
      crystal,
    };
  });
  return (
    <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} className="absolute inset-0">
      <defs>
        <g id={`flake${near ? '-near' : ''}`} stroke="#fff" strokeWidth="3.4" strokeLinecap="round" fill="none">
          {[0, 60, 120, 180, 240, 300].map((angle) => (
            <path key={angle} transform={`rotate(${angle})`} d="M0 0V-28M-7-19L0-12L7-19M-6-26L0-20L6-26" />
          ))}
        </g>
      </defs>
      {flakes.map(({ x, y, size, opacity, turn, crystal }, index) =>
        crystal ? (
          <use
            key={index}
            href={`#flake${near ? '-near' : ''}`}
            opacity={opacity}
            transform={`translate(${x} ${y}) rotate(${turn}) scale(${size / 64})`}
          />
        ) : (
          <circle key={index} cx={x} cy={y} r={size / 2} fill="#fff" opacity={opacity} />
        ),
      )}
    </svg>
  );
}

function Picture({ name, snow }: { name: string; snow: boolean }) {
  const things = GROUPS[name] ?? [{ slug: name, width: 0, x: WIDTH / 2, y: HEIGHT / 2 + 4, turn: 0 }];
  const goods = things.map((thing) => {
    const good = products.find(({ slug }) => slug === thing.slug);
    if (!good) throw new Error(`no such product: ${thing.slug}`);
    return { ...thing, good, width: thing.width || SOLO[kindOf(good)] };
  });
  return (
    <div className="relative overflow-hidden bg-page" style={{ width: WIDTH, height: HEIGHT }}>
      {goods.map(({ good, width, x, y, turn }) => (
        <div
          key={good.slug}
          className="absolute -translate-1/2 opacity-40 blur-[70px] saturate-150"
          style={{ left: x, top: y + 20, width: width * 1.2, rotate: `${turn}deg` }}
        >
          <Good good={good} className="block w-full" />
        </div>
      ))}
      {snow && <Flakes name={name} count={70} />}
      {goods.map(({ good, width, x, y, turn }) => (
        <div
          key={good.slug}
          className="absolute -translate-1/2 drop-shadow-[0_18px_30px_rgb(0_0_0/0.55)]"
          style={{ left: x, top: y, width, rotate: `${turn}deg` }}
        >
          <Good good={good} snow={snow} className="block w-full" />
        </div>
      ))}
      {snow && <Flakes name={name} count={9} near />}
    </div>
  );
}

const root = createRoot(document.getElementById('root')!);
const names = [...Object.keys(GROUPS), ...products.map(({ slug }) => slug)];
Object.assign(window, {
  names,
  draw: async (name: string, snow: boolean) => {
    flushSync(() => root.render(<Picture key={`${name}${snow}`} name={name} snow={snow} />));
    await document.fonts.ready;
    // The flags are SVG files inside SVG: wait until the browser has decoded each of them.
    const flags = [...document.querySelectorAll('svg image')].map((image) => image.getAttribute('href') ?? '');
    await Promise.all(flags.map((src) => Object.assign(new Image(), { src }).decode()));
  },
});
