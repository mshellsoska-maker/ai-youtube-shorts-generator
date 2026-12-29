import { useId, type ReactNode } from 'react';

import { brandOf } from './brands';
import { countryCode, flagUrl } from './flags';
import { LOGOS, type LogoName } from './logos';

export interface GoodInfo {
  slug: string;
  category: string;
  title: string;
  icon: string;
  color: string;
}
type Kind = 'sim' | 'app' | 'card' | 'sms';

interface Surface {
  from: string;
  to: string;
  ink: string;
  logo?: LogoName;
}

export function kindOf({ category, icon }: Pick<GoodInfo, 'category' | 'icon'>): Kind {
  if (category === 'esim' || countryCode(icon)) return 'sim';
  if (category === 'giftcards') return 'card';
  return category === 'otp' ? 'sms' : 'app';
}

/** Width divided by height, to reserve the place before anything is drawn. */
export const RATIO: Record<Kind, number> = { sim: 150 / 200, app: 1, card: 320 / 202, sms: 200 / 164 };

const SIM_SHAPE =
  'M18 0H101a18 18 0 0 1 12.7 5.3L144.7 36.3A18 18 0 0 1 150 49V182a18 18 0 0 1-18 18H18a18 18 0 0 1-18-18V18A18 18 0 0 1 18 0Z';
const SMS_SHAPE =
  'M38 0H162a38 38 0 0 1 38 38V102a38 38 0 0 1-38 38H64C54 153 38 162 14 164c-3 0-4-3-2-5 7-7 11-15 11-24C9 128 0 116 0 102V38A38 38 0 0 1 38 0Z';
const APP_SHAPE = superellipse(160, 5);

function superellipse(size: number, n: number): string {
  const half = size / 2;
  const points = Array.from({ length: 96 }, (_, index) => {
    const angle = (index / 96) * 2 * Math.PI;
    const at = (value: number) => (half + half * Math.sign(value) * Math.abs(value) ** (2 / n)).toFixed(2);
    return `${at(Math.cos(angle))} ${at(Math.sin(angle))}`;
  });
  return `M${points.join('L')}Z`;
}

function Logo({ name, x, y, size, color }: { name: LogoName; x: number; y: number; size: number; color: string }) {
  if (name === 'google')
    return (
      <g transform={`translate(${x} ${y}) scale(${size / 48})`}>
        <path
          fill="#ea4335"
          d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
        />
        <path
          fill="#4285f4"
          d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
        />
        <path
          fill="#fbbc05"
          d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
        />
        <path
          fill="#34a853"
          d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
        />
      </g>
    );
  return <path d={LOGOS[name]} fill={color} transform={`translate(${x} ${y}) scale(${size / 24})`} />;
}

function Monogram({ text, x, y, size, color }: { text: string; x: number; y: number; size: number; color: string }) {
  return (
    <text x={x} y={y} fill={color} fontSize={size} fontWeight={700} textAnchor="middle" dominantBaseline="central">
      {text.charAt(0).toUpperCase()}
    </text>
  );
}

function Chip({ x, y }: { x: number; y: number }) {
  const gold = useId();
  return (
    <g transform={`translate(${x} ${y})`}>
      <linearGradient id={gold} x1="0" y1="0" x2="1" y2="1">
        <stop stopColor="#fbe7ad" />
        <stop offset=".5" stopColor="#dcb25a" />
        <stop offset="1" stopColor="#b78430" />
      </linearGradient>
      <rect width="46" height="36" rx="8" fill={`url(#${gold})`} />
      <path
        d="M0 12h14M0 24h14M46 12H32M46 24H32M14 0v36M32 0v36M14 18h18"
        fill="none"
        stroke="#6d4c14"
        strokeOpacity=".55"
        strokeWidth="1.4"
      />
    </g>
  );
}

const WINDOW = 138; // height of the flag; the black base below carries the chip and the label

