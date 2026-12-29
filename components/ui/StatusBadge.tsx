import React from 'react';

/** Compact badge shared by the sidebar and the account avatar. */
export function StatusBadge({ accent, className = '', children }: {
  accent: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  const color = accent ? 'border-neon-cyan/40 text-neon-cyan' : 'border-zinc-700 text-zinc-400';
  return (
    <span className={`shrink-0 whitespace-nowrap rounded-sm border bg-void-1 px-0.5 font-mono text-[7px] font-bold uppercase leading-[9px] tracking-wide ${color} ${className}`}>
      {children}
    </span>
  );
}
