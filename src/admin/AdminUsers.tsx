import { useState } from 'react'
import type { AdminUserEntry } from '../business/adminUsers'
import type { AdminShopEntry } from '../business/shop'
import { downloadCsv, formatWhen, statusOf, STATUS_LABEL } from './bitsShared'

type Props = {
  users: AdminUserEntry[]
  /** Full shop entries (not just names) — merchant identities live there. */
  shops: AdminShopEntry[]
  loading: boolean
  onRefresh: () => void
  /** Jumps to the shop's full registration screen in the Shops tab. */
  onOpenShop: (uid: string) => void
}

/** One joined row: the account doc merged with its shop (when it has one). */
type Row = {
  user: AdminUserEntry
  shop: AdminShopEntry | null
}

function phoneLabel(raw: string | undefined): string {
  const digits = (raw ?? '').replace(/\D/g, '')
  const local = digits.length > 10 ? digits.slice(-10) : digits
  return local ? `+91 ${local}` : (raw ?? '')
}

function displayName(row: Row): string {
  return (
    row.user.name ||
    row.shop?.shop.ownerName ||
    row.shop?.shop.name ||
    'Unnamed'
  )
}

function displayPhone(row: Row): string {
  const raw = row.user.mobile || row.shop?.shop.customerPhone || ''
  return raw ? phoneLabel(raw) : '—'
}

/** 'Business' only once verified (or flagged); a registered-but-unverified
    merchant is neither a plain customer nor a business yet. */
function typeLabel(row: Row): { label: string; tone: string } {
  if (row.user.userType === 'business' || row.shop?.shop.verification === 'verified') {
    return { label: 'Business', tone: 'verified' }
  }
  if (row.shop) return { label: 'Merchant', tone: 'pending' }
  return { label: 'User', tone: 'setup' }
}

function flagChip(done: boolean): { label: string; tone: string } {
  // Absence of a flag is not proof of "pending" (merchant phone sign-in is
  // Firebase Auth, never written here) — show a dash instead of claiming.
  return done
    ? { label: 'Verified', tone: 'verified' }
    : { label: '—', tone: 'setup' }
}

