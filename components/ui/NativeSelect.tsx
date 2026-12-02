// Pixel-faithful replica of the macOS native <select> menu, recolored with THEME variables
// (the real native popup ignores CSS on macOS in every browser — this is the only way to get
// "native look, theme colors"). Drop-in for <select>: parses <option> children, mimics the
// { target: { value } } event shape, and wears the call site's original className on the
// trigger so every chip keeps its exact current look.
// Spec (user, 2026-12-02): menu fixed BELOW the trigger, EXACTLY its width, panel = var(--void-1),
// resting ink = var(--fg-mid), hover/selected ink = var(--neon-cyan), hover changes TEXT ONLY
// (no row fill). Long lists scroll internally; outside click / scroll / Esc close it.
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Check } from 'lucide-react';
import './NativeSelect.css';

export function NativeSelect({ value, onChange, className = '', children, ...rest }: any) {
  const options: { value: string; label: string }[] = [];
  // Flatten option children to plain text — {expr}x is TWO jsx children (an array), and
  // String(array) joins with commas ("0.50,x").
  const childText = (c: any): string => Array.isArray(c) ? c.map(childText).join('') : (c == null ? '' : String(c));
  React.Children.forEach(children, (child: any) => {
    if (!child || child.type !== 'option') return;
    const label = childText(child.props.children);
    const v = child.props.value ?? label;
    options.push({ value: String(v), label });
  });
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const val = value == null ? '' : String(value);
  // Native parity: a <select> whose value matches no option DISPLAYS the first option.
  const matched = options.findIndex(o => o.value === val);
  const selected = matched >= 0 ? matched : (options.length ? 0 : -1);

  const pick = (v: string) => {
    setOpen(false);
    if (v !== val) onChange?.({ target: { value: v } });
    triggerRef.current?.focus({ preventScroll: true });
  };

  // Place the fixed menu under (or, if it would clip, above) the trigger at its exact width.
  useLayoutEffect(() => {
    if (!open) return;
    const el = menuRef.current, tr = triggerRef.current;
    if (!el || !tr) return;
    const r = tr.getBoundingClientRect();
    // Native-menu sizing: at least the trigger's width, grows to fit the longest row (viewport-capped),
    // left-aligned to the trigger and clamped on-screen.
    // Left edge LOCKED to the trigger's left (a full-width trigger therefore keeps the menu
    // inside its panel); growth is rightward only, capped at the viewport edge.
    el.style.minWidth = `${r.width}px`;
    el.style.width = 'max-content';
    el.style.maxWidth = `${Math.min(window.innerWidth - r.left - 8, 480)}px`;
    const need = el.offsetHeight + 4;
    const below = r.bottom + need <= window.innerHeight || r.top - need < 0;
    el.style.left = `${r.left}px`;
    if (below) el.style.top = `${r.bottom + 4}px`;
    else el.style.top = `${r.top - need}px`;
    el.querySelector('[data-selected]')?.scrollIntoView({ block: 'nearest' });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (triggerRef.current?.contains(t) || menuRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onScroll = (e: Event) => {
      if (menuRef.current?.contains(e.target as Node)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', onDown, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onScroll);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const onTriggerKey = (e: React.KeyboardEvent) => {
    if (!open && (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault(); setOpen(true); return;
    }
    if (!open) return;
    const cur = Math.max(0, selected);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = Math.min(options.length - 1, Math.max(0, cur + (e.key === 'ArrowDown' ? 1 : -1)));
      onChange?.({ target: { value: options[next].value } });
    } else if (e.key === 'Enter') { e.preventDefault(); setOpen(false); }
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-expanded={open}
        aria-label={rest['aria-label'] || 'Select'}
        className={`ns-trigger ${className}`}
        onClick={() => setOpen(o => !o)}
        onKeyDown={onTriggerKey}
      >
        <span className="ns-inner">
          <span className="ns-label">{selected >= 0 ? options[selected].label : ''}</span>
          {!/\bappearance-none\b/.test(className) && <ChevronDown className="ns-chevron" size={10} strokeWidth={2.5} />}
        </span>
      </button>
      {open
        ? createPortal(
            <div ref={menuRef} className="ns-menu" role="listbox" aria-label={rest['aria-label'] || 'Select'}>
              {options.map((o, i) => (
                <div
                  key={o.value}
                  role="option"
                  aria-selected={i === selected}
                  data-selected={i === selected ? '' : undefined}
                  className="ns-option"
                  onClick={() => pick(o.value)}
                >
                  <span className="ns-text">{o.label}</span>
                  <span className="ns-check">{i === selected ? <Check size={12} strokeWidth={2.75} /> : null}</span>
                </div>
              ))}
            </div>,
            document.body
          )
        : null}
    </>
  );
}
