/**
 * WhatsApp Business Platform webhook — GET /api/whatsapp-webhook (Meta's
 * subscription handshake) and POST /api/whatsapp-webhook (events).
 *
 * Configure in Meta dashboard → App → WhatsApp → API Setup → Webhook:
 *   Callback URL:  https://nearzoop.teamobliq.in/api/whatsapp-webhook
 *   Verify token:  value of WHATSAPP_WEBHOOK_VERIFY_TOKEN (Vercel env)
 *   App secret:    value of WHATSAPP_APP_SECRET (Vercel env) — signs every
 *                  POST with `X-Hub-Signature-256: sha256=<hmac>`.
 *
 * POST events handled:
 *   statuses[] — sent / delivered / read / failed for an outbound message.
 *     The sending function stamps the wa message id (`waMessageId`) on its
 *     shops/{shopUid}/notificationWhatsapps/{id} marker; the status is
 *     written back onto that marker. Unknown ids are logged and ignored
 *     (e.g. messages sent before marking existed).
 *   messages[] — inbound customer/merchant replies. Archived verbatim to
 *     whatsappInbound/{messageId} for the future support inbox, then
 *     answered instantly (inside the 24h customer-service window, so the
 *     reply is free and the merchant never waits):
 *       · known merchant (by whatsappNumber / shop customerPhone) → shop
 *         summary card + "Open my dashboard" button
 *       · unknown sender → welcome card + "Open NearZoop" button
 *     Replies are idempotent per inbound message id — a Meta redelivery
 *     never sends the same auto-reply twice.
 * Anything else → 200 { ignored: true }. Meta retries non-2xx deliveries,
 * so malformed payloads are acknowledged, and only genuine processing
 * failures surface as 500.
 *
 * 200 → { ok: true } | { ignored: true } · 403 → bad verify token ·
 * 400 → bad signature · 405 → wrong method · 500 → not configured / retryable
 */

import { db, hmacSha256, safeEqual, sendJson } from './_lib/settle.js'

export const config = { api: { bodyParser: false } }

/** Collects the raw request stream into a Buffer (bodyParser is off). */
async function readRawBody(req) {
  const chunks = []
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  }
  return Buffer.concat(chunks)
}

/**
 * Mirrors one delivery status onto the notificationWhatsapps marker whose
 * waMessageId matches. The marker was claimed by the sending function
 * before the send, so this only ever patches status fields.
 */
async function recordStatus(status) {
  const waMessageId = status?.id
  if (typeof waMessageId !== 'string' || !waMessageId) return
  const patch = {
    waStatus: status.status ?? 'unknown',
    waStatusAt: new Date().toISOString(),
  }
  if (Array.isArray(status.errors) && status.errors.length > 0) {
    patch.waError = status.errors[0]?.title ?? 'unknown error'
    if (status.errors[0]?.code !== undefined) patch.waErrorCode = status.errors[0].code
  }
  try {
    const snap = await db()
      .collectionGroup('notificationWhatsapps')
      .where('waMessageId', '==', waMessageId)
      .limit(1)
      .get()
    if (snap.empty) {
      console.log(`whatsapp-webhook: status ${patch.waStatus} for unmarked message ${waMessageId}`)
      return
    }
    await snap.docs[0].ref.update(patch)
  } catch (err) {
    console.error('whatsapp-webhook: status write failed:', err.message)
    throw err
  }
}

/** Archives one inbound message for the (future) support inbox. */
async function recordInbound(message) {
  const id = message?.id
  if (typeof id !== 'string' || !id) return
  const doc = {
    waId: id,
    from: message.from ?? null,
    type: message.type ?? null,
    text: message.text?.body ?? null,
    status: message.status ?? null,
    timestamp: message.timestamp ?? null,
    receivedAt: new Date().toISOString(),
  }
  try {
    await db().collection('whatsappInbound').doc(id).set(doc, { merge: true })
  } catch (err) {
    console.error('whatsapp-webhook: inbound write failed:', err.message)
    throw err
  }
}

const SITE_URL = 'https://nearzoop.teamobliq.in'

function fmtDate(iso) {
  if (!iso) return null
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
}

/**
 * Finds { uid, shop } for a sender's number — first by the WhatsApp
 * number saved in registration (users/{uid}.whatsappNumber), then by the
 * shop's public customerPhone. Candidates cover the storage shapes the
 * app writes: +91X…, bare digits, +91 X… and the trailing 10 digits.
 */
