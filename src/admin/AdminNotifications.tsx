import { useCallback, useEffect, useMemo, useState } from 'react'
import { auth } from '../firebase'
import type { AdminOfferEntry, AdminShopEntry } from '../business/shop'
import type { AdminUserEntry } from '../business/adminUsers'

type Props = {
  shops: AdminShopEntry[]
  offers: AdminOfferEntry[]
  /** Every account in the app, for the "choose specific people" picker. */
  users: AdminUserEntry[]
}

type CategoryKey =
  | 'nearby'
  | 'saved-ending'
  | 'followed-shops'
  | 'coupon-reminders'
  | 'report-updates'
  | 'broadcast'

type SegmentType = 'all-customers' | 'shop-followers' | 'category-engaged' | 'explicit'
type LinkType = 'none' | 'offer' | 'fixed'

const CATEGORIES: Array<{ key: CategoryKey; label: string }> = [
  { key: 'nearby', label: 'New offers nearby' },
  { key: 'saved-ending', label: 'Saved offer ending soon' },
  { key: 'followed-shops', label: 'Followed shops' },
  { key: 'coupon-reminders', label: 'Coupon reminders' },
  { key: 'report-updates', label: 'Report & support updates' },
  { key: 'broadcast', label: 'General announcement' },
]

type Counts = {
  targeted: number
  skippedByPrefs: number
  inboxWritten: number
  pushSent: number
  pushFailed: number
  tokensPruned: number
  deferred: number
}

type Campaign = {
  campaignId: string
  campaignName: string
  title: string
  body: string
  category: string
  status: string
  sentBy: string
  sentAt: string | null
  scheduledAt: number | null
  isTest: boolean
  counts: Counts | null
}

