// Only URLs get into the bundle: a flag is downloaded when it is shown.
const FILES = import.meta.glob<string>('/node_modules/flag-icons/flags/4x3/??.svg', {
  eager: true,
  query: '?url&no-inline',
  import: 'default',
});
const REGIONAL_A = 0x1f1e6;

/** «🇹🇷» -> «tr». Other emoji give undefined. */
export function countryCode(emoji: string): string | undefined {
  const letters = [...emoji.trim()].slice(0, 2).map((char) => (char.codePointAt(0) ?? 0) - REGIONAL_A);
  if (letters.length !== 2 || letters.some((index) => index < 0 || index > 25)) return undefined;
  return letters.map((index) => String.fromCharCode(97 + index)).join('');
}

export const flagUrl = (code: string): string | undefined => FILES[`/node_modules/flag-icons/flags/4x3/${code}.svg`];

/** Supplier titles start with a flag emoji, which Windows does not draw: split it off to show our own image. */
export function splitFlag(title: string): { flag: string | undefined; text: string } {
  const code = countryCode(title);
  return { flag: code && flagUrl(code), text: code ? [...title.trim()].slice(2).join('').trim() : title };
}
