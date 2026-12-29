import React, { useState, useEffect, useLayoutEffect, useRef } from 'react';
import { MessageSquare, X, Send, Cpu, Loader2, Minimize2, Maximize2, Minus, Mic, Square, StopCircle, AlertTriangle, Pencil, Copy, Check, RefreshCw, Share2, Volume2, Speech, Clock, MessageSquarePlus, MoreHorizontal, Pin, Trash2 } from 'lucide-react';
import { createChatSession, type ChatSession, type GenMode, countCjkChars } from '../services/gemini';
import { FileContext } from '../types';
import { useChatTurn, creditLabel, RECORDED_QUESTION, type Message } from './useChatTurn';
import { ensureCredits, isInsufficientCreditsError, getCachedTier, OPEN_ACCOUNT_EVENT } from '../services/credits';
import { playPronunciationAudio, stopPronunciationAudio } from '../services/pronunciationAudio';
import { creditsForAction } from '../services/pricing';
import { getSelectedVoice } from '../services/voicePreference';
import { watchRemovedBooks } from '../services/chatLibrary';
import { CreditNotice } from './ui/CreditNotice';

interface Props {
  fileContext: FileContext | null;
  bookTitle?: string;
  bookId?: string;
  owner?: string;
  mode: GenMode;
  refreshBalance: (owner: string) => Promise<void>;
}

const historyKey = (session: ChatSession) => 'decode_chats_v2.' + session.source.hash;

