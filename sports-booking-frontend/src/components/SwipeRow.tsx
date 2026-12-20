import { useRef, useState, type ReactNode } from 'react';

const ACTIONS_WIDTH = 132;

/** Swipe left (or drag with a mouse) to reveal actions behind a row, like a mail inbox. */
export function SwipeRow({ children, actions, open, onOpenChange }: {
  children: ReactNode;
  actions: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const start = useRef<{ x: number; y: number; base: number } | null>(null);
  const moved = useRef(false);
  const [dx, setDx] = useState<number | null>(null);
  const offset = dx ?? (open ? -ACTIONS_WIDTH : 0);

  return (
    <div className="relative overflow-hidden rounded-xl" data-testid="swipe-row">
      {offset < 0 && (
        <div className="absolute inset-y-0 right-0 flex items-stretch" style={{ width: ACTIONS_WIDTH }}>
          {actions}
        </div>
      )}
      <div
        className={`relative bg-surface rounded-xl touch-pan-y ${dx === null ? 'transition-transform duration-200' : ''}`}
        style={{ transform: `translateX(${offset}px)` }}
        onPointerDown={e => { start.current = { x: e.clientX, y: e.clientY, base: open ? -ACTIONS_WIDTH : 0 }; moved.current = false; }}
        onPointerMove={e => {
          const s = start.current;
          if (!s) return;
          const mx = e.clientX - s.x;
          if (!moved.current && (Math.abs(mx) < 8 || Math.abs(mx) < Math.abs(e.clientY - s.y))) return;
          moved.current = true;
          setDx(Math.max(-ACTIONS_WIDTH - 24, Math.min(0, s.base + mx)));
        }}
        onPointerUp={() => {
          if (moved.current && dx !== null) onOpenChange(dx < -ACTIONS_WIDTH / 2);
          start.current = null; setDx(null);
        }}
        onPointerCancel={() => { start.current = null; setDx(null); }}
        onClickCapture={e => {
          if (moved.current) { e.stopPropagation(); moved.current = false; return; }
          if (open) { e.stopPropagation(); onOpenChange(false); }
        }}
      >
        {children}
      </div>
    </div>
  );
}
