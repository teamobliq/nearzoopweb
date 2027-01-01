import { useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
} from 'firebase/auth'
import { auth } from '../firebase'
import {
  approvedStatus,
  deleteOffer,
  deleteShopReport,
  respondToShopReport,
  setHolidayMode,
  setOfferStatus,
  setVerification,
  watchAllShopReports,
  watchAllShops,
  watchShopOffers,
  type AdminOfferEntry,
  type AdminReportEntry,
  type AdminShopEntry,
  type OfferRecord,
} from '../business/shop'
import {
  deleteRedemptionReport,
  respondToRedemptionReport,
  watchRedemptionReports,
  type RedemptionReport,
} from '../business/redemptions'
import { listAdminUsers, type AdminUserEntry } from '../business/adminUsers'
import AdminOverview from './AdminOverview'
import AdminOffers from './AdminOffers'
import AdminReports from './AdminReports'
import AdminShops from './AdminShops'
import AdminUsers from './AdminUsers'
import { downloadCsv } from './bitsShared'
import '../screens/auth.css'
import './admin.css'

const FALLBACK = 'Something went wrong. Please try again.'

const ERROR_MESSAGES: Record<string, string> = {
  'popup-blocked':
    'The sign-in popup was blocked. Allow popups for this site and try again.',
  'popup-closed-by-user': 'Sign-in was cancelled before it finished.',
  'cancelled-popup-request': 'Only one sign-in window can be open at a time.',
  'unauthorized-domain':
    "This domain isn't authorized for sign-in. Add it in the Firebase console under Authentication → Settings → Authorized domains.",
  'operation-not-allowed':
    "Google sign-in isn't enabled for this project in the Firebase console yet.",
  'network-request-failed': 'Network trouble. Check your connection and try again.',
}

function errorCode(err: unknown): string | null {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    return String((err as { code: unknown }).code).replace(/^auth\//, '')
  }
  return null
}

function describe(err: unknown): string {
  const code = errorCode(err)
  if (code === null && err instanceof Error && err.message) {
    return err.message
  }
  const mapped = code !== null && ERROR_MESSAGES[code]
  // Unmapped codes surface in parentheses — easiest way to debug a new one.
  return mapped || (code ? `${FALLBACK} (${code})` : FALLBACK)
}

/**
 * The admin allow-list: Google account addresses that may open this console,
 * comma separated in VITE_ADMIN_EMAILS. Empty or missing means NOBODY gets
 * in — by design. The lock screen shows the visitor's own address so the
 * owner can add themselves.
 */
const ADMIN_EMAILS = ((import.meta.env.VITE_ADMIN_EMAILS as string | undefined) ?? '')
  .split(',')
  .map((entry) => entry.trim().toLowerCase())
  .filter(Boolean)

function isAdminEmail(email: string | null): boolean {
  return email !== null && ADMIN_EMAILS.includes(email.toLowerCase())
}

/** The official four-colour G, same as the customer sign-in button. */
function GoogleIcon() {
  return (
    <svg className="auth-icon" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  )
}

type Tab = 'overview' | 'shops' | 'offers' | 'reports' | 'users'

const TAB_LABEL: Record<Tab, string> = {
  overview: 'Overview',
  shops: 'Shops',
  offers: 'Offers',
  reports: 'Reports',
  users: 'Users',
}

const TABS = Object.keys(TAB_LABEL) as Tab[]

