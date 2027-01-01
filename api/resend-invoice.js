/**
 * POST /api/resend-invoice — re-delivers a settled payment's invoice.
 *
 * Callable by the merchant themselves (signed-in uid == shopUid) or an
 * admin. Used by the merchant status screen to heal invoices whose
 * WhatsApp copy never landed (e.g. marked sent by an older build).
 * Delivery itself is idempotent per channel — see _lib/invoice.js.
 */
import { db, sendJson, verifyAuthToken } from './_lib/settle.js'
import { deliverInvoice } from './_lib/invoice.js'

export default async function handler(req, res) {
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' })
  let uid
  try { uid = await verifyAuthToken(req) } catch { return sendJson(res, 401, { error: 'Sign in again.' }) }
  const shopUid = typeof req.body?.shopUid === 'string' ? req.body.shopUid.trim() : ''
  if (!shopUid) return sendJson(res, 400, { error: 'shopUid is required' })
  // Owner-only here; admins resend via the same path after signing in as
  // themselves is not possible cross-user, so admins use notify flows.
  if (uid !== shopUid) return sendJson(res, 403, { error: 'Not your shop' })
  try {
    const firestore = db()
    await deliverInvoice({ firestore, shopUid })
    const shopSnap = await firestore.collection('shops').doc(shopUid).get()
    const paymentId = shopSnap.exists ? shopSnap.data()?.paymentId : null
    let payment = null
    if (paymentId) {
      const snap = await firestore.collection('payments').doc(paymentId).get()
      payment = snap.exists ? snap.data() : null
    }
    return sendJson(res, 200, {
      ok: true,
      whatsappSent: payment?.invoiceWhatsAppSent === true,
      emailSent: payment?.invoiceEmailSent === true,
      error: payment?.invoiceWhatsAppError ?? null,
    })
  } catch (err) {
    console.error('resend-invoice:', err?.message ?? err)
    return sendJson(res, 500, { error: 'Could not resend invoice' })
  }
}
