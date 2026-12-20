import { useState, useEffect, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useAuth } from '../context/AuthContext';
import { DAY_COLORS } from '../lib/slots';
import { api, backendUrl } from '../services/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import PlayerProfileDialog from '@/components/PlayerProfileDialog';
import { MessageBubble, SMILEYS, type DiscussionMessage, type Member } from './Discussion';
import { ArrowLeft, Send, Smile, Paperclip, X, Reply, FileText, Download, ZoomIn, ZoomOut, ChevronLeft, ChevronRight, Trash2, Video, ExternalLink, Image as ImageIcon } from 'lucide-react';
import { notify, appConfirm } from '@/lib/dialogs';

interface Room {
  ground_id: number; ground_name: string; slot: string; slot_label: string; weekday: number;
  unread: number; last_message: string; last_at: string;
}
interface ChatFile {
  id: number; media_type: string; file_path: string; file_name: string; file_size: number;
  caption: string; user_id: number; user_name: string; created_at: string;
}
type Tab = 'chat' | 'media' | 'docs';

const DOC_ACCEPT = '.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.rtf,.odt,.ods,.zip';

const fileSize = (b: number) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const when = (s: string) => {
  const d = new Date(/Z|[+-]\d\d:?\d\d$/.test(s) ? s : `${s.replace(' ', 'T')}Z`);
  return isNaN(d.getTime()) ? s : d.toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
};
const downloadUrl = (f: { file_path: string }) => backendUrl(`${f.file_path}?download=1`);

/** Full-screen photo/video viewer: swipe or arrows to move, pinch / wheel / buttons / double-tap to zoom, drag to pan. */
function Viewer({ files, index, onIndex, onClose, canDelete, onDelete }: {
  files: ChatFile[]; index: number; onIndex: (i: number) => void; onClose: () => void;
  canDelete: (f: ChatFile) => boolean; onDelete: (f: ChatFile) => void;
}) {
  const f = files[index];
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number; px: number; py: number } | null>(null);
  const pinch = useRef<{ dist: number; zoom: number } | null>(null);
  const swipe = useRef<number | null>(null);
  const clampZoom = (z: number) => Math.min(5, Math.max(1, z));
  const go = (d: number) => { const i = index + d; if (i >= 0 && i < files.length) onIndex(i); };
  useEffect(() => { setZoom(1); setPan({ x: 0, y: 0 }); }, [index]);
  useEffect(() => { if (zoom === 1) setPan({ x: 0, y: 0 }); }, [zoom]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowLeft') go(-1);
      else if (e.key === 'ArrowRight') go(1);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });
  if (!f) return null;
  const src = backendUrl(f.file_path);
  return createPortal(
    <div className="fixed inset-0 z-[60] bg-scrim flex flex-col select-none" data-testid="media-viewer">
      <div className="flex items-center gap-1 p-2 text-on-hero" style={{ paddingTop: 'calc(var(--sat, 0px) + 8px)' }}>
        <button type="button" onClick={onClose} className="p-2 rounded hover:bg-on-hero/10" aria-label="Close" data-testid="viewer-close"><X size={20} /></button>
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold truncate">{f.user_name}</p>
          <p className="text-[11px] text-on-hero/70">{when(f.created_at)} · {index + 1} of {files.length}</p>
        </div>
        {f.media_type === 'photo' && (
          <>
            <button type="button" onClick={() => setZoom(z => clampZoom(z - 0.5))} className="p-2 rounded hover:bg-on-hero/10" aria-label="Zoom out" data-testid="viewer-zoom-out"><ZoomOut size={20} /></button>
            <button type="button" onClick={() => setZoom(z => clampZoom(z + 0.5))} className="p-2 rounded hover:bg-on-hero/10" aria-label="Zoom in" data-testid="viewer-zoom-in"><ZoomIn size={20} /></button>
          </>
        )}
        <a href={downloadUrl(f)} download={f.file_name} className="p-2 rounded hover:bg-on-hero/10" aria-label="Save" data-testid="viewer-save"><Download size={20} /></a>
        {canDelete(f) && (
          <button type="button" onClick={() => onDelete(f)} className="p-2 rounded hover:bg-on-hero/10 text-danger" aria-label="Delete" data-testid="viewer-delete"><Trash2 size={20} /></button>
        )}
      </div>
      <div className="relative flex-1 overflow-hidden flex items-center justify-center touch-none"
        onWheel={e => f.media_type === 'photo' && setZoom(z => clampZoom(z - e.deltaY * 0.003))}
        onDoubleClick={() => f.media_type === 'photo' && setZoom(z => (z > 1 ? 1 : 2.5))}
        onPointerDown={e => { if (zoom > 1 && !(e.target as HTMLElement).closest('button')) { e.currentTarget.setPointerCapture(e.pointerId); drag.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y }; } }}
        onPointerMove={e => { const d = drag.current; if (d) setPan({ x: d.px + (e.clientX - d.x) / zoom, y: d.py + (e.clientY - d.y) / zoom }); }}
        onPointerUp={() => { drag.current = null; }}
        onTouchStart={e => { if (e.touches.length === 1 && zoom === 1) swipe.current = e.touches[0].clientX; }}
        onTouchMove={e => {
          if (e.touches.length !== 2 || f.media_type !== 'photo') { pinch.current = null; return; }
          swipe.current = null;
          const dist = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
          if (pinch.current) setZoom(clampZoom(pinch.current.zoom * dist / pinch.current.dist));
          else pinch.current = { dist, zoom };
        }}
        onTouchEnd={e => {
          pinch.current = null;
          if (swipe.current !== null && zoom === 1) {
            const dx = e.changedTouches[0].clientX - swipe.current;
            if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1);
          }
          swipe.current = null;
        }}>
        {f.media_type === 'video'
          ? <video key={f.id} src={src} controls className="max-h-full max-w-full" />
          : <img key={f.id} src={src} alt={f.caption || 'Photo'} draggable={false} data-testid="viewer-image"
              className="max-h-full max-w-full object-contain transition-transform duration-75"
              style={{ transform: `scale(${zoom}) translate(${pan.x}px, ${pan.y}px)`, cursor: zoom > 1 ? 'grab' : 'zoom-in' }} />}
        {index > 0 && (
          <button type="button" onClick={() => go(-1)} className="absolute left-2 top-1/2 -translate-y-1/2 p-2 rounded-full bg-scrim/50 text-on-hero" aria-label="Previous" data-testid="viewer-prev"><ChevronLeft size={24} /></button>
        )}
        {index < files.length - 1 && (
          <button type="button" onClick={() => go(1)} className="absolute right-2 top-1/2 -translate-y-1/2 p-2 rounded-full bg-scrim/50 text-on-hero" aria-label="Next" data-testid="viewer-next"><ChevronRight size={24} /></button>
        )}
      </div>
      {f.caption && <p className="p-3 text-sm text-on-hero/90 text-center">{f.caption}</p>}
    </div>,
    document.body,
  );
}

