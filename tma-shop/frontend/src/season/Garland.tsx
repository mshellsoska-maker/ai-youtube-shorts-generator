const COLORS = ['#ffc42e', '#ff5a4f', '#38d27f', '#4aa9ff', '#ff8fc6'];
const SWAGS = 3;
const BULBS = 5;
const WIDTH = 390;
const SAG = 24;
const swag = WIDTH / SWAGS;

/** Bulbs hang on a wire that sags between nails: a parabola is close enough to a catenary here. */
const bulbs = Array.from({ length: SWAGS * BULBS }, (_, index) => {
  const at = ((index % BULBS) + 0.5) / BULBS;
  return {
    x: (Math.floor(index / BULBS) + at) * swag,
    y: 4 * SAG * at * (1 - at),
    tilt: (0.5 - at) * 34,
    color: COLORS[index % COLORS.length],
    delay: (index * 0.37) % 2.4,
  };
});
const wire = Array.from({ length: SWAGS }, (_, index) => {
  const from = index * swag;
  return `M${from} 0Q${from + swag / 2} ${SAG * 2} ${from + swag} 0`;
}).join('');

export function Garland() {
  return (
    <svg aria-hidden viewBox={`0 0 ${WIDTH} 58`} className="-mx-4 -mt-4 block w-[calc(100%+2rem)] max-w-none">
      <path d={wire} fill="none" stroke="#3f4a43" strokeWidth="1.6" />
      {bulbs.map(({ x, y, tilt, color, delay }) => (
        <g key={x} transform={`translate(${x} ${y}) rotate(${tilt})`}>
          <g className="animate-twinkle" style={{ animationDelay: `-${delay}s` }}>
            <circle cy="12" r="17" fill={color} opacity=".16" />
            <circle cy="12" r="10.5" fill={color} opacity=".22" />
            <path d="M-3.6 5.5C-6.5 9-6 13.5 0 19c6-5.5 6.5-10 3.6-13.5z" fill={color} />
            <ellipse cx="-1.4" cy="10" rx="1.1" ry="2.6" fill="#fff" opacity=".75" />
          </g>
          <rect x="-3" y="0" width="6" height="6" rx="1.4" fill="#5b665f" />
        </g>
      ))}
    </svg>
  );
}