async function lookupMerchant(from) {
  const digits = String(from ?? '').replace(/\D/g, '')
  if (!digits) return null
  const last10 = digits.slice(-10)
  const candidates = new Set([
    `+${digits}`,
    digits,
    `+91${last10}`,
    last10,
    `+91 ${last10}`,
    digits.length === 12 && digits.startsWith('91') ? `+91 ${digits.slice(2)}` : null,
    digits.length === 10 ? `+91 ${digits}` : null,
  ])
  candidates.delete(null)
  const firestore = db()
  for (const candidate of candidates) {
    const snap = await firestore.collection('users').where('whatsappNumber', '==', candidate).limit(1).get()
    if (!snap.empty) {
      const uid = snap.docs[0].id
      const shop = await firestore.collection('shops').doc(uid).get()
      if (shop.exists) return { uid, shop: shop.data() }
    }
  }
  for (const candidate of candidates) {
    const snap = await firestore.collection('shops').where('customerPhone', '==', candidate).limit(1).get()
    if (!snap.empty) return { uid: snap.docs[0].id, shop: snap.docs[0].data() }
  }
  return null
}

/** Sends one CTA-button interactive (free-form, inside the 24h window). */
async function sendCtaReply(to, { header, body, button, url }) {
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID
  const token = process.env.WHATSAPP_ACCESS_TOKEN
  if (!phoneNumberId || !token) {
    console.error('whatsapp-webhook: WHATSAPP_PHONE_NUMBER_ID / WHATSAPP_ACCESS_TOKEN not set — cannot auto-reply')
    return null
  }
  const res = await fetch(`https://graph.facebook.com/v23.0/${phoneNumberId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'interactive',
      interactive: {
        type: 'cta_url',
        header: { type: 'text', text: header.slice(0, 60) },
        body: { text: body.slice(0, 1024) },
        footer: { text: 'NearZoop • nearzoop.teamobliq.in' },
        action: { name: 'cta_url', parameters: { display_text: button, url } },
      },
    }),
  })
  const json = await res.json().catch(() => null)
  if (!res.ok) {
    console.error('whatsapp-webhook: auto-reply send failed:', res.status, JSON.stringify(json)?.slice(0, 300))
    return null
  }
  return json?.messages?.[0]?.id ?? null
}

/**
 * Instant auto-reply for one inbound message. Idempotent per message id:
 * if whatsappInbound/{id} already carries autoReplyWaId (e.g. Meta
 * redelivered), it never sends twice. Failures are logged + recorded but
 * never thrown, so the webhook still answers 200 and Meta doesn't retry.
 */
async function autoReplyInbound(message) {
  const id = message?.id
  const from = message?.from
  if (typeof id !== 'string' || !id || typeof from !== 'string' || !from) return
  const firestore = db()
  const ref = firestore.collection('whatsappInbound').doc(id)

  try {
    const existing = await ref.get()
    if (existing.exists && existing.data()?.autoReplyWaId) return // already answered
  } catch (err) {
    console.error('whatsapp-webhook: auto-reply dedupe check failed:', err.message)
  }

  let waId = null
  try {
    const merchant = await lookupMerchant(from)
    if (merchant?.shop) {
      const { shop, uid } = merchant
      const offersSnap = await firestore.collection('shops').doc(uid).collection('offers').get()
      const offers = offersSnap.docs.map((d) => d.data())
      const live = offers.filter((o) => (o.status ?? 'live') === 'live')
      const renewal = shop.paymentDone && fmtDate(shop.feeExpiresAt)
      const lines = [
        `*Shop:* ${shop.name ?? '—'}`,
        shop.ownerName ? `*Owner:* ${shop.ownerName}` : null,
        shop.category ? `*Category:* ${shop.category}` : null,
        `*Verification:* ${shop.verification === 'verified' ? 'Verified ✓' : shop.verification ?? '—'}`,
        shop.paymentDone ? `*Listing plan:* Active${renewal ? ` (renews ${renewal})` : ''}` : '*Listing plan:* Not paid yet',
        shop.holidayMode ? '*Shop status:* Paused (holiday mode)' : '*Shop status:* Open',
        shop.address ? `*Address:* ${shop.address}` : null,
        `*Offers:* ${offers.length} total, ${live.length} live`,
        live[0]?.title ? `*Latest live offer:* ${live[0].title}` : null,
      ].filter(Boolean)
      const first = shop.ownerName?.split(' ')[0] ?? 'there'
      waId = await sendCtaReply(from, {
        header: `${shop.name ?? 'NearZoop'} — Shop Summary`,
        body: `Hi ${first}! 👋 Here's your NearZoop shop summary:\n\n${lines.join('\n')}\n\nTap below to open your NearZoop dashboard and manage your shop.`,
        button: 'Open my dashboard',
        url: `${SITE_URL}/busdash`,
      })
    } else {
      waId = await sendCtaReply(from, {
        header: 'Welcome to NearZoop 👋',
        body: `Hi! Thanks for messaging NearZoop.\n\nNearZoop helps you discover and claim offers from verified local shops near you. Tap below to start browsing live offers.`,
        button: 'Open NearZoop',
        url: SITE_URL,
      })
    }
  } catch (err) {
    console.error('whatsapp-webhook: auto-reply failed:', err.message)
  }

  try {
    await ref.set(
      waId
        ? { autoReplied: true, autoReplyWaId: waId, autoRepliedAt: new Date().toISOString() }
        : { autoReplied: false, autoReplyError: 'send failed', autoRepliedAt: new Date().toISOString() },
      { merge: true },
    )
  } catch (err) {
    console.error('whatsapp-webhook: auto-reply marker write failed:', err.message)
  }
}

