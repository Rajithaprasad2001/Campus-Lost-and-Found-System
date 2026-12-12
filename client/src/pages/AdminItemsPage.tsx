import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Archive, CheckCircle2, ChevronRight, History, RefreshCcw, RotateCcw, Trash2 } from 'lucide-react';
import { apiImage, messageRequest, request, type AdminItemDetail, type AdminItemSummary, type ClaimAuditEvent, type ItemState, type ItemStatusFilter, type ItemTypeFilter } from '../api';
import { Badge, Banner, PageHeading } from '../components/Layout';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { RemovePostDialog } from '../components/RemovePostDialog';
import { ResolveLostDialog } from '../components/ResolveLostDialog';

type Counts = Record<ItemStatusFilter, number>;
const statusFilters: Array<[ItemStatusFilter, string]> = [['all', 'All'], ['active', 'Active'], ['resolved', 'Resolved'], ['removed', 'Removed']];
const typeFilters: Array<[ItemTypeFilter, string]> = [['all', 'Lost & Found'], ['lost', 'Lost'], ['found', 'Found']];
const when = (value: string | null | undefined) => value ? new Date(value).toLocaleString() : '—';
const stateLabel: Record<ItemState, string> = { active: 'active', resolved: 'resolved', removed: 'removed' };
const stateClass: Record<ItemState, string> = { active: 'status-approved', resolved: 'status-closed', removed: 'status-removed' };

export function ItemStateBadge({ state }: { state: ItemState | null }) {
  if (!state) return null;
  return <span className={`status ${stateClass[state]}`}>{stateLabel[state]}</span>;
}

function describeEvent(event: ClaimAuditEvent) {
  const action = event.action.replace(/^REPORT_|^CLAIM_/, '').replace(/_/g, ' ').toLowerCase();
  const reason = event.metadata?.reason ? ` · “${event.metadata.reason}”` : '';
  return `${action} · ${event.actor.fullName} · ${when(event.occurredAt)}${reason}`;
}

