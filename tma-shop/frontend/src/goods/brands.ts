import type { LogoName } from './logos';

export interface Brand {
  logo: LogoName;
  /** Two ends of the surface, top-left to bottom-right. Brands with one colour use close shades of it. */
  from: string;
  to: string;
  ink: string;
}

const BRANDS: Record<string, Brand> = {
  openai: { logo: 'openai', from: '#ffffff', to: '#e4e4e4', ink: '#0d0d0d' },
  claude: { logo: 'claude', from: '#e08763', to: '#cf6a48', ink: '#fdf6ee' },
  spotify: { logo: 'spotify', from: '#25e368', to: '#17b84f', ink: '#08130b' },
  youtube: { logo: 'youtube', from: '#ffffff', to: '#e6e6e6', ink: '#ff0033' },
  midjourney: { logo: 'midjourney', from: '#f3efe6', to: '#d9d2c3', ink: '#12161f' },
  adobe: { logo: 'adobe', from: '#ff2a1c', to: '#d80f02', ink: '#ffffff' },
  steam: { logo: 'steam', from: '#1a3f66', to: '#1b8fd1', ink: '#ffffff' },
  apple: { logo: 'apple', from: '#fbfbfd', to: '#d5d5da', ink: '#111113' },
  'google-play': { logo: 'googleplay', from: '#06a173', to: '#016b4b', ink: '#ffffff' },
  roblox: { logo: 'roblox', from: '#4c7bff', to: '#2250e6', ink: '#ffffff' },
  playstation: { logo: 'playstation', from: '#0a80e4', to: '#00489c', ink: '#ffffff' },
  telegram: { logo: 'telegram', from: '#3fb8f5', to: '#1f93d6', ink: '#ffffff' },
  whatsapp: { logo: 'whatsapp', from: '#3ce076', to: '#1cb554', ink: '#ffffff' },
  google: { logo: 'google', from: '#ffffff', to: '#e6e6e6', ink: '#4285f4' },
  instagram: { logo: 'instagram', from: '#8a3ac8', to: '#fb8d2e', ink: '#ffffff' },
  discord: { logo: 'discord', from: '#6d78f7', to: '#4752d8', ink: '#ffffff' },
  netflix: { logo: 'netflix', from: '#2a2a2a', to: '#141414', ink: '#e50914' },
  twitch: { logo: 'twitch', from: '#a566ff', to: '#8138f0', ink: '#ffffff' },
  notion: { logo: 'notion', from: '#ffffff', to: '#e6e6e6', ink: '#0d0d0d' },
  figma: { logo: 'figma', from: '#2e2e2e', to: '#1b1b1b', ink: '#ffffff' },
};
const ALIASES: Record<string, string> = { chatgpt: 'openai', psn: 'playstation', ps: 'playstation' };

/** `otp-telegram`, `chatgpt` and `netflix-premium` all find their brand; unknown slugs find nothing. */
export function brandOf(slug: string): Brand | undefined {
  const name = slug.replace(/^otp-/, '');
  const first = name.split('-')[0] ?? '';
  return BRANDS[name] ?? BRANDS[ALIASES[name] ?? ALIASES[first] ?? first];
}