export default async function handler(req, res) {
  // --- Meta subscription handshake ---------------------------------------
  // GET ?hub.mode=subscribe&hub.verify_token=<token>&hub.challenge=<echo>
  if (req.method === 'GET') {
    const verifyToken = process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN
    if (!verifyToken) {
      console.error('whatsapp-webhook: WHATSAPP_WEBHOOK_VERIFY_TOKEN is not set')
      return sendJson(res, 500, { error: 'Webhook is not configured on the server.' })
    }
    const mode = req.query?.['hub.mode']
    const token = req.query?.['hub.verify_token']
    const challenge = req.query?.['hub.challenge']
    if (
      mode === 'subscribe' &&
      typeof token === 'string' &&
      safeEqual(token, verifyToken) &&
      typeof challenge === 'string' &&
      challenge
    ) {
      res.statusCode = 200
      res.setHeader('Content-Type', 'text/plain')
      return res.end(challenge)
    }
    return sendJson(res, 403, { error: 'Verification failed.' })
  }

  if (req.method !== 'POST') {
    return sendJson(res, 405, { error: 'Method not allowed' })
  }

  const rawBody = await readRawBody(req)

  // Verify Meta's signature when an app secret is configured (the normal
  // production state). Without one we accept but warn loudly — set
  // WHATSAPP_APP_SECRET in Vercel before relying on these events.
  const appSecret = process.env.WHATSAPP_APP_SECRET
  if (appSecret) {
    const signature = req.headers['x-hub-signature-256']
    const expected = typeof signature === 'string' ? signature.replace(/^sha256=/, '') : ''
    if (!expected || !safeEqual(hmacSha256(rawBody, appSecret), expected)) {
      return sendJson(res, 400, { error: 'Invalid webhook signature.' })
    }
  } else {
    console.error('whatsapp-webhook: WHATSAPP_APP_SECRET is not set — accepting unsigned payload')
  }

  let payload
  try {
    payload = JSON.parse(rawBody.toString('utf8'))
  } catch {
    return sendJson(res, 200, { ignored: true })
  }

  if (payload?.object !== 'whatsapp_business_account') {
    return sendJson(res, 200, { ignored: true })
  }

  try {
    for (const entry of payload.entry ?? []) {
      for (const change of entry.changes ?? []) {
        const value = change?.value ?? {}
        for (const status of value.statuses ?? []) {
          await recordStatus(status)
        }
        for (const message of value.messages ?? []) {
          await recordInbound(message)
          await autoReplyInbound(message)
        }
      }
    }
  } catch (err) {
    // Retryable: non-2xx makes Meta redeliver the same payload.
    console.error('whatsapp-webhook: processing failed:', err.message)
    return sendJson(res, 500, { error: 'Processing failed.' })
  }

  return sendJson(res, 200, { ok: true })
}
