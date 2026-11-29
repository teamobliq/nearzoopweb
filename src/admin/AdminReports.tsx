import { useState } from 'react'
import type { AdminReportEntry } from '../business/shop'
import { REPORT_RESPONSES } from '../business/shop'
import type { RedemptionReport } from '../business/redemptions'
import { formatWhen, truncate } from './bitsShared'

type Reply =
  | { kind: 'shop'; shopUid: string; id: string }
  | { kind: 'redemption'; id: string }
  | null

type Props = {
  reports: AdminReportEntry[]
  redemptions: RedemptionReport[]
  onRespondShop: (shopUid: string, id: string, response: string, note: string) => Promise<void>
  onDeleteShop: (shopUid: string, id: string) => Promise<void>
  onRespondRedemption: (id: string, response: string, note: string) => Promise<void>
  onDeleteRedemption: (id: string) => Promise<void>
  onExport: () => void
}

export default function AdminReports({
  reports,
  redemptions,
  onRespondShop,
  onDeleteShop,
  onRespondRedemption,
  onDeleteRedemption,
  onExport,
}: Props) {
  const [reply, setReply] = useState<Reply>(null)
  const [response, setResponse] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const openReply = (next: Reply, suggested = '') => {
    setReply(next)
    setResponse(suggested)
    setNote('')
    setError('')
  }

  async function submitReply() {
    if (!reply || !response.trim() || busy) return
    setBusy(true)
    setError('')
    try {
      if (reply.kind === 'shop') {
        await onRespondShop(reply.shopUid, reply.id, response.trim(), note)
      } else {
        await onRespondRedemption(reply.id, response.trim(), note)
      }
      setReply(null)
    } catch {
      setError('Could not save the reply. Check the connection and try again.')
    } finally {
      setBusy(false)
    }
  }

  async function remove() {
    if (!reply || busy) return
    setBusy(true)
    setError('')
    try {
      if (reply.kind === 'shop') await onDeleteShop(reply.shopUid, reply.id)
      else await onDeleteRedemption(reply.id)
      setReply(null)
    } catch {
      setError('Could not remove that report. Check the connection and try again.')
    } finally {
      setBusy(false)
    }
  }

  const openShop = reports.filter((entry) => entry.report.status === 'open')
  const openRedemptions = redemptions.filter((entry) => entry.status === 'open')

  return (
    <div className="admin-reports">
      <div className="admin-toolbar">
        <p className="admin-reportline">
          {openShop.length} open offer reports · {openRedemptions.length} open redemption disputes
        </p>
        <button type="button" className="admin-ghostbtn" onClick={onExport}>
          Export CSV
        </button>
      </div>

      {error && <p className="admin-feederror" role="alert">{error}</p>}

      <h2 className="admin-sectitle">Customer reports</h2>
      {reports.length === 0 ? (
        <p className="admin-empty">No customer reports have been filed yet.</p>
      ) : (
        <div className="admin-card admin-tablewrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th>Shop</th><th>Offer</th><th>Reason</th><th>Status</th><th>Filed</th><th />
              </tr>
            </thead>
            <tbody>
              {reports.map(({ shopUid, shopName, report }) => (
                <tr key={`${shopUid}/${report.id}`}>
                  <td data-label="Shop">{shopName}</td>
                  <td data-label="Offer">{truncate(report.offerTitle || report.offerId, 40)}</td>
                  <td data-label="Reason">
                    {report.reason}
                    {report.note ? <span className="admin-cellsub">{truncate(report.note, 80)}</span> : null}
                  </td>
                  <td data-label="Status"><span className={`admin-chip admin-chip-${report.status === 'open' ? 'pending' : 'verified'}`}>{report.status}</span></td>
                  <td data-label="Filed">{formatWhen(report.createdAt)}</td>
                  <td>
                    <button
                      type="button"
                      className="admin-ghostbtn"
                      onClick={() => openReply({ kind: 'shop', shopUid, id: report.id }, REPORT_RESPONSES[0])}
                    >
                      Respond
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h2 className="admin-sectitle">Redemption disputes</h2>
      {redemptions.length === 0 ? (
        <p className="admin-empty">No redemption disputes have been filed yet.</p>
      ) : (
        <div className="admin-card admin-tablewrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th>Shop</th><th>Offer</th><th>Customer</th><th>Note</th><th>Status</th><th>Filed</th><th />
              </tr>
            </thead>
            <tbody>
              {redemptions.map((entry) => (
                <tr key={entry.id}>
                  <td data-label="Shop">{entry.shopName || 'Unknown shop'}</td>
                  <td data-label="Offer">{truncate(entry.offerTitle, 40)}</td>
                  <td data-label="Customer" className="admin-mono">{entry.customerUid.slice(0, 8)}…</td>
                  <td data-label="Note">{truncate(entry.note, 80)}</td>
                  <td data-label="Status"><span className={`admin-chip admin-chip-${entry.status === 'open' ? 'pending' : 'verified'}`}>{entry.status}</span></td>
                  <td data-label="Filed">{formatWhen(entry.createdAt)}</td>
                  <td>
                    <button
                      type="button"
                      className="admin-ghostbtn"
                      onClick={() => openReply({ kind: 'redemption', id: entry.id }, 'We checked this with the shop')}
                    >
                      Respond
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {reply && (
        <div className="admin-modal-backdrop" onMouseDown={(event) => {
          if (event.target === event.currentTarget) setReply(null)
        }}>
          <div className="admin-modal admin-replymodal" role="dialog" aria-modal="true" aria-label="Respond to report">
            <div className="admin-modalhead">
              <h2 className="admin-modaltitle">Respond to report</h2>
              <button type="button" className="admin-ghostbtn" onClick={() => setReply(null)}>Close</button>
            </div>
            <div className="admin-modalbody">
              <label className="admin-rejectlabel" htmlFor="admin-reply">Reply</label>
              <input id="admin-reply" className="admin-rejectinput" value={response} maxLength={160} onChange={(event) => setResponse(event.target.value)} />
              {reply.kind === 'shop' && (
                <div className="admin-rejectrow">
                  {(REPORT_RESPONSES as readonly string[]).map((option) => (
                    <button type="button" key={option} className="admin-ghostbtn" onClick={() => setResponse(option)}>{option}</button>
                  ))}
                </div>
              )}
              <label className="admin-rejectlabel" htmlFor="admin-reply-note">Internal note (optional)</label>
              <textarea id="admin-reply-note" className="admin-rejectinput" value={note} maxLength={300} onChange={(event) => setNote(event.target.value)} />
            </div>
            <div className="admin-modalfoot">
              <button type="button" className="admin-btn" onClick={() => void submitReply()} disabled={busy || !response.trim()}>Mark resolved</button>
              <button type="button" className="admin-btn admin-ghostbtn-danger" onClick={() => void remove()} disabled={busy}>Remove report</button>
              <button type="button" className="admin-ghostbtn" onClick={() => setReply(null)}>Cancel</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
