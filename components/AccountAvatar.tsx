import React, { useEffect, useRef, useState } from 'react';
import { Pencil, Loader2, Trash2 } from 'lucide-react';
import { CloseButton } from './ui/CloseButton';
import { fetchAvatarUrl, uploadAvatar, removeAvatar } from '../services/supabase';
import {
  AVATAR_ACCEPT, AVATAR_SIZE_PX, AVATAR_CROP_CENTER, type AvatarCrop, type AvatarSource,
  canPanAvatar, drawAvatarCrop, loadAvatarSource, panAvatarCrop, renderAvatar, validateAvatarFile,
} from '../utils/avatar';

const NAME_MAX = 30;
const KEY_STEP = 0.04;      // arrow-key pan, as a fraction of the preview edge
const KEY_STEP_FAST = 0.2;  // with Shift

type Busy = '' | 'reading' | 'saving';
const errText = (e: any, fallback: string) => (e?.message ? String(e.message) : fallback);

/**
 * The profile row of Account_Info: round avatar, display name to its right (truncates), and ONE
 * Pencil that opens the square Edit Profile <dialog>: the round photo, the editable name directly
 * under it, and ONE Save that persists whatever changed (name and/or photo).
 *
 * A newly chosen image is shown inside the circle and can be dragged (pointer / touch) or nudged
 * with the arrow keys to choose which part is kept; the pan is clamped so the circle is always
 * fully covered. The preview and the uploaded file are painted by the same routine from the same
 * crop, so what is saved is what was shown. Removing the photo is staged and applied by Save too.
 *
 * Save runs each changed half independently. A half that succeeded is no longer "changed", so a
 * retry after a partial failure only re-sends the half that failed; "Profile saved." is shown only
 * when everything that was changed has been persisted.
 *
 * The image is normalised client-side to a small square before upload and stored as one fixed
 * object per user in the private profile-avatars bucket (sql/044). Reading it is best-effort:
 * until (or unless) it loads, the name's initial is shown. The name itself is persisted by the
 * parent via `onSaveName`, which resolves to an error message or null.
 */