const TAB_ICON: Record<Tab, ReactNode> = {
  overview: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true"><rect x="3" y="3" width="7" height="9" rx="1.5" /><rect x="14" y="3" width="7" height="5" rx="1.5" /><rect x="14" y="12" width="7" height="9" rx="1.5" /><rect x="3" y="16" width="7" height="5" rx="1.5" /></svg>
  ),
  shops: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 7 5.5 3h13L20 7" /><path d="M4 7h16v2a2.5 2.5 0 0 1-5 0 2.5 2.5 0 0 1-6 0 2.5 2.5 0 0 1-5 0Z" /><path d="M5.5 11.5V21h13v-9.5" /></svg>
  ),
  offers: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12.6 2.9 21 11.3a2 2 0 0 1 0 2.8l-7.3 7.3a2 2 0 0 1-2.8 0L2.6 13a2 2 0 0 1 0-2.8L9.9 2.9a2 2 0 0 1 2.7 0Z" /><circle cx="7.5" cy="7.5" r="1" fill="currentColor" /></svg>
  ),
  reports: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 21V4" /><path d="M5 4h13l-2.5 4L18 12H5" /></svg>
  ),
  users: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3.5" /><path d="M3 20c.8-3.2 3.2-5 6-5s5.2 1.8 6 5" /><path d="M16 5.2a3.5 3.5 0 0 1 0 6.3M17.5 15.3c2 .7 3.3 2.3 3.8 4.7" /></svg>
  ),
}

const TAB_SUBTITLE: Record<Tab, string> = {
  overview: 'Live totals, fee revenue and the latest shop activity.',
  shops: 'Every merchant — verify, pause or export the roster.',
  offers: 'Submitted offers awaiting a verdict, and everything live.',
  reports: 'Customer reports and redemption disputes to resolve.',
  users: 'Every signed-in account on NearZoop.',
}

function tabFromUrl(): Tab {
  const raw = new URLSearchParams(window.location.search).get('tab')
  return TABS.includes(raw as Tab) ? (raw as Tab) : 'overview'
}

/** The secret ops console at /nz-admin: Google sign-in gated by an env
    allow-list, then a live view over every shop and offer. */
