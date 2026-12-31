const P = {
  plus: 'M12 5v14M5 12h14', folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z', server: 'M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01',
  term: 'M4 5h16v14H4zM8 10l3 2-3 2M13 15h3', diff: 'M7 4v10M7 18v2M4 9h6M14 7h6M14 17h6M17 14v6', clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
  plug: 'M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4', key: 'M8 15a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 11h9M18 11v4', up: 'M12 19V5M6 11l6-6 6 6', stop: 'M7 7h10v10H7z',
  x: 'M6 6l12 12M18 6L6 18', menu: 'M4 7h16M4 12h16M4 17h16', file: 'M6 3h8l4 4v14H6zM14 3v4h4', search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM16 16l4 4', pen: 'M4 20l1-4L16 5l3 3L8 19z', tune: 'M4 8h9M17 8h3M4 16h3M11 16h9M15 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM9 18a2 2 0 1 0 0-4 2 2 0 0 0 0 4z', chat: 'M4 5h16v11H11l-5 4v-4H4z', left: 'M15 5l-7 7 7 7', side: 'M4 5h16v14H4zM9 5v14', copy: 'M9 9h11v11H9zM5 15H4V4h11v1', check: 'M5 12l5 5 9-10', chip: 'M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4',
};
export const icon = (n) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="${P[n]}"/></svg>`;

// Ночная верфь: корма обшита, нос ещё из шпангоутов, прожектор крана светит на место работы.
const ribs = Array.from({ length: 9 }, (_, i) => { const x = 372 + i * 22, b = 205 - Math.max(0, i - 4) ** 2 * 3.2; return `<path d="M${x} 104Q${x - 5} ${(104 + b) / 2} ${x - 3} ${b}"/>`; }).join('');
const props = Array.from({ length: 11 }, (_, i) => `<path d="M${118 + i * 40} 218v20"/>`).join('');
const lattice = [60, 100, 140, 180].map((y) => `M560 ${y}l30 40M590 ${y}l-30 40`).join('');
export const hero = `<svg viewBox="0 0 660 250" role="img" aria-label="Недостроенный корабль на ночной верфи">
<defs><clipPath id="plate"><path d="M60 90H362V220H60z"/></clipPath>
<linearGradient id="hull"><stop stop-color="#262c2d"/><stop offset="1" stop-color="#50595a"/></linearGradient>
<linearGradient id="keel"><stop stop-color="#7c2c1d"/><stop offset="1" stop-color="#e8573a"/></linearGradient>
<linearGradient id="beam" x2="0" y2="1"><stop stop-color="#ffd9b8" stop-opacity=".34"/><stop offset="1" stop-color="#ffb48a" stop-opacity="0"/></linearGradient>
<radialGradient id="weld"><stop stop-color="#fff3e2"/><stop offset=".12" stop-color="#ffc48f" stop-opacity=".85"/><stop offset="1" stop-color="#ff7a45" stop-opacity="0"/></radialGradient></defs>
<path d="M446 38h20L560 238H330z" fill="url(#beam)"/>
<g stroke="#3d4546" stroke-width="4" fill="none"><path d="M560 238V22M590 238V22${lattice}M400 24H640M575 6L430 24M575 6l58 18"/></g><path d="M440 26h32l-6 13h-20z" fill="#5a6465"/><path d="M446 38h20v3h-20z" fill="#ffe6cd"/>
<g clip-path="url(#plate)"><path d="M70 104H580C566 150 540 190 500 206H112C86 190 74 150 70 104z" fill="url(#hull)"/><path d="M79 160H560C545 184 525 198 500 206H112C94 196 85 180 79 160z" fill="url(#keel)"/><path d="M78 156H560v4H79z" fill="#cfd4cf" opacity=".75"/>
<path d="M70 130H362M140 104v52M210 104v52M280 104v52M80 183H362" stroke="#00000040" stroke-width="1.5"/><g fill="#ffd7a3"><circle cx="112" cy="124" r="4.5"/><circle cx="136" cy="124" r="4.5"/><circle cx="160" cy="124" r="4.5" opacity=".3"/></g></g>
<path d="M104 104V66h92v38zM122 66V40h52v26z" fill="#343b3c"/><path d="M190 66h6v38h-6zM168 40h6v26h-6z" fill="#4a5354"/><path d="M112 76h72v8h-72zM129 48h34v7h-34z" fill="#ffd7a3" opacity=".9"/><path d="M206 104V52h26v52z" fill="#8c3322"/><path d="M224 52h8v52h-8z" fill="#c4482f"/>
<g stroke="#d5d9d4" stroke-width="3" fill="none" stroke-linecap="round"><path d="M362 104H580C566 150 540 190 500 206H362"/>${ribs}<path d="M362 140H566M362 174H546" stroke-width="1.8" opacity=".7"/></g>
<g stroke="#4a5354" stroke-width="4" fill="none">${props}</g><path d="M50 212H545v6H50z" fill="#4a5354"/><path d="M20 238H645v4H20z" fill="#3a4142"/>
<circle cx="363" cy="150" r="40" fill="url(#weld)"/>
</svg>`;
