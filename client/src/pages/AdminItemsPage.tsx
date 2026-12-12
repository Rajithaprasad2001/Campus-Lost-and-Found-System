import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Archive, ChevronRight, History, RefreshCcw } from 'lucide-react';
import { apiImage, request, type AdminItemDetail, type AdminItemSummary, type AvailabilityFilter, type ClaimAuditEvent } from '../api';
import { Badge, Banner, PageHeading } from '../components/Layout';

type Counts = Record<AvailabilityFilter, number>;
const filters: Array<[AvailabilityFilter, string]> = [['all', 'All'], ['available', 'Available'], ['claimed', 'Claimed']];
const when = (value: string | null) => value ? new Date(value).toLocaleString() : '—';

export function AvailabilityBadge({ availability }: { availability: AdminItemSummary['availability'] }) {
  if (!availability) return null;
  return <span className={`status ${availability === 'claimed' ? 'status-closed' : 'status-approved'}`}>{availability}</span>;
}

// Requirement 1: claimed found items are hidden from the public site but stay
// visible here, together with the full claim history for each item.
export function AdminItemsPage() {
  const [filter, setFilter] = useState<AvailabilityFilter>('all');
  const [items, setItems] = useState<AdminItemSummary[]>([]);
  const [counts, setCounts] = useState<Counts>({ all: 0, available: 0, claimed: 0 });
  const [selected, setSelected] = useState<AdminItemDetail | null>(null);
  const [auditTrail, setAuditTrail] = useState<ClaimAuditEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await request<{ items: AdminItemSummary[]; counts: Counts }>(`/admin/items?availability=${filter}`);
      setItems(data.items);
      setCounts(data.counts);
    } catch (reason) {
      setError((reason as Error).message || 'Unable to load found items.');
    } finally {
      setLoading(false);
    }
  }, [filter]);

  useEffect(() => { void load(); }, [load]);

  async function selectItem(id: string) {
    setDetailLoading(true);
    setError('');
    try {
      const data = await request<{ item: AdminItemDetail; auditTrail: ClaimAuditEvent[] }>(`/admin/items/${encodeURIComponent(id)}`);
      setSelected(data.item);
      setAuditTrail(data.auditTrail);
    } catch (reason) {
      setError((reason as Error).message || 'Unable to load item history.');
    } finally {
      setDetailLoading(false);
    }
  }

  return <section className="shell content-page claims-admin-page">
    <div className="heading-row">
      <PageHeading eyebrow="CAMPUS SECURITY" title="Found Items" subtitle="Claimed items are hidden from the public site but never deleted. Review every item and its full claim history here." />
      <button className="button button-ghost" onClick={() => void load()} disabled={loading}><RefreshCcw size={17}/> Refresh</button>
    </div>
    {error && <Banner tone="error">{error}</Banner>}
    <div className="uni-tabs admin-items-tabs" role="tablist" aria-label="Filter by availability">
      {filters.map(([value, label]) => <button key={value} type="button" role="tab" aria-selected={filter === value} className={filter === value ? 'active' : ''} onClick={() => { setFilter(value); setSelected(null); }}>{label} ({counts[value]})</button>)}
    </div>
    <div className="claims-admin-grid">
      <div className="panel claims-queue-panel">
        <div className="panel-heading"><h2>Items</h2><span className="status status-pending">{items.length} shown</span></div>
        {loading ? <p>Loading items...</p> : items.length === 0 ? <div className="small-empty"><Archive size={34}/><h3>No items</h3><p>No found items match this filter.</p></div> : items.map(item => <button type="button" key={item.id} className={`admin-list-row ${selected?.id === item.id ? 'admin-row-selected' : ''}`} onClick={() => void selectItem(item.id)}>
          <span className="admin-list-glyph">{item.availability === 'claimed' ? '✓' : '•'}</span>
          <span className="admin-list-text"><strong>{item.title}</strong><small>{item.availability} · {item._count.claims} claim{item._count.claims === 1 ? '' : 's'} · {item.location.name}</small></span>
          <ChevronRight size={18}/>
        </button>)}
      </div>
      <aside className="panel claims-review-panel">
        {detailLoading ? <p role="status">Loading item history...</p> : !selected ? <div className="admin-placeholder"><History size={42}/><h3>Select an item</h3><p>See item details, who claimed it and every claim decision.</p></div> : <>
          <div className="claim-review-heading">
            <div><span className="eyebrow">FOUND ITEM</span><h2>{selected.title}</h2></div>
            <AvailabilityBadge availability={selected.availability}/>
          </div>
          <div className="review-meta claim-review-meta">
            <span>Category: {selected.category.name}</span>
            <span>Location: {selected.location.name}</span>
            <span>Found on: {new Date(selected.eventDate).toLocaleDateString()}</span>
            <span>Reported by: {selected.reporter?.fullName ?? '—'}</span>
            {selected.claimedBy && <span>Claimed by: {selected.claimedBy.fullName} ({selected.claimedBy.email})</span>}
            {selected.claimedAt && <span>Claimed at: {when(selected.claimedAt)}</span>}
          </div>
          <div className="claim-evidence-block"><h3>Public description</h3><p>{selected.publicDescription}</p></div>
          {selected.images.length > 0 && <div className="photo-grid">{selected.images.map(image => <a key={image.id} href={apiImage(selected.id, image.id)} target="_blank" rel="noreferrer"><img alt={`Item photograph ${image.id}`} src={apiImage(selected.id, image.id)}/></a>)}</div>}
          <h3 className="claim-history-title">Claim history ({selected.claims.length})</h3>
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
                {auditTrail.filter(event => event.entityId === claim.id).map(event => <li key={event.id}>{event.action.replace(/_/g, ' ').toLowerCase()} · {event.actor.fullName} · {when(event.occurredAt)}</li>)}
              </ul>
            </li>)}
          </ol>}
        </>}
      </aside>
    </div>
  </section>;
}