function Globe() {
  const sea = useId();
  return (
    <g fill="none" stroke="#fff" strokeWidth="1.8">
      <linearGradient id={sea} x1="0" y1="0" x2="1" y2="1">
        <stop stopColor="#58c4ff" />
        <stop offset="1" stopColor="#0b5fd0" />
      </linearGradient>
      <rect width="150" height={WINDOW} fill={`url(#${sea})`} stroke="none" />
      <g transform="translate(75 76)">
        <circle r="54" />
        <ellipse rx="22" ry="54" />
        <ellipse rx="42" ry="54" />
        <path d="M0-54V54M-54 0H54M-44.8-30H44.8M-44.8 30H44.8" />
      </g>
    </g>
  );
}

function Sim({ icon, label, clip }: { icon: string; label?: string; clip: string }) {
  const code = countryCode(icon);
  const flag = code && flagUrl(code);
  const width = (WINDOW / 3) * 4;
  // The hoist side of these flags is what makes them recognisable.
  const x = code === 'us' || code === 'ae' ? 0 : (150 - width) / 2;
  return (
    <g clipPath={`url(#${clip})`}>
      <rect width="150" height="200" fill="#1c1c1f" />
      {flag ? <image href={flag} x={x} width={width} height={WINDOW} /> : <Globe />}
      <rect y={WINDOW} width="150" height="1.5" fill="#000" fillOpacity=".5" />
      <Chip x={14} y={150.5} />
      {label && (
        <text x="137" y="169.5" fill="#fff" fontSize="25" fontWeight="650" textAnchor="end" dominantBaseline="central">
          {label}
        </text>
      )}
    </g>
  );
}

function Art({ kind, surface, title, label }: { kind: Kind; surface: Surface; title: string; label?: string }) {
  const { ink, logo } = surface;
  if (kind === 'app')
    return logo ? (
      <Logo name={logo} x={38} y={38} size={84} color={ink} />
    ) : (
      <Monogram text={title} x={80} y={82} size={78} color={ink} />
    );
  if (kind === 'sms')
    return (
      <>
        {logo ? (
          <Logo name={logo} x={69} y={22} size={62} color={ink} />
        ) : (
          <Monogram text={title} x={100} y={54} size={60} color={ink} />
        )}
        <g fill={logo === 'google' ? '#1f1f1f' : ink}>
          {[48, 66, 84, 116, 134, 152].map((x) => (
            <circle key={x} cx={x} cy="112" r="5.4" />
          ))}
        </g>
      </>
    );
  return (
    <>
      {logo ? (
        <g opacity=".16">
          <Logo name={logo} x={136} y={-8} size={218} color={ink} />
        </g>
      ) : null}
      {logo ? (
        <Logo name={logo} x={22} y={20} size={50} color={ink} />
      ) : (
        <Monogram text={title} x={46} y={46} size={50} color={ink} />
      )}
      {label && (
        <text x="21" y="180" fill={ink} fontSize="50" fontWeight="650" letterSpacing="-1.5">
          {label}
        </text>
      )}
    </>
  );
}

/** Where snow can lie: the flat top of each shape and how far the drifts hang down. */
const LEDGE: Record<Kind, { from: number; to: number; drip: number; rise: number; lobe: number }> = {
  sim: { from: 5, to: 114, drip: 15, rise: 8, lobe: 24 },
  app: { from: 16, to: 144, drip: 17, rise: 8, lobe: 27 },
  card: { from: 7, to: 313, drip: 20, rise: 12, lobe: 42 },
  sms: { from: 12, to: 188, drip: 17, rise: 9, lobe: 32 },
};

