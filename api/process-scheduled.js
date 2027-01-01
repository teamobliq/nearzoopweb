/**
 * GET /api/process-scheduled — Vercel Cron target (every 10 min).
 * Protected by the CRON_SECRET env (Vercel sends it as a Bearer token).
 * Sends due scheduled campaigns and flushes quiet-hours-deferred pushes.
 */

import { db, sendJson } from './_lib/settle.js'
import { processScheduled } from './_lib/broadcast.js'

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json')
  if (req.method !== 'GET') return sendJson(res, 405, { error: 'Method not allowed' })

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
    console.error('process-scheduled:', err?.message ?? err)
    return sendJson(res, 500, { error: 'Scheduled processing failed.' })
  }
}
