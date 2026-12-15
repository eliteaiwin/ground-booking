import { useEffect, useState } from 'react';
import { Archive } from 'lucide-react';

/** Archive icon; "Archived" shows on hover (desktop) or tap (phone). */
export function ArchivedIcon({ className = '' }: { className?: string }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => setOpen(false), 2000);
    return () => clearTimeout(t);
  }, [open]);
  return (
    <span className={`relative group inline-flex shrink-0 ${className}`}>
      <button type="button" aria-label="Archived" title="Archived" data-testid="archived-icon"
        onClick={e => { e.stopPropagation(); e.preventDefault(); setOpen(o => !o); }}
        className="inline-flex items-center justify-center w-6 h-6 rounded-md bg-gray-200 text-gray-700">
        <Archive size={14} />
      </button>
      <span role="tooltip" className={`absolute left-1/2 -translate-x-1/2 top-full mt-1 z-20 whitespace-nowrap rounded bg-gray-800 px-2 py-0.5 text-[11px] text-white pointer-events-none ${open ? 'block' : 'hidden group-hover:block'}`}>
        Archived
      </span>
    </span>
  );
}