function newCampaignId(): string {
  return `cmp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

async function api(path: string, init?: RequestInit): Promise<{ status: number; data: any }> {
  const user = auth.currentUser
  const token = user ? await user.getIdToken() : ''
  const res = await fetch(path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init?.headers ?? {}),
    },
  })
  const data = await res.json().catch(() => null)
  return { status: res.status, data }
}

/** The admin Notifications screen: compose, preview, test, confirm-send,
    schedule, and campaign history. Delivery is server-side
    (/api/send-broadcast) on the existing inbox + FCM plumbing. */
export default function AdminNotifications({ shops, offers, users }: Props) {
  const [campaignId, setCampaignId] = useState(newCampaignId)
  const [campaignName, setCampaignName] = useState('')
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [category, setCategory] = useState<CategoryKey>('broadcast')

  const [segmentType, setSegmentType] = useState<SegmentType>('all-customers')
  const [segShopUid, setSegShopUid] = useState('')
  const [segCategory, setSegCategory] = useState('')
  const [selectedUids, setSelectedUids] = useState<string[]>([])
  const [userSearch, setUserSearch] = useState('')

  const [linkType, setLinkType] = useState<LinkType>('none')
  const [linkShopUid, setLinkShopUid] = useState('')
  const [linkOfferId, setLinkOfferId] = useState('')
  const [linkTarget, setLinkTarget] = useState<'home' | 'coupons' | 'saved'>('home')

  const [scheduledLocal, setScheduledLocal] = useState('')
  const [preview, setPreview] = useState<Counts | null>(null)
  const [previewError, setPreviewError] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [mode, setMode] = useState<'list' | 'compose'>('list')
  const [step, setStep] = useState(0)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [history, setHistory] = useState<Campaign[]>([])

  const categories = useMemo(
    () => [...new Set(shops.map((s) => s.shop.category).filter(Boolean))].sort(),
    [shops],
  )
  const linkOffers = useMemo(
    () => offers.filter((o) => o.shopUid === linkShopUid),
    [offers, linkShopUid],
  )

  const segment = useMemo(() => {
    switch (segmentType) {
      case 'shop-followers':
        return { type: segmentType, shopUid: segShopUid || (shops[0]?.uid ?? '') }
      case 'category-engaged':
        return { type: segmentType, category: segCategory || categories[0] || '' }
      case 'explicit':
        return { type: segmentType, uids: selectedUids }
      default:
        return { type: 'all-customers' as const }
    }
  }, [segmentType, segShopUid, segCategory, selectedUids, shops, categories])

  const segmentReady =
    segmentType === 'all-customers' ||
    (segmentType === 'shop-followers' && Boolean(segShopUid || shops[0]?.uid)) ||
    (segmentType === 'category-engaged' && Boolean(segCategory || categories[0])) ||
    (segmentType === 'explicit' && selectedUids.length > 0 && selectedUids.length <= 100)

  const filteredUsers = useMemo(() => {
    const q = userSearch.trim().toLowerCase()
    if (!q) return users
    return users.filter((u) =>
      u.name.toLowerCase().includes(q) ||
      u.email.toLowerCase().includes(q) ||
      u.mobile.includes(q) ||
      u.uid.toLowerCase().includes(q),
    )
  }, [users, userSearch])

  function toggleUser(uid: string): void {
    setSelectedUids((prev) =>
      prev.includes(uid)
        ? prev.filter((id) => id !== uid)
        : prev.length >= 100 ? prev : [...prev, uid],
    )
  }

  const deepLink = useMemo(() => {
    if (linkType === 'offer') {
      return { type: 'offer' as const, shopUid: linkShopUid, offerId: linkOfferId }
    }
    if (linkType === 'fixed') return { type: 'fixed' as const, target: linkTarget }
    return { type: 'none' as const }
  }, [linkType, linkShopUid, linkOfferId, linkTarget])

  const formValid =
    title.trim().length > 0 && title.length <= 80 &&
    body.trim().length > 0 && body.length <= 200 &&
    segmentReady &&
    (linkType !== 'offer' || (linkShopUid && linkOfferId))

  const loadHistory = useCallback(async () => {
    const { status, data } = await api('/api/broadcast')
    if (status === 200 && Array.isArray(data?.campaigns)) setHistory(data.campaigns)
  }, [])

  useEffect(() => {
    void loadHistory()
  }, [loadHistory])

  // Live recipient-count preview (dry run — server resolves + applies prefs).
  useEffect(() => {
    if (!formValid) {
      setPreview(null)
      return
    }
    let alive = true
    const timer = setTimeout(async () => {
      const { status, data } = await api('/api/broadcast', {
        method: 'POST',
        body: JSON.stringify({
          campaignId,
          campaignName,
          title: title.trim(),
          body: body.trim(),
          category,
          segment,
          deepLink,
          dryRun: true,
        }),
      })
      if (!alive) return
      if (status === 200 && data?.counts) {
        setPreview(data.counts)
        setPreviewError('')
      } else {
        setPreview(null)
        setPreviewError(data?.error || 'Could not preview recipients.')
      }
    }, 450)
    return () => {
      alive = false
      clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [campaignId, title, body, category, JSON.stringify(segment), JSON.stringify(deepLink), formValid])

  function resetCompose(): void {
    setCampaignId(newCampaignId())
    setCampaignName('')
    setTitle('')
    setBody('')
    setCategory('broadcast')
    setSegmentType('all-customers')
    setSelectedUids([])
    setUserSearch('')
    setLinkType('none')
    setScheduledLocal('')
    setConfirming(false)
    setPreview(null)
    setShowAdvanced(false)
    setStep(0)
    setMode('list')
  }

  async function send(test: boolean): Promise<void> {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const scheduledAt = scheduledLocal ? new Date(scheduledLocal).getTime() : null
      const payload: Record<string, unknown> = {
        // Test sends get their own id so they never block the real campaign.
        campaignId: test ? `${campaignId}-test-${Date.now().toString(36)}` : campaignId,
        campaignName,
        title: title.trim(),
        body: body.trim(),
        category,
        segment,
        deepLink,
      }
      if (test) {
        const uid = auth.currentUser?.uid
        if (!uid) throw new Error('Sign in again to send a test.')
        payload.testUid = uid
      } else if (scheduledAt && scheduledAt > Date.now()) {
        payload.scheduledAt = scheduledAt
      }
      const { status, data } = await api('/api/broadcast', {
        method: 'POST',
        body: JSON.stringify(payload),
      })
      if (status !== 200) throw new Error(data?.error || 'Send failed.')
      if (test) {
        setNotice('Test sent to you — check your inbox (and push if registered).')
      } else if (data?.scheduled) {
        setNotice('Campaign scheduled.')
        resetCompose()
      } else if (data?.alreadySent) {
        setNotice('This campaign was already sent — nothing was re-sent.')
      } else {
        const c = data?.counts as Counts | undefined
        setNotice(
          c
            ? `Sent. Inbox ${c.inboxWritten} · push ${c.pushSent} sent / ${c.pushFailed} failed · deferred ${c.deferred} · pruned ${c.tokensPruned}.`
            : 'Sent.',
        )
        resetCompose()
      }
      void loadHistory()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Send failed.')
    } finally {
      setBusy(false)
      setConfirming(false)
    }
  }

  const audienceLabel =
    segmentType === 'explicit' ? `Specific people (${selectedUids.length} selected)`
    : segmentType === 'shop-followers' ? 'Followers of one shop'
    : segmentType === 'category-engaged' ? 'People who claimed a coupon in a category'
    : 'All customers'

  const stepTitle = ['What to say', 'Who should get it', 'Check & send'][step]

  if (mode === 'list') {
    return (
      <div className="admin-reports">
        <div className="admin-card admin-detailcard">
          <p className="admin-cellsub" style={{ marginTop: 0 }}>
            Send a message to customers — it appears in their inbox and as a push.
          </p>
          <button
            type="button"
            className="admin-btn admin-btn-verify"
            onClick={() => {
              setStep(0)
              setMode('compose')
            }}
          >
            New notification
          </button>
        </div>

        <div>
          <h3 className="admin-sectitle">Sent notifications</h3>
          {history.length === 0 ? (
            <div className="admin-card">
              <p className="admin-empty">No notifications sent yet.</p>
            </div>
          ) : (
            <div className="admin-card">
              {history.map((c) => (
                <div key={c.campaignId} className="admin-feedrow">
                  <div className="admin-feedmain">
                    <strong>{c.title || c.campaignId}</strong>
                    <span className="admin-feedsub">
                      {c.sentAt ? new Date(c.sentAt).toLocaleString('en-IN') : ''}
                      {c.counts ? ` · sent to ${c.counts.inboxWritten} people` : ''}
                      {c.isTest ? ' · test' : ''}
                    </span>
                  </div>
                  <span className={`admin-chip admin-chip-${c.status === 'sent' ? 'live' : c.status === 'scheduled' ? 'scheduled' : 'pending'}`}>
                    {c.status}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="admin-reports">
      <div className="admin-card admin-detailcard">
        <button
          type="button"
          className="admin-ghostbtn"
          onClick={resetCompose}
        >
          ← All notifications
        </button>
        <h2 className="nz-wiz-title">New notification</h2>
        <div className="nz-wiz-progress" aria-hidden="true">
          {[0, 1, 2].map((seg) => (
            <span key={seg} className={`nz-wiz-seg${seg <= step ? ' is-done' : ''}`} />
          ))}
        </div>
        <p className="nz-wiz-cap">Step {step + 1} of 3 · {stepTitle}</p>

        {step === 0 && (
          <div>
            <label className="nz-wiz-label nz-wiz-field" htmlFor="nz-title">Title</label>
            <input
              id="nz-title"
              className="nz-wiz-input"
              value={title}
              maxLength={80}
              placeholder="e.g. Festive sale is live"
              onChange={(e) => setTitle(e.target.value)}
            />
            <label className="nz-wiz-label nz-wiz-field" htmlFor="nz-body">Message</label>
            <textarea
              id="nz-body"
              className="nz-wiz-textarea"
              value={body}
              maxLength={200}
              rows={3}
              placeholder="What should customers see?"
              onChange={(e) => setBody(e.target.value)}
            />
            <p className="nz-wiz-hint">This is what customers see in their inbox and as a push.</p>
          </div>
        )}

        {step === 1 && (
          <div>
            <span className="nz-wiz-label nz-wiz-field" id="nz-sendto-label">Send to</span>
            <div className="nz-wiz-choicelist" role="radiogroup" aria-labelledby="nz-sendto-label">
              {([
                { value: 'all-customers', name: 'All customers', sub: 'Everyone who signed up, except business accounts' },
                { value: 'shop-followers', name: 'Followers of one shop', sub: 'Pick the shop below' },
                { value: 'category-engaged', name: 'Claimed a coupon in a category', sub: 'Pick the category below' },
                { value: 'explicit', name: 'Choose specific people', sub: 'Tick names from the full list' },
              ] as Array<{ value: SegmentType; name: string; sub: string }>).map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={segmentType === opt.value}
                  className={`nz-wiz-choice${segmentType === opt.value ? ' is-selected' : ''}`}
                  onClick={() => setSegmentType(opt.value)}
                >
                  <span className="nz-wiz-radio" aria-hidden="true">
                    {segmentType === opt.value && <span className="nz-wiz-dot" />}
                  </span>
                  <span>
                    <span className="nz-wiz-choice-name">{opt.name}</span>
                    <span className="nz-wiz-choice-sub">{opt.sub}</span>
                  </span>
                </button>
              ))}
            </div>

            {segmentType === 'shop-followers' && (
              <div className="nz-wiz-field">
                <label className="nz-wiz-label" htmlFor="nz-seg-shop">Shop</label>
                <select
                  id="nz-seg-shop"
                  className="nz-wiz-input"
                  value={segShopUid}
                  onChange={(e) => setSegShopUid(e.target.value)}
                >
                  <option value="">Select a shop…</option>
                  {shops.map((sh) => (
                    <option key={sh.uid} value={sh.uid}>{sh.shop.name || sh.uid}</option>
                  ))}
                </select>
              </div>
            )}

            {segmentType === 'category-engaged' && (
              <div className="nz-wiz-field">
                <label className="nz-wiz-label" htmlFor="nz-seg-cat">Category</label>
                <select
                  id="nz-seg-cat"
                  className="nz-wiz-input"
                  value={segCategory}
                  onChange={(e) => setSegCategory(e.target.value)}
                >
                  <option value="">Select a category…</option>
                  {categories.map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
              </div>
            )}

            {segmentType === 'explicit' && (
              <div className="nz-wiz-field">
                <p className="nz-wiz-hint" style={{ marginTop: 0 }}>
                  {selectedUids.length} of 100 selected · tap to pick
                </p>
                <input
                  className="nz-wiz-input"
                  value={userSearch}
                  placeholder="Search by name, email, phone…"
                  aria-label="Search users"
                  onChange={(e) => setUserSearch(e.target.value)}
                />
                <div className="nz-wiz-picker" role="group" aria-label="Users">
                  {filteredUsers.length === 0 && (
                    <p className="admin-empty" style={{ padding: '1rem' }}>No users match.</p>
                  )}
                  {filteredUsers.map((u) => {
                    const checked = selectedUids.includes(u.uid)
                    const disabled = !checked && selectedUids.length >= 100
                    return (
                      <button
                        key={u.uid}
                        type="button"
                        aria-pressed={checked}
                        disabled={disabled}
                        className={`nz-wiz-person${checked ? ' is-on' : ''}${disabled ? ' is-off' : ''}`}
                        onClick={() => toggleUser(u.uid)}
                      >
                        <span className="nz-wiz-check" aria-hidden="true">
                          {checked && (
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3.2} strokeLinecap="round" strokeLinejoin="round"><path d="m4.5 12.5 5 5 10-11" /></svg>
                          )}
                        </span>
                        <span style={{ flex: 1, minWidth: 0 }}>
                          <span className="nz-wiz-choice-name">{u.name || u.email || u.mobile || u.uid.slice(0, 8)}</span>
                          <span className="nz-wiz-choice-sub">
                            {[u.email, u.mobile].filter(Boolean).join(' · ') || u.uid}
                            {u.userType === 'business' ? ' · business' : ''}
                          </span>
                        </span>
                      </button>
                    )
                  })}
                </div>
                {selectedUids.length > 0 && (
                  <button
                    type="button"
                    className="admin-ghostbtn"
                    style={{ marginTop: '0.5rem' }}
                    onClick={() => setSelectedUids([])}
                  >
                    Clear selection
                  </button>
                )}
              </div>
            )}

            {previewError && <p className="admin-actionerror" role="alert">{previewError}</p>}
            {preview && (
              <p className="nz-wiz-hint" role="status">
                Will reach about {preview.targeted} people
              </p>
            )}
          </div>
        )}

        {step === 2 && (
          <div>
            <div className="admin-rejectbox" style={{ borderStyle: 'solid', marginTop: 0 }}>
              <strong>{title || 'Untitled'}</strong>
              <p className="admin-cellsub" style={{ marginTop: '0.25rem' }}>{body}</p>
              <p className="admin-cellsub">To: {audienceLabel}</p>
              {preview && (
                <p className="admin-offernote" style={{ color: 'var(--color-ink)' }} role="status">
                  Will reach about {preview.targeted} people
                </p>
              )}
              {previewError && <p className="admin-actionerror" role="alert">{previewError}</p>}
            </div>

            <button
              type="button"
              className="admin-ghostbtn"
              aria-expanded={showAdvanced}
              onClick={() => setShowAdvanced((v) => !v)}
              style={{ marginTop: '1rem' }}
            >
              {showAdvanced ? 'Hide advanced options' : 'Advanced options'}
            </button>
            {showAdvanced && (
              <div className="admin-rejectbox" style={{ marginTop: '0.5rem' }}>
                <label className="admin-rejectlabel" htmlFor="nz-campaign-name">Campaign name (for your records)</label>
                <input
                  id="nz-campaign-name"
                  className="admin-search"
                  value={campaignName}
                  maxLength={80}
                  placeholder="e.g. March grocery fest"
                  onChange={(e) => setCampaignName(e.target.value)}
                />
                <label className="admin-rejectlabel" htmlFor="nz-category" style={{ marginTop: '1rem' }}>
                  Type (respects customers' notification settings)
                </label>
                <select
                  id="nz-category"
                  className="admin-select"
                  value={category}
                  onChange={(e) => setCategory(e.target.value as CategoryKey)}
                >
                  {CATEGORIES.map((c) => (
                    <option key={c.key} value={c.key}>{c.label}</option>
                  ))}
                </select>

                <h3 className="admin-sectitle">Open when tapped</h3>
                <div className="admin-toolbar">
                  <select
                    className="admin-select"
                    value={linkType}
                    aria-label="Deep link"
                    onChange={(e) => setLinkType(e.target.value as LinkType)}
                  >
                    <option value="none">Nothing (just show the message)</option>
                    <option value="offer">Shop offer</option>
                    <option value="fixed">Fixed screen</option>
                  </select>

                  {linkType === 'offer' && (
                    <>
                      <select
                        className="admin-select"
                        value={linkShopUid}
                        aria-label="Link shop"
                        onChange={(e) => {
                          setLinkShopUid(e.target.value)
                          setLinkOfferId('')
                        }}
                      >
                        <option value="">Select a shop…</option>
                        {shops.map((sh) => (
                          <option key={sh.uid} value={sh.uid}>{sh.shop.name || sh.uid}</option>
                        ))}
                      </select>
                      <select
                        className="admin-select"
                        value={linkOfferId}
                        aria-label="Link offer"
                        onChange={(e) => setLinkOfferId(e.target.value)}
                      >
                        <option value="">Select an offer…</option>
                        {linkOffers.map((o) => (
                          <option key={o.offer.id} value={o.offer.id}>{o.offer.title || o.offer.id}</option>
                        ))}
                      </select>
                    </>
                  )}

                  {linkType === 'fixed' && (
                    <select
                      className="admin-select"
                      value={linkTarget}
                      aria-label="Fixed target"
                      onChange={(e) => setLinkTarget(e.target.value as typeof linkTarget)}
                    >
                      <option value="home">App home</option>
                      <option value="coupons">My coupons</option>
                      <option value="saved">Saved offers</option>
                    </select>
                  )}
                </div>

                <label className="admin-rejectlabel" htmlFor="nz-scheduled" style={{ marginTop: '1rem' }}>
                  Send later (optional)
                </label>
                <input
                  id="nz-scheduled"
                  type="datetime-local"
                  className="admin-select"
                  value={scheduledLocal}
                  onChange={(e) => setScheduledLocal(e.target.value)}
                />
              </div>
            )}

            {error && <p className="admin-actionerror" role="alert">{error}</p>}
            {notice && <p className="admin-offernote" style={{ color: 'var(--color-green)' }} role="status">{notice}</p>}

            <div className="admin-actions" style={{ marginTop: '1.2rem' }}>
              <button
                type="button"
                className="admin-btn admin-btn-reject"
                disabled={busy || !formValid}
                onClick={() => void send(true)}
              >
                Send test to me
              </button>
              {!confirming ? (
                <button
                  type="button"
                  className="admin-btn admin-btn-verify"
                  disabled={busy || !formValid}
                  onClick={() => setConfirming(true)}
                >
                  Send
                </button>
              ) : (
                <>
                  <span role="status">
                    Send to {preview ? preview.targeted : '…'} people?
                  </span>
                  <button
                    type="button"
                    className="admin-btn admin-btn-verify"
                    disabled={busy || !formValid}
                    onClick={() => void send(false)}
                  >
                    Confirm send
                  </button>
                  <button
                    type="button"
                    className="admin-ghostbtn"
                    disabled={busy}
                    onClick={() => setConfirming(false)}
                  >
                    Cancel
                  </button>
                </>
              )}
            </div>
          </div>
        )}

        {step < 2 && (
          <div className="nz-wiz-foot">
            {step > 0 && (
              <button
                type="button"
                className="admin-ghostbtn"
                onClick={() => setStep(step - 1)}
              >
                Back
              </button>
            )}
            <button
              type="button"
              className="admin-btn admin-btn-verify"
              disabled={!formValid || (step === 0 && !(title.trim() && body.trim())) || (step === 1 && !segmentReady)}
              onClick={() => setStep(step + 1)}
            >
              Continue
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
