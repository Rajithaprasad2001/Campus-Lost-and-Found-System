import { useEffect, useRef, type ReactNode } from 'react';

type Props = {
  title: string;
  confirmLabel: string;
  tone?: 'default' | 'danger';
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  children?: ReactNode;
};

// Minimal accessible confirmation dialog: focuses the cancel button on open,
// closes on Escape or a backdrop click, and reuses the existing button styles.
export function ConfirmDialog({ title, confirmLabel, tone = 'default', busy = false, onConfirm, onCancel, children }: Props) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    cancelRef.current?.focus();
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !busy) onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onCancel]);

  return <div className="confirm-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !busy) onCancel(); }}>
    <div className="panel confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="confirm-dialog-title">
      <h2 id="confirm-dialog-title">{title}</h2>
      {children}
      <div className="confirm-actions">
        <button ref={cancelRef} type="button" className="button button-ghost" disabled={busy} onClick={onCancel}>Cancel</button>
        <button type="button" className={`button ${tone === 'danger' ? 'button-danger' : ''}`} disabled={busy} onClick={onConfirm}>{busy ? 'Working…' : confirmLabel}</button>
      </div>
    </div>
  </div>;
}
