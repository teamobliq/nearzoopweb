import { useEffect, useState } from 'react'
import { TableSkeleton } from '../components/Skeletons'
import { feeExpired, type AdminShopEntry } from '../business/shop'
import type { AdminUserEntry } from '../business/adminUsers'
import { StatusChip } from './bits'
import {
  DOC_LABEL,
  formatWhen,
  hoursText,
  statusOf,
  truncate,
} from './bitsShared'

type Verdict = 'verified' | 'failed'

type Props = {
  shops: AdminShopEntry[]
  users: AdminUserEntry[]
  loading: boolean
  selectedShopUid?: string | null
  onSetVerification: (uid: string, verdict: Verdict, note?: string) => Promise<void>
  onSetHoliday: (uid: string, paused: boolean) => Promise<void>
}

/** The shops tab: searchable table of every merchant plus a
    detail screen where verifications are approved or rejected. */
function phoneLabel(raw: string | undefined): string {
  const digits = (raw ?? '').replace(/\D/g, '')
  const local = digits.length > 10 ? digits.slice(-10) : digits
  return local ? `+91 ${local}` : raw ?? ''
}

export default function AdminShops({ shops, users, loading, selectedShopUid, onSetVerification, onSetHoliday }: Props) {
  const [query, setQuery] = useState('')
  const [openUid, setOpenUid] = useState<string | null>(null)

  // The Overview's "latest activity" rows jump straight into this shop's detail screen.
  useEffect(() => {
    if (selectedShopUid) setOpenUid(selectedShopUid)
  }, [selectedShopUid])

  const q = query.trim().toLowerCase()
  const rows = shops.filter((entry) => {
    if (!q) return true
    const shop = entry.shop
    const email = users.find((user) => user.uid === entry.uid)?.email ?? ''
    return [shop.name, shop.ownerName, shop.customerPhone, shop.address, shop.gstin, email, entry.uid].some(
      (field) => (field ?? '').toLowerCase().includes(q),
    )
  })

  const open = shops.find((entry) => entry.uid === openUid) ?? null

  if (loading) {
    return <TableSkeleton label="Loading shops" rows={6} />
  }

  // A clicked card opens the full registration screen (replaces the list).
  if (open) {
    return (
      <ShopDetailScreen
        entry={open}
        email={users.find((user) => user.uid === open.uid)?.email ?? ''}
        onBack={() => setOpenUid(null)}
        onSetVerification={onSetVerification}
        onSetHoliday={onSetHoliday}
      />
    )
  }

  return (
    <>
      <div className="admin-toolbar">
        <input
          className="admin-search"
          type="search"
          placeholder="Search name, owner, phone, email, GSTIN, uid…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label="Search shops"
        />
      </div>

      {rows.length === 0 ? (
        <div className="admin-card">
          <p className="admin-empty">
            {shops.length === 0
              ? 'No shops yet — merchants appear here as they sign up.'
              : 'No shops match.'}
          </p>
        </div>
      ) : (
        <ul className="admin-shopgrid">
          {rows.map((entry) => {
            const shop = entry.shop
            return (
              <li key={entry.uid}>
                <button
                  type="button"
                  className="admin-shopcard"
                  onClick={() => setOpenUid(entry.uid)}
                  aria-label={`Open ${shop.name || 'shop'} details`}
                >
                  <span className="admin-shopcardhead">
                    {shop.shopPhotoUrl ? (
                      <img className="admin-shopcardphoto" src={shop.shopPhotoUrl} alt="" />
                    ) : (
                      <span className="admin-shopcardphoto admin-shopcardmono" aria-hidden="true">
                        {(shop.name || '?').trim().charAt(0).toUpperCase() || '?'}
                      </span>
                    )}
                    <span className="admin-shopcardtitle">
                      <span className="admin-cellmain">{shop.name || 'Unnamed shop'}</span>
                      <span className="admin-cellsub">{shop.category || '—'}</span>
                    </span>
                    <StatusChip status={statusOf(shop)} />
                  </span>
                  <span className="admin-shopcardmeta">
                    <span><em>Owner</em>{shop.ownerName || '—'}</span>
                    <span><em>Phone</em>{shop.customerPhone ? phoneLabel(shop.customerPhone) : '—'}</span>
                    <span><em>Locality</em>{shop.address ? truncate(shop.address, 34) : '—'}</span>
                    <span><em>Doc</em>{DOC_LABEL[shop.docKind]}</span>
                    <span>
                      <em>Fee</em>
                      {shop.paymentDone ? (
                        <>
                          <span className="admin-feepaid" title={shop.paymentId}>₹1</span>
                          {feeExpired(shop) && (
                            <span className="admin-chip admin-chip-failed">Lapsed</span>
                          )}
                        </>
                      ) : (
                        '—'
                      )}
                    </span>
                    <span><em>Updated</em>{formatWhen(shop.updatedAt)}</span>
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      )}

    </>
  )
}

/** Full registration screen: every field on record plus the
    verify / reject and holiday actions. */
function ShopDetailScreen({
  entry,
  email,
  onBack,
  onSetVerification,
  onSetHoliday,
}: {
  entry: AdminShopEntry
  email: string
  onBack: () => void
  onSetVerification: Props['onSetVerification']
  onSetHoliday: Props['onSetHoliday']
}) {
  const { shop, uid } = entry
  const status = statusOf(shop)
  const [rejecting, setRejecting] = useState(false)
  const [confirmVerify, setConfirmVerify] = useState(false)
  const [note, setNote] = useState('')
  const [working, setWorking] = useState(false)
  const [actionError, setActionError] = useState('')

  async function toggleHoliday(): Promise<void> {
    setWorking(true)
    setActionError('')
    try {
      await onSetHoliday(uid, shop.holidayMode !== true)
    } catch {
      setActionError('Could not change the holiday switch. Try again.')
    } finally {
      setWorking(false)
    }
  }

  async function act(verdict: Verdict, withNote = ''): Promise<void> {
    setWorking(true)
    setActionError('')
    try {
      await onSetVerification(uid, verdict, withNote)
      setRejecting(false)
      setConfirmVerify(false)
      setNote('')
    } catch {
      setActionError(
        'Could not save the verdict. Check your connection and try again.',
      )
    } finally {
      setWorking(false)
    }
  }

  return (
    <div className="admin-shopdetail">
      <button type="button" className="admin-ghostbtn admin-detailback" onClick={onBack}>
        ← All shops
      </button>
      <div className="admin-card admin-detailcard">
        <header className="admin-drawerhead">
          <div>
            <h2 className="admin-drawertitle">{shop.name || 'Unnamed shop'}</h2>
            <StatusChip status={status} />
          </div>
        </header>

        {(shop.shopPhotoUrl || shop.docPhotoUrl) && (
          <div className="admin-photorow">
            {shop.shopPhotoUrl && (
              <figure>
                <img src={shop.shopPhotoUrl} alt="Shopfront" />
                <figcaption>Shopfront</figcaption>
              </figure>
            )}
            {shop.docPhotoUrl && (
              <figure>
                <img src={shop.docPhotoUrl} alt="Verification document" />
                <figcaption>Document</figcaption>
              </figure>
            )}
          </div>
        )}

        <dl className="admin-fieldgrid">
          <div>
            <dt>Owner</dt>
            <dd>{shop.ownerName || '—'}</dd>
          </div>
          <div>
            <dt>Category</dt>
            <dd>{shop.category || '—'}</dd>
          </div>
          <div>
            <dt>Customer phone</dt>
            <dd>
              {shop.customerPhone ? phoneLabel(shop.customerPhone) : '—'}
              {shop.customerPhone && !shop.showPhone ? ' · hidden' : ''}
            </dd>
          </div>
          <div>
            <dt>Address</dt>
            <dd>{shop.address || '—'}</dd>
          </div>
          <div>
            <dt>Pin</dt>
            <dd>
              {shop.lat != null && shop.lng != null
                ? `${shop.lat.toFixed(5)}, ${shop.lng.toFixed(5)}`
                : '—'}
            </dd>
          </div>
          <div>
            <dt>Hours</dt>
            <dd>{hoursText(shop.openingHours)}</dd>
          </div>
          <div>
            <dt>Document</dt>
            <dd>
              {DOC_LABEL[shop.docKind]}
              {shop.docKind === 'gstin' && shop.gstin ? ` · ${shop.gstin}` : ''}
            </dd>
          </div>
          {shop.gstinLegalName && (
            <div>
              <dt>GST legal name</dt>
              <dd>{shop.gstinLegalName}</dd>
            </div>
          )}
          <div>
            <dt>Payment</dt>
            <dd>
              {shop.paymentDone
                ? `₹1 · ${shop.paymentId ?? 'no reference'}`
                : 'Unpaid'}
            </dd>
          </div>
          <div>
            <dt>Email</dt>
            <dd>{email || '—'}</dd>
          </div>
          <div>
            <dt>Shop UID</dt>
            <dd className="admin-mono">{uid}</dd>
          </div>
          <div>
            <dt>Holiday mode</dt>
            <dd>{shop.holidayMode ? 'Paused' : 'Open'}</dd>
          </div>
          <div>
            <dt>Phone shown</dt>
            <dd>{shop.showPhone ? 'Yes' : 'No'}</dd>
          </div>
          <div>
            <dt>Fee expires</dt>
            <dd>{shop.feeExpiresAt ? new Date(shop.feeExpiresAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—'}</dd>
          </div>
          <div>
            <dt>Setup</dt>
            <dd>
              {shop.setupDone
                ? 'Complete'
                : `In progress${shop.setupStep != null ? ` · step ${shop.setupStep}` : ''}`}
            </dd>
          </div>
          {shop.reviewNote && (
            <div>
              <dt>Review note</dt>
              <dd>{shop.reviewNote}</dd>
            </div>
          )}
          <div>
            <dt>Updated</dt>
            <dd>{formatWhen(shop.updatedAt)}</dd>
          </div>
        </dl>

        {actionError && <p className="admin-actionerror">{actionError}</p>}

        <div className="admin-actions">
          {status !== 'verified' && !confirmVerify && (
            <button
              type="button"
              className="admin-btn admin-btn-verify"
              disabled={working}
              onClick={() => setConfirmVerify(true)}
            >
              Mark verified…
            </button>
          )}
          {status !== 'failed' && !rejecting && (
            <button
              type="button"
              className="admin-btn admin-btn-reject"
              disabled={working}
              onClick={() => setRejecting(true)}
            >
              Reject…
            </button>
          )}
        </div>

        {rejecting && (
          <div className="admin-rejectbox">
            <label className="admin-rejectlabel" htmlFor="admin-reject-note">
              Reason shown to the merchant (optional)
            </label>
            <textarea
              id="admin-reject-note"
              className="admin-rejectinput"
              rows={3}
              maxLength={200}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="e.g. The signboard photo is too dark to read the shop name."
            />
            <div className="admin-rejectrow">
              <button
                type="button"
                className="admin-btn admin-btn-reject"
                disabled={working}
                onClick={() => void act('failed', note.trim())}
              >
                Confirm rejection
              </button>
              <button
                type="button"
                className="admin-ghostbtn"
                onClick={() => {
                  setRejecting(false)
                  setNote('')
                }}
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {confirmVerify && (
          <div className="admin-rejectbox">
            <p>Mark this shop verified? The merchant is notified immediately.</p>
            <div className="admin-rejectrow">
              <button
                type="button"
                className="admin-btn admin-btn-verify"
                disabled={working}
                onClick={() => void act('verified')}
              >
                Confirm verification
              </button>
              <button type="button" className="admin-ghostbtn" onClick={() => setConfirmVerify(false)}>
                Cancel
              </button>
            </div>
          </div>
        )}

        <div className="admin-actions admin-actions-secondary">
          <button type="button" className="admin-ghostbtn" disabled={working} onClick={() => void toggleHoliday()}>
            {shop.holidayMode ? 'Resume public offers' : 'Pause public offers'}
          </button>
        </div>
      </div>
    </div>
  )
}
