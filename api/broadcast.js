/**
 * /api/broadcast — admin broadcast endpoint (consolidated to stay within
 * Vercel Hobby's 12-function limit).
 *
 * POST  (admin)  send / dry-run preview / schedule a campaign
 * GET   (admin)  list campaign history
 * GET   (cron)   process due scheduled campaigns + flush deferred pushes
 *                (when Authorization/x-cron-secret matches CRON_SECRET)
 */

import { db, sendJson, verifyAuthPayload } from './_lib/settle.js'
import { isAdminEmail, processScheduled, sendBroadcast, validateBroadcast } from './_lib/broadcast.js'

async function handleCron(req, res) {
  const secret = process.env.CRON_SECRET
  if (!secret) return sendJson(res, 503, { error: 'CRON_SECRET is not configured.' })
  const header = req.headers?.authorization ?? req.headers?.Authorization ?? ''
  const cronHeader = req.headers?.['x-cron-secret'] ?? ''
  const provided = typeof header === 'string' && header.startsWith('Bearer ')
    ? header.slice(7)
    : String(cronHeader)
  if (provided !== secret) return sendJson(res, 401, { error: 'Unauthorized.' })
  try {
    const result = await processScheduled(db())
    return sendJson(res, 200, { ok: true, ...result })
  } catch (err) {
    console.error('broadcast cron:', err?.message ?? err)
    return sendJson(res, 500, { error: 'Scheduled processing failed.' })
  }
}

async function requireAdmin(req, res) {
  try {
    const payload = await verifyAuthPayload(req)
    const email = typeof payload.email === 'string' ? payload.email.toLowerCase() : ''
    if (!isAdminEmail(email)) {
      sendJson(res, 403, { error: 'Admins only (set ADMIN_EMAILS on the server).' })
      return null
    }
    return { uid: payload.sub, email }
  } catch (err) {
    if (err.status === 401) sendJson(res, 401, { error: 'Not signed in — reload and sign in again.' })
    else {
      console.error('broadcast: auth failed:', err?.message ?? err)
      sendJson(res, 500, { error: 'Could not verify your session. Try again later.' })
    }
    return null
  }
}

async function handleSend(req, res, caller) {
  const { error, value } = validateBroadcast(req.body ?? {})
  if (error) return sendJson(res, 400, { error })

  const dryRun = req.body?.dryRun === true
  if (value.testUid && value.testUid !== caller.uid) {
    return sendJson(res, 403, { error: 'Test sends can only go to your own uid.' })
  }
  if (value.testUid) value.scheduledAt = null

  try {
    const firestore = db()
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
        sentBy: caller.email,
        isTest: false,
        status: 'scheduled',
        createdAtMs: Date.now(),
        sentAt: null,
        counts: null,
      }, { merge: true })
      return sendJson(res, 200, { ok: true, scheduled: true, status: 'scheduled' })
    }

    const result = await sendBroadcast({ firestore, ...value, sentBy: caller.email, dryRun })
    return sendJson(res, 200, { ok: true, ...result })
  } catch (err) {
    console.error('broadcast send:', err?.message ?? err)
    return sendJson(res, 500, { error: 'Could not send the broadcast. Check the campaign id and try again.' })
  }
}

async function handleList(req, res) {
  const caller = await requireAdmin(req, res)
  if (!caller) return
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
    console.error('broadcast list:', err?.message ?? err)
    return sendJson(res, 500, { error: 'Could not load campaign history.' })
  }
}

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json')

  if (req.method === 'POST') {
    const caller = await requireAdmin(req, res)
    if (!caller) return
    return handleSend(req, res, caller)
  }

  if (req.method === 'GET') {
    // Cron invocation carries CRON_SECRET; admin listing carries a Firebase token.
    const header = req.headers?.authorization ?? ''
    const cronSecret = process.env.CRON_SECRET
    const isCron = cronSecret && typeof header === 'string' && header === `Bearer ${cronSecret}`
    const hasCronHeader = Boolean(req.headers?.['x-cron-secret'])
    const wantsProcess = req.query?.action === 'process'
    if ((isCron || hasCronHeader || wantsProcess) && (isCron || hasCronHeader)) {
      return handleCron(req, res)
    }
    // Explicit process action without secret is rejected by handleCron.
    if (wantsProcess) return handleCron(req, res)
    return handleList(req, res)
  }

  return sendJson(res, 405, { error: 'Method not allowed' })
}
