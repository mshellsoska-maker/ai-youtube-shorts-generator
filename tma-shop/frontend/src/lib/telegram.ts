import {
  backButton,
  hapticFeedback,
  init,
  invoice,
  miniApp,
  openLink,
  openTelegramLink,
  retrieveLaunchParams,
  retrieveRawInitData,
  shareURL,
  swipeBehavior,
  viewport,
} from '@telegram-apps/sdk-react';

const BLACK = '#000000';

/** Set up the SDK. Throws outside Telegram, where no launch parameters exist. */
export function initTelegram(): void {
  init();
  // The shop is always black, whatever theme the customer uses, so Telegram's own bars join it.
  miniApp.mountSync.ifAvailable();
  if (miniApp.setHeaderColor.isAvailable() && miniApp.setHeaderColor.supports.rgb()) miniApp.setHeaderColor(BLACK);
  miniApp.setBackgroundColor.ifAvailable(BLACK);
  miniApp.setBottomBarColor.ifAvailable(BLACK);
  backButton.mount.ifAvailable();
  viewport.expand.ifAvailable();
  if (viewport.mount.isAvailable())
    viewport.mount().then(
      () => viewport.bindCssVars.ifAvailable(),
      () => undefined, // old clients do not answer; CSS then falls back to env(safe-area-inset-*)
    );
  // Scrolling a list down must not close the shop.
  swipeBehavior.mount.ifAvailable();
  swipeBehavior.disableVertical.ifAvailable();
  miniApp.ready.ifAvailable();
}

/** The signed string the backend verifies on every request. */
export const rawInitData = (): string => retrieveRawInitData() ?? '';

/** The customer's Telegram picture. Telegram leaves it out when their privacy settings hide it. */
export const userPhoto = (): string | undefined => retrieveLaunchParams().tgWebAppData?.user?.photo_url;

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