export default function AdminPanel() {
  const [booting, setBooting] = useState(true)
  const [signedIn, setSignedIn] = useState(false)
  const [authorized, setAuthorized] = useState(false)

  const [signing, setSigning] = useState(false)
  const [error, setError] = useState('')

  // Panel data — null until the first Firestore snapshot lands.
  const [tab, setTab] = useState<Tab>(tabFromUrl)
  const [selectedShopUid, setSelectedShopUid] = useState<string | null>(null)
  const [refreshNonce, setRefreshNonce] = useState(0)
  const [shops, setShops] = useState<AdminShopEntry[] | null>(null)
  // Offers arrive per shop — scoped subcollection queries (collection-group
  // queries are gated by the broadest matching rule, the /{document=**}
  // catch-all, which proved fragile) — and merge into one list here.
  const [offersByShop, setOffersByShop] = useState<Map<string, OfferRecord[]>>(
    () => new Map(),
  )
  // The feeds retry on failure; these surface why instead of an endless
  // "Loading…" (empty = snapshots are landing).
  const [shopsError, setShopsError] = useState('')
  const [offerErrors, setOfferErrors] = useState<Map<string, string>>(
    () => new Map(),
  )
  const [reports, setReports] = useState<AdminReportEntry[] | null>(null)
  const [redemptions, setRedemptions] = useState<RedemptionReport[] | null>(null)
  const [users, setUsers] = useState<AdminUserEntry[] | null>(null)
  const [usersError, setUsersError] = useState('')

  useEffect(() => {
    return onAuthStateChanged(auth, (user) => {
      setSignedIn(Boolean(user))
      setAuthorized(isAdminEmail(user?.email ?? null))
      setBooting(false)
    })
  }, [])

  useEffect(() => {
    if (!authorized) return
    return watchAllShops(setShops, (message) => setShopsError(message ?? ''))
  }, [authorized])

  // One subscription per known shop; re-subscribes only when the set of
  // shop uids changes (the joined string keeps the effect stable).
  const shopUids = (shops ?? []).map((entry) => entry.uid).join(',')

  useEffect(() => {
    if (!authorized || !shopUids) return
    const unsubs = shopUids.split(',').map((uid) =>
      watchShopOffers(
        uid,
        (list) =>
          setOffersByShop((prev) => {
            const next = new Map(prev)
            next.set(uid, list)
            return next
          }),
        (message) =>
          setOfferErrors((prev) => {
            const next = new Map(prev)
            if (message === null) next.delete(uid)
            else next.set(uid, message)
            return next
          }),
      ),
    )
    return () => unsubs.forEach((unsub) => unsub())
  }, [authorized, shopUids])

  // Merged, newest first across shops.
  const offers = useMemo<AdminOfferEntry[] | null>(() => {
    if (shops === null) return null
    const entries: AdminOfferEntry[] = []
    for (const [uid, list] of offersByShop) {
      for (const offer of list) entries.push({ shopUid: uid, offer })
    }
    entries.sort((a, b) =>
      (b.offer.createdAt ?? '').localeCompare(a.offer.createdAt ?? ''),
    )
    return entries
  }, [shops, offersByShop])

  // Tabs live in the URL so refresh keeps the section and Back steps through.
  useEffect(() => {
    const onPop = () => setTab(tabFromUrl())
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  useEffect(() => {
    if (!authorized) return
    const shopList = shops ?? []
    return watchAllShopReports(shopList, setReports)
  }, [authorized, shopUids])

  useEffect(() => {
    if (!authorized) return
    return watchRedemptionReports(setRedemptions)
  }, [authorized])

  useEffect(() => {
    if (!authorized) return
    let alive = true
    setUsers(null)
    setUsersError('')
    void listAdminUsers()
      .then((list) => {
        if (alive) setUsers(list)
      })
      .catch((err: unknown) => {
        if (alive) setUsersError(err instanceof Error ? err.message : String(err))
      })
    return () => {
      alive = false
    }
  }, [authorized, refreshNonce])

  function selectTab(next: Tab): void {
    if (next === tab) return
    const url = new URL(window.location.href)
    url.searchParams.set('tab', next)
    window.history.pushState({}, '', url)
    setTab(next)
  }

  async function signInGoogle(): Promise<void> {
    setError('')
    setSigning(true)
    try {
      // Replaces any existing session (e.g. a phone sign-in from the
      // merchant flow) with the chosen Google account.
      await signInWithPopup(auth, new GoogleAuthProvider())
      // The auth listener flips the screen once the sign-in lands.
    } catch (err) {
      setError(describe(err))
    } finally {
      setSigning(false)
    }
  }

  async function leave(): Promise<void> {
    await signOut(auth).catch(() => undefined)
    setError('')
  }

  function exportShops(): void {
    downloadCsv('nearzoop-shops.csv', [
      ['uid', 'name', 'owner', 'phone', 'category', 'address', 'status', 'feePaid', 'feeExpiry', 'updated'],
      ...(shops ?? []).map(({ uid, shop }) => [
        uid, shop.name, shop.ownerName ?? '', shop.customerPhone ?? '', shop.category ?? '',
        shop.address ?? '', shop.verification ?? 'pending', shop.paymentDone ? 'yes' : 'no',
        shop.feeExpiresAt ?? '', shop.updatedAt?.toDate?.()?.toISOString() ?? '',
      ]),
    ])
  }

  function exportOffers(): void {
    downloadCsv('nearzoop-offers.csv', [
      ['shopUid', 'offerId', 'title', 'status', 'discount', 'starts', 'ends', 'views', 'saves', 'redemptions'],
      ...(offers ?? []).map(({ shopUid, offer }) => [
        shopUid, offer.id, offer.title ?? '', offer.status ?? 'draft', offer.discountLabel ?? '',
        offer.startsAt ?? '', offer.endsAt ?? '', offer.views ?? 0, offer.saves ?? 0, offer.redemptions ?? 0,
      ]),
    ])
  }

  function exportReports(): void {
    downloadCsv('nearzoop-reports.csv', [
      ['type', 'shopUid', 'shop', 'id', 'title', 'reason', 'status', 'created'],
      ...(reports ?? []).map(({ shopUid, shopName, report }) => [
        'offer', shopUid, shopName, report.id, report.offerTitle ?? report.offerId,
        report.reason, report.status, report.createdAt?.toDate?.()?.toISOString() ?? '',
      ]),
      ...(redemptions ?? []).map((entry) => [
        'redemption', entry.shopUid, entry.shopName, entry.id, entry.offerTitle,
        entry.note, entry.status, entry.createdAt?.toDate?.()?.toISOString() ?? '',
      ]),
    ])
  }

  if (booting) {
    return (
      <main className="admin-page">
        <p className="admin-boot">Checking access…</p>
      </main>
    )
  }

  // ---- Gate: not signed in ------------------------------------------------
  if (!signedIn) {
    return (
      <main className="admin-page">
        <div className="admin-gateshell">
          <span className="admin-locktag">NZ · OPS</span>
          <h1 className="auth-title">Restricted</h1>
          <p className="auth-sub">
            This console is private. Sign in with the Google account that's on
            the allow-list.
          </p>
          <button
            type="button"
            className="btn-secondary"
            disabled={signing}
            onClick={() => void signInGoogle()}
          >
            <GoogleIcon />
            {signing ? 'Opening…' : 'Sign in with Google'}
          </button>
          {error && (
            <p className="auth-error" role="alert">
              {error}
            </p>
          )}
        </div>
      </main>
    )
  }

  // ---- Gate: signed in but not on the allow-list --------------------------
  if (!authorized) {
    const email = auth.currentUser?.email ?? null
    return (
      <main className="admin-page">
        <div className="admin-gateshell">
          <span className="admin-locktile" aria-hidden="true">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="#FFFFFF"
              strokeWidth={2.4}
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <rect x="4.5" y="10.5" width="15" height="10" rx="2.5" />
              <path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" />
            </svg>
          </span>
          <h1 className="admin-locktitle">No access.</h1>
          <p className="admin-lockbody">
            {email ? (
              <>
                This console is limited to specific Google accounts. You're
                signed in as <strong>{email}</strong>. To open it here, add
                that address to <code>VITE_ADMIN_EMAILS</code> in .env and
                restart the dev server.
              </>
            ) : (
              <>
                This console is limited to specific Google accounts, and
                you're signed in without one. Switch with the button below —
                or add your address to <code>VITE_ADMIN_EMAILS</code> in .env.
              </>
            )}
          </p>
          <button
            type="button"
            className="btn-secondary"
            disabled={signing}
            onClick={() => void signInGoogle()}
          >
            <GoogleIcon />
            {signing ? 'Opening…' : 'Sign in with Google'}
          </button>
          {error && (
            <p className="auth-error" role="alert">
              {error}
            </p>
          )}
          <button
            type="button"
            className="admin-ghostbtn"
            onClick={() => void leave()}
          >
            Sign out
          </button>
        </div>
      </main>
    )
  }

  // ---- Panel ---------------------------------------------------------------
  const myEmail = auth.currentUser?.email ?? ''
  const badges: Partial<Record<Tab, number>> = {
    shops: (shops ?? []).filter(
      (e) => e.shop.setupDone && (e.shop.verification ?? 'pending') === 'pending',
    ).length,
    offers: (offers ?? []).filter((e) => (e.offer.status ?? 'draft') === 'review').length,
    reports:
      (reports ?? []).filter((r) => r.report.status === 'open').length +
      (redemptions ?? []).filter((r) => r.status === 'open').length,
    users: users?.length ?? 0,
  }

  return (
    <main className="admin-page admin-page-wide">
      <div className="admin-shell">
        <aside className="admin-sidebar">
          <div className="admin-sidebrand">
            <span className="admin-sidetile" aria-hidden="true">NZ</span>
            <span className="admin-sidebrandtext">
              <strong>NearZoop</strong>
              <em>Admin console</em>
            </span>
          </div>

          <nav className="admin-sidenav" aria-label="Admin sections">
            {TABS.map((key) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                className={`admin-sidenavitem${tab === key ? ' is-active' : ''}`}
                onClick={() => selectTab(key)}
              >
                <span className="admin-sidenavicon" aria-hidden="true">{TAB_ICON[key]}</span>
                {TAB_LABEL[key]}
                {badges[key] ? (
                  <span className="admin-sidebadge">{badges[key]}</span>
                ) : null}
              </button>
            ))}
          </nav>

          <div className="admin-sideexports">
            <span className="admin-sidegroup">Export</span>
            <button type="button" className="admin-sidetool" onClick={exportShops}>Shops CSV</button>
            <button type="button" className="admin-sidetool" onClick={exportOffers}>Offers CSV</button>
            <button type="button" className="admin-sidetool" onClick={exportReports}>Reports CSV</button>
          </div>

          <div className="admin-sideaccount">
            <span className="admin-sideemail" title={myEmail}>{myEmail}</span>
            <div className="admin-sideaccountrow">
              <button type="button" className="admin-sidetool" onClick={() => setRefreshNonce((n) => n + 1)}>Refresh</button>
              <button
                type="button"
                className="admin-sideout"
                onClick={() => void leave()}
              >
                Sign out
              </button>
            </div>
          </div>
        </aside>

        <div className="admin-main">
          <header className="admin-contentbar">
            <div>
              <h1 className="admin-contenttitle">{TAB_LABEL[tab]}</h1>
              <p className="admin-contentsub">{TAB_SUBTITLE[tab]}</p>
            </div>
            <span className="admin-livepill"><span className="admin-livedot" aria-hidden="true" />Live</span>
          </header>

        {(shopsError || offerErrors.size > 0 || usersError) && (
          <div className="admin-feederror" role="alert">
            {shopsError && <p>shops feed — {shopsError}</p>}
            {[...offerErrors.entries()].map(([uid, message]) => (
              <p key={uid}>offers feed ({uid.slice(0, 6)}…) — {message}</p>
            ))}
            {usersError && <p>accounts — {usersError}</p>}
          </div>
        )}

        {tab === 'overview' && (
          <AdminOverview
            shops={shops ?? []}
            offers={offers ?? []}
            loading={shops === null}
            onOpenShop={(uid) => {
              setSelectedShopUid(uid)
              selectTab('shops')
            }}
          />
        )}
        {tab === 'shops' && (
          <AdminShops
            shops={shops ?? []}
            users={users ?? []}
            loading={shops === null}
            selectedShopUid={selectedShopUid}
            onSetVerification={setVerification}
            onSetHoliday={setHolidayMode}
          />
        )}
        {tab === 'offers' && (
          <AdminOffers
            offers={offers ?? []}
            shops={shops ?? []}
            loading={offers === null}
            onDecide={async (shopUid, offerId, verdict, note, fix) => {
              const entry = (offers ?? []).find(
                (candidate) =>
                  candidate.shopUid === shopUid && candidate.offer.id === offerId,
              )
              if (verdict === 'approve') {
                const goingLive = entry ? approvedStatus(entry.offer) : 'live'
                await setOfferStatus(
                  shopUid,
                  offerId,
                  goingLive,
                  '',
                  '',
                  entry?.offer.title,
                  // Only a live approval pings the inbox — a scheduled
                  // approval shows up in the offers list on its own.
                  goingLive === 'live',
                  entry?.offer.discountLabel,
                )
              } else {
                await setOfferStatus(
                  shopUid,
                  offerId,
                  'changes',
                  note ?? '',
                  fix ?? '',
                  entry?.offer.title,
                )
              }
            }}
            onDelete={(shopUid, offerId) => {
              const entry = (offers ?? []).find(
                (candidate) =>
                  candidate.shopUid === shopUid && candidate.offer.id === offerId,
              )
              return deleteOffer(shopUid, offerId, {
                title: entry?.offer.title,
                notify: true,
              })
            }}
          />
        )}
        {tab === 'reports' && (
          <AdminReports
            reports={reports ?? []}
            redemptions={redemptions ?? []}
            onRespondShop={respondToShopReport}
            onDeleteShop={deleteShopReport}
            onRespondRedemption={respondToRedemptionReport}
            onDeleteRedemption={deleteRedemptionReport}
            onExport={exportReports}
          />
        )}
        {tab === 'users' && (
          <AdminUsers
            users={users ?? []}
            shops={(shops ?? []).map(({ uid, shop }) => ({ uid, name: shop.name }))}
            loading={users === null}
            onRefresh={() => setRefreshNonce((n) => n + 1)}
          />
        )}
        </div>
      </div>
    </main>
  )
}