export function AccountAvatar({ userId, name, badge, details, onSaveName }: {
  userId: string;
  name: string;
  badge: React.ReactNode;
  details: React.ReactNode;
  onSaveName: (name: string) => Promise<string | null>;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [pending, setPending] = useState<AvatarSource | null>(null); // newly chosen image, not yet saved
  const [crop, setCrop] = useState<AvatarCrop>(AVATAR_CROP_CENTER);
  const [removeStaged, setRemoveStaged] = useState(false);
  const [busy, setBusy] = useState<Busy>('');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [savedName, setSavedName] = useState<string | null>(null); // last name persisted from this dialog
  const dialogRef = useRef<HTMLDialogElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<{ id: number; x: number; y: number; crop: AvatarCrop } | null>(null);
  const busyRef = useRef<Busy>(''); // synchronous guard: a double Enter/click can't start two writes
  const aliveRef = useRef(true);
  const setBusyBoth = (b: Busy) => { busyRef.current = b; setBusy(b); };

  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);

  // The saved avatar's object URL is owned (created, replaced and revoked) by the per-user cache in
  // services/supabase. This component creates no object URLs of its own: the picked file's URL is
  // revoked inside loadAvatarSource as soon as it is decoded, and the preview is a canvas.
  useEffect(() => {
    let alive = true;
    setUrl(null);
    fetchAvatarUrl(userId).then(u => { if (alive) setUrl(u); });
    return () => { alive = false; };
  }, [userId]);

  // Preview = the exact pixels Save would upload (same routine, same crop, same size).
  useEffect(() => {
    const ctx = pending && canvasRef.current?.getContext('2d');
    if (pending && ctx) drawAvatarCrop(ctx, pending, crop, AVATAR_SIZE_PX);
  }, [pending, crop]);

  const resetDraft = () => {
    dragRef.current = null;
    setPending(null); setCrop(AVATAR_CROP_CENTER); setRemoveStaged(false);
    setError(''); setSaved(false); setSavedName(null);
  };
  const open = () => {
    const d = dialogRef.current;
    if (!d || d.open) return;
    resetDraft();
    setNameDraft(name);
    d.showModal();
  };
  const close = () => { if (!busyRef.current) dialogRef.current?.close(); };

  const currentName = savedName ?? name;
  const trimmedName = nameDraft.trim();
  const nameDirty = trimmedName !== currentName.trim();
  const removing = removeStaged && !!url && !pending;
  const photoDirty = !!pending || removing;
  const dirty = nameDirty || photoDirty;
  const pannable = !!pending && canPanAvatar(pending);

  const onPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // let the same file be re-picked after an error
    if (!file || busyRef.current) return;
    setError(''); setSaved(false);
    const invalid = validateAvatarFile(file);
    if (invalid) { setError(invalid); return; }
    setBusyBoth('reading');
    try {
      const source = await loadAvatarSource(file);
      if (!aliveRef.current) return;
      setPending(source); setCrop(AVATAR_CROP_CENTER); setRemoveStaged(false);
    } catch (err) {
      if (aliveRef.current) setError(errText(err, 'Could not process that image.'));
    } finally { setBusyBoth(''); }
  };

  // Drop the photo: a chosen-but-unsaved image is discarded, and an existing saved one is staged
  // for removal (applied by Save).
  const stageRemove = () => {
    if (busyRef.current) return;
    dragRef.current = null;
    setPending(null); setCrop(AVATAR_CROP_CENTER); setRemoveStaged(true);
    setError(''); setSaved(false);
  };

  const save = async () => {
    if (busyRef.current || !dirty) return;
    if (!trimmedName) { setError('Enter a name.'); return; }
    setBusyBoth('saving'); setError(''); setSaved(false);
    dragRef.current = null;
    const done: string[] = [];
    const failed: string[] = [];

    // Each half clears its own "changed" state the moment it is persisted, so a later retry
    // cannot send it again.
    if (pending) {
      try {
        const next = await uploadAvatar(userId, await renderAvatar(pending, crop));
        if (aliveRef.current) { setUrl(next); setPending(null); setCrop(AVATAR_CROP_CENTER); }
        done.push('Photo saved.');
      } catch (err) { failed.push(`Photo not saved: ${errText(err, 'upload failed')}`); }
    } else if (removing) {
      try {
        await removeAvatar(userId);
        if (aliveRef.current) { setUrl(null); setRemoveStaged(false); }
        done.push('Photo removed.');
      } catch (err) { failed.push(`Photo not removed: ${errText(err, 'try again')}`); }
    }

    if (nameDirty) {
      try {
        const nameFailed = await onSaveName(trimmedName);
        if (nameFailed) failed.push(nameFailed);
        else {
          if (aliveRef.current) { setSavedName(trimmedName); setNameDraft(trimmedName); }
          done.push('Name saved.');
        }
      } catch (err) { failed.push(`Name not saved: ${errText(err, 'network error')}`); }
    }

    if (aliveRef.current) {
      if (failed.length) setError([...done, ...failed].join(' '));
      else setSaved(true);
    }
    setBusyBoth('');
  };

  // --- Pan: pointer (mouse / touch / pen) with capture, plus arrow keys on the focused preview ---
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!pending || busyRef.current || dragRef.current) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch {}
    dragRef.current = { id: e.pointerId, x: e.clientX, y: e.clientY, crop };
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || d.id !== e.pointerId || !pending || !pannable) return;
    const edge = e.currentTarget.clientWidth || 1;
    setCrop(panAvatarCrop(pending, d.crop, (e.clientX - d.x) / edge, (e.clientY - d.y) / edge));
    setSaved(false);
  };
  const endDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.id === e.pointerId) dragRef.current = null;
  };
  const onPreviewKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!pannable || !pending || busyRef.current) return;
    const step = e.shiftKey ? KEY_STEP_FAST : KEY_STEP;
    const move: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step],
    };
    const m = move[e.key];
    if (!m) return;
    e.preventDefault();
    setCrop(c => panAvatarCrop(pending, c, m[0], m[1]));
    setSaved(false);
  };

  const initial = (name.trim()[0] || '?').toUpperCase();
  const face = (src: string | null, sizeCls: string, textCls: string) => (
    <span className={`${sizeCls} shrink-0 rounded-full overflow-hidden border border-neon-cyan bg-void-1 flex items-center justify-center`}>
      {src
        ? <img src={src} alt="" className="h-full w-full object-cover" draggable={false} />
        : <span aria-hidden="true" className={`${textCls} font-mono font-bold text-neon-cyan leading-none`}>{initial}</span>}
    </span>
  );
  const btn = 'py-2 !min-h-0 rounded-sm border text-[10px] font-mono uppercase tracking-widest transition active:scale-[0.98] disabled:opacity-50 flex items-center justify-center gap-1.5';
  const hasPhoto = !!pending || (!!url && !removeStaged);
  const message = error || (saved ? 'Profile saved.' : '');

  return (
    <div className="flex min-w-0 items-center gap-4">
      <span className="relative shrink-0">
        {face(url, 'h-12 w-12 sm:h-11 sm:w-11', 'text-base')}
        {badge}
      </span>
      <div className="flex min-w-0 flex-1 flex-col justify-center gap-1 [container-type:inline-size]">
        <div className="flex min-w-0 items-center gap-1.5">
          <span title={name} className="min-w-0 truncate text-sm text-neon-cyan font-mono font-bold">{name}</span>
          <button
            type="button"
            onClick={open}
            title="Edit profile"
            aria-label="Edit profile"
            aria-haspopup="dialog"
            className="h-4 w-4 p-0 flex items-center justify-center !min-h-0 shrink-0 text-zinc-500 hover:text-neon-cyan transition-colors"
          ><Pencil size={11} /></button>
        </div>
        {details}
      </div>

      {/* Square (1:1) popup: the edge is the smallest of 17rem, the viewport width and the dynamic
          viewport height (minus margins), and aspect-square derives the height from it. If the
          content ever outgrows the square (very small screens, large text) it scrolls inside
          rather than clipping a control or breaking the ratio. */}
      <dialog
        ref={dialogRef}
        aria-labelledby="profile-dialog-title"
        onCancel={e => { if (busyRef.current) e.preventDefault(); }}
        onClose={resetDraft}
        onClick={e => { if (e.target === dialogRef.current) close(); }} // backdrop click
        onKeyDown={e => e.stopPropagation()} // keep Enter/Esc/typing away from the account panel's handlers
        className="m-auto p-0 w-[min(17rem,calc(100vw-2rem),calc(100dvh-2rem))] aspect-square max-w-none max-h-none overflow-y-auto bg-void-1 border border-zinc-800 rounded-lg text-zinc-300 font-sans shadow-[0_0_50px_rgba(0,0,0,0.8)] backdrop:bg-black/70"
      >
        {/* One form, one submit: Enter in the name field = Save. */}
        <form className="min-h-full p-4 max-[359px]:p-3 flex flex-col justify-between gap-2" onSubmit={e => { e.preventDefault(); save(); }}>
          <div className="flex items-center justify-between">
            <h3 id="profile-dialog-title" className="text-xs font-bold uppercase tracking-widest font-mono text-neon-cyan">Edit_Profile</h3>
            <CloseButton onClick={close} size={16} />
          </div>

          <div className="flex flex-col items-center gap-2">
            <div className="group relative">
              {pending ? (
                <div
                  role="group"
                  tabIndex={0}
                  aria-label={pannable
                    ? 'New photo preview. Drag, or use the arrow keys, to reposition it inside the circle.'
                    : 'New photo preview.'}
                  onPointerDown={onPointerDown}
                  onPointerMove={onPointerMove}
                  onPointerUp={endDrag}
                  onPointerCancel={endDrag}
                  onLostPointerCapture={endDrag}
                  onKeyDown={onPreviewKeyDown}
                  className={`h-24 w-24 shrink-0 rounded-full overflow-hidden border border-neon-cyan bg-void-1 select-none outline-none focus-visible:ring-2 focus-visible:ring-neon-cyan/50 ${pannable ? 'touch-none cursor-grab active:cursor-grabbing' : ''}`}
                >
                  <canvas ref={canvasRef} width={AVATAR_SIZE_PX} height={AVATAR_SIZE_PX} aria-hidden="true"
                    className="block h-full w-full pointer-events-none" />
                </div>
              ) : face(removeStaged ? null : url, 'h-24 w-24', 'text-3xl')}
              {hasPhoto ? (
                <button type="button" onClick={stageRemove} disabled={!!busy}
                  title="Remove photo" aria-label="Remove photo"
                  className="absolute -right-2 -top-2 h-7 w-7 p-0 !min-h-0 rounded-full border border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-neon-red hover:border-neon-red/40 transition-colors disabled:opacity-50 flex items-center justify-center">
                  <Trash2 size={12} />
                </button>
              ) : null}
            </div>

            <input
              id="profile-name-input"
              type="text"
              autoComplete="name"
              aria-label="Name"
              maxLength={NAME_MAX}
              value={nameDraft}
              onChange={e => { setNameDraft(e.target.value); setError(''); setSaved(false); }}
              disabled={!!busy}
              aria-invalid={!trimmedName}
              aria-describedby="profile-status"
              className="ios-nozoom w-full min-w-0 px-2 py-1 border-0 bg-transparent text-center font-mono text-xs text-fg-hi caret-current outline-none focus:outline-none focus:ring-0 focus-visible:underline decoration-zinc-500 underline-offset-4 disabled:opacity-50"
            />
          </div>

          <div className="min-h-5 flex items-center justify-center text-center">
            <p id="profile-status" role={error ? 'alert' : 'status'}
              className={`text-[10px] font-mono leading-snug ${error ? 'text-neon-red' : 'text-neon-cyan'} ${message ? '' : 'hidden'}`}>
              {message}
            </p>
            <p className={`text-[9px] text-zinc-600 font-mono leading-snug ${message ? 'hidden' : ''}`}>
              {pannable ? 'Drag the photo to reposition it.' : 'PNG, JPG, WebP or GIF, up to 10 MB.'}
            </p>
          </div>

          <input ref={fileRef} type="file" accept={AVATAR_ACCEPT} onChange={onPick} className="hidden" tabIndex={-1} aria-hidden="true" />
          <button
            type={dirty ? 'submit' : 'button'}
            onClick={dirty ? undefined : () => fileRef.current?.click()}
            disabled={!!busy}
            className={`${btn} w-full ${dirty ? 'border-neon-cyan/30 bg-neon-cyan/10 text-neon-cyan hover:bg-neon-cyan/20' : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:bg-zinc-800'}`}
          >
            {busy ? <Loader2 size={11} className="animate-spin" /> : null}
            {dirty ? 'Save' : 'Choose Image'}
          </button>
        </form>
      </dialog>
    </div>
  );
}

export default AccountAvatar;
