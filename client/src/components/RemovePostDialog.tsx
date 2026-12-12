import { useState } from 'react';
import { messageRequest } from '../api';
import { ConfirmDialog } from './ConfirmDialog';

type Props = {
  reportId: string;
  title: string;
  activeClaims?: number;
  onDone: (message: string) => void;
  onError: (message: string) => void;
  onCancel: () => void;
};

// Admin "Remove post" confirmation with an optional reason (soft delete; restorable).
export function RemovePostDialog({ reportId, title, activeClaims = 0, onDone, onError, onCancel }: Props) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  async function confirm() {
    setBusy(true);
    try {
      const message = await messageRequest(`/admin/reports/${encodeURIComponent(reportId)}/remove`, {
        method: 'POST', body: JSON.stringify(reason.trim() ? { reason: reason.trim() } : {})
      });
      onDone(message);
    } catch (error) {
      onError((error as Error).message || 'Unable to remove the post.');
    } finally {
      setBusy(false);
    }
  }
  return <ConfirmDialog title="Remove this post?" confirmLabel="Remove post" tone="danger" busy={busy} onCancel={onCancel} onConfirm={() => void confirm()}>
    <p>Remove <strong>{title}</strong>? It will disappear from the public site. Nothing is deleted, and you can restore it later from Items → Removed.</p>
    {activeClaims > 0 && <p className="claim-admin-warning">{activeClaims} active claim(s) will be rejected with the reason “Post removed by admin”. Restoring the post does not reopen them.</p>}
    <label className="claim-action-label">Reason (optional)
      <textarea rows={3} maxLength={500} value={reason} onChange={event => setReason(event.target.value)} placeholder="e.g. duplicate post, inappropriate content, item handed in elsewhere" />
      <small>{reason.length}/500 · Recorded in the item history and shown to the reporter.</small>
    </label>
  </ConfirmDialog>;
}
