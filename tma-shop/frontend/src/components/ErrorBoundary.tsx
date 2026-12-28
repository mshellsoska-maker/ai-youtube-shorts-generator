import { Component, type ReactNode } from 'react';

import { Button, Notice } from './ui';

export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <Notice
        title="Что-то сломалось"
        text="Оплаченные заказы в безопасности. Перезагрузите магазин, чтобы продолжить."
        action={<Button onClick={() => window.location.assign('/')}>Перезагрузить</Button>}
      />
    );
  }
}
