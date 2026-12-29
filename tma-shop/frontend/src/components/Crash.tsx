import { useEffect } from 'react';
import { useRouteError } from 'react-router-dom';

import { Button, Notice } from './ui';

/** Shown instead of a white screen when a page throws while rendering. */
export function Crash() {
  const error = useRouteError();
  useEffect(() => console.error(error), [error]);
  return (
    <Notice
      title="Что-то сломалось"
      text="Оплаченные заказы в безопасности. Перезагрузите магазин, чтобы продолжить."
      action={<Button onClick={() => window.location.assign('/')}>Перезагрузить</Button>}
    />
  );
}
