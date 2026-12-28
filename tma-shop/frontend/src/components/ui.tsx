import { Check, ChevronRight, Copy, LoaderCircle } from 'lucide-react';
import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Link } from 'react-router-dom';

import { haptic } from '../lib/telegram';

export function Section({ title, footer, children }: { title?: string; footer?: ReactNode; children: ReactNode }) {
  return (
    <section>
      {title && <h2 className="px-4 pb-2 text-[15px] font-semibold text-hint">{title}</h2>}
      <div className="overflow-hidden rounded-2xl bg-card">{children}</div>
      {footer && <p className="px-4 pt-2 text-[13px] leading-snug text-hint">{footer}</p>}
    </section>
  );
}

const rowClass =
  'relative flex min-h-[60px] w-full items-center gap-3 px-4 py-2.5 text-left not-last:after:absolute ' +
  'not-last:after:right-0 not-last:after:bottom-0 not-last:after:left-4 not-last:after:h-px not-last:after:bg-line';

interface RowProps {
  icon?: ReactNode;
  title: ReactNode;
  subtitle?: ReactNode;
  end?: ReactNode;
  to?: string;
  onClick?: () => void;
  disabled?: boolean;
  pressed?: boolean;
}

export function Row({ icon, title, subtitle, end, to, onClick, disabled, pressed }: RowProps) {
  const content = (
    <>
      {icon}
      <span className="min-w-0 flex-1">
        <span className="block text-[16px] leading-snug [overflow-wrap:anywhere]">{title}</span>
        {subtitle && <span className="block text-[14px] leading-snug text-hint">{subtitle}</span>}
      </span>
      {end}
      {to && <ChevronRight aria-hidden className="size-5 shrink-0 text-hint opacity-60" />}
    </>
  );
  if (to)
    return (
      <Link to={to} onClick={haptic.tap} className={`${rowClass} active:bg-fill`}>
        {content}
      </Link>
    );
  if (onClick)
    return (
      <button
        type="button"
        disabled={disabled}
        aria-pressed={pressed}
        onClick={() => {
          haptic.select();
          onClick();
        }}
        className={`${rowClass} active:bg-fill disabled:opacity-50 disabled:active:bg-transparent`}
      >
        {content}
      </button>
    );
  return <div className={rowClass}>{content}</div>;
}

export function Radio({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden
      className={`grid size-6 shrink-0 place-items-center rounded-full border-2 ${
        checked ? 'border-button bg-button text-on-button' : 'border-line'
      }`}
    >
      {checked && <Check className="size-4" strokeWidth={3} />}
    </span>
  );
}

/** Flag for eSIM regions, a brand-coloured monogram for services. */
export function ProductIcon({
  icon,
  color,
  title,
  large,
}: {
  icon: string;
  color: string;
  title: string;
  large?: boolean;
}) {
  const size = large ? 'size-16 rounded-[18px] text-[34px]' : 'size-11 rounded-xl text-[24px]';
  if (icon)
    return (
      <span aria-hidden className={`grid shrink-0 place-items-center bg-fill ${size}`}>
        {icon}
      </span>
    );
  return (
    <span
      aria-hidden
      style={{ background: color || '#5f6b7a' }}
      className={`grid shrink-0 place-items-center font-semibold text-white ${size}`}
    >
      {title.charAt(0)}
    </span>
  );
}

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  busy?: boolean;
  variant?: 'primary' | 'plain' | 'danger';
}

export function Button({
  busy,
  variant = 'primary',
  children,
  onClick,
  disabled,
  className = '',
  ...rest
}: ButtonProps) {
  const look = {
    primary: 'bg-button text-on-button',
    plain: 'bg-fill text-accent',
    danger: 'bg-fill text-danger',
  }[variant];
  return (
    <button
      type="button"
      {...rest}
      disabled={disabled || busy}
      onClick={(event) => {
        haptic.tap();
        onClick?.(event);
      }}
      className={`flex min-h-[50px] w-full items-center justify-center gap-2 rounded-xl px-4 text-[16px] font-semibold transition-opacity active:opacity-75 disabled:opacity-50 ${look} ${className}`}
    >
      {busy && <LoaderCircle aria-label="Загрузка" className="size-5 animate-spin" />}
      {children}
    </button>
  );
}

export function BottomBar({ children }: { children: ReactNode }) {
  return (
    <div className="fixed inset-x-0 bottom-0 z-20 border-t border-line bg-card px-4 pt-3 pb-[calc(12px+env(safe-area-inset-bottom))]">
      <div className="mx-auto max-w-xl">{children}</div>
    </div>
  );
}

export function CopyRow({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      haptic.error();
      return;
    }
    haptic.success();
    setCopied(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), 1500);
  };
  return (
    <div className={rowClass}>
      <span className="min-w-0 flex-1">
        <span className="block text-[14px] text-hint">{label}</span>
        <span className="block text-[17px] font-medium break-all select-all">{value}</span>
      </span>
      <button
        type="button"
        onClick={() => void copy()}
        aria-label={copied ? 'Скопировано' : `Скопировать: ${label}`}
        className="grid size-11 shrink-0 place-items-center rounded-xl bg-fill text-accent"
      >
        {copied ? <Check className="size-5" /> : <Copy className="size-5" />}
      </button>
    </div>
  );
}

export function ErrorText({ error }: { error: Error | null }) {
  if (!error) return null;
  return (
    <p role="alert" className="px-4 text-[15px] leading-snug text-danger">
      {error.message}
    </p>
  );
}

export function Skeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div role="status" aria-label="Загрузка" className="animate-pulse overflow-hidden rounded-2xl bg-card">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className={rowClass}>
          <span className="size-11 rounded-xl bg-fill" />
          <span className="h-4 w-2/5 rounded bg-fill" />
        </div>
      ))}
    </div>
  );
}

export function Notice({ title, text, action }: { title: string; text: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-16 text-center">
      <h1 className="text-[20px] font-semibold">{title}</h1>
      <p className="max-w-xs text-[16px] leading-snug text-hint">{text}</p>
      {action && <div className="mt-4 w-full max-w-xs">{action}</div>}
    </div>
  );
}

export function LoadError({ error, retry }: { error: Error; retry: () => void }) {
  return <Notice title="Не загрузилось" text={error.message} action={<Button onClick={retry}>Повторить</Button>} />;
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <div role="group" aria-label={label} className="flex rounded-xl bg-fill p-0.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => {
            haptic.select();
            onChange(option.value);
          }}
          className={`min-h-10 flex-1 rounded-[10px] px-3 text-[15px] font-medium whitespace-nowrap ${
            option.value === value ? 'bg-card shadow-sm' : 'text-hint'
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