// Multiple conversations per book (history list). Each session is one conversation.
interface ChatSessionRecord {
  id: string;
  title: string;
  messages: Message[];
  createdAt: number;
  updatedAt: number;
  pinned?: boolean;
  customTitle?: boolean; // user-renamed — the persist effect must never re-derive it
}
// Compact relative timestamp for the history list (DeepSeek-style): now / 5m / 3h / 2d / Mar 3.
const relativeTime = (ts: number): string => {
  const mins = Math.floor((Date.now() - ts) / 60000);
  if (mins < 1) return 'now';
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d`;
  try { return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); } catch { return `${days}d`; }
};
const greeting = (bookTitle?: string): Message => ({ role: 'model', localGreeting: true, text: `AI Assistant on, "${bookTitle || 'Unknown Source'}". \nReady for query.` });
const newSessionId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const deriveTitle = (msgs: Message[]): string => {
  const firstUser = msgs.find(m => m.role === 'user');
  if (!firstUser) return 'New chat';
  const t = firstUser.text.trim().replace(/\s+/g, ' ');
  return !t ? 'New chat' : (t.length > 36 ? `${t.slice(0, 36)}…` : t);
};
const makeSession = (bookTitle?: string): ChatSessionRecord => {
  const now = Date.now();
  return { id: newSessionId(), title: 'New chat', messages: [greeting(bookTitle)], createdAt: now, updatedAt: now };
};
// Local transcripts are keyed by the verified document's account + book + revision.
// Unscoped legacy keys have no owner. Leave them intact and never include them in a prompt.
const loadSessions = (key: string): ChatSessionRecord[] => {
  try {
    const list = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(list) ? list.filter(s => typeof s?.id === 'string' && Array.isArray(s.messages)) : [];
  } catch { return []; }
};

// A background tab must not overwrite an unrelated conversation saved by a newer tab.
const saveSessions = (key: string | undefined, before: ChatSessionRecord[], after: ChatSessionRecord[]) => {
  if (!key) return;
  const changes = after.filter(s => !before.includes(s));
  const removed = before.filter(s => !after.some(next => next.id === s.id));
  if (!changes.length && !removed.length) return;
  try {
    const latest = new Map(loadSessions(key).map(s => [s.id, s]));
    for (const s of removed) latest.delete(s.id);
    for (const s of changes) {
      const old = before.find(prev => prev.id === s.id);
      const other = latest.get(s.id);
      if (old && other) {
        if (old.messages === s.messages) {
          // Renaming or pinning a stale row must not undo another tab's reply.
          latest.set(s.id, { ...other,
            ...(s.pinned !== old.pinned ? {pinned:s.pinned} : {}),
            ...(s.title !== old.title ? {title:s.title,customTitle:s.customTitle} : {}),
          });
          continue;
        }
        const saved = JSON.stringify(other.messages);
        if (saved !== JSON.stringify(s.messages) && saved !== JSON.stringify(old.messages)) {
          // Both tabs answered from the same earlier turn. Preserve the other branch.
          const id = newSessionId();
          latest.set(id, { ...other, id });
        }
      }
      latest.set(s.id, s);
    }
    const saved = [...latest.values()].sort((a,b) => a.updatedAt - b.updatedAt).slice(-50);
    localStorage.setItem(key, JSON.stringify(saved));
  } catch { /* Keep the current chat usable without persistent storage. */ }
};

// Lightweight markdown → React renderer for assistant replies (paragraphs, bullet/numbered lists,
// bold, inline code). Everything is React elements — NO dangerouslySetInnerHTML — so it keeps the
// app's no-HTML-injection posture even though the content is model output.
const renderInline = (s: string): React.ReactNode[] => {
  const out: React.ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let last = 0, k = 0, m: RegExpExecArray | null;
  while ((m = re.exec(s)) !== null) {
    if (m.index > last) out.push(s.slice(last, m.index));
    const t = m[0];
    if (t.startsWith('**')) out.push(<strong key={k++} className="font-semibold text-zinc-100">{t.slice(2, -2)}</strong>);
    else out.push(<code key={k++} className="px-1 py-0.5 rounded bg-void-0/60 text-neon-cyan">{t.slice(1, -1)}</code>);
    last = m.index + t.length;
  }
  if (last < s.length) out.push(s.slice(last));
  return out;
};

const MarkdownText: React.FC<{ text: string }> = ({ text }) => {
  const lines = text.replace(/\r/g, '').split('\n');
  const bullet = (l: string) => /^\s*[-*•]\s+/.test(l);
  const numbered = (l: string) => /^\s*\d+[.)]\s+/.test(l);
  const blocks: React.ReactNode[] = [];
  let i = 0, k = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const h = line.match(/^\s*#{1,6}\s+(.*)/);
    if (h) { blocks.push(<p key={k++} className="font-bold text-zinc-100">{renderInline(h[1])}</p>); i++; continue; }
    if (bullet(line)) {
      const items: React.ReactNode[] = [];
      while (i < lines.length && bullet(lines[i])) { items.push(<li key={items.length}>{renderInline(lines[i].replace(/^\s*[-*•]\s+/, ''))}</li>); i++; }
      blocks.push(<ul key={k++} className="list-disc pl-4 space-y-1">{items}</ul>);
      continue;
    }
    if (numbered(line)) {
      const items: React.ReactNode[] = [];
      while (i < lines.length && numbered(lines[i])) { items.push(<li key={items.length}>{renderInline(lines[i].replace(/^\s*\d+[.)]\s+/, ''))}</li>); i++; }
      blocks.push(<ol key={k++} className="list-decimal pl-4 space-y-1">{items}</ol>);
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !bullet(lines[i]) && !numbered(lines[i]) && !/^\s*#{1,6}\s+/.test(lines[i])) { para.push(lines[i]); i++; }
    blocks.push(<p key={k++}>{renderInline(para.join(' '))}</p>);
  }
  return <div className="space-y-2">{blocks}</div>;
};

export const AIAssistant: React.FC<Props> = ({ fileContext, bookTitle, bookId, owner, mode, refreshBalance }) => {
  const [isOpen, setIsOpen] = useState(false);
  const [isFullScreen, setIsFullScreen] = useState(false);
  // Default position
  const [position, setPosition] = useState({ x: window.innerWidth - 100, y: window.innerHeight - 100 });
  const [isDragging, setIsDragging] = useState(false);
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });
  const [dragStartPosition, setDragStartPosition] = useState({ x: 0, y: 0 });
  
  // Library merges may replace metadata (e.g. bookmarks) without changing the request.
  // Pin only the fields used to construct the submitted document.
  const [removedBooks, setRemovedBooks] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => watchRemovedBooks(owner, id => {
    setRemovedBooks(prev => prev.has(id) ? prev : new Set(prev).add(id));
  }), [owner]);
  const removed = !!bookId && removedBooks.has(bookId);
  const { content, isText, sourceKind, sourceExtractorVersion } = fileContext ?? {};
  const mime = isText ? 'text/plain' : fileContext?.mimeType;
  const sourceFile = React.useMemo<FileContext | null>(() =>
    removed || content == null || isText == null ? null : { content, isText, mimeType: mime ?? '', sourceKind, sourceExtractorVersion },
  [removed, content, isText, mime, sourceKind, sourceExtractorVersion]);
  const [chatSession, setChatSession] = useState<ChatSession | null>(null);
  const sessionKey = chatSession ? historyKey(chatSession) : undefined;
  const [sourceError, setSourceError] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [creditTier, setCreditTier] = useState<'free' | 'plus' | 'pro' | null>(null);

  // Voice Input State
  const [isRecording, setIsRecording] = useState(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recognitionRef = useRef<any>(null);

  // Per-message edit (user) / copy (tutor) state — DeepSeek-style message actions.
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [editText, setEditText] = useState('');
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);
  const [speakingIndex, setSpeakingIndex] = useState<number | null>(null);
  const [hdSpeakingIndex, setHdSpeakingIndex] = useState<number | null>(null); // HD (Gemini TTS) read-aloud in progress

  // Per-book conversation history (list of sessions), the active one, and the history-panel toggle.
  const [sessions, setSessions] = useState<ChatSessionRecord[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [menuOpenId, setMenuOpenId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  // A reopened/minimized panel must never resurrect a stale "..." menu.
  useEffect(() => { setMenuOpenId(null); setRenamingId(null); }, [isOpen, showHistory]);
  const commitRename = () => {
    const t = renameDraft.trim();
    if (renamingId && t) setSessions(prev => prev.map(x =>
      x.id === renamingId ? { ...x, title: t, customTitle: true } : x));
    setRenamingId(null);
  };
  const [isMobile, setIsMobile] = useState(false);
  const voiceVersion = useRef(0);

  const sphereRef = useRef<HTMLDivElement>(null);
  const chatRef = useRef<HTMLDivElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  // Constants for dimensions to help with boundary checks
  const EXPANDED_WIDTH = 384; 
  const EXPANDED_HEIGHT = 450;
  const SPHERE_SIZE = 64;

  // A book can be re-extracted under the same ID. Clear the previous turn synchronously
  // and ignore late work after a book or account switch. Preparing a document is local.
  useLayoutEffect(() => {
    setInput('');
    setEditingIndex(null);
    setEditText('');
    setCreditTier(null);
    setRenamingId(null);
    setChatSession(null);
    setSourceError(false);
    setMessages([]);
    setSessions([]);
    setActiveId(null);
    setShowHistory(false);
    setMenuOpenId(null);
  }, [owner, bookId, sourceFile]);

  // A delayed permission result or recording must never become part of another turn.
  useLayoutEffect(() => {
    setIsRecording(false);
    return () => {
      voiceVersion.current++;
      const recognition = recognitionRef.current;
      recognitionRef.current = null;
      if (recognition) {
        recognition.onresult = recognition.onerror = recognition.onend = null;
        recognition.abort?.();
      }
      const recorder = mediaRecorderRef.current;
      mediaRecorderRef.current = null;
      if (recorder) {
        recorder.onstop = null;
        if (recorder.state !== 'inactive') recorder.stop();
        recorder.stream.getTracks().forEach(t => t.stop());
      }
    };
  }, [owner, bookId, sourceFile, activeId, mode]);

  useEffect(() => {
    if (!isOpen || chatSession || !bookId || !sourceFile) return;
    let cancelled = false;
    setSourceError(false);
    createChatSession(sourceFile, owner || '', bookId).then(session => {
      if (cancelled) return;
      const list = loadSessions(historyKey(session));
      if (list.length === 0) list.push(makeSession(bookTitle));
      const active = list[list.length - 1];
      setSessions(list);
      setActiveId(active.id);
      setMessages(active.messages);
      setChatSession(session);
    }).catch(() => { if (!cancelled) setSourceError(true); });
    return () => { cancelled = true; };
  }, [owner, bookId, sourceFile, bookTitle, isOpen, chatSession]);

  // Commit storage effects only after a render. Opening a book or switching versions
  // starts from a snapshot and must not write the old account's sessions to the new key.
  const snapshot = useRef<{key?: string; list: ChatSessionRecord[]}>({list: []});
  useEffect(() => {
    const before = snapshot.current;
    if (sessionKey && sessionKey === before.key) saveSessions(sessionKey, before.list, sessions);
    snapshot.current = { key: sessionKey, list: sessions };
  }, [sessionKey, sessions]);

  // Only a new answer or an explicit user edit changes persisted history.
  useEffect(() => {
    if (!sessionKey || !activeId || !messages.length) return;
    setSessions(prev => {
      if (!prev.some(s => s.id === activeId && s.messages !== messages)) return prev;
      const next = prev.map(s => s.id === activeId
        ? { ...s, messages, title: s.customTitle ? s.title : deriveTitle(messages), updatedAt: Date.now() }
        : s);
      return next;
    });
  }, [messages, sessionKey, activeId]);

  // Dragging Logic (mouse + touch)
  useEffect(() => {
    const clampPosition = (clientX: number, clientY: number) => {
      let newX = clientX - dragOffset.x;
      let newY = clientY - dragOffset.y;
      // Match the rendered caps: the panel never exceeds viewport-24px.
      const curW = isOpen ? Math.min(EXPANDED_WIDTH, window.innerWidth - 24) : SPHERE_SIZE;
      const curH = isOpen ? Math.min(EXPANDED_HEIGHT, window.innerHeight - 24) : SPHERE_SIZE;
      if (newX < 0) newX = 0;
      if (newY < 0) newY = 0;
      if (newX + curW > window.innerWidth) newX = window.innerWidth - curW;
      if (newY + curH > window.innerHeight) newY = window.innerHeight - curH;
      return { x: newX, y: newY };
    };

    const handleMouseMove = (e: MouseEvent) => {
      if (isDragging && !isFullScreen) setPosition(clampPosition(e.clientX, e.clientY));
    };
    const handleTouchMove = (e: TouchEvent) => {
      if (isDragging && !isFullScreen && e.touches.length === 1) {
        e.preventDefault();
        setPosition(clampPosition(e.touches[0].clientX, e.touches[0].clientY));
      }
    };
    const handleEnd = () => setIsDragging(false);

    if (isDragging) {
      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', handleEnd);
      window.addEventListener('touchmove', handleTouchMove, { passive: false });
      window.addEventListener('touchend', handleEnd);
      window.addEventListener('touchcancel', handleEnd);
    }

    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleEnd);
      window.removeEventListener('touchmove', handleTouchMove);
      window.removeEventListener('touchend', handleEnd);
      window.removeEventListener('touchcancel', handleEnd);
    };
  }, [isDragging, dragOffset, isOpen, isFullScreen]);

  // Track small viewports so the widget can adapt (full-screen default, history overlay).
  useEffect(() => {
    if (!window.matchMedia) return;
    const mq = window.matchMedia('(max-width: 640px)');
    const update = () => setIsMobile(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  // On phones the floating 24rem panel is the wrong mode — open straight into full-screen.
  useEffect(() => {
    if (isOpen && isMobile) setIsFullScreen(true);
  }, [isOpen, isMobile]);

  // When the account/billing modal opens (e.g. the credits notice's "Upgrade" CTA), minimise the
  // chat so the modal — which sits BELOW this z-[9999] panel — is actually visible.
  useEffect(() => {
    const onOpenAccount = () => { setIsOpen(false); setIsFullScreen(false); };
    window.addEventListener(OPEN_ACCOUNT_EVENT, onOpenAccount);
    return () => window.removeEventListener(OPEN_ACCOUNT_EVENT, onOpenAccount);
  }, []);

  // Track the VISUAL viewport so the full-screen panel stays within the area ABOVE the on-screen
  // keyboard. Without this, focusing the input on iOS pushes the fixed panel up off-screen — the
  // header + messages vanish and only the input floats above the keyboard (IMG_0897).
  const [vv, setVv] = useState<{ top: number; height: number } | null>(null);
  useEffect(() => {
    const visualViewport = window.visualViewport;
    if (!visualViewport) return;
    const update = () => {
      // iOS auto-scrolls the page to reveal a focused input, which offsets the
      // visual viewport and drags this fixed panel DOWN (its top border jumps).
      // The panel already sizes itself above the keyboard, so cancel that scroll
      // → offsetTop stays ~0 → the top border holds its position while typing.
      if (window.scrollY !== 0 || window.scrollX !== 0) window.scrollTo(0, 0);
      setVv({ top: visualViewport.offsetTop, height: visualViewport.height });
    };
    // iOS fires transient resize events WHILE the keyboard animates; the FINAL
    // settled size usually arrives with no further event, so the panel kept a
    // mid-animation (wrong) size until a re-render (a tiny drag) recomputed it.
    // Re-measure a couple of times after it settles so no drag is needed.
    let t1: number | undefined, t2: number | undefined;
    const updateSettled = () => {
      update();
      if (t1) window.clearTimeout(t1);
      if (t2) window.clearTimeout(t2);
      t1 = window.setTimeout(update, 150);
      t2 = window.setTimeout(update, 400);
    };
    update();
    visualViewport.addEventListener('resize', updateSettled);
    visualViewport.addEventListener('scroll', update);
    window.addEventListener('focusin', updateSettled);
    return () => {
      visualViewport.removeEventListener('resize', updateSettled);
      visualViewport.removeEventListener('scroll', update);
      window.removeEventListener('focusin', updateSettled);
      if (t1) window.clearTimeout(t1);
      if (t2) window.clearTimeout(t2);
    };
  }, []);

  // Keep the widget fully on-screen when it opens, the viewport resizes, or the device rotates —
  // the drag clamp only runs mid-drag, so without this an expanded panel could sit partly offscreen
  // (unreachable header/close) on small phones.
  useEffect(() => {
    if (isFullScreen) return;
    const reclamp = () => {
      const effW = isOpen ? Math.min(EXPANDED_WIDTH, window.innerWidth - 24) : SPHERE_SIZE;
      const effH = isOpen ? Math.min(EXPANDED_HEIGHT, window.innerHeight - 24) : SPHERE_SIZE;
      setPosition(p => ({
        x: Math.max(0, Math.min(p.x, window.innerWidth - effW)),
        y: Math.max(0, Math.min(p.y, window.innerHeight - effH)),
      }));
    };
    reclamp();
    window.addEventListener('resize', reclamp);
    window.addEventListener('orientationchange', reclamp);
    return () => {
      window.removeEventListener('resize', reclamp);
      window.removeEventListener('orientationchange', reclamp);
    };
  }, [isOpen, isFullScreen]);

  const startDrag = (clientX: number, clientY: number) => {
    if (isFullScreen) return;
    setIsDragging(true);
    setDragStartPosition({ x: clientX, y: clientY });
    setDragOffset({ x: clientX - position.x, y: clientY - position.y });
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    e.stopPropagation();
    startDrag(e.clientX, e.clientY);
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 1) {
      startDrag(e.touches[0].clientX, e.touches[0].clientY);
    }
  };

  const handleClick = (e: React.MouseEvent) => {
      const dist = Math.sqrt(
          Math.pow(e.clientX - dragStartPosition.x, 2) +
          Math.pow(e.clientY - dragStartPosition.y, 2)
      );
      if (dist < 5) {
          if (!isOpen) setIsOpen(true);
      }
  };

  const handleQuickExpand = (e: React.MouseEvent) => {
    e.stopPropagation();
    setIsOpen(true);
    setIsFullScreen(true);
  };

  const turn = useChatTurn({
    owner, mode, file: sourceFile, title: bookTitle, bookId, activeId,
    session: chatSession, messages, visible: isOpen, refreshBalance,
    onAnswer: ({question, prefix, voice}, reply) => {
      if (!prefix && !voice) setInput('');
      setEditingIndex(null);
      setEditText('');
      setMessages(prev => [...(prefix ?? prev), {role:'user', text:question}, reply]);
    },
  });
  const isLoading = !!turn.busy;
  const blocked = isLoading || !!turn.ticket || !chatSession;
  const discard = () => { turn.clearNotice(); setCreditTier(null); };
  const handleSend = () => {
    if (blocked || isRecording || editingIndex !== null || !input.trim()) return;
    setCreditTier(null);
    void turn.request(input.trim());
  };

  const handleRecordToggle = async () => {
    discard();
    // Primary: browser Speech-to-Text. Transcribes speech into the input box (editable before
    // sending) with no extra model call. Falls back to MediaRecorder + Gemini for browsers without it.
    const SR: any = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;

    if (isRecording) {
        recognitionRef.current?.stop();
        mediaRecorderRef.current?.stop();
        setIsRecording(false);
        return;
    }

    const version = ++voiceVersion.current;
    if (SR) {
        try {
            const rec = new SR();
            rec.lang = navigator.language || 'en-US';
            rec.interimResults = true;
            rec.continuous = false;
            let settled = input.trim() ? input.trim() + ' ' : '';
            rec.onresult = (e: any) => {
                if (version !== voiceVersion.current) return;
                let interim = '';
                for (let i = e.resultIndex; i < e.results.length; i++) {
                    const t = e.results[i][0].transcript;
                    if (e.results[i].isFinal) settled += t; else interim += t;
                }
                setInput((settled + interim).replace(/\s+/g, ' ').trimStart());
                if (creditTier) setCreditTier(null);
            };
            rec.onerror = () => { setIsRecording(false); recognitionRef.current = null; };
            rec.onend = () => { setIsRecording(false); recognitionRef.current = null; };
            recognitionRef.current = rec;
            rec.start();
            setIsRecording(true);
        } catch (e) {
            console.error('SpeechRecognition failed', e);
            setIsRecording(false);
        }
        return;
    }

    {
        try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            if (version !== voiceVersion.current) {
                stream.getTracks().forEach(t => t.stop());
                return;
            }
            const recorder = new MediaRecorder(stream);
            const chunks: BlobPart[] = [];
            
            recorder.ondataavailable = (e) => chunks.push(e.data);
            recorder.onstop = async () => {
                // Release tracks
                stream.getTracks().forEach(track => track.stop());

                if (version !== voiceVersion.current) return;
                mediaRecorderRef.current = null;
                const blob = new Blob(chunks, { type: 'audio/webm' });
                const reader = new FileReader();
                reader.readAsDataURL(blob);
                reader.onloadend = async () => {
                    if (version !== voiceVersion.current) return;
                    const base64data = reader.result as string;
                    const parts = base64data.split(',');
                    const mimeType = parts[0].split(':')[1].split(';')[0];
                    const base64Content = parts[1];
                    
                    setCreditTier(null);
                    await turn.request(RECORDED_QUESTION, undefined, [
                        { inlineData: { mimeType, data: base64Content } },
                        { text: "Respond to this audio input." }
                    ]);
                };
            };
            
            mediaRecorderRef.current = recorder;
            recorder.start();
            setIsRecording(true);
        } catch (e) {
            if (version !== voiceVersion.current) return;
            console.error("Mic permission denied or error", e);
            alert("Could not access microphone.");
        }
    }
  };

  const startEdit = (idx: number) => {
    discard();
    setEditingIndex(idx);
    const text = messages[idx]?.text;
    setEditText(text === RECORDED_QUESTION ? '' : text ?? '');
  };
  const cancelEdit = () => { discard(); setEditingIndex(null); setEditText(''); };

  // An edited or regenerated branch replaces the old transcript only after delivery.
  const submitEdit = (idx: number) => {
    if (blocked || !editText.trim()) return;
    setCreditTier(null);
    void turn.request(editText.trim(), messages.slice(0, idx));
  };
  const regenerate = (modelIdx: number) => {
    if (blocked) return;
    let userIdx = modelIdx - 1;
    while (userIdx >= 0 && messages[userIdx].role !== 'user') userIdx--;
    if (userIdx < 0 || messages[userIdx].text === RECORDED_QUESTION) return;
    setCreditTier(null);
    void turn.request(messages[userIdx].text, messages.slice(0, userIdx));
  };

  const handleCopy = async (idx: number, text: string) => {
    try {
        await navigator.clipboard.writeText(text);
        setCopiedIndex(idx);
        setTimeout(() => setCopiedIndex(c => (c === idx ? null : c)), 1500);
    } catch { /* clipboard blocked — ignore */ }
  };

  const handleShare = async (text: string) => {
    try {
        if (navigator.share) await navigator.share({ text: `${text}\n\n— Made with DecodEbook`, url: 'https://decodebook.app' });
        else await navigator.clipboard.writeText(text);
    } catch { /* share cancelled — ignore */ }
  };

  // Read a tutor reply aloud via the browser's speech synthesis (free, no model call). Toggles.
  const handleReadAloud = (idx: number, text: string) => {
    try {
        const synth = window.speechSynthesis;
        if (!synth) return;
        if (speakingIndex === idx) { synth.cancel(); setSpeakingIndex(null); return; }
        synth.cancel();
        const utter = new SpeechSynthesisUtterance(text.replace(/[*_`#>]/g, ''));
        utter.lang = navigator.language || 'en-US';
        utter.onend = () => setSpeakingIndex(c => (c === idx ? null : c));
        utter.onerror = () => setSpeakingIndex(c => (c === idx ? null : c));
        setSpeakingIndex(idx);
        synth.speak(utter);
    } catch { /* speech unavailable — ignore */ }
  };

  // Read a tutor reply aloud in HD (Gemini TTS). Opt-in alongside the free Web-Speech button above;
  // it uses credits, charged by the reply's exact length (the worker gates 'tts' on the real
  // char/CJK count, so the requirement scales: ~1 credit for a line, more for a long answer).
  const handleReadAloudHD = async (idx: number, text: string) => {
    const clean = text.replace(/[*_`#>]/g, '');
    const voice = getSelectedVoice(); // same voice the reader (VOICE_SYNTH) uses
    if (hdSpeakingIndex === idx) { stopPronunciationAudio(clean, voice, bookId); setHdSpeakingIndex(null); return; }
    // Exact pre-check: price this specific text so the "not enough credits" notice is accurate
    // before we call (the worker gate reserves the same amount server-side).
    const cost = creditsForAction('tts', 'gemini-3.1-flash-tts-preview', { chars: clean.length, cjkChars: countCjkChars(clean) });
    const check = await ensureCredits('tts', cost);
    if (!check.ok) { setCreditTier(check.tier); return; }
    setCreditTier(null);
    try { window.speechSynthesis?.cancel(); } catch { /* ignore */ }
    setSpeakingIndex(null);
    setHdSpeakingIndex(idx);
    try {
      await playPronunciationAudio(clean, voice, true, navigator.language || 'en-US', false, bookId);
    } catch (e) {
      if (isInsufficientCreditsError(e)) setCreditTier(getCachedTier()?.tier ?? 'free');
    } finally {
      setHdSpeakingIndex(c => (c === idx ? null : c));
    }
  };

  // Start a fresh conversation (added to the history list). Stays put if the current chat is
  // still empty (greeting only) so repeated clicks don't stack blank sessions.
  const newChat = () => {
    if (!bookId) return;
    discard();
    setShowHistory(false);
    setEditingIndex(null);
    if (!messages.some(m => m.role === 'user')) return;
    const rec = makeSession(bookTitle);
    setSessions(prev => [...prev, rec]);
    setActiveId(rec.id);
    setMessages(rec.messages);
  };

  // Open a past conversation from the history list into the chat window.
  const openSession = (id: string) => {
    const rec = sessions.find(s => s.id === id);
    if (!rec) return;
    setShowHistory(false);
    setEditingIndex(null);
    setActiveId(id);
    setMessages(rec.messages);
  };

  // Share the WHOLE conversation as a plain-text transcript.
  const shareSession = (rec: ChatSessionRecord) => {
    setMenuOpenId(null);
    const transcript = rec.messages.map(m => `${m.role === 'user' ? 'You' : 'Tutor'}: ${m.text}`).join('\n\n');
    handleShare(transcript);
  };

  const togglePin = (id: string) => {
    if (!bookId) return;
    setMenuOpenId(null);
    setSessions(prev => prev.map(s => s.id === id ? { ...s, pinned: !s.pinned } : s));
  };

  const deleteSession = (id: string) => {
    if (!bookId) return;
    setMenuOpenId(null);
    const next = sessions.filter(s => s.id !== id);
    if (id === activeId) {
      // Deleting the open chat — fall back to the next most recent, or a fresh one.
      const fallback = next[next.length - 1] ?? null;
      if (fallback) {
        setActiveId(fallback.id);
        setMessages(fallback.messages);
      } else {
        const rec = makeSession(bookTitle);
        next.push(rec);
        setActiveId(rec.id);
        setMessages(rec.messages);
      }
    }
    setSessions(next);
  };

  // Opening: the panel is still expanding/laying out — a smooth scroll started now strands the
  // list at a false bottom (big blank gap on iOS). Jump instantly once layout settles (2 rAFs).
  useEffect(() => {
      if (!isOpen) return;
      const id = requestAnimationFrame(() => requestAnimationFrame(() => {
          messagesEndRef.current?.scrollIntoView({ behavior: 'auto', block: 'end' });
      }));
      return () => cancelAnimationFrame(id);
  }, [isOpen]);
  useEffect(() => {
      if (!isOpen) return;
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isLoading]);

  if (!fileContext) return null;

  // Use fixed layouts for specific states to avoid transitions. In full-screen we anchor TOP/HEIGHT to
  // the visual viewport (vv) so the keyboard can't push the panel off-screen — vv.top shifts down and
  // vv.height shrinks to the slice above the keyboard, keeping header + messages + input all visible.
  // On MOBILE the full-screen panel matches the sidebar panels (GEN_FILES etc.):
  // 16px side margins + ~90dvh, centred — but sized against the visual viewport so
  // it still floats above the on-screen keyboard. Desktop "Full Window" is unchanged.
  // Top/bottom gap is a CONSTANT (≈5% of the LAYOUT viewport, which doesn't change
  // when the keyboard opens) — NOT proportional to vv.height. So the top border stays
  // put while typing; only the height shrinks from the bottom to clear the keyboard.
  const mGap = isMobile ? Math.round((typeof window !== 'undefined' ? window.innerHeight : 800) * 0.05) : 20;
  const fsLeft = isMobile ? '16px' : '20px';
  // Mobile: anchor the top to a CONSTANT (no vv.top) so the keyboard can't shove the
  // panel down — only the height shrinks (vv.height) from the bottom to clear the keyboard.
  const fsTop = isMobile ? `${mGap}px` : (vv ? `${vv.top + 20}px` : '20px');
  const fsWidth = isMobile ? 'calc(100vw - 32px)' : 'calc(100vw - 40px)';
  const fsHeight = vv ? `${Math.max(200, vv.height - (isMobile ? mGap * 2 : 40))}px` : (isMobile ? '90dvh' : 'calc(100dvh - 40px)');
  const currentLeft = isFullScreen ? fsLeft : `${position.x}px`;
  const currentTop = isFullScreen ? fsTop : `${position.y}px`;
  const currentWidth = isFullScreen ? fsWidth : (isOpen ? 'min(24rem, calc(100vw - 24px))' : '4rem');
  const currentHeight = isFullScreen ? fsHeight : (isOpen ? `min(${EXPANDED_HEIGHT}px, calc(100dvh - 24px))` : '4rem');

  return (
    <div 
        className={`fixed z-[9999]`}
        style={{ left: currentLeft, top: currentTop, width: currentWidth, height: currentHeight }}
    >
        {/* Levitating Sphere */}
        {!isOpen && (
            <div 
                ref={sphereRef}
                role="button"
                aria-label="Open AI Assistant"
                tabIndex={0}
                onKeyDown={e => { if (e.key==='Enter' || e.key===' ') { e.preventDefault(); setIsOpen(true); } }}
                onMouseDown={handleMouseDown}
                onTouchStart={handleTouchStart}
                onClick={handleClick}
                className="w-16 h-16 rounded-full bg-void-0/80 backdrop-blur-sm border-2 border-neon-cyan shadow-glow-press flex items-center justify-center cursor-grab active:cursor-grabbing group relative overflow-visible transition-transform hover:scale-110 animate-float touch-none"
            >
                <div className="absolute inset-0 bg-gradient-to-tr from-neon-cyan/40 to-transparent rounded-full animate-pulse-slow"></div>
                <Cpu className="text-neon-cyan relative z-10 w-8 h-8 glow-core" />
                <div className="absolute -inset-2 border border-dashed border-neon-cyan/30 rounded-full animate-spin-slow pointer-events-none"></div>
                <div className="absolute -inset-1 border border-dotted border-neon-red/30 rounded-full animate-reverse-spin pointer-events-none opacity-50"></div>
            </div>
        )}

        {/* Chat Interface - Expanded */}
        {isOpen && (
            <div 
                ref={chatRef}
                className="w-full h-full bg-void-1/95 backdrop-blur-[20px] border border-neon-cyan/30 rounded-lg shadow-[0_0_50px_rgba(0,0,0,0.8)] flex flex-col overflow-hidden origin-center"
            >
                {/* Header - Draggable unless full screen */}
                <div 
                    onMouseDown={handleMouseDown}
                    onTouchStart={handleTouchStart}
                    className={`p-3 bg-zinc-900/90 border-b border-neon-cyan/20 flex items-center justify-between select-none shrink-0 ${isFullScreen ? 'cursor-default' : 'cursor-grab active:cursor-grabbing touch-none'}`}
                >
                    <div className="flex items-center gap-1.5 text-neon-cyan">
                        <span className="text-xs font-bold font-tech uppercase tracking-widest text-shadow-neon">AI_Assistant</span>
                        <button
                            onClick={(e) => { e.stopPropagation(); setShowHistory(v => !v); }}
                            onMouseDown={(e) => e.stopPropagation()}
                            className={`p-2 rounded transition-colors ${showHistory ? 'text-neon-cyan bg-neon-cyan/10' : 'text-zinc-500 hover:text-neon-cyan hover:bg-neon-cyan/10'}`}
                            disabled={isLoading || isRecording} title="Chat history"
                        >
                            <Clock size={14} />
                        </button>
                    </div>
                    <div className="flex items-center gap-1">
                        <button
                            onClick={(e) => { e.stopPropagation(); newChat(); }}
                            onMouseDown={(e) => e.stopPropagation()}
                            className="p-2 hover:bg-neon-cyan/10 text-zinc-500 hover:text-neon-cyan transition-colors rounded"
                            disabled={isLoading || isRecording} title="New chat"
                        >
                            <MessageSquarePlus size={14} />
                        </button>
                        <button
                            onClick={(e) => { e.stopPropagation(); setIsFullScreen(!isFullScreen); }}
                            onMouseDown={(e) => e.stopPropagation()}
                            className={`p-2 hover:bg-neon-cyan/10 text-zinc-500 hover:text-neon-cyan transition-colors rounded ${isMobile ? 'hidden' : ''}`}
                            title={isFullScreen ? "Exit Full Window" : "Full Window View"}
                        >
                            {isFullScreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
                        </button>
                        <button 
                            onClick={() => { setIsOpen(false); setIsFullScreen(false); }}
                            className="p-2 hover:bg-neon-cyan/10 text-zinc-500 hover:text-neon-cyan transition-colors rounded"
                            title="Minimize to Sphere"
                            onMouseDown={(e) => e.stopPropagation()} 
                        >
                            <Minus size={14} />
                        </button>
                    </div>
                </div>

                <div className="relative flex-1 flex min-h-0 overflow-hidden">
                {menuOpenId && <div className="absolute inset-0 z-20" onMouseDown={(e) => { e.stopPropagation(); setMenuOpenId(null); }} />}
                {/* History sidebar (DeepSeek-style) — narrows the chat column while open */}
                {showHistory && (
                    <div className={`flex flex-col border-neon-cyan/20 ${isMobile ? 'absolute inset-0 z-30 w-full bg-zinc-950' : 'w-2/5 max-w-[220px] shrink-0 border-r bg-zinc-900/70'}`}>
                        <div className="shrink-0 border-b border-zinc-800 px-3 py-2.5 md:px-2 md:py-2 font-mono text-[11px] md:text-[9px] uppercase tracking-widest text-zinc-500">History</div>
                        <div className="flex-1 overflow-y-auto custom-scrollbar">
                            {sessions.length === 0 ? (
                                <div className="p-3 md:p-2 font-mono text-[13px] md:text-[10px] text-zinc-600">No chats yet</div>
                            ) : [...sessions].sort((a, b) => (!!a.pinned !== !!b.pinned ? (a.pinned ? -1 : 1) : b.updatedAt - a.updatedAt)).map((s, i, arr) => {
                                const nearBottom = arr.length > 3 && i >= arr.length - 2;
                                return (
                                <div key={s.id} className={`group relative ${menuOpenId === s.id ? 'z-30' : ''}`}>
                                    {renamingId === s.id ? (
                                    <div
                                        onMouseDown={(e) => e.stopPropagation()}
                                        className={`block w-full border-b border-zinc-800/50 px-3 py-3 pr-7 md:px-2 md:py-2 md:pr-6 text-left ${s.id === activeId ? 'bg-neon-cyan/5' : ''}`}
                                    >
                                        <div className="flex items-center gap-1">
                                            {s.pinned && <Pin size={10} className="shrink-0 text-neon-cyan/70" fill="currentColor" />}
                                            <input
                                                autoFocus
                                                value={renameDraft}
                                                onChange={(e) => setRenameDraft(e.target.value)}
                                                onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') commitRename(); else if (e.key === 'Escape') setRenamingId(null); }}
                                                onBlur={commitRename}
                                                className="ios-nozoom w-full min-w-0 p-0 bg-transparent border-0 outline-none focus:outline-none focus:ring-0 text-[13px] md:text-[10px] leading-snug text-neon-cyan content-font"
                                            />
                                        </div>
                                        <span className="mt-1 md:mt-0.5 block font-mono text-[11px] md:text-[8px] text-zinc-600">{relativeTime(s.updatedAt)}</span>
                                    </div>
                                    ) : (
                                    <button
                                        onClick={(e) => { e.stopPropagation(); openSession(s.id); }}
                                        onMouseDown={(e) => e.stopPropagation()}
                                        title={s.title}
                                        className={`block w-full border-b border-zinc-800/50 px-3 py-3 pr-7 md:px-2 md:py-2 md:pr-6 text-left transition-colors ${s.id === activeId ? 'bg-neon-cyan/5' : 'hover:bg-neon-cyan/5'}`}
                                    >
                                        <div className="flex items-center gap-1">
                                            {s.pinned && <Pin size={10} className="shrink-0 text-neon-cyan/70" fill="currentColor" />}
                                            <span className={`truncate text-[13px] md:text-[10px] leading-snug content-font ${s.id === activeId ? 'text-neon-cyan' : 'text-zinc-300'}`}>{s.title || 'New chat'}</span>
                                        </div>
                                        <span className="mt-1 md:mt-0.5 block font-mono text-[11px] md:text-[8px] text-zinc-600">{relativeTime(s.updatedAt)}</span>
                                    </button>
                                    )}
                                    <button
                                        onClick={(e) => { e.stopPropagation(); setMenuOpenId(menuOpenId === s.id ? null : s.id); }}
                                        onMouseDown={(e) => e.stopPropagation()}
                                        title="More"
                                        className={`absolute right-1 top-1/2 -translate-y-1/2 flex h-8 w-8 md:h-5 md:w-5 items-center justify-center rounded !min-h-0 text-zinc-500 transition hover:bg-neon-cyan/10 hover:text-neon-cyan ${menuOpenId === s.id ? 'text-neon-cyan opacity-100' : 'opacity-100 md:opacity-0 md:group-hover:opacity-100'}`}
                                    >
                                        <MoreHorizontal size={13} />
                                    </button>
                                    {menuOpenId === s.id && (
                                        <div className={`absolute right-1 z-30 w-max rounded-sm border border-zinc-700 bg-zinc-900 overflow-hidden shadow-lg ${nearBottom ? 'bottom-10 md:bottom-7' : 'top-10 md:top-7'}`} onMouseDown={(e) => e.stopPropagation()}>
                                            <button onClick={(e) => { e.stopPropagation(); shareSession(s); }} className="flex w-full items-center gap-2.5 px-4 py-2.5 text-xs md:gap-2 md:px-2 md:py-1 md:!min-h-0 md:text-[10px] text-left text-zinc-300 hover:bg-neon-cyan/10 hover:text-neon-cyan"><Share2 size={11} /> Share</button>
                                            <button onClick={(e) => { e.stopPropagation(); togglePin(s.id); }} className="flex w-full items-center gap-2.5 px-4 py-2.5 text-xs md:gap-2 md:px-2 md:py-1 md:!min-h-0 md:text-[10px] text-left text-zinc-300 hover:bg-neon-cyan/10 hover:text-neon-cyan"><Pin size={11} /> {s.pinned ? 'Unpin' : 'Pin'}</button>
                                            <button onClick={(e) => { e.stopPropagation(); setRenamingId(s.id); setRenameDraft(s.title || 'New chat'); setMenuOpenId(null); }} className="flex w-full items-center gap-2.5 px-4 py-2.5 text-xs md:gap-2 md:px-2 md:py-1 md:!min-h-0 md:text-[10px] text-left text-zinc-300 hover:bg-neon-cyan/10 hover:text-neon-cyan"><Pencil size={11} /> Rename</button>
                                            <button onClick={(e) => { e.stopPropagation(); deleteSession(s.id); }} className="flex w-full items-center gap-2.5 px-4 py-2.5 text-xs md:gap-2 md:px-2 md:py-1 md:!min-h-0 md:text-[10px] text-left text-neon-red hover:bg-neon-red/10"><Trash2 size={11} /> Delete</button>
                                        </div>
                                    )}
                                </div>
                                );
                            })}
                        </div>
                    </div>
                )}
                <div className="flex flex-1 flex-col min-w-0">
                {/* Messages Area */}
                <div className="flex-1 overflow-y-auto p-4 space-y-4 custom-scrollbar bg-void-0/40 relative">
                    {messages.map((msg, idx) => {
                        const isUser = msg.role === 'user';
                        const isEditing = editingIndex === idx;
                        return (
                        <div key={idx} className={`flex relative z-10 ${isUser ? 'justify-end' : 'justify-start'}`}>
                            <div className={`flex flex-col max-w-[85%] ${isEditing ? 'w-full' : ''} ${isUser ? 'items-end' : 'items-start'}`}>
                                {isEditing ? (
                                    <>
                                        <div className="w-full p-3 text-[11px] leading-relaxed content-font tracking-wide shadow-lg bg-neon-cyan/10 text-neon-cyan border border-neon-cyan/40 rounded-t-lg rounded-bl-lg">
                                            <textarea
                                                ref={(el) => { if (el) { el.style.height = 'auto'; el.style.height = `${el.scrollHeight}px`; } }}
                                                value={editText} disabled={isLoading}
                                                onChange={(e) => { discard(); setEditText(e.target.value); e.currentTarget.style.height = 'auto'; e.currentTarget.style.height = `${e.currentTarget.scrollHeight}px`; }}
                                                onKeyDown={(e) => {
                                                    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submitEdit(idx); }
                                                    if (e.key === 'Escape') { cancelEdit(); }
                                                }}
                                                autoFocus
                                                rows={1}
                                                className="ios-nozoom block w-full bg-transparent text-[11px] leading-relaxed content-font tracking-wide text-neon-cyan resize-none border-0 outline-none focus:outline-none focus:ring-0 overflow-hidden"
                                            />
                                        </div>
                                        <div className="flex items-center justify-end gap-3 mt-1 px-1 h-7">
                                            <button onClick={cancelEdit} disabled={isLoading} className="text-[10px] font-mono text-zinc-400 hover:text-fg-hi transition-colors">Cancel</button>
                                            <button onClick={() => submitEdit(idx)} disabled={!editText.trim() || blocked} className="text-[10px] font-mono text-neon-cyan hover:text-fg-hi transition-colors disabled:opacity-40">Send</button>
                                        </div>
                                    </>
                                ) : (
                                    <>
                                        <div className={`
                                            p-3 text-[11px] leading-relaxed content-font tracking-wide shadow-lg max-w-full [overflow-wrap:anywhere]
                                            ${isUser
                                                ? 'bg-neon-cyan/10 text-neon-cyan border border-neon-cyan/40 rounded-t-lg rounded-bl-lg'
                                                : 'bg-zinc-900 text-zinc-300 border border-zinc-700 rounded-t-lg rounded-br-lg'
                                            }
                                        `}>
                                            {msg.role === 'model' ? <MarkdownText text={msg.text} /> : msg.text}
                                        </div>
                                        {!isUser && typeof msg.charged==='number' && (
                                          <p className="mt-1 font-mono text-[11px] text-zinc-400">
                                            {creditLabel(msg.charged)} used{msg.partial ? ' · Reply limit reached' : ''}
                                          </p>
                                        )}
                                        <div className={`flex flex-wrap items-center gap-1 md:gap-3 mt-1 px-1 min-h-7 ${isUser ? 'justify-end' : 'justify-start'}`}>
                                            {isUser ? (
                                                <button onClick={() => startEdit(idx)} disabled={blocked || isRecording} title="Edit" className="p-1.5 text-zinc-500 hover:text-neon-cyan transition-colors disabled:opacity-30">
                                                    <Pencil size={12} />
                                                </button>
                                            ) : (idx !== 0 && (
                                                <>
                                                    {messages[idx-1]?.text !== RECORDED_QUESTION && <button onClick={() => regenerate(idx)} disabled={blocked || isRecording || editingIndex!==null} title="Regenerate" className="p-1.5 text-zinc-500 hover:text-neon-cyan transition-colors disabled:opacity-30">
                                                        <RefreshCw size={12} />
                                                    </button>}
                                                    <button onClick={() => handleCopy(idx, msg.text)} title="Copy" className="p-1.5 text-zinc-500 hover:text-neon-cyan transition-colors">
                                                        {copiedIndex === idx ? <Check size={12} /> : <Copy size={12} />}
                                                    </button>
                                                    <button onClick={() => handleShare(msg.text)} title="Share" className="p-1.5 text-zinc-500 hover:text-neon-cyan transition-colors">
                                                        <Share2 size={12} />
                                                    </button>
                                                    <button onClick={() => handleReadAloud(idx, msg.text)} title={speakingIndex === idx ? 'Stop' : 'Read aloud'} className={`p-1.5 transition-colors ${speakingIndex === idx ? 'text-neon-cyan animate-pulse' : 'text-zinc-500 hover:text-neon-cyan'}`}>
                                                        {speakingIndex === idx ? <Square size={12} fill="currentColor" /> : <Volume2 size={12} />}
                                                    </button>
                                                    <button onClick={() => handleReadAloudHD(idx, msg.text)} title="Read aloud in HD" className={`p-1.5 transition-colors ${hdSpeakingIndex === idx ? 'text-neon-cyan animate-pulse' : 'text-zinc-500 hover:text-neon-cyan'}`}>
                                                        {hdSpeakingIndex === idx ? <Square size={12} fill="currentColor" /> : <Speech size={12} />}
                                                    </button>
                                                </>
                                            ))}
                                        </div>
                                    </>
                                )}
                            </div>
                        </div>
                        );
                    })}
                    {removed ? (
                      <p role="alert" className="text-[11px] leading-4 text-neon-red">This book was removed in another tab. Reload your library to continue.</p>
                    ) : (sourceError || !sourceFile) && (
                      <p role="alert" className="text-[11px] leading-4 text-neon-red">Could not prepare this book for chat. Reopen the book and try again. No credits used.</p>
                    )}
                    {turn.personal && messages.length===1 && !blocked && !turn.notice && !turn.shortfall && (
                      <p className="text-[11px] leading-4 text-zinc-400">
                        Your personal key is used for AI replies. Charges from that account may apply.
                      </p>
                    )}
                    {isLoading && (
                        <div className="flex justify-start relative z-10">
                            <div className="bg-zinc-900 p-2 rounded rounded-bl-none flex items-center gap-2 border border-zinc-700">
                                <Loader2 size={12} className="animate-spin text-neon-cyan" />
                                <span role="status" className="text-[11px] text-zinc-300">
                                  {turn.busy==='checking' ? 'Searching the book…' : turn.busy==='stopping' ? 'Checking status…' : 'Preparing reply…'}
                                  {turn.busy==='sending' && !turn.personal && <span className="block text-zinc-400">Stopping the wait may still use credits.</span>}
                                </span>
                            </div>
                        </div>
                    )}
                    <div ref={messagesEndRef} />
                </div>

                {(turn.notice || turn.ticket) && (
                  <div role="status" className="shrink-0 px-3 py-2 text-xs leading-4 text-zinc-300">
                    {turn.notice || 'Checking the previous charge…'}
                    {turn.ticket && <button disabled={turn.checkingStatus} onClick={turn.check} className="ml-2 text-neon-cyan underline">Check status</button>}
                  </div>
                )}
                {(turn.shortfall || creditTier) && (
                  <div className="max-h-[45%] shrink-0 overflow-y-auto px-3 py-2">
                    <CreditNotice tier={turn.shortfall?.tier ?? creditTier!} quote={turn.shortfall ?? undefined} />
                  </div>
                )}

                {/* Input Area — not a drag handle (dragging is header-only) so touch typing works */}
                <div className="p-3 bg-zinc-900/90 border-t border-neon-cyan/20 flex items-center gap-2 shrink-0">
                    <button
                        onClick={(e) => { e.stopPropagation(); handleRecordToggle(); }}
                        onMouseDown={(e) => e.stopPropagation()}
                        className={`p-2 !min-h-0 aspect-square border rounded-sm transition-all active:scale-95 ${isRecording ? 'bg-neon-red border-neon-red text-white animate-pulse' : 'bg-neon-cyan/10 border-neon-cyan text-neon-cyan hover:bg-neon-cyan hover:text-[var(--on-accent)]'}`}
                        disabled={blocked || editingIndex!==null} title={isRecording ? "Stop Recording" : "Voice Input"}
                    >
                        {isRecording ? <Square size={16} fill="currentColor" /> : <Mic size={16} />}
                    </button>

                    <div className="flex-1 relative">
                        <input
                            type="text"
                            value={input}
                            onChange={(e) => { discard(); setInput(e.target.value); }}
                            onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && !e.repeat && handleSend()}
                            onMouseDown={(e) => e.stopPropagation()}
                            placeholder={isRecording ? "Listening..." : "Input command..."}
                            className="ios-nozoom w-full bg-void-1 border border-zinc-700 rounded-sm px-3 py-2 text-xs text-neon-cyan focus:border-neon-cyan focus:outline-none font-mono placeholder:text-zinc-500 disabled:opacity-50"
                            disabled={isRecording || isLoading || editingIndex!==null}
                        />
                    </div>
                    <button
                        onClick={(e) => { e.stopPropagation(); if (isLoading) turn.stop(); else handleSend(); }}
                        disabled={isLoading ? turn.busy==='stopping' : (blocked || !input.trim() || isRecording || editingIndex!==null)}
                        onMouseDown={(e) => e.stopPropagation()}
                        aria-label={isLoading ? "Stop waiting" : "Send"}
                        title={isLoading ? "Stop waiting" : "Send"}
                        className={`p-2 !min-h-0 aspect-square border rounded-sm transition-all active:scale-95 ${isLoading
                            ? 'bg-neon-red border-neon-red text-white hover:bg-neon-red/80'
                            : 'bg-neon-cyan/10 border-neon-cyan text-neon-cyan hover:bg-neon-cyan hover:text-[var(--on-accent)] disabled:opacity-50 disabled:cursor-not-allowed'}`}
                    >
                        {isLoading ? <StopCircle size={16} fill="currentColor" /> : <Send size={16} />}
                    </button>
                </div>
                </div>
                </div>
            </div>
        )}
    </div>
  );
};
