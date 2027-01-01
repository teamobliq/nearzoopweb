/**
 * POST /api/send-broadcast — admin-only broadcast to app/web users.
 *
 * Validates the compose payload, resolves the audience server-side,
 * applies per-user notificationPrefs gates (master/category toggles,
 * quiet-hours push deferral), writes deterministic inbox items, pushes
 * via FCM multicast with dead-token pruning, and records an audit doc.
 * Re-sending the same campaignId is a no-op (returns stored counts).
 *
 * Body: { campaignId, campaignName?, title, body, category, segment,
 *         deepLink?, scheduledAt?, testUid?, dryRun? }
 * 200 → { ok, counts, status, alreadySent? } · 400 → validation
 * 401 → bad token · 403 → not an allow-listed admin (ADMIN_EMAILS)
 */

import { db, sendJson, verifyAuthPayload } from './_lib/settle.js'
import { isAdminEmail, sendBroadcast, validateBroadcast } from './_lib/broadcast.js'

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json')
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' })

  let callerUid
  let callerEmail
  try {
    const payload = await verifyAuthPayload(req)
    callerUid = payload.sub
    callerEmail = typeof payload.email === 'string' ? payload.email.toLowerCase() : ''
  } catch (err) {
    if (err.status === 401) return sendJson(res, 401, { error: 'Not signed in — reload and sign in again.' })
    console.error('send-broadcast: auth check failed:', err.message)
    return sendJson(res, 500, { error: 'Could not verify your session. Try again later.' })
  }
  if (!isAdminEmail(callerEmail)) {
    return sendJson(res, 403, { error: 'Admins only (set ADMIN_EMAILS on the server).' })
  }

  const { error, value } = validateBroadcast(req.body ?? {})
  if (error) return sendJson(res, 400, { error })

  const dryRun = req.body?.dryRun === true
  if (value.testUid && value.testUid !== callerUid) {
    return sendJson(res, 403, { error: 'Test sends can only go to your own uid.' })
  }
  if (value.testUid) value.scheduledAt = null // tests send immediately

  try {
    const firestore = db()

    // Scheduling: park the campaign; /api/process-scheduled sends it due.
    if (value.scheduledAt && value.scheduledAt > Date.now() && !dryRun) {
      const ref = firestore.collection('notificationCampaigns').doc(value.campaignId)
      const existing = await ref.get()
      if (existing.exists && existing.data()?.status !== 'scheduled') {
        return sendJson(res, 200, { ok: true, alreadySent: true, status: existing.data()?.status ?? null, counts: existing.data()?.counts ?? null })
      }
      await ref.set({
        campaignId: value.campaignId,
        campaignName: value.campaignName,
        title: value.title,
        body: value.body,
        category: value.category,
        segment: value.segment,
        deepLink: value.deepLink,
        scheduledAt: value.scheduledAt,
        sentBy: callerEmail,
        isTest: false,
        status: 'scheduled',
        createdAtMs: Date.now(),
        sentAt: null,
        counts: null,
      }, { merge: true })
      return sendJson(res, 200, { ok: true, scheduled: true, status: 'scheduled' })
    }

    const result = await sendBroadcast({
      firestore,
      ...value,
      sentBy: callerEmail,
      dryRun,
    })
    return sendJson(res, 200, { ok: true, ...result })
  } catch (err) {
    console.error('send-broadcast:', err?.message ?? err)
    return sendJson(res, 500, { error: 'Could not send the broadcast. Check the campaign id and try again.' })
  }
}
