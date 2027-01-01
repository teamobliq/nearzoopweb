/**
 * GET /api/list-broadcasts — campaign history for the admin panel.
 * Admin-only (ADMIN_EMAILS). Reads are server-side only; the client
 * never reads notificationCampaigns directly.
 *
 * 200 → { ok, campaigns: [...] } · 401/403 auth · 405 wrong method
 */

import { db, sendJson, verifyAuthPayload } from './_lib/settle.js'
import { isAdminEmail } from './_lib/broadcast.js'

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json')
  if (req.method !== 'GET') return sendJson(res, 405, { error: 'Method not allowed' })

  let callerEmail
  try {
    const payload = await verifyAuthPayload(req)
    callerEmail = typeof payload.email === 'string' ? payload.email.toLowerCase() : ''
  } catch (err) {
    if (err.status === 401) return sendJson(res, 401, { error: 'Not signed in — reload and sign in again.' })
    console.error('list-broadcasts: auth check failed:', err.message)
    return sendJson(res, 500, { error: 'Could not verify your session. Try again later.' })
  }
  if (!isAdminEmail(callerEmail)) {
    return sendJson(res, 403, { error: 'Admins only (set ADMIN_EMAILS on the server).' })
  }

  try {
    const snap = await db()
      .collection('notificationCampaigns')
      .orderBy('createdAtMs', 'desc')
      .limit(50)
      .get()
    const campaigns = snap.docs.map((doc) => {
      const d = doc.data()
      return {
        campaignId: doc.id,
        campaignName: d.campaignName ?? '',
        title: d.title ?? '',
        body: d.body ?? '',
        category: d.category ?? 'broadcast',
        segment: d.segment ?? null,
        status: d.status ?? '',
        sentBy: d.sentBy ?? '',
        sentAt: d.sentAt ?? null,
        scheduledAt: d.scheduledAt ?? null,
        isTest: d.isTest === true,
        counts: d.counts ?? null,
      }
    })
    return sendJson(res, 200, { ok: true, campaigns })
  } catch (err) {
    console.error('list-broadcasts:', err?.message ?? err)
    return sendJson(res, 500, { error: 'Could not load campaign history.' })
  }
}
