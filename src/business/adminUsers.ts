/** Admin read of the account docs. `users/{uid}` holds the customer's
    profile plus the phone/email verification flags written by the OTP
    endpoints; the Firebase Auth phone number is never stored here. */

import { collection, getDocs } from 'firebase/firestore'
import { db } from '../firebase'

export type AdminUserEntry = {
  uid: string
  name: string
  mobile: string
  email: string
  phoneVerified: boolean
  emailVerified: boolean
  updatedAt: string
}

export async function listAdminUsers(): Promise<AdminUserEntry[]> {
  const snap = await getDocs(collection(db, 'users'))
  return snap.docs
    .map((entry) => {
      const data = entry.data()
      const profile = (data.profile ?? {}) as {
        name?: string
        phone?: string
        email?: string
        stampMs?: number
      }
      const stamp = profile.stampMs
      return {
        uid: entry.id,
        name: profile.name?.trim() || '',
        mobile: profile.phone?.trim() || '',
        email: String(data.email ?? profile.email ?? '').trim(),
        phoneVerified: data.phoneVerified === true,
        emailVerified: data.emailVerified === true,
        updatedAt:
          typeof stamp === 'number' ? new Date(stamp).toISOString() : '',
      }
    })
    .sort((a, b) => a.name.localeCompare(b.name) || a.uid.localeCompare(b.uid))
}
