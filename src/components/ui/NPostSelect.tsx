import { useEffect, useId, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';

export interface NPostSelectOption<T extends string = string> {
  value: T;
  label: string;
}

interface NPostSelectProps<T extends string = string> {
  id?: string;
  ariaLabel?: string;
  value: T;
  options: readonly NPostSelectOption<T>[];
  onChange: (value: T) => void;
  className?: string;
  buttonClassName?: string;
  align?: 'left' | 'right';
}

export function NPostSelect<T extends string = string>({
  id,
  ariaLabel,
  value,
  options,
  onChange,
  className = '',
  buttonClassName = '',
  align = 'right',
}: NPostSelectProps<T>) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();

  const selected = options.find((opt) => opt.value === value) ?? options[0];

  useEffect(() => {
    if (!open) return;

    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };

    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className={`relative inline-block ${className}`}>
      <button
        id={id}
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listboxId}
        onClick={() => setOpen((prev) => !prev)}
        className={`inline-flex items-center justify-between gap-2 rounded-xl bg-[#251E3D] hover:bg-[#2E254B] border border-white/20 px-3 py-2 text-xs font-medium text-white shadow-sm transition-colors focus:outline-none focus:border-[#B14AFF] focus:ring-2 focus:ring-[#B14AFF]/30 ${buttonClassName}`}
      >
        <span className="truncate text-white">{selected?.label ?? ''}</span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-[#D4A6FF] shrink-0 transition-transform ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open && (
        <ul
          id={listboxId}
          role="listbox"
          aria-label={ariaLabel}
          className={`absolute z-50 mt-1.5 min-w-[170px] w-max max-w-[260px] max-h-60 overflow-y-auto rounded-xl bg-[#161224] border border-[#B14AFF]/45 p-1 shadow-2xl shadow-black/80 ${
            align === 'right' ? 'right-0' : 'left-0'
          }`}
        >
          {options.map((opt) => {
            const active = opt.value === value;
            return (
              <li key={opt.value} role="option" aria-selected={active}>
                <button
                  type="button"
                  onClick={() => {
                    onChange(opt.value);
                    setOpen(false);
                  }}
                  className={`w-full flex items-center justify-between gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs transition-colors ${
                    active
                      ? 'bg-[#8B35F5] text-white font-semibold'
                      : 'text-[#F3F0FA] hover:bg-white/10'
                  }`}
                >
                  <span className="truncate">{opt.label}</span>
                  {active && <Check className="w-3.5 h-3.5 text-white shrink-0" />}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
