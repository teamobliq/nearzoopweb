/**
 * POST /api/notify-verification
 *
 * Called by the admin console after a shop is marked verified. Sends the
 * registrar an email and a WhatsApp message (both best-effort) telling
 * them their business is verified, with a button/link to the business
 * dashboard. Admin-only.
 *
 * Body: { shopUid: string }
 * 200 → { ok: true, email: boolean, whatsapp: boolean, skipped?: boolean }
 */

import { Resend } from 'resend'
import { db, sendJson, verifyAuthPayload } from './_lib/settle.js'

const SITE_URL = 'https://nearzoop.teamobliq.in'
const DASHBOARD_URL = `${SITE_URL}/busdash`

function isAdminEmail(email) {
  const allowed = (process.env.ADMIN_EMAILS || 'supritpahari123@gmail.com,obliqllc@gmail.com')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
  return allowed.includes(String(email || '').toLowerCase())
}

function whatsappRecipient(user, shop) {
  // Meta requires bare international digits — a leading '+' is rejected.
  const raw = user?.whatsappNumber ?? shop?.customerPhone ?? null
  if (!raw) return null
  const digits = String(raw).replace(/\D/g, '')
  if (digits.startsWith('91') && digits.length === 12) return digits
  if (digits.length === 10) return `91${digits}`
  if (digits.length > 10) return digits
  return null
}

async function sendEmail({ to, shopName, ownerName }) {
  if (!process.env.RESEND_API_KEY) {
    console.warn('notify-verification: RESEND_API_KEY not set — email skipped')
    return false
  }
  const resend = new Resend(process.env.RESEND_API_KEY)
  const name = ownerName || shopName || 'there'
  const safeShop = shopName || 'your business'
  const html = `<div style="font-family:Arial,sans-serif;line-height:1.5;color:#1C1B19">
  <h2 style="margin:0 0 12px">Your business is verified</h2>
  <p>Hi ${escapeHtml(name)},</p>
  <p><strong>${escapeHtml(safeShop)}</strong> has been verified on NearZoop. Your shop is now live for customers.</p>
  <p style="margin:24px 0">
    <a href="${DASHBOARD_URL}" style="display:inline-block;background:#FB4B32;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:600">Open business dashboard</a>
  </p>
  <p style="color:#666;font-size:13px">If the button doesn't work, open this link: ${DASHBOARD_URL}</p>
</div>`
  const result = await resend.emails.send({
    from:
      process.env.RESEND_UPDATES_FROM ||
      process.env.RESEND_FROM_EMAIL ||
      'NearZoop <updates@nearzoop.teamobliq.in>',
    to: [to],
    subject: 'Your business is verified on NearZoop',
    text: `Hi ${name},\n\n${safeShop} has been verified on NearZoop. Your shop is now live for customers.\n\nOpen your business dashboard: ${DASHBOARD_URL}`,
    html,
  })
  if (result?.error) {
    console.warn('notify-verification: email send failed:', result.error.message)
    return false
  }
  return true
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

async function sendWhatsApp({ to, shopName, ownerName }) {
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID
  const token = process.env.WHATSAPP_ACCESS_TOKEN
  if (!phoneNumberId || !token) {
    console.warn('notify-verification: WHATSAPP env not set — skipped')
    return false
  }
  const name = ownerName || 'there'
  const safeShop = shopName || 'Your business'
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
        header: { type: 'text', text: 'Business verified ✅' },
        body: {
          text: `Hi ${name}! ${safeShop} has been verified on NearZoop. Your shop is now live for customers.\n\nTap below to open your business dashboard.`.slice(0, 1024),
        },
        footer: { text: 'NearZoop • nearzoop.teamobliq.in' },
        action: {
          name: 'cta_url',
          parameters: { display_text: 'Open dashboard', url: DASHBOARD_URL },
        },
      },
    }),
  })
  const json = await res.json().catch(() => null)
  if (!res.ok) {
    console.error('notify-verification: WhatsApp send failed:', res.status, JSON.stringify(json)?.slice(0, 300))
    return false
  }
  return Boolean(json?.messages?.[0]?.id)
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return sendJson(res, 405, { error: 'Method not allowed' })
  }

  let payload
  try {
    payload = await verifyAuthPayload(req)
  } catch (err) {
    return sendJson(res, err.status || 401, { error: err.message || 'Unauthorized' })
  }
  if (!isAdminEmail(payload?.email)) {
    return sendJson(res, 403, { error: 'Admin only' })
  }

  const shopUid = typeof req.body?.shopUid === 'string' ? req.body.shopUid.trim() : ''
  if (!shopUid) {
    return sendJson(res, 400, { error: 'shopUid is required' })
  }

  try {
    const firestore = db()
    const shopRef = firestore.collection('shops').doc(shopUid)
    const shopSnap = await shopRef.get()
    if (!shopSnap.exists) return sendJson(res, 404, { error: 'Shop not found' })
    const shop = shopSnap.data()
    if (shop?.verification !== 'verified') {
      return sendJson(res, 400, { error: 'Shop is not verified' })
    }
    if (shop?.verificationNotifiedAt) {
      return sendJson(res, 200, { ok: true, skipped: true, email: false, whatsapp: false })
    }

    const userSnap = await firestore.collection('users').doc(shopUid).get()
    const user = userSnap.exists ? userSnap.data() : null

    let emailSent = false
    let whatsappSent = false

    if (user?.email) {
      try {
        emailSent = await sendEmail({ to: user.email, shopName: shop.name, ownerName: shop.ownerName })
      } catch (err) {
        console.error('notify-verification: email error:', err?.message ?? err)
      }
    }

    const to = whatsappRecipient(user, shop)
    if (to) {
      try {
        whatsappSent = await sendWhatsApp({ to, shopName: shop.name, ownerName: shop.ownerName })
      } catch (err) {
        console.error('notify-verification: whatsapp error:', err?.message ?? err)
      }
    }

    await shopRef.set({ verificationNotifiedAt: new Date().toISOString() }, { merge: true })
    return sendJson(res, 200, { ok: true, email: emailSent, whatsapp: whatsappSent })
  } catch (err) {
    console.error('notify-verification: unexpected error:', err?.message ?? err)
    return sendJson(res, 500, { error: 'Could not send verification notification' })
  }
}
