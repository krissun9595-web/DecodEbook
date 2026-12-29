import { Bell, Megaphone, Gift, AlertTriangle, X, CreditCard } from 'lucide-react';
import { fmtDay, type NotifType } from '../services/notifications';

const TYPE_ICON: Record<NotifType, { icon: typeof Bell; color: string; border: string; dot: string }> = {
  update: { icon: Megaphone, color: 'text-neon-cyan', border: 'border-neon-cyan/40', dot: 'bg-neon-cyan' },
  bonus: { icon: Gift, color: 'text-neon-amber', border: 'border-neon-amber/40', dot: 'bg-neon-amber' },
  // billing (Pro + packs) shares the bonus amber so money-related events read as one group.
  billing: { icon: CreditCard, color: 'text-neon-amber', border: 'border-neon-amber/40', dot: 'bg-neon-amber' },
  usage: { icon: AlertTriangle, color: 'text-neon-red', border: 'border-neon-red/40', dot: 'bg-neon-red' },
};

interface InboxItemProps {
  type: NotifType;
  title: string;
  preview: string;
  inbox: {
    ts: number;
    read: boolean;
    expanded: boolean;
    onToggle: () => void;
    onClear: () => void;
  };
}

export function InboxItem({ type, title, preview, inbox }: InboxItemProps) {
  const cfg = TYPE_ICON[type] || TYPE_ICON.update;
  const Icon = cfg.icon;
  const collapsed = !inbox.expanded;
  const body = (
    <>
      <span className="flex flex-wrap items-baseline gap-x-2">
        <span className={`min-w-0 text-xs font-medium ${cfg.color} ${collapsed ? 'truncate' : 'break-words'}`}>{title}</span>
        <span className="ml-auto shrink-0 whitespace-nowrap text-[9px] font-mono text-zinc-600">{fmtDay(inbox.ts)}</span>
      </span>
      <span className={`mt-0.5 block break-words text-[10px] leading-relaxed text-zinc-100 ${collapsed ? 'line-clamp-2 md:line-clamp-1' : ''}`}>{preview}</span>
    </>
  );
  return (
    <div className={`flex items-start gap-3 rounded-md border px-3 py-3 md:px-4 bg-zinc-900/20 ${cfg.border} hover:bg-zinc-900/40 transition-colors ${inbox.read ? 'opacity-60' : ''}`}>
      <span className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${inbox.read ? 'bg-transparent' : cfg.dot}`} aria-label={inbox.read ? undefined : 'Unread'} />
      <Icon size={15} aria-hidden="true" className={`mt-0.5 shrink-0 ${cfg.color}`} />
      <button type="button" onClick={inbox.onToggle} aria-expanded={inbox.expanded} className="min-w-0 flex-1 text-left !min-h-0">{body}</button>
      <button type="button" onClick={inbox.onClear} title="Clear" aria-label="Clear notification"
        className="shrink-0 p-1 !min-h-0 aspect-square flex items-center justify-center text-zinc-600 hover:text-neon-red rounded-sm transition-colors">
        <X size={14} />
      </button>
    </div>
  );
}
