/** Admin read of the account docs. `users/{uid}` holds the customer's
    profile (name/phone/email inside `profile`) plus top-level fields the
    server and merchant flow write: `email`, `whatsappNumber`,
    `userType`, and the phone/email verification flags. Merchant contact
    details (ownerName/customerPhone) live on the shop doc instead — the
    admin Users tab joins both so businesses don't show up blank. */

import { collection, getDocs } from 'firebase/firestore'
import { db } from '../firebase'

export type AdminUserEntry = {
  uid: string
  name: string
  mobile: string
  email: string
  whatsappNumber: string
  /** Account role — 'business' once the shop is verified. */
  userType: 'user' | 'business'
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
        whatsappNumber: String(data.whatsappNumber ?? '').trim(),
        userType: data.userType === 'business' ? ('business' as const) : ('user' as const),
        phoneVerified: data.phoneVerified === true,
        emailVerified: data.emailVerified === true,
        updatedAt:
          typeof stamp === 'number' ? new Date(stamp).toISOString() : '',
      }
    })
    .sort((a, b) => a.name.localeCompare(b.name) || a.uid.localeCompare(b.uid))
}
