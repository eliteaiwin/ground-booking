import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';

/** In-app replacements for window.alert / confirm / prompt: one modal style and bottom toasts on every device. */
type ConfirmOptions = {
  title?: string;
  message?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
};
type PromptOptions = ConfirmOptions & { defaultValue?: string; placeholder?: string };
type ChooseOptions = ConfirmOptions & { options: { label: string; value: string; danger?: boolean }[] };
type Modal =
  | { kind: 'confirm'; opts: ConfirmOptions; resolve: (v: boolean) => void }
  | { kind: 'choose'; opts: ChooseOptions; resolve: (v: string | null) => void }
  | { kind: 'prompt'; opts: PromptOptions; resolve: (v: string | null) => void };
type Toast = { id: number; text: string };

let pushModal: ((m: Modal) => void) | null = null;
let pushToast: ((t: Toast) => void) | null = null;
let toastSeq = 0;

const asOpts = <T extends ConfirmOptions>(o: string | T): T => (typeof o === 'string' ? { message: o } as T : o);

export function appConfirm(opts: string | ConfirmOptions): Promise<boolean> {
  return new Promise(resolve => {
    if (!pushModal) { resolve(false); return; }
    pushModal({ kind: 'confirm', opts: asOpts(opts), resolve });
  });
}

export function appPrompt(opts: string | PromptOptions, defaultValue?: string): Promise<string | null> {
  return new Promise(resolve => {
    if (!pushModal) { resolve(null); return; }
    const o = asOpts<PromptOptions>(opts);
    pushModal({ kind: 'prompt', opts: { defaultValue, ...o }, resolve });
  });
}

/** A dialog with several answers (e.g. Charge / Waive); resolves to the chosen value, or null on Cancel. */
export function appChoose(opts: ChooseOptions): Promise<string | null> {
  return new Promise(resolve => {
    if (!pushModal) { resolve(null); return; }
    pushModal({ kind: 'choose', opts, resolve });
  });
}

/** Short message at the bottom of the screen that fades after a few seconds. */
export function notify(text: unknown) {
  const msg = text instanceof Error ? text.message : String(text ?? '');
  if (msg) pushToast?.({ id: ++toastSeq, text: msg });
}

export function DialogHost() {
  const [modals, setModals] = useState<Modal[]>([]);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [value, setValue] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    pushModal = m => setModals(q => [...q, m]);
    pushToast = t => {
      setToasts(q => [...q.slice(-2), t]);
      setTimeout(() => setToasts(q => q.filter(x => x.id !== t.id)), 3000);
    };
    return () => { pushModal = null; pushToast = null; };
  }, []);

  const current = modals[0];
  useEffect(() => {
    if (!current) return;
    if (current.kind === 'prompt') {
      setValue(current.opts.defaultValue ?? '');
      setTimeout(() => inputRef.current?.focus(), 0);
    } else {
      setTimeout(() => confirmRef.current?.focus(), 0);
    }
  }, [current]);

  const close = (ok: boolean) => {
    if (!current) return;
    if (current.kind === 'confirm') current.resolve(ok);
    else if (current.kind === 'choose') current.resolve(null);
    else current.resolve(ok ? value : null);
    setModals(q => q.slice(1));
  };

  useEffect(() => {
    if (!current) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close(false); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  const o = current?.opts;
  const danger = o?.danger ?? /delete|remove|cancel|reject|leave|quit|log off|block/i.test(`${o?.confirmLabel ?? ''} ${o?.title ?? ''} ${typeof o?.message === 'string' ? o.message.slice(0, 40) : ''}`);
  return (
    <>
      {current && o && (
        <div className="fixed inset-0 z-[100] bg-scrim/50 flex items-center justify-center p-4" data-testid="app-dialog"
          onClick={() => close(false)}>
          <div role="dialog" aria-modal="true" className="bg-surface rounded-xl shadow-xl w-full max-w-sm p-5 space-y-3"
            onClick={e => e.stopPropagation()}>
            {o.title && <h3 className="font-semibold text-text text-base">{o.title}</h3>}
            {o.message && <div className="text-sm text-text whitespace-pre-line">{o.message}</div>}
            {current.kind === 'prompt' && (
              <input ref={inputRef} value={value} onChange={e => setValue(e.target.value)} placeholder={current.opts.placeholder}
                onKeyDown={e => { if (e.key === 'Enter') close(true); }} data-testid="app-dialog-input"
                className="w-full border rounded-md px-3 py-2 text-sm" />
            )}
            {current.kind === 'choose' ? (
              <div className="flex flex-wrap justify-end gap-2 pt-1">
                <Button variant="outline" size="sm" onClick={() => close(false)} data-testid="app-dialog-cancel">
                  {o.cancelLabel || 'Cancel'}
                </Button>
                {current.opts.options.map(opt => (
                  <Button key={opt.value} size="sm" data-testid={`app-dialog-choice-${opt.value}`}
                    className={opt.danger ? 'bg-danger hover:bg-danger/90 text-on-danger' : 'bg-primary hover:bg-primary/90 text-on-danger'}
                    onClick={() => { current.resolve(opt.value); setModals(q => q.slice(1)); }}>
                    {opt.label}
                  </Button>
                ))}
              </div>
            ) : (
            <div className="flex justify-end gap-2 pt-1">
              <Button variant="outline" size="sm" onClick={() => close(false)} data-testid="app-dialog-cancel">
                {o.cancelLabel || 'Cancel'}
              </Button>
              <Button ref={confirmRef} size="sm" onClick={() => close(true)} data-testid="app-dialog-ok"
                className={danger ? 'bg-danger hover:bg-danger/90 text-on-danger' : 'bg-primary hover:bg-primary/90 text-on-danger'}>
                {o.confirmLabel || 'OK'}
              </Button>
            </div>
            )}
          </div>
        </div>
      )}
      <div className="fixed bottom-4 inset-x-0 z-[110] flex flex-col items-center gap-2 pointer-events-none px-4">
        {toasts.map(t => (
          <div key={t.id} data-testid="app-toast" role="status"
            className="pointer-events-auto bg-text/90 text-on-hero text-sm rounded-lg px-4 py-2 shadow-lg max-w-md text-center animate-in fade-in">
            {t.text}
          </div>
        ))}
      </div>
    </>
  );
}
