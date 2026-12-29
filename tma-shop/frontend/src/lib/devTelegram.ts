import { mockTelegramEnv } from '@telegram-apps/sdk-react';

/** Development only: imitate Telegram in a browser. The backend still verifies the signature of initData. */
export function mockTelegram(initData: string): void {
  mockTelegramEnv({
    launchParams: {
      tgWebAppData: initData,
      tgWebAppPlatform: 'tdesktop',
      tgWebAppThemeParams: {},
      tgWebAppVersion: '8.0',
    },
    onEvent: (event) => {
      if (import.meta.env.DEV) console.debug('[telegram]', ...event);
    },
  });
}
