import { Check, ChevronRight, Copy, LoaderCircle } from 'lucide-react';
import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Link } from 'react-router-dom';

import { haptic } from '../lib/telegram';

export function PageTitle({ children, note }: { children: ReactNode; note?: ReactNode }) {
  return (
    <header>
      <h1 className="text-[34px] leading-[1.08] font-bold tracking-[-0.03em] text-balance">{children}</h1>
      {note && <p className="pt-1.5 text-[16px] leading-snug text-mute">{note}</p>}
    </header>
  );
}

export function Section({ title, footer, children }: { title?: string; footer?: ReactNode; children: ReactNode }) {
  return (
    <section>
      {title && <h2 className="pb-3 text-[20px] font-semibold tracking-[-0.015em]">{title}</h2>}
      <div className="overflow-hidden rounded-[24px] bg-s1">{children}</div>
      {footer && <p className="px-1 pt-3 text-[14px] leading-snug text-mute">{footer}</p>}
    </section>
  );
}

export const rowClass =
  'relative flex min-h-[64px] w-full items-center gap-3.5 px-4 py-3 text-left not-last:after:absolute ' +
  'not-last:after:right-4 not-last:after:bottom-0 not-last:after:left-4 not-last:after:h-px not-last:after:bg-line';

interface RowProps {
  icon?: ReactNode;
  title: ReactNode;
  subtitle?: ReactNode;
  end?: ReactNode;
  to?: string;
  onClick?: () => void;
}

export function Row({ icon, title, subtitle, end, to, onClick }: RowProps) {
  const content = (
    <>
      {icon}
      <span className="min-w-0 flex-1">
        <span className="block text-[16px] leading-snug font-medium [overflow-wrap:anywhere]">{title}</span>
        {subtitle && <span className="block pt-0.5 text-[14px] leading-snug text-mute">{subtitle}</span>}
      </span>
      {end}
      {to && <ChevronRight aria-hidden className="-mr-1 size-5 shrink-0 text-mute" />}
    </>
  );
  const pressable = `${rowClass} transition-colors active:bg-s2`;
  if (to)
    return (
      <Link to={to} viewTransition onClick={haptic.tap} className={pressable}>
        {content}
      </Link>
    );
  if (onClick)
    return (
      <button
        type="button"
        onClick={() => {
          haptic.tap();
          onClick();
        }}
        className={pressable}
      >
        {content}
      </button>
    );
  return <div className={rowClass}>{content}</div>;
}

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  busy?: boolean;
  variant?: 'primary' | 'plain' | 'quiet' | 'danger';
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
    primary: 'bg-ink text-black',
    plain: 'bg-s2 text-ink',
    quiet: 'text-mute',
    danger: 'bg-s2 text-bad',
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
      className={`press flex min-h-[56px] w-full items-center justify-center gap-2 rounded-full px-5 text-[17px] leading-tight font-semibold tracking-[-0.01em] disabled:opacity-40 ${look} ${className}`}
    >
      {busy && <LoaderCircle aria-label="Загрузка" className="size-5 shrink-0 animate-spin" />}
      {children}
    </button>
  );
}

/** The main action of the screen. Content fades into black under it instead of being cut by a border. */
export function BottomBar({ children }: { children: ReactNode }) {
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-0 z-20 bg-linear-to-t from-black from-55% to-transparent px-4 pt-10 pb-[calc(14px+var(--safe-bottom))]">
      <div className="pointer-events-auto mx-auto max-w-136">{children}</div>
    </div>
  );
}

export function useCopy(value: string): { copied: boolean; copy: () => void } {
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
    timer.current = window.setTimeout(() => setCopied(false), 1600);
  };
  return { copied, copy: () => void copy() };
}

export function CopyButton({ value, label, onPaper }: { value: string; label: string; onPaper?: boolean }) {
  const { copied, copy } = useCopy(value);
  return (
    <button
      type="button"
      onClick={copy}
      aria-label={copied ? 'Скопировано' : `Скопировать: ${label}`}
      className={`press grid size-11 shrink-0 place-items-center rounded-full ${onPaper ? 'bg-paper-ink text-paper focus-visible:outline-paper-ink' : 'bg-s3 text-ink'}`}
    >
      {copied ? (
        <Check key="done" className="size-5 animate-pop" strokeWidth={2.6} />
      ) : (
        <Copy className="size-[18px]" strokeWidth={2.2} />
      )}
    </button>
  );
}

export function ErrorText({ error }: { error: Error | null }) {
  if (!error) return null;
  return (
    <p role="alert" className="text-[15px] leading-snug text-bad">
      {error.message}
    </p>
  );
}

export function Skeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div role="status" aria-label="Загрузка" className="flex animate-pulse flex-col gap-3">
      {Array.from({ length: rows }, (_, index) => (
        <span key={index} className="h-[68px] rounded-[20px] bg-s1" />
      ))}
    </div>
  );
}

export function Notice({
  art,
  title,
  text,
  action,
}: {
  art?: ReactNode;
  title: string;
  text: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center px-6 py-12 text-center">
      {art}
      <h1 className="text-[26px] leading-tight font-bold tracking-[-0.025em]">{title}</h1>
      <p className="max-w-xs pt-2 text-[16px] leading-snug text-balance text-mute">{text}</p>
      {action && <div className="w-full max-w-xs pt-7">{action}</div>}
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
    <div role="group" aria-label={label} className="flex rounded-full bg-s2 p-1">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => {
            haptic.select();
            onChange(option.value);
          }}
          className={`min-h-10 flex-1 rounded-full px-3 text-[15px] font-semibold whitespace-nowrap transition-colors ${
            option.value === value ? 'bg-ink text-black' : 'text-mute'
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
