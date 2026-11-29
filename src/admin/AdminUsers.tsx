import { useState } from 'react'
import type { AdminUserEntry } from '../business/adminUsers'
import { downloadCsv } from './bitsShared'

type Props = {
  users: AdminUserEntry[]
  shops: Array<{ uid: string; name: string }>
  loading: boolean
  onRefresh: () => void
}

export default function AdminUsers({ users, shops, loading, onRefresh }: Props) {
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()
  const rows = q
    ? users.filter((user) =>
        [user.name, user.email, user.mobile, user.uid].some((field) =>
          field.toLowerCase().includes(q),
        ),
      )
    : users

  return (
    <div className="admin-users">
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
              ['uid', 'name', 'email', 'mobile', 'phoneVerified', 'emailVerified', 'shop'],
              ...rows.map((user) => [
                user.uid,
                user.name,
                user.email,
                user.mobile,
                user.phoneVerified ? 'yes' : 'no',
                user.emailVerified ? 'yes' : 'no',
                shops.find((shop) => shop.uid === user.uid)?.name ?? '',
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
        <p className="admin-empty">{q ? 'No accounts match.' : 'No accounts yet.'}</p>
      ) : (
        <div className="admin-card admin-tablewrap">
          <table className="admin-table">
            <thead>
              <tr><th>Name</th><th>Email</th><th>Phone</th><th>Shop</th><th>Phone OTP</th><th>Email OTP</th></tr>
            </thead>
            <tbody>
              {rows.map((user) => (
                <tr key={user.uid}>
                  <td data-label="Name">
                    <span className="admin-cellmain">{user.name || 'Unnamed'}</span>
                    <span className="admin-cellsub admin-mono">{user.uid.slice(0, 10)}…</span>
                  </td>
                  <td data-label="Email">{user.email || '—'}</td>
                  <td data-label="Phone">{user.mobile || '—'}</td>
                  <td data-label="Shop">{shops.find((shop) => shop.uid === user.uid)?.name || '—'}</td>
                  <td data-label="Phone OTP"><span className={`admin-chip admin-chip-${user.phoneVerified ? 'verified' : 'pending'}`}>{user.phoneVerified ? 'Verified' : 'Pending'}</span></td>
                  <td data-label="Email OTP"><span className={`admin-chip admin-chip-${user.emailVerified ? 'verified' : 'pending'}`}>{user.emailVerified ? 'Verified' : 'Pending'}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