export default function ChatPage({ onBack, gameId }: { onBack: () => void; gameId?: number | null }) {
  const { user, isAdmin, isModerator } = useAuth();
  const [rooms, setRooms] = useState<Room[] | null>(null);
  const [groundId, setGroundId] = useState<number | null>(null);
  const [slot, setSlot] = useState<string | null>(null);
  const [adminServer, setAdminServer] = useState(false);
  const [tab, setTab] = useState<Tab>('chat');
  const [messages, setMessages] = useState<DiscussionMessage[]>([]);
  const [limit, setLimit] = useState(100);
  const [members, setMembers] = useState<Member[]>([]);
  const [files, setFiles] = useState<ChatFile[]>([]);
  const [viewer, setViewer] = useState<number | null>(null);
  const [newMessage, setNewMessage] = useState('');
  const [attachFile, setAttachFile] = useState<File | null>(null);
  const [replyTo, setReplyTo] = useState<{ id: number; name: string } | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [showSmileys, setShowSmileys] = useState(false);
  const [profileUserId, setProfileUserId] = useState<number | null>(null);
  const [showRange, setShowRange] = useState(false);
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const [rangeFrom, setRangeFrom] = useState(today);
  const [rangeTo, setRangeTo] = useState(today);
  const attachRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const lastTop = useRef(0);
  const canModerate = isAdmin || isModerator;
  const canAdmin = isAdmin && adminServer;

  const roomRef = useRef<{ gid: number; slot: string } | null>(null);
  roomRef.current = groundId && slot ? { gid: groundId, slot } : null;
  const sameRoom = (r: { gid: number; slot: string }) => roomRef.current?.gid === r.gid && roomRef.current?.slot === r.slot;

  useEffect(() => {
    api.getChatGroups(gameId ?? undefined).then((r: { rooms: Room[]; default: { ground_id: number; slot: string } | null; is_admin: boolean }) => {
      setRooms(r.rooms);
      setAdminServer(r.is_admin);
      setGroundId(r.default?.ground_id ?? null);
      setSlot(r.default?.slot ?? null);
    }).catch(e => { setRooms([]); setError(e instanceof Error ? e.message : 'Could not load chats'); });
  }, [gameId]);

  const loadMessages = async (lim = limit) => {
    const r = roomRef.current;
    if (!r) return;
    try {
      const msgs: DiscussionMessage[] = await api.getGroupMessages(r.gid, r.slot, lim);
      if (!sameRoom(r)) return;
      setMessages(msgs);
      const top = msgs[0]?.id || 0;
      if (top !== lastTop.current) {
        lastTop.current = top;
        api.markChatRead(r.gid, r.slot).catch(() => {});
        setRooms(rs => rs && rs.map(x => (x.ground_id === r.gid && x.slot === r.slot ? { ...x, unread: 0 } : x)));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load messages');
    }
  };
  const loadFiles = (t: Tab) => {
    const r = roomRef.current;
    if (!r || t === 'chat') return;
    api.getGroupFiles(r.gid, r.slot, t === 'docs' ? 'doc' : 'media')
      .then(f => { if (sameRoom(r)) setFiles(f); }).catch(() => setFiles([]));
  };

  useEffect(() => {
    if (!groundId || !slot) return;
    lastTop.current = 0;
    setMessages([]);
    setFiles([]);
    setLimit(100);
    loadMessages(100);
    api.getGroupMembers(groundId, slot).then(setMembers).catch(() => setMembers([]));
    const t = setInterval(() => loadMessages(), 10000);
    return () => clearInterval(t);
  }, [groundId, slot]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { loadFiles(tab); }, [groundId, slot, tab]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (tab === 'chat') endRef.current?.scrollIntoView({ block: 'end' }); }, [messages[0]?.id, tab]); // eslint-disable-line react-hooks/exhaustive-deps

  const grounds = (rooms || []).reduce<{ id: number; name: string; unread: number }[]>((acc, r) => {
    const g = acc.find(x => x.id === r.ground_id);
    if (g) g.unread += r.unread; else acc.push({ id: r.ground_id, name: r.ground_name, unread: r.unread });
    return acc;
  }, []);
  const groundSlots = (rooms || []).filter(r => r.ground_id === groundId);
  const currentRoom = groundSlots.find(r => r.slot === slot);
  const pickGround = (gid: number) => {
    setGroundId(gid);
    setSlot((rooms || []).find(r => r.ground_id === gid)?.slot ?? null);
  };

  const mentionQuery = /(?:^|\s)@([^\s@]*)$/.exec(newMessage)?.[1];
  const mentionOptions = mentionQuery === undefined ? [] : members
    .filter(m => m.id !== user?.id && m.name.toLowerCase().includes(mentionQuery.toLowerCase()))
    .slice(0, 6);
  const pickMention = (m: Member) => {
    setNewMessage(t => t.replace(/@([^\s@]*)$/, `@${m.name} `));
    inputRef.current?.focus();
  };

  const send = async () => {
    if (!groundId || !slot || sending) return;
    const text = newMessage.trim();
    if (!text && !attachFile) return;
    const ids = members.filter(m => text.includes(`@${m.name}`)).map(m => m.id);
    setSending(true);
    setError('');
    try {
      if (attachFile) await api.postGroupFile(groundId, slot, attachFile, text, replyTo?.id, ids);
      else await api.postGroupMessage(groundId, slot, text, replyTo?.id, ids);
      setNewMessage('');
      setAttachFile(null);
      if (attachRef.current) attachRef.current.value = '';
      setReplyTo(null);
      await loadMessages();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not send');
    } finally {
      setSending(false);
    }
  };

  const react = async (tt: string, ti: number, emoji: string) => {
    await api.toggleReaction(tt, ti, emoji).catch(() => {});
    loadMessages();
  };
  const deleteMessage = async (id: number) => {
    if (!await appConfirm('Delete this message for everyone?')) return;
    await api.deleteDiscussionMessage(id).catch(e => setError(e.message));
    { loadMessages(); loadFiles(tab); }
  };
  const deleteFile = async (f: ChatFile) => {
    if (!await appConfirm(`Delete this ${f.media_type === 'doc' ? 'document' : f.media_type} for everyone?`)) return;
    await api.deleteMedia(f.id).catch(e => setError(e.message));
    setViewer(null);
    { loadMessages(); loadFiles(tab); }
  };
  const deleteRange = async () => {
    if (!groundId || !slot) return;
    const name = `${currentRoom?.ground_name} · ${currentRoom?.slot_label}`;
    if (!await appConfirm(`Permanently delete every message, photo and document in ${name} from ${rangeFrom} to ${rangeTo}?`)) return;
    try {
      const r = await api.deleteChatRange(groundId, slot, rangeFrom, rangeTo);
      notify(`Deleted ${r.deleted_messages} messages and ${r.deleted_media} files.`);
      setShowRange(false);
      loadMessages();
      loadFiles(tab);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Delete failed');
    }
  };

  // The chat fills exactly the space left under any banner/top nav and above the tab bar, so the composer
  // always stays on screen (B9).
  const rootRef = useRef<HTMLDivElement>(null);
  const [boxHeight, setBoxHeight] = useState('100dvh');
  useLayoutEffect(() => {
    const fit = () => {
      const el = rootRef.current;
      if (!el) return;
      const top = Math.max(0, el.getBoundingClientRect().top + window.scrollY);
      const bar = document.querySelector<HTMLElement>('[data-testid="tabbar"]');
      const bottom = bar && getComputedStyle(bar).display !== 'none' ? bar.offsetHeight : 0;
      setBoxHeight(`calc(100dvh - ${Math.round(top + bottom)}px)`);
    };
    fit();
    window.addEventListener('resize', fit);
    const t = window.setTimeout(fit, 300);
    return () => { window.removeEventListener('resize', fit); window.clearTimeout(t); };
  }, []);

  const canDeleteFile = (f: ChatFile) => f.user_id === user?.id || canModerate;
  const visual = files.filter(f => f.media_type !== 'doc');

  return (
    <div ref={rootRef} style={{ height: boxHeight }} className="flex flex-col overflow-hidden bg-bg" data-testid="chat-page">
      <header className="sticky top-0 z-10 bg-surface border-b shadow-sm" style={{ paddingTop: 'var(--sat, 0px)' }}>
        <div className="flex items-center gap-1.5 px-2 py-1.5">
          <button type="button" onClick={onBack} className="shrink-0 p-1 rounded hover:bg-surface-2" aria-label="Back"><ArrowLeft size={20} /></button>
          <div className="flex-1 min-w-0 flex items-center gap-2">
            {grounds.length > 1 ? (
              <select value={groundId ?? ''} onChange={e => pickGround(Number(e.target.value))} data-testid="chat-group" aria-label="Chat ground"
                className="flex-1 min-w-0 text-sm font-semibold text-primary bg-transparent truncate">
                {grounds.map(g => <option key={g.id} value={g.id}>{g.name}{g.unread ? ` (${g.unread} new)` : ''}</option>)}
              </select>
            ) : grounds[0] ? <p className="flex-1 min-w-0 text-sm font-semibold text-primary truncate" data-testid="chat-group-name">{grounds[0].name}</p>
              : <h1 className="flex-1 font-bold text-text">Chat</h1>}
            {groundSlots.length > 0 && (
              <select value={slot ?? ''} onChange={e => setSlot(e.target.value)} data-testid="chat-slot" aria-label="Chat slot"
                className={`shrink-0 text-xs font-medium rounded-md border pl-1 pr-0 py-0.5 ${DAY_COLORS[currentRoom?.weekday ?? 0]}`}>
                {groundSlots.map(r => <option key={r.slot} value={r.slot} className={DAY_COLORS[r.weekday]}>{r.slot_label}{r.unread ? ` (${r.unread} new)` : ''}</option>)}
              </select>
            )}
          </div>
          {canAdmin && groundId && (
            <button type="button" onClick={() => setShowRange(s => !s)} className="p-1.5 rounded hover:bg-danger-soft text-danger" aria-label="Delete chats by date" data-testid="chat-delete-range">
              <Trash2 size={18} />
            </button>
          )}
        </div>
        {showRange && (
          <div className="px-3 pb-2 flex flex-wrap items-end gap-2 text-xs" data-testid="range-panel">
            <label className="flex flex-col">From<input type="date" value={rangeFrom} max={rangeTo} onChange={e => setRangeFrom(e.target.value)} className="border rounded px-1 py-0.5" data-testid="range-from" /></label>
            <label className="flex flex-col">To<input type="date" value={rangeTo} min={rangeFrom} onChange={e => setRangeTo(e.target.value)} className="border rounded px-1 py-0.5" data-testid="range-to" /></label>
            <Button size="sm" className="bg-danger hover:bg-danger/90 h-7" onClick={deleteRange} data-testid="range-delete">Delete</Button>
            <span className="text-muted w-full">Deletes all messages, photos and documents in this group between these dates.</span>
          </div>
        )}
        <div className="flex border-t">
          {(['chat', 'media', 'docs'] as Tab[]).map(t => (
            <button key={t} type="button" onClick={() => setTab(t)} data-testid={`chat-tab-${t}`}
              className={`flex-1 py-2 text-sm font-semibold border-b-2 ${tab === t ? 'border-primary text-primary' : 'border-transparent text-muted'}`}>
              {t === 'chat' ? 'Chat' : t === 'media' ? 'Media' : 'Docs'}
            </button>
          ))}
        </div>
      </header>

      {error && <p className="px-3 py-1 text-xs text-danger bg-danger-soft">{error}</p>}
      {rooms && rooms.length === 0 && (
        <p className="p-6 text-center text-sm text-muted">You'll see a chat here for each game slot you play in (e.g. Wed 8:00 – 9:30 PM).</p>
      )}

      {tab === 'chat' && groundId && slot && (
        <>
          <div className="flex-1 min-h-0 overflow-y-auto px-3 py-2 space-y-2" data-testid="chat-messages">
            {messages.length >= limit && (
              <button type="button" className="w-full text-xs text-primary py-1" data-testid="chat-load-earlier"
                onClick={() => { const l = limit + 100; setLimit(l); loadMessages(l); }}>Load earlier messages</button>
            )}
            {messages.length === 0 ? (
              <p className="text-center text-muted text-sm py-10">No messages yet. Say hello!</p>
            ) : [...messages].reverse().map(m => (
              <MessageBubble key={m.id} msg={m} userId={user?.id || 0} onReact={react} onReply={(id, name) => setReplyTo({ id, name })}
                onDelete={deleteMessage} onOpenProfile={setProfileUserId} canModerate={canModerate} members={members}
                onToggleGallery={() => {}} />
            ))}
            <div ref={endRef} />
          </div>
          <div className="bg-surface border-t p-2" style={{ paddingBottom: 'calc(var(--sab, 0px) + 8px)' }}>
            {replyTo && (
              <div className="flex items-center gap-2 mb-1 px-2 py-1 bg-success-soft rounded text-xs text-primary">
                <Reply size={12} /><span>Replying to {replyTo.name}</span>
                <button type="button" onClick={() => setReplyTo(null)} className="ml-auto"><X size={12} /></button>
              </div>
            )}
            {attachFile && (
              <div className="mb-1 px-2 py-1.5 bg-bg border rounded text-xs flex items-center gap-2" data-testid="chat-attachment">
                {attachFile.type.startsWith('image/') ? <ImageIcon size={12} /> : attachFile.type.startsWith('video/') ? <Video size={12} /> : <FileText size={12} />}
                <span className="truncate flex-1">{attachFile.name}</span>
                <button type="button" onClick={() => { setAttachFile(null); if (attachRef.current) attachRef.current.value = ''; }} aria-label="Remove attachment"><X size={12} /></button>
              </div>
            )}
            <div className="relative flex gap-1.5 items-center">
              {mentionOptions.length > 0 && (
                <div className="absolute bottom-full left-0 right-0 mb-1 bg-surface border rounded-lg shadow-lg z-20 max-h-48 overflow-y-auto" data-testid="mention-list">
                  {mentionOptions.map(m => (
                    <button key={m.id} type="button" onMouseDown={e => e.preventDefault()} onClick={() => pickMention(m)}
                      className="block w-full text-left px-3 py-2 text-sm hover:bg-success-soft">@{m.name}</button>
                  ))}
                </div>
              )}
              {showSmileys && (
                <div className="absolute bottom-full left-0 mb-1 bg-surface border rounded-lg shadow-lg p-2 grid grid-cols-9 gap-0.5 z-20 w-full max-w-xs">
                  {SMILEYS.map(e => (
                    <button key={e} type="button" className="text-xl hover:bg-surface-2 rounded p-0.5"
                      onClick={() => { setNewMessage(t => t + e); setShowSmileys(false); inputRef.current?.focus(); }}>{e}</button>
                  ))}
                </div>
              )}
              <button type="button" onClick={() => setShowSmileys(s => !s)} className="p-1.5 text-muted hover:text-primary" aria-label="Smileys"><Smile size={18} /></button>
              <button type="button" onClick={() => attachRef.current?.click()} className="p-1.5 text-muted hover:text-primary" aria-label="Attach photo, video or document" data-testid="attach-button"><Paperclip size={18} /></button>
              <input ref={attachRef} type="file" accept={`image/*,video/*,${DOC_ACCEPT}`} className="hidden" data-testid="attach-input"
                onChange={e => { const f = e.target.files?.[0]; if (f) setAttachFile(f); }} />
              <Input ref={inputRef} value={newMessage} onChange={e => setNewMessage(e.target.value)} disabled={sending}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    if (mentionOptions.length > 0) pickMention(mentionOptions[0]); else send();
                  }
                }}
                placeholder="Type a message... (@ to tag)" className="text-sm h-9" data-testid="chat-input" />
              <Button size="sm" onClick={send} disabled={(!newMessage.trim() && !attachFile) || sending} className="h-9 px-3" data-testid="chat-send"><Send size={14} /></Button>
            </div>
          </div>
        </>
      )}

      {tab === 'media' && groundId && (
        <div className="flex-1 overflow-y-auto p-2" data-testid="chat-media-tab">
          {visual.length === 0 ? <p className="text-center text-muted text-sm py-10">No photos or videos shared yet.</p> : (
            <div className="grid grid-cols-3 sm:grid-cols-4 gap-1">
              {visual.map((f, i) => (
                <button key={f.id} type="button" onClick={() => setViewer(i)} className="relative aspect-square bg-surface-2 overflow-hidden" data-testid="media-thumb">
                  {f.media_type === 'photo'
                    ? <img src={backendUrl(f.file_path)} alt={f.caption || 'Photo'} loading="lazy" className="w-full h-full object-cover" />
                    : <div className="w-full h-full bg-text flex items-center justify-center"><Video size={28} className="text-on-hero" /></div>}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === 'docs' && groundId && (
        <div className="flex-1 overflow-y-auto p-2 space-y-1.5" data-testid="chat-docs-tab">
          {files.filter(f => f.media_type === 'doc').length === 0 ? <p className="text-center text-muted text-sm py-10">No documents shared yet. Use the paperclip in Chat to share one.</p> :
            files.filter(f => f.media_type === 'doc').map(f => (
              <div key={f.id} className="flex items-center gap-3 bg-surface border rounded-lg p-2.5" data-testid="doc-row">
                <FileText size={28} className="text-danger shrink-0" />
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium truncate">{f.file_name}</p>
                  <p className="text-[11px] text-muted">{fileSize(f.file_size)} · {f.user_name} · {when(f.created_at)}</p>
                </div>
                <a href={backendUrl(f.file_path)} target="_blank" rel="noreferrer" className="p-1.5 text-muted hover:text-primary" aria-label="Open"><ExternalLink size={18} /></a>
                <a href={downloadUrl(f)} download={f.file_name} className="p-1.5 text-muted hover:text-primary" aria-label="Save" data-testid="doc-save"><Download size={18} /></a>
                {canDeleteFile(f) && (
                  <button type="button" onClick={() => deleteFile(f)} className="p-1.5 text-muted hover:text-danger" aria-label="Delete"><Trash2 size={16} /></button>
                )}
              </div>
            ))}
        </div>
      )}

      {viewer !== null && (
        <Viewer files={visual} index={viewer} onIndex={setViewer} onClose={() => setViewer(null)} canDelete={canDeleteFile} onDelete={deleteFile} />
      )}
      {profileUserId && <PlayerProfileDialog userId={profileUserId} onClose={() => setProfileUserId(null)} />}
    </div>
  );
}