export default function AdminUsers({ users, shops, loading, onRefresh, onOpenShop }: Props) {
  const [query, setQuery] = useState('')
  const [openUid, setOpenUid] = useState<string | null>(null)

  // Join accounts with shops by uid, and include shop-only accounts
  // (a shop exists but its users doc doesn't) so no business is missing.
  const byUid = new Map<string, Row>()
  for (const user of users) {
    byUid.set(user.uid, {
      user,
      shop: shops.find((shop) => shop.uid === user.uid) ?? null,
    })
  }
  for (const shop of shops) {
    if (byUid.has(shop.uid)) continue
    byUid.set(shop.uid, {
      user: {
        uid: shop.uid,
        name: shop.shop.ownerName ?? '',
        mobile: shop.shop.customerPhone ?? '',
        email: '',
        whatsappNumber: '',
        userType: shop.shop.verification === 'verified' ? 'business' : 'user',
        phoneVerified: false,
        emailVerified: false,
        updatedAt: '',
      },
      shop,
    })
  }
  const all = [...byUid.values()].sort((a, b) =>
    displayName(a).localeCompare(displayName(b)),
  )

  const q = query.trim().toLowerCase()
  const rows = q
    ? all.filter((row) =>
        [
          displayName(row),
          row.user.email,
          displayPhone(row),
          row.user.whatsappNumber,
          row.user.uid,
          row.shop?.shop.name ?? '',
        ].some((field) => field.toLowerCase().includes(q)),
      )
    : all

  const open = openUid ? (byUid.get(openUid) ?? null) : null

  if (open) {
    return (
      <UserDetailScreen
        row={open}
        onBack={() => setOpenUid(null)}
        onOpenShop={onOpenShop}
      />
    )
  }

  return (
    <>
      <div className="admin-toolbar">
        <input
          className="admin-search"
          value={query}
          placeholder="Search name, email, phone, uid…"
          aria-label="Search accounts"
          onChange={(event) => setQuery(event.target.value)}
        />
        <button type="button" className="admin-ghostbtn" onClick={onRefresh}>Refresh</button>
        <button
          type="button"
          className="admin-ghostbtn"
          onClick={() =>
            downloadCsv('nearzoop-accounts.csv', [
              ['uid', 'name', 'email', 'phone', 'whatsapp', 'type', 'shop', 'shopStatus', 'phoneVerified', 'emailVerified', 'updated'],
              ...rows.map((row) => [
                row.user.uid,
                displayName(row),
                row.user.email,
                row.user.mobile || row.shop?.shop.customerPhone || '',
                row.user.whatsappNumber,
                typeLabel(row).label,
                row.shop?.shop.name ?? '',
                row.shop ? STATUS_LABEL[statusOf(row.shop.shop)] : '',
                row.user.phoneVerified ? 'yes' : 'no',
                row.user.emailVerified ? 'yes' : 'no',
                row.user.updatedAt,
              ]),
            ])
          }
        >
          Export CSV
        </button>
      </div>

      {loading ? (
        <p className="admin-empty" role="status">Loading accounts…</p>
      ) : rows.length === 0 ? (
        <div className="admin-card">
          <p className="admin-empty">{q ? 'No accounts match.' : 'No accounts yet.'}</p>
        </div>
      ) : (
        <ul className="admin-shopgrid">
          {rows.map((row) => {
            const type = typeLabel(row)
            return (
              <li key={row.user.uid}>
                <button
                  type="button"
                  className="admin-shopcard"
                  onClick={() => setOpenUid(row.user.uid)}
                  aria-label={`Open ${displayName(row)} details`}
                >
                  <span className="admin-shopcardhead">
                    <span className="admin-shopcardphoto admin-shopcardmono" aria-hidden="true">
                      {displayName(row).trim().charAt(0).toUpperCase() || '?'}
                    </span>
                    <span className="admin-shopcardtitle">
                      <span className="admin-cellmain">{displayName(row)}</span>
                      <span className="admin-cellsub">{row.user.email || row.user.uid.slice(0, 10) + '…'}</span>
                    </span>
                    <span className={`admin-chip admin-chip-${type.tone}`}>{type.label}</span>
                  </span>
                  <span className="admin-shopcardmeta">
                    <span><em>Email</em>{row.user.email || '—'}</span>
                    <span><em>Phone</em>{displayPhone(row)}</span>
                    <span><em>WhatsApp</em>{row.user.whatsappNumber ? phoneLabel(row.user.whatsappNumber) : '—'}</span>
                    <span>
                      <em>Shop</em>
                      {row.shop ? row.shop.shop.name || 'Unnamed shop' : '—'}
                    </span>
                    <span>
                      <em>Phone OTP</em>
                      <span className={`admin-chip admin-chip-${flagChip(row.user.phoneVerified).tone}`}>
                        {flagChip(row.user.phoneVerified).label}
                      </span>
                    </span>
                    <span>
                      <em>Email OTP</em>
                      <span className={`admin-chip admin-chip-${flagChip(row.user.emailVerified).tone}`}>
                        {flagChip(row.user.emailVerified).label}
                      </span>
                    </span>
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

/** Full account screen: everything on the account doc, joined with the
    linked shop's summary when there is one. */
function UserDetailScreen({
  row,
  onBack,
  onOpenShop,
}: {
  row: Row
  onBack: () => void
  onOpenShop: (uid: string) => void
}) {
  const { user, shop } = row
  const type = typeLabel(row)
  const phoneOtp = flagChip(user.phoneVerified)
  const emailOtp = flagChip(user.emailVerified)

  return (
    <div className="admin-shopdetail">
      <button type="button" className="admin-ghostbtn admin-detailback" onClick={onBack}>
        ← All users
      </button>
      <div className="admin-card admin-detailcard">
        <header className="admin-drawerhead">
          <div>
            <h2 className="admin-drawertitle">{displayName(row)}</h2>
            <span className={`admin-chip admin-chip-${type.tone}`}>{type.label}</span>
          </div>
        </header>

        <dl className="admin-fieldgrid">
          <div>
            <dt>Name</dt>
            <dd>{displayName(row)}</dd>
          </div>
          <div>
            <dt>Email</dt>
            <dd>{user.email || '—'}</dd>
          </div>
          <div>
            <dt>Phone</dt>
            <dd>{displayPhone(row)}</dd>
          </div>
          <div>
            <dt>WhatsApp</dt>
            <dd>{user.whatsappNumber ? phoneLabel(user.whatsappNumber) : '—'}</dd>
          </div>
          <div>
            <dt>Phone OTP</dt>
            <dd>
              <span className={`admin-chip admin-chip-${phoneOtp.tone}`}>{phoneOtp.label}</span>
            </dd>
          </div>
          <div>
            <dt>Email OTP</dt>
            <dd>
              <span className={`admin-chip admin-chip-${emailOtp.tone}`}>{emailOtp.label}</span>
            </dd>
          </div>
          <div>
            <dt>Account UID</dt>
            <dd className="admin-mono">{user.uid}</dd>
          </div>
          <div>
            <dt>Profile updated</dt>
            <dd>{user.updatedAt ? new Date(user.updatedAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—'}</dd>
          </div>
        </dl>

        <h3 className="admin-sectitle">Linked shop</h3>
        {shop ? (
          <>
            <dl className="admin-fieldgrid">
              <div>
                <dt>Shop</dt>
                <dd>{shop.shop.name || '—'}</dd>
              </div>
              <div>
                <dt>Status</dt>
                <dd><span className={`admin-chip admin-chip-${statusOf(shop.shop)}`}>{STATUS_LABEL[statusOf(shop.shop)]}</span></dd>
              </div>
              <div>
                <dt>Owner</dt>
                <dd>{shop.shop.ownerName || '—'}</dd>
              </div>
              <div>
                <dt>Category</dt>
                <dd>{shop.shop.category || '—'}</dd>
              </div>
              <div>
                <dt>Phone</dt>
                <dd>{shop.shop.customerPhone ? phoneLabel(shop.shop.customerPhone) : '—'}</dd>
              </div>
              <div>
                <dt>Updated</dt>
                <dd>{formatWhen(shop.shop.updatedAt)}</dd>
              </div>
            </dl>
            <div className="admin-actions">
              <button
                type="button"
                className="admin-btn admin-btn-verify"
                onClick={() => onOpenShop(shop.uid)}
              >
                Open shop screen
              </button>
            </div>
          </>
        ) : (
          <p className="admin-empty">No shop linked to this account.</p>
        )}
      </div>
    </div>
  )
}
