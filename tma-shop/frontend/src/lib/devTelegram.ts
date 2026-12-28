import { mockTelegramEnv } from '@telegram-apps/sdk-react';

const light = {
  accent_text_color: '#2481cc',
  bg_color: '#ffffff',
  button_color: '#2481cc',
  button_text_color: '#ffffff',
  destructive_text_color: '#d0342c',
  hint_color: '#707579',
  secondary_bg_color: '#efeff4',
  section_bg_color: '#ffffff',
  subtitle_text_color: '#707579',
  text_color: '#000000',
} as const;

const dark = {
  accent_text_color: '#6ab2f2',
  bg_color: '#17212b',
  button_color: '#2f8ad8',
  button_text_color: '#ffffff',
  destructive_text_color: '#ec6b66',
  hint_color: '#8b9aa8',
  secondary_bg_color: '#0f1822',
  section_bg_color: '#17212b',
  subtitle_text_color: '#8b9aa8',
  text_color: '#f5f5f5',
} as const;

/** Development only: imitate Telegram in a browser. The backend still verifies the signature of initData. */
export function mockTelegram(initData: string): void {
  const isDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  mockTelegramEnv({
    launchParams: {
      tgWebAppData: initData,
      tgWebAppPlatform: 'tdesktop',
      tgWebAppThemeParams: isDark ? dark : light,
      tgWebAppVersion: '8.0',
    },
    onEvent: (event) => {
      if (import.meta.env.DEV) console.debug('[telegram]', ...event);
    },
  });
}