// Admin view of every item, including those hidden from the public site
// (claimed/resolved or removed), with the item's full history.
export function AdminItemsPage() {
  const [status, setStatus] = useState<ItemStatusFilter>('all');
  const [type, setType] = useState<ItemTypeFilter>('all');
  const [items, setItems] = useState<AdminItemSummary[]>([]);
  const [counts, setCounts] = useState<Counts>({ all: 0, active: 0, resolved: 0, removed: 0 });
  const [selected, setSelected] = useState<AdminItemDetail | null>(null);
  const [auditTrail, setAuditTrail] = useState<ClaimAuditEvent[]>([]);
  const [itemEvents, setItemEvents] = useState<ClaimAuditEvent[]>([]);
  const [dialog, setDialog] = useState<'remove' | 'restore' | 'resolve' | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await request<{ items: AdminItemSummary[]; counts: Counts }>(`/admin/items?status=${status}&type=${type}`);
      setItems(data.items);
      setCounts(data.counts);
    } catch (reason) {
      setError((reason as Error).message || 'Unable to load items.');
    } finally {
      setLoading(false);
    }
  }, [status, type]);

  useEffect(() => { void load(); }, [load]);

  async function selectItem(id: string) {
    setDetailLoading(true);
    setError('');
    try {
      const data = await request<{ item: AdminItemDetail; auditTrail: ClaimAuditEvent[]; itemEvents: ClaimAuditEvent[] }>(`/admin/items/${encodeURIComponent(id)}`);
      setSelected(data.item);
      setAuditTrail(data.auditTrail);
      setItemEvents(data.itemEvents);
    } catch (reason) {
      setError((reason as Error).message || 'Unable to load item history.');
    } finally {
      setDetailLoading(false);
    }
  }

  async function afterAction(message: string) {
    setDialog(null);
    setInfo(message);
    await load();
    if (selected) await selectItem(selected.id);
  }

  async function restore() {
    if (!selected) return;
    setBusy(true);
    setError('');
    try {
      await afterAction(await messageRequest(`/admin/reports/${encodeURIComponent(selected.id)}/restore`, { method: 'POST', body: '{}' }));
    } catch (reason) {
      setError((reason as Error).message || 'Unable to restore the post.');
      setDialog(null);
    } finally {
      setBusy(false);
    }
  }

  const activeClaims = selected?.claims.filter(claim => claim.status === 'PENDING' || claim.status === 'VERIFIED').length ?? 0;
  const hasApprovedClaim = selected?.claims.some(claim => claim.status === 'APPROVED') ?? false;

  return <section className="shell content-page claims-admin-page">
    <div className="heading-row">
      <PageHeading eyebrow="CAMPUS SECURITY" title="Items" subtitle="Resolved and removed items are hidden from the public site but never deleted. Review every item and its full history here." />
      <button className="button button-ghost" onClick={() => void load()} disabled={loading}><RefreshCcw size={17}/> Refresh</button>
    </div>
    {error && <Banner tone="error">{error}</Banner>}
    {info && <Banner tone="success">{info}</Banner>}
    <div className="admin-items-filters">
      <div className="uni-tabs" role="tablist" aria-label="Filter by type">
        {typeFilters.map(([value, label]) => <button key={value} type="button" role="tab" aria-selected={type === value} className={type === value ? 'active' : ''} onClick={() => { setType(value); setSelected(null); }}>{label}</button>)}
      </div>
      <div className="uni-tabs" role="tablist" aria-label="Filter by status">
        {statusFilters.map(([value, label]) => <button key={value} type="button" role="tab" aria-selected={status === value} className={status === value ? 'active' : ''} title={value === 'resolved' ? 'Claimed found items and lost items marked as found / returned' : undefined} onClick={() => { setStatus(value); setSelected(null); }}>{label} ({counts[value]})</button>)}
      </div>
    </div>
    <div className="claims-admin-grid">
      <div className="panel claims-queue-panel">
        <div className="panel-heading"><h2>Items</h2><span className="status status-pending">{items.length} shown</span></div>
        {loading ? <p>Loading items...</p> : items.length === 0 ? <div className="small-empty"><Archive size={34}/><h3>No items</h3><p>No items match this filter.</p></div> : items.map(item => <button type="button" key={item.id} className={`admin-list-row ${selected?.id === item.id ? 'admin-row-selected' : ''}`} onClick={() => void selectItem(item.id)}>
          <span className="admin-list-glyph">{item.state === 'resolved' ? '✓' : item.state === 'removed' ? '×' : '•'}</span>
          <span className="admin-list-text"><strong>{item.title}</strong><small>{item.reportType.toLowerCase()} · {item.state} · {item._count.claims} claim{item._count.claims === 1 ? '' : 's'} · {item.location.name}</small></span>
          <ChevronRight size={18}/>
        </button>)}
      </div>
      <aside className="panel claims-review-panel">
        {detailLoading && !selected ? <p role="status">Loading item history...</p> : !selected ? <div className="admin-placeholder"><History size={42}/><h3>Select an item</h3><p>See item details, its status changes and every claim decision.</p></div> : <>
          <div className="claim-review-heading">
            <div><span className="eyebrow">{selected.reportType} ITEM</span><h2>{selected.title}</h2></div>
            <ItemStateBadge state={selected.state}/>
          </div>
          {selected.state === 'resolved' && selected.resolvedAt && <Banner tone="success">
            <strong>{selected.reportType === 'LOST' ? 'Marked as found / returned' : 'Closed (returned to its owner)'}</strong>{selected.resolvedBy ? ` by ${selected.resolvedBy.fullName}` : ''} on {when(selected.resolvedAt)}{selected.resolutionNote ? ` — “${selected.resolutionNote}”` : ''}.
          </Banner>}
          {(selected.matchedReport || selected.matchedBy.length > 0) && <p className="claim-note">Matched with: {[...(selected.matchedReport ? [selected.matchedReport] : []), ...selected.matchedBy.filter(r => r.id !== selected.matchedReport?.id)].map(r => <button key={r.id} type="button" className="link-button" onClick={() => void selectItem(r.id)}>{r.reportType.toLowerCase()} · {r.title}</button>)}</p>}
          {selected.state === 'removed' && <Banner tone="error">
            <strong>Removed</strong>{selected.removedBy ? ` by ${selected.removedBy.fullName}` : ''} on {when(selected.removedAt)}{selected.removalReason ? ` — “${selected.removalReason}”` : ''}. Hidden from the public site.
          </Banner>}
          <div className="review-meta claim-review-meta">
            <span>Category: {selected.category.name}</span>
            <span>Location: {selected.location.name}</span>
            <span>Date: {new Date(selected.eventDate).toLocaleDateString()}</span>
            <span>Reported by: {selected.reporter?.fullName ?? '—'}</span>
            {selected.claimedBy && <span>Claimed by: {selected.claimedBy.fullName} ({selected.claimedBy.email})</span>}
            {selected.claimedAt && <span>Claimed at: {when(selected.claimedAt)}</span>}
          </div>
          <div className="claim-evidence-block"><h3>Public description</h3><p>{selected.publicDescription}</p></div>
          {selected.images.length > 0 && <div className="photo-grid">{selected.images.map(image => <a key={image.id} href={apiImage(selected.id, image.id)} target="_blank" rel="noreferrer"><img alt={`Item photograph ${image.id}`} src={apiImage(selected.id, image.id)}/></a>)}</div>}

          <div className="claim-admin-actions">
            {selected.reportType === 'LOST' && selected.state === 'active' && <button type="button" className="button" disabled={busy} onClick={() => setDialog('resolve')}><CheckCircle2 size={17}/> Mark as found / returned</button>}
            {selected.state === 'removed'
              ? <button type="button" className="button" disabled={busy} onClick={() => setDialog('restore')}><RotateCcw size={17}/> Restore post</button>
              : <button type="button" className="button button-danger" disabled={busy || hasApprovedClaim} title={hasApprovedClaim ? 'Items with an approved claim cannot be removed.' : undefined} onClick={() => setDialog('remove')}><Trash2 size={17}/> Remove post</button>}
          </div>

          <h3 className="claim-history-title">Item history</h3>
          {itemEvents.length === 0 ? <p className="claim-note">No status changes recorded.</p> : <ul className="claim-audit-list item-event-list">
            {itemEvents.map(event => <li key={event.id}>{describeEvent(event)}</li>)}
          </ul>}

          {selected.reportType === 'FOUND' && <><h3 className="claim-history-title">Claim history ({selected.claims.length})</h3>
          {selected.claims.length === 0 ? <p className="claim-note">No claims have been submitted for this item.</p> : <ol className="claim-history-list">
            {selected.claims.map(claim => <li key={claim.id} className={`claim-history-entry ${claim.id === selected.approvedClaimId ? 'claim-history-winner' : ''}`}>
              <div className="claim-history-row"><strong>{claim.claimant.fullName}</strong><Badge status={claim.status}/></div>
              <small>{claim.claimant.email}</small>
              <dl>
                <dt>Submitted</dt><dd>{when(claim.createdAt)}</dd>
                {claim.verifiedAt && <><dt>Verified</dt><dd>{when(claim.verifiedAt)}</dd></>}
                {claim.decidedAt && <><dt>{claim.status === 'APPROVED' ? 'Approved' : 'Rejected'}</dt><dd>{when(claim.decidedAt)} by {claim.decidedBy?.fullName ?? 'unknown'}</dd></>}
                {claim.rejectionReason && <><dt>Reason</dt><dd>{claim.rejectionReason}</dd></>}
              </dl>
              <Link className="link-button" to={`/admin/claims?claim=${encodeURIComponent(claim.id)}`}>Open claim review</Link>
              <ul className="claim-audit-list">
                {auditTrail.filter(event => event.entityId === claim.id).map(event => <li key={event.id}>{describeEvent(event)}</li>)}
              </ul>
            </li>)}
          </ol>}</>}
        </>}
      </aside>
    </div>

    {selected && dialog === 'resolve' && <ResolveLostDialog reportId={selected.id} title={selected.title} onCancel={() => setDialog(null)} onDone={message => void afterAction(message)} onError={message => { setError(message); setDialog(null); }}/>}
    {selected && dialog === 'remove' && <RemovePostDialog reportId={selected.id} title={selected.title} activeClaims={activeClaims} onCancel={() => setDialog(null)} onDone={message => void afterAction(message)} onError={message => { setError(message); setDialog(null); }}/>}
    {selected && dialog === 'restore' && <ConfirmDialog title="Restore this post?" confirmLabel="Restore post" busy={busy} onCancel={() => setDialog(null)} onConfirm={() => void restore()}>
      <p>Restore <strong>{selected.title}</strong> to <strong>{(selected.statusBeforeRemoval ?? 'PENDING_REVIEW').replace(/_/g, ' ').toLowerCase()}</strong>? {selected.statusBeforeRemoval === 'APPROVED' ? 'It will be visible on the public site again.' : ''}</p>
      <p className="claim-admin-warning">Claims rejected by the removal stay rejected; claimants can submit a new claim.</p>
    </ConfirmDialog>}
  </section>;
}
