const P = {
  plus: 'M12 5v14M5 12h14', folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z', server: 'M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01',
  term: 'M4 5h16v14H4zM8 10l3 2-3 2M13 15h3', diff: 'M7 4v10M7 18v2M4 9h6M14 7h6M14 17h6M17 14v6', clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
  plug: 'M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4', key: 'M8 15a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 11h9M18 11v4', up: 'M12 19V5M6 11l6-6 6 6', stop: 'M7 7h10v10H7z',
  x: 'M6 6l12 12M18 6L6 18', menu: 'M4 7h16M4 12h16M4 17h16', file: 'M6 3h8l4 4v14H6zM14 3v4h4', search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM16 16l4 4', pen: 'M4 20l1-4L16 5l3 3L8 19z', chip: 'M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4',
};
export const icon = (n) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="${P[n]}"/></svg>`;

// Корпус на стапеле: корма обшита, нос ещё из шпангоутов.
const ribs = Array.from({ length: 9 }, (_, i) => { const x = 372 + i * 22, b = 205 - Math.max(0, i - 4) ** 2 * 3.2; return `<path d="M${x} 104Q${x - 5} ${(104 + b) / 2} ${x - 3} ${b}"/>`; }).join('');
const props = Array.from({ length: 11 }, (_, i) => `<path d="M${118 + i * 40} 216v24M${111 + i * 40} 240h14"/>`).join('');
export const hero = `<svg viewBox="0 0 660 270" role="img" aria-label="Недостроенный корабль на стапеле">
<defs><clipPath id="plate"><path d="M60 90H362V220H60z"/></clipPath><linearGradient id="hull" x2="0" y2="1"><stop stop-color="#1c5e68"/><stop offset="1" stop-color="#0f3d44"/></linearGradient></defs>
<g stroke="var(--line)" stroke-width="5" fill="none"><path d="M560 240V22M590 240V22M560 60l30 40M590 60l-30 40M560 100l30 40M590 100l-30 40M560 140l30 40M590 140l-30 40M560 180l30 40M590 180l-30 40"/><path d="M400 24H640M575 6L430 24M575 6l58 18" /></g>
<path d="M450 24v52" stroke="var(--dim)" stroke-width="2"/><path d="M432 76h36v20h-36z" fill="#e5432a"/>
<g clip-path="url(#plate)"><path d="M70 104H580C566 150 540 190 500 206H112C86 190 74 150 70 104z" fill="url(#hull)"/><path d="M79 160H560C545 184 525 198 500 206H112C94 196 85 180 79 160z" fill="#d23c24"/><path d="M78 156H560v5H79z" fill="#fff"/>
<g stroke="#ffffff30" stroke-width="1.5" fill="none"><path d="M70 130H362M140 104v52M210 104v52M280 104v52M80 183H362"/></g><g fill="#fff" opacity=".85"><circle cx="112" cy="124" r="5"/><circle cx="136" cy="124" r="5"/><circle cx="160" cy="124" r="5"/></g></g>
<path d="M104 104V66h92v38zM122 66V40h52v26z" fill="var(--sea)"/><path d="M112 76h76v9h-76zM129 48h38v8h-38z" fill="#bfe0df"/><path d="M206 104V52h26v52z" fill="#d23c24"/><path d="M206 62h26v9h-26z" fill="#fff"/>
<g stroke="var(--ink)" stroke-width="3.5" fill="none" stroke-linecap="round"><path d="M362 104H580C566 150 540 190 500 206H362"/>${ribs}<path d="M362 140H566M362 174H546" stroke-width="2"/></g>
<g stroke="var(--dim)" stroke-width="4" fill="none">${props}</g><path d="M50 212H545v7H50z" fill="var(--dim)"/><path d="M20 240H645v6H20z" fill="var(--ink)"/>
</svg>`;
