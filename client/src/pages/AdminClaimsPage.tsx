import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CalendarDays, Check, ChevronRight, ClipboardCheck, ImageOff, MapPin, RefreshCcw, ShieldCheck, Tag, Trash2, UserRound, X } from 'lucide-react';
import { apiImage, messageRequest, request, type AdminClaim, type AdminClaimReview } from '../api';
import { Badge, Banner, PageHeading } from '../components/Layout';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { RemovePostDialog } from '../components/RemovePostDialog';

type Action = 'verify' | 'approve' | 'reject';
const when = (value: string | null | undefined) => value ? new Date(value).toLocaleString() : '—';

export function AdminClaimsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [claims, setClaims] = useState<AdminClaim[]>([]);
  const [selected, setSelected] = useState<AdminClaimReview | null>(null);
  const [verificationNote, setVerificationNote] = useState('');
  const [rejectionReason, setRejectionReason] = useState('');
  const [confirming, setConfirming] = useState<'approve' | 'reject' | 'remove' | null>(null);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const selectedId = searchParams.get('claim');

  const load = useCallback(async () => {
    setError('');
    try {
      const data = await request<{ claims: AdminClaim[] }>('/admin/claims/queue');
      setClaims(data.claims);
    } catch (reason) {
      setError((reason as Error).message || 'Unable to load pending claims.');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadDetail = useCallback(async (id: string) => {
    setDetailLoading(true);
    try {
      const data = await request<{ claim: AdminClaimReview }>(`/admin/claims/${encodeURIComponent(id)}`);
      setSelected(data.claim);
    } catch (reason) {
      setSelected(null);
      setError((reason as Error).message || 'Unable to load claim details.');
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);
  // The selected claim lives in the URL (?claim=<id>) so it can be linked from Found Items.
  useEffect(() => {
    setVerificationNote('');
    setRejectionReason('');
    setConfirming(null);
    if (selectedId) void loadDetail(selectedId); else setSelected(null);
  }, [selectedId, loadDetail]);

  function selectClaim(id: string) {
    setError('');
    setInfo('');
    setSearchParams({ claim: id });
  }

  async function perform(action: Action) {
    if (!selected || busy) return;
    setBusy(true);
    setError('');
    setInfo('');
    try {
      const body = action === 'verify' ? { verificationNote } : action === 'reject' ? (rejectionReason.trim() ? { reason: rejectionReason.trim() } : {}) : {};
      const message = await messageRequest(`/admin/claims/${encodeURIComponent(selected.id)}/${action}`, {
        method: 'POST', body: JSON.stringify(body)
      });
      setInfo(message);
      setVerificationNote('');
      setRejectionReason('');
    } catch (reason) {
      setError((reason as Error).message || `Unable to ${action} claim.`);
    } finally {
      setConfirming(null);
      setBusy(false);
      // Refresh both the queue and the open review so the new state is visible.
      await Promise.all([load(), loadDetail(selected.id)]);
    }
  }

  const item = selected?.report;
  const isActive = selected && (selected.status === 'PENDING' || selected.status === 'VERIFIED');

  return <section className="shell content-page claims-admin-page">
    <div className="heading-row">
      <PageHeading eyebrow="SPRINT 2 · CLFR-66–69" title="Pending Claims" subtitle="Compare each claimant's private evidence with the identifying attributes recorded for the found item." />
      <button className="button button-ghost" onClick={() => void load()} disabled={loading}><RefreshCcw size={17}/> Refresh</button>
    </div>
    {error && <Banner tone="error">{error}</Banner>}
    {info && <Banner tone="success">{info}</Banner>}
    <div className="admin-overview">
      <div><span>CLAIMS REQUIRING ACTION</span><strong>{claims.length}</strong><p>Pending verification or final approval</p></div>
      <div className="admin-summary-icon"><ShieldCheck size={35}/></div>
    </div>
    <div className="claims-admin-grid">
      <div className="panel claims-queue-panel">
        <div className="panel-heading"><h2>Claim queue</h2><span className="status status-pending">{claims.length} active</span></div>
        {loading ? <p>Loading claims...</p> : claims.length === 0 ? <div className="small-empty"><ClipboardCheck size={34}/><h3>All claims reviewed</h3><p>There are no pending or verified claims.</p></div> : claims.map(claim => <button type="button" key={claim.id} className={`admin-list-row ${selected?.id === claim.id ? 'admin-row-selected' : ''}`} onClick={() => selectClaim(claim.id)}>
          <span className="admin-list-glyph">{claim.status === 'VERIFIED' ? '✓' : '•'}</span>
          <span className="admin-list-text"><strong>{claim.report.title}</strong><small>{claim.claimant.fullName} · {claim.status} · {new Date(claim.createdAt).toLocaleDateString()}</small></span>
          <ChevronRight size={18}/>
        </button>)}
      </div>
      <aside className="panel claims-review-panel">
        {detailLoading && !selected ? <p role="status">Loading claim evidence...</p> : !selected || !item ? <div className="admin-placeholder"><ClipboardCheck size={42}/><h3>Select a claim</h3><p>Review submitted evidence and private item attributes before recording a decision.</p></div> : <>
          <div className="claim-review-heading">
            <div><span className="eyebrow">CLAIM REVIEW</span><h2>{item.title}</h2></div>
            <Badge status={selected.status}/>
          </div>

          {selected.itemRemoved && <Banner tone="error">
            <strong>This post was removed</strong>{item.removedBy ? ` by ${item.removedBy.fullName}` : ''} on {when(item.removedAt)}{item.removalReason ? ` — “${item.removalReason}”` : ''}. Its claims were rejected; restore it from Items → Removed.
          </Banner>}
          {selected.itemClaimed && <Banner tone="info">
            <strong>This item has already been claimed</strong>{item.claimedBy ? <> by {item.claimedBy.fullName} ({item.claimedBy.email})</> : null}{item.claimedAt ? <> on {when(item.claimedAt)}</> : null}.
            {item.approvedClaimId === selected.id ? ' This is the approved claim.' : ' This claim can no longer be approved.'}
          </Banner>}

          <div className="claim-compare">
            {/* Left: original found item */}
            <section className="claim-compare-col" aria-labelledby="compare-item">
              <h3 id="compare-item" className="claim-compare-title">Found item</h3>
              {item.images.length > 0 ? <div className="photo-grid claim-compare-gallery">
                {item.images.map(image => <a key={image.id} href={apiImage(item.id, image.id)} target="_blank" rel="noreferrer"><img alt={`Photograph of ${item.title}`} src={apiImage(item.id, image.id)}/></a>)}
              </div> : <p className="claim-compare-empty"><ImageOff size={16}/> No item photographs</p>}
              <dl className="claim-compare-list">
                <dt>Name</dt><dd>{item.title}</dd>
                <dt><Tag size={13}/> Category</dt><dd>{item.category.name}</dd>
                <dt><MapPin size={13}/> Found location</dt><dd>{item.location.name}</dd>
                <dt><CalendarDays size={13}/> Found date</dt><dd>{new Date(item.eventDate).toLocaleDateString()}</dd>
                <dt><UserRound size={13}/> Reported by</dt><dd>{item.reporter.fullName}<br/><small>{item.reporter.email}</small></dd>
                <dt>Reported on</dt><dd>{when(item.createdAt)}</dd>
                <dt>Availability</dt><dd>{item.availability ?? item.status.toLowerCase()}</dd>
              </dl>
              <div className="claim-evidence-block"><h3>Public description</h3><p>{item.publicDescription}</p></div>
              <div className="claim-evidence-block claim-private-attributes">
                <h3>Private identifying attributes recorded by the finder</h3>
                <p>{item.privateDetails?.secretAttributes || 'No identifying attribute was supplied with this report. Do not verify this claim without a reliable independent check.'}</p>
              </div>
              {(item.privateDetails?.storageLocation || item.privateDetails?.finderContact) && <dl className="claim-compare-list">
                {item.privateDetails?.storageLocation && <><dt>Stored at</dt><dd>{item.privateDetails.storageLocation}</dd></>}
                {item.privateDetails?.finderContact && <><dt>Finder contact</dt><dd>{item.privateDetails.finderContact}</dd></>}
              </dl>}
            </section>

            {/* Right: the claim under review */}
            <section className="claim-compare-col" aria-labelledby="compare-claim">
              <h3 id="compare-claim" className="claim-compare-title">Claim</h3>
              <dl className="claim-compare-list">
                <dt>Claimant</dt><dd>{selected.claimant.fullName}</dd>
                <dt>Email / contact</dt><dd><a href={`mailto:${selected.claimant.email}`}>{selected.claimant.email}</a></dd>
                <dt>Submitted</dt><dd>{when(selected.createdAt)}</dd>
                <dt>Status</dt><dd><Badge status={selected.status}/></dd>
                {selected.verifiedAt && <><dt>Verified</dt><dd>{when(selected.verifiedAt)}</dd></>}
                {selected.decidedAt && <><dt>Decided</dt><dd>{when(selected.decidedAt)}{selected.decidedBy ? ` by ${selected.decidedBy.fullName}` : ''}</dd></>}
                {selected.rejectionReason && <><dt>Rejection reason</dt><dd>{selected.rejectionReason}</dd></>}
              </dl>
              <div className="claim-evidence-block"><h3>Claimant's private evidence</h3><p>{selected.ownershipEvidence}</p></div>
              <p className="claim-compare-empty"><ImageOff size={16}/> No images submitted</p>
              {selected.verificationNote && <div className="claim-evidence-block"><h3>Verification note</h3><p>{selected.verificationNote}</p></div>}
            </section>
          </div>

          <div className="claim-evidence-block claim-other-claims">
            <h3>Other claims on this item: {selected.otherClaims.total}</h3>
            {selected.otherClaims.total === 0 ? <p>No other claims have been submitted.</p> : <>
              <p className="claim-other-counts">{Object.entries(selected.otherClaims.byStatus).filter(([, count]) => count > 0).map(([status, count]) => `${count} ${status.toLowerCase()}`).join(' · ')}</p>
              <ul>{selected.otherClaims.claims.map(other => <li key={other.id}><button type="button" className="link-button" onClick={() => selectClaim(other.id)}>{other.claimant.fullName}</button> <Badge status={other.status}/> <small>{when(other.createdAt)}</small></li>)}</ul>
            </>}
          </div>

          {selected.status === 'PENDING' && !selected.itemClaimed && <label className="claim-action-label">Verification note <span>*</span>
            <textarea rows={3} minLength={10} maxLength={1000} value={verificationNote} onChange={event => setVerificationNote(event.target.value)} placeholder="Explain how the claim evidence was compared with the private identifying attributes." />
            <small>At least 10 characters. Verify first, then approve. This note is recorded in the audit trail.</small>
          </label>}
          {isActive && <div className="claim-admin-actions">
            {selected.status === 'PENDING' && <button type="button" className="button" disabled={busy || selected.itemClaimed || selected.itemRemoved || verificationNote.trim().length < 10} onClick={() => void perform('verify')}><ShieldCheck size={17}/> Verify evidence</button>}
            <button type="button" className="button" disabled={busy || selected.itemClaimed || selected.itemRemoved || selected.status !== 'VERIFIED'} title={selected.status !== 'VERIFIED' ? 'Verify the claim before approving it.' : undefined} onClick={() => setConfirming('approve')}><Check size={17}/> Approve &amp; close item</button>
            <button type="button" className="button button-danger" disabled={busy} onClick={() => setConfirming('reject')}><X size={17}/> Reject claim</button>
          </div>}
          {!selected.itemClaimed && !selected.itemRemoved && <div className="claim-admin-actions">
            <button type="button" className="button button-ghost" disabled={busy} onClick={() => setConfirming('remove')}><Trash2 size={17}/> Remove post</button>
          </div>}
          <p className="claim-admin-warning">Approval closes the found-item report, rejects competing active claims and releases collection details only to this claimant.</p>
        </>}
      </aside>
    </div>

    {selected && confirming === 'approve' && <ConfirmDialog title="Approve this claim?" confirmLabel="Approve claim" busy={busy} onCancel={() => setConfirming(null)} onConfirm={() => void perform('approve')}>
      <p>Approve <strong>{selected.claimant.fullName}</strong>'s claim for <strong>{selected.report.title}</strong>?</p>
      <p className="claim-admin-warning">The item will be hidden from the public site and {selected.otherClaims.byStatus.PENDING + selected.otherClaims.byStatus.VERIFIED} other active claim(s) will be rejected automatically. This cannot be undone.</p>
    </ConfirmDialog>}
    {selected && confirming === 'remove' && <RemovePostDialog reportId={selected.report.id} title={selected.report.title}
      activeClaims={(selected.status === 'PENDING' || selected.status === 'VERIFIED' ? 1 : 0) + selected.otherClaims.byStatus.PENDING + selected.otherClaims.byStatus.VERIFIED}
      onCancel={() => setConfirming(null)}
      onError={message => { setError(message); setConfirming(null); }}
      onDone={message => { setConfirming(null); setInfo(message); void Promise.all([load(), loadDetail(selected.id)]); }}/>}
    {selected && confirming === 'reject' && <ConfirmDialog title="Reject this claim?" confirmLabel="Reject claim" tone="danger" busy={busy} onCancel={() => setConfirming(null)} onConfirm={() => void perform('reject')}>
      <p>Reject <strong>{selected.claimant.fullName}</strong>'s claim for <strong>{selected.report.title}</strong>?</p>
      <label className="claim-action-label">Reason (optional)
        <textarea rows={3} maxLength={500} value={rejectionReason} onChange={event => setRejectionReason(event.target.value)} placeholder="Explain why the submitted evidence is insufficient..." />
        <small>{rejectionReason.length}/500 · Shown to the claimant in My Claims. Leave empty to record “No reason provided”.</small>
      </label>
    </ConfirmDialog>}
  </section>;
}
