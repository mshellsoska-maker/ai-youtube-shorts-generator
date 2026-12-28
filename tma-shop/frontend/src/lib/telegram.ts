import {
  backButton,
  hapticFeedback,
  init,
  invoice,
  miniApp,
  openLink,
  openTelegramLink,
  retrieveRawInitData,
  shareURL,
  themeParams,
  viewport,
} from '@telegram-apps/sdk-react';

/** Set up the SDK. Throws outside Telegram, where no launch parameters exist. */
export function initTelegram(): void {
  init();
  themeParams.mountSync.ifAvailable();
  themeParams.bindCssVars.ifAvailable();
  miniApp.mountSync.ifAvailable();
  miniApp.setHeaderColor.ifAvailable('secondary_bg_color');
  miniApp.setBackgroundColor.ifAvailable('secondary_bg_color');
  backButton.mount.ifAvailable();
  viewport.expand.ifAvailable();
  miniApp.ready.ifAvailable();
}

/** The signed string the backend verifies on every request. */
export const rawInitData = (): string => retrieveRawInitData() ?? '';

export const haptic = {
  tap: () => void hapticFeedback.impactOccurred.ifAvailable('light'),
  select: () => void hapticFeedback.selectionChanged.ifAvailable(),
  success: () => void hapticFeedback.notificationOccurred.ifAvailable('success'),
  error: () => void hapticFeedback.notificationOccurred.ifAvailable('error'),
};

/** Show Telegram's native payment sheet. Resolves when the customer closes it. */
export async function openInvoice(url: string): Promise<'paid' | 'cancelled' | 'failed' | 'pending'> {
  if (!invoice.open.isAvailable()) {
    openExternal(url);
    return 'pending';
  }
  return (await invoice.open(url, 'url')) as 'paid' | 'cancelled' | 'failed' | 'pending';
}

export function openExternal(url: string): void {
  if (url.startsWith('https://t.me/') && openTelegramLink.isAvailable()) openTelegramLink(url);
  else if (openLink.isAvailable()) openLink(url);
  else window.open(url, '_blank', 'noopener');
}

export function share(url: string, text: string): void {
  if (shareURL.isAvailable()) shareURL(url, text);
  else openExternal(`https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`);
}

export { backButton };
