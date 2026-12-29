import { useLayoutEffect, useRef, useState } from 'react';
import { Bell, CheckCheck } from 'lucide-react';
import { InboxItem } from './InboxItem';
import { CloseButton } from './ui/CloseButton';
import { listNotifs, markRead, markAllRead, clearNotif, NotifView } from '../services/notifications';

export function NotificationsPanel({ isOpen, unread, revision, userId, registeredAt, initialItemId, onClose, onChange }: { isOpen: boolean; userId?: string; registeredAt?: string; initialItemId?: string; unread: number; revision?: number; onClose: () => void; onChange: () => void }) {
  const [rows, setRows] = useState<NotifView[]>([]);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const targetRef = useRef<HTMLLIElement>(null);
  const refresh = () => { setRows(listNotifs(userId, registeredAt)); onChange(); };
  useLayoutEffect(() => { if (isOpen) setRows(listNotifs(userId, registeredAt)); }, [isOpen, unread, revision, userId, registeredAt, initialItemId]);
  useLayoutEffect(() => { if (isOpen) setExpandedId(initialItemId || null); }, [isOpen, initialItemId, userId]);
  useLayoutEffect(() => { if (isOpen && initialItemId) targetRef.current?.scrollIntoView({ block: 'nearest' }); }, [isOpen, initialItemId, rows]);
  if (!isOpen) return null;

  const hasUnread = rows.some(r => !r.read);

  return (
    <div role="dialog" aria-modal="true" aria-label="My Inbox" className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-void-0/90 backdrop-blur-md animate-fade-in font-sans" onClick={onClose}>
      <div className="bg-void-1 border-x border-b border-zinc-800 rounded-lg w-full max-w-2xl h-[90dvh] shadow-[0_0_50px_rgba(0,0,0,0.8)] flex flex-col overflow-hidden animate-fade-in-up scale-in relative" onClick={e => e.stopPropagation()}>
        <div className="absolute top-0 left-0 w-full h-[2px] bg-gradient-to-r from-neon-cyan to-neon-red"></div>

        <div className="px-5 md:px-6 py-[14px] md:py-[19px] border-b border-zinc-800 flex items-center justify-between shrink-0">
          <h2 className="text-xl font-black text-fg-hi uppercase tracking-widest font-mono">My_Inbox</h2>
          <div className="flex items-center gap-3">
            {hasUnread && (
              <button
                onClick={() => { markAllRead(userId, registeredAt); refresh(); }}
                className="!min-h-0 flex items-center gap-1 text-[10px] font-mono uppercase tracking-widest text-zinc-500 hover:text-neon-cyan transition-colors"
                title="Mark all as read"
              >
                <CheckCheck size={12} /> Mark all read
              </button>
            )}
            <CloseButton onClick={onClose} />
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar">
          {rows.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-zinc-600 gap-2">
              <Bell size={28} />
              <p className="text-xs font-mono uppercase tracking-widest">No notifications</p>
            </div>
          ) : (
            <ul className="p-3 md:p-4 space-y-2">
              {rows.map(n => (
                <li key={n.id} ref={n.id === initialItemId ? targetRef : undefined}>
                  <InboxItem type={n.type} title={n.title} preview={n.preview} inbox={{
                    ts: n.ts, read: n.read, expanded: expandedId === n.id,
                    onToggle: () => {
                      setExpandedId(expandedId === n.id ? null : n.id);
                      if (!n.read) { markRead(n.id, userId); refresh(); }
                    },
                    onClear: () => { clearNotif(n.id, userId); refresh(); },
                  }} />
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
