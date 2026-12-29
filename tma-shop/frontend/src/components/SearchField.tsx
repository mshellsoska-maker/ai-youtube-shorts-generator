import { Search, X } from 'lucide-react';

export function SearchField({
  value,
  onChange,
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
}) {
  return (
    <label className="flex h-12 min-w-0 flex-1 items-center gap-2.5 rounded-full bg-s2 pr-1.5 pl-4 focus-within:outline-2 focus-within:outline-ink">
      <Search aria-hidden className="size-5 shrink-0 text-mute" strokeWidth={2.2} />
      <input
        type="search"
        enterKeyHint="search"
        maxLength={64}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => event.key === 'Enter' && event.currentTarget.blur()}
        placeholder={label}
        aria-label="Поиск по каталогу"
        className="min-w-0 flex-1 bg-transparent text-ellipsis outline-none placeholder:text-mute [&::-webkit-search-cancel-button]:hidden"
      />
      {value && (
        <button
          type="button"
          aria-label="Очистить"
          onClick={() => onChange('')}
          className="grid size-9 shrink-0 place-items-center rounded-full bg-s3"
        >
          <X className="size-4" strokeWidth={2.6} />
        </button>
      )}
    </label>
  );
}
