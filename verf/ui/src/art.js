const P = {
  code: 'M8 8l-4 4 4 4M16 8l4 4-4 4M13.500 6l-3 12', braces: 'M9 4C6 4 7 7 7 9s-1.500 3-3 3c1.500 0 3 1 3 3s-1 5 2 5M15 4c3 0 2 3 2 5s1.500 3 3 3c-1.500 0-3 1-3 3s1 5-2 5', text: 'M5 7h14M5 12h14M5 17h9', image: 'M6 4h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM9 10.500a1.500 1.500 0 1 0 0-3 1.500 1.500 0 0 0 0 3zM20 15l-4-4-9 9', right: 'M9 5l7 7-7 7', open: 'M14 4h6v6M20 4l-9 9M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4',
  plus: 'M12 5v14M5 12h14', bars: 'M5.500 20v-6M12 20V4M18.500 20v-10', plane: 'M20.500 4L3.500 10.800l6.200 2.700 2.800 6.500zM20.500 4L9.700 13.500', folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z', server: 'M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01',
  term: 'M6 4.500h12a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3v-9a3 3 0 0 1 3-3zM7.500 9.500l3 2.500-3 2.500M13 15h3.500', diff: 'M6.500 3.500h11a3 3 0 0 1 3 3v11a3 3 0 0 1-3 3h-11a3 3 0 0 1-3-3v-11a3 3 0 0 1 3-3zM12 7v5M9.500 9.500h5M9.500 15.800h5', clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
  plug: 'M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4', key: 'M8 15a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 11h9M18 11v4', up: 'M12 19V5M6 11l6-6 6 6', stop: 'M7 7h10v10H7z',
  x: 'M6 6l12 12M18 6L6 18', menu: 'M4 7h16M4 12h16M4 17h16', file: 'M6 3h8l4 4v14H6zM14 3v4h4', search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM16 16l4 4', pen: 'M4 20l1-4L16 5l3 3L8 19z', tune: 'M4 8h9M17 8h3M4 16h3M11 16h9M15 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM9 18a2 2 0 1 0 0-4 2 2 0 0 0 0 4z', chat: 'M20.500 11.500a8 8 0 0 1-11.600 7.100L4 20l1.500-4.600A8 8 0 1 1 20.500 11.500z', left: 'M15 5l-7 7 7 7', trash: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13', side: 'M4 5h16v14H4zM9 5v14', copy: 'M9 9h11v11H9zM5 15H4V4h11v1', check: 'M5 12l5 5 9-10', chip: 'M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4',
};
export const icon = (n) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="${P[n]}"/></svg>`;

// Робот Verf: старый терминал с ручкой. Лицо служит экраном, по нему видно, чем занят агент.
const eyes = '<rect x="72" y="80" width="17" height="30" rx="8.500"/><rect x="111" y="80" width="17" height="30" rx="8.500"/>';
const FACE = {
  idle: `<g class="look"><g class="eyes">${eyes}</g><path class="ln thin" d="M93 117q7 6 14 0"/></g>`,
  think: `<g class="eyes scan">${eyes}</g>`,
  work: '<path class="ln" d="M69 84l16 14-16 14"/><path class="ln caret" d="M106 114h26"/>',
  ask: '<circle cx="78" cy="94" r="14"/><circle cx="122" cy="94" r="14"/><path class="ln thin" d="M96 119h8"/>',
  happy: '<path class="ln" d="M67 100q12-21 24 0M109 100q12-21 24 0"/><path class="ln thin" d="M92 114q8 8 16 0"/>',
  error: '<path class="ln" d="M70 86l18 18M88 86l-18 18M112 86l18 18M130 86l-18 18"/>',
  sleep: '<path class="ln" d="M66 101h24M110 101h24"/>',
};
const body = (face) => `<path d="M66 52V37q0-14 14-14h40q14 0 14 14v15" fill="none" stroke="#2a5fe0" stroke-width="12"/><path d="M67 32q3-10 13-10h40" fill="none" stroke="#7facff" stroke-width="4" stroke-linecap="round"/>
<path d="M22 80q0-34 34-34h88q34 0 34 34v62q0 34-34 34H56q-34 0-34-34z" fill="#2a5fe0"/><path d="M22 80q0-34 34-34h88q34 0 34 34v51q0 34-34 34H56q-34 0-34-34z" fill="#4f8bff"/>
<path d="M32 80q2-22 24-24h28" fill="none" stroke="#a9caff" stroke-width="5" stroke-linecap="round"/>
<rect x="38" y="62" width="124" height="80" rx="24" fill="#2f66e6"/><rect x="42" y="66" width="116" height="74" rx="20" fill="#050608"/><path d="M118 66h20q20 0 20 20v14z" fill="#1b1e26"/>
<g class="face">${FACE[face]}</g><path d="M52 153h26" stroke="#2a5fe0" stroke-width="6" stroke-linecap="round"/><circle class="lamp" cx="146" cy="153" r="5"/>`;
export const robot = (face = 'idle') => `<svg class="bot ${face}" viewBox="18 14 164 164" aria-hidden="true">${body(face)}</svg>`;
export const hero = `<svg class="bot idle" viewBox="0 14 204 188" aria-hidden="true">
<path d="M78 172h44l3 16H75z" fill="#1b43ae"/><path d="M50 202q0-18 18-18h64q18 0 18 18z" fill="#2a5fe0"/><path d="M66 190h30" stroke="#5f97ff" stroke-width="4" stroke-linecap="round"/>
<path d="M28 124q-16 4-16 22" fill="none" stroke="#2a5fe0" stroke-width="15" stroke-linecap="round"/><circle cx="12" cy="149" r="10.500" fill="#a9caff"/>
<g class="arm"><path d="M172 128q18 0 20-22" fill="none" stroke="#2350c4" stroke-width="15" stroke-linecap="round"/><circle cx="192.500" cy="102" r="10.500" fill="#a9caff"/></g>
${body('idle')}</svg>`;
