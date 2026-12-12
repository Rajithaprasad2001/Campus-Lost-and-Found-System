import { useEffect, useState } from 'react';
import { messageRequest, request, type AdminItemSummary } from '../api';
import { ConfirmDialog } from './ConfirmDialog';

type Props = {
  reportId: string;
  title: string;
  onDone: (message: string) => void;
  onError: (message: string) => void;
  onCancel: () => void;
};

// Admin "Mark as found / returned" for an active LOST report, with an optional
// note and an optional link to a matching FOUND report (which can be closed too).
export function ResolveLostDialog({ reportId, title, onDone, onError, onCancel }: Props) {
  const [note, setNote] = useState('');
  const [foundItems, setFoundItems] = useState<AdminItemSummary[]>([]);
  const [matchedReportId, setMatchedReportId] = useState('');
  const [closeMatched, setCloseMatched] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    request<{ items: AdminItemSummary[] }>('/admin/items?type=found&status=active')
      .then(data => setFoundItems(data.items))
      .catch(() => setFoundItems([]));
  }, []);

  async function confirm() {
    setBusy(true);
    try {
      const body = {
        ...(note.trim() ? { note: note.trim() } : {}),
        ...(matchedReportId ? { matchedReportId, closeMatched } : {})
      };
      onDone(await messageRequest(`/admin/reports/${encodeURIComponent(reportId)}/resolve`, { method: 'POST', body: JSON.stringify(body) }));
    } catch (error) {
      onError((error as Error).message || 'Unable to mark the report as found.');
    } finally {
      setBusy(false);
    }
  }

  return <ConfirmDialog title="Mark as found / returned?" confirmLabel="Mark as found" busy={busy} onCancel={onCancel} onConfirm={() => void confirm()}>
    <div className="resolve-dialog">
      <p>Close the lost report <strong>{title}</strong>. It will be hidden from the public site, and the reporter will see “Marked as found by admin”.</p>
      <label className="claim-action-label">Note (optional)
        <textarea rows={3} maxLength={1000} value={note} onChange={event => setNote(event.target.value)} placeholder="e.g. Returned to the owner at the security desk on Monday." />
        <small>{note.length}/1000 · Shown to the reporter.</small>
      </label>
      <label className="claim-action-label">Matching found report (optional)
        <select value={matchedReportId} onChange={event => setMatchedReportId(event.target.value)}>
          <option value="">No matching found report</option>
          {foundItems.map(item => <option key={item.id} value={item.id}>{item.title} · {item.location.name} · {new Date(item.eventDate).toLocaleDateString()}</option>)}
        </select>
      </label>
      {matchedReportId && <label className="checkbox-row">
        <input type="checkbox" checked={closeMatched} onChange={event => setCloseMatched(event.target.checked)} />
        <span>Also close the matched found report (hides it from the public site and rejects its pending claims).</span>
      </label>}
    </div>
  </ConfirmDialog>;
}