/** Snow on top of a thing. The slug seeds the drifts, so every product keeps its own cap. */
function snowCap(kind: Kind, slug: string): { drifts: string; mound: string } {
  let seed = [...slug].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) >>> 0, 7);
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  const { from, to, drip, rise, lobe } = LEDGE[kind];
  // Drifts and gaps of uneven width take turns; level tangents at every turn keep the edge soft.
  let x = from - 8;
  let y = drip * 0.7;
  let drifts = `M${x} -20V${y}`;
  for (let hangs = false; x < to + 8; hangs = !hangs) {
    const next = x + lobe * (0.32 + random() * 0.62);
    const depth = hangs ? drip * (0.75 + random() * 0.75) : drip * (0.3 + random() * 0.18);
    const middle = (x + next) / 2;
    drifts += `C${middle} ${y} ${middle} ${depth} ${next} ${depth}`;
    x = next;
    y = depth;
  }
  drifts += 'V-20Z';
  const peak = from + (to - from) * (0.3 + random() * 0.4);
  const mound =
    `M${from} 7C${from + 6} ${-rise * 0.9} ${peak - lobe} ${-rise} ${peak} ${-rise}` +
    `S${to - 8} ${-rise * 0.7} ${to} 7Z`;
  return { drifts, mound };
}

/** What is being sold, as a thing: a SIM card, an app icon, a plastic card or a text message. */
export function Good({
  good,
  label,
  snow,
  className = '',
}: {
  good: GoodInfo;
  label?: string;
  snow?: boolean;
  className?: string;
}) {
  const id = useId();
  const kind = kindOf(good);
  const surface: Surface = brandOf(good.slug) ?? {
    from: `color-mix(in srgb, ${good.color || '#5b5b62'} 88%, #fff)`,
    to: good.color || '#3c3c42',
    ink: '#ffffff',
  };
  const cap = snow ? snowCap(kind, good.slug) : undefined;
  const [width, height, shape]: [number, number, ReactNode] = {
    sim: [150, 200, <path d={SIM_SHAPE} />] as [number, number, ReactNode],
    app: [160, 160, <path d={APP_SHAPE} />] as [number, number, ReactNode],
    card: [320, 202, <rect width="320" height="202" rx="22" />] as [number, number, ReactNode],
    sms: [200, 164, <path d={SMS_SHAPE} />] as [number, number, ReactNode],
  }[kind];
  return (
    <svg aria-hidden viewBox={`0 0 ${width} ${height}`} className={`overflow-visible ${className}`}>
      <defs>
        <clipPath id={`${id}clip`}>{shape}</clipPath>
        <linearGradient id={`${id}face`} x1="0" y1="0" x2="1" y2="1">
          <stop stopColor={surface.from} />
          <stop offset="1" stopColor={surface.to} />
        </linearGradient>
        <radialGradient id={`${id}sheen`} cx=".12" cy="0" r="1.05">
          <stop stopColor="#fff" stopOpacity=".22" />
          <stop offset=".6" stopColor="#fff" stopOpacity="0" />
          <stop offset="1" stopOpacity=".07" />
        </radialGradient>
        {cap && (
          <linearGradient id={`${id}snow`} gradientUnits="userSpaceOnUse" x1="0" y1="2" x2="0" y2="22">
            <stop stopColor="#fff" />
            <stop offset="1" stopColor="#cddcf0" />
          </linearGradient>
        )}
        <linearGradient id={`${id}edge`} x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="#fff" stopOpacity=".6" />
          <stop offset=".5" stopColor="#fff" stopOpacity=".12" />
          <stop offset="1" stopColor="#fff" stopOpacity=".2" />
        </linearGradient>
      </defs>
      {kind === 'sim' ? (
        <Sim icon={good.icon} label={label} clip={`${id}clip`} />
      ) : (
        <g clipPath={`url(#${id}clip)`}>
          <rect width={width} height={height} fill={`url(#${id}face)`} />
          <Art kind={kind} surface={surface} title={good.title} label={label} />
        </g>
      )}
      <g clipPath={`url(#${id}clip)`}>
        <rect width={width} height={height} fill={`url(#${id}sheen)`} />
        <g fill="none" stroke={`url(#${id}edge)`} strokeWidth="2.4">
          {shape}
        </g>
      </g>
      {cap && (
        <>
          <g clipPath={`url(#${id}clip)`}>
            <path d={cap.drifts} fillOpacity=".22" transform="translate(0 3.5)" />
            <path d={cap.drifts} fill={`url(#${id}snow)`} />
          </g>
          <path d={cap.mound} fill="#fff" />
        </>
      )}
    </svg>
  );
}
