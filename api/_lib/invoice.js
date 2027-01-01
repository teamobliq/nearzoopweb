/**
 * Registration invoice for a settled annual listing fee.
 *
 * settleFee (in settle.js) writes the payment record (status
 * 'captured'); this module
 * then builds the invoice from the settled shop + payment + merchant
 * account and delivers it to the merchant through email (Resend) and
 * WhatsApp (Meta), then marks the payment record invoiceSent so a retry
 * never duplicates the delivery.
 *
 * Server-only — nothing here may reach the browser bundle. Secrets are
 * read from the environment at call time; no value is ever logged.
 */

import { Resend } from 'resend'

/** Builds the invoice from the settled shop, the captured payment and the
    merchant's account. Every payment detail is carried: payment id,
    order id, amount, currency, status, channel and paid-at — plus the
    shop and buyer details. */
/** Payments store the Razorpay amount in paise (100 = ₹1). The invoice
    carries major units so every surface prints rupees, not paise. */
function toMajor(amount, currency) {
  if (amount == null) return null
  if (currency === 'INR') return Number((amount / 100).toFixed(2))
  return amount
}

export function buildInvoice({ shop, payment, user, shopUid }) {
  const paymentId = payment?.paymentId ?? shop?.paymentId ?? null
  return {
    invoiceNo: `INV-${String(paymentId ?? 'shop')}`,
    issuedAt: payment?.at ?? new Date().toISOString(),
    seller: 'NearZoop',
    plan: {
      name: 'Annual listing plan',
      feeAmount: toMajor(payment?.amount, payment?.currency),
      feeCurrency: payment?.currency ?? null,
      validUntil: shop?.feeExpiresAt ?? null,
    },
    buyer: {
      name: shop?.ownerName || shop?.name || '—',
      email: user?.email || user?.profile?.email || null,
      phone: shop?.customerPhone ?? null,
      address: shop?.address ?? null,
      gstin: shop?.gstin ?? null,
      category: shop?.category ?? null,
    },
    payment: {
      paymentId,
      orderId: payment?.orderId ?? null,
      amount: toMajor(payment?.amount, payment?.currency),
      currency: payment?.currency ?? null,
      status: payment?.status ?? 'captured',
      via: payment?.via ?? null,
      paidAt: payment?.at ?? null,
    },
    shopUid: shopUid ?? null,
    shopName: shop?.name || null,
  }
}

/** Human-readable invoice — the email body and the WhatsApp message. */
export function invoiceText(invoice) {
  const lines = [
    'NearZoop — Registration invoice',
    `Invoice: ${invoice.invoiceNo}`,
    `Issued: ${invoice.issuedAt}`,
    '',
    'Buyer',
    `  Name: ${invoice.buyer.name}`,
  ]
  if (invoice.buyer.email) lines.push(`  Email: ${invoice.buyer.email}`)
  if (invoice.buyer.phone) lines.push(`  Phone: ${invoice.buyer.phone}`)
  if (invoice.buyer.address) lines.push(`  Address: ${invoice.buyer.address}`)
  if (invoice.buyer.gstin) lines.push(`  GSTIN: ${invoice.buyer.gstin}`)
  if (invoice.buyer.category) lines.push(`  Category: ${invoice.buyer.category}`)
  lines.push('')
  lines.push('Plan')
  lines.push(`  ${invoice.plan.name}`)
  if (invoice.plan.feeAmount != null) {
    lines.push(`  Fee: ${invoice.plan.feeAmount} ${invoice.plan.feeCurrency ?? ''}`.trimEnd())
  }
  if (invoice.plan.validUntil) lines.push(`  Valid until: ${invoice.plan.validUntil}`)
  lines.push('')
  lines.push('Payment')
  lines.push(`  Payment ID: ${invoice.payment.paymentId ?? '—'}`)
  if (invoice.payment.orderId) lines.push(`  Order ID: ${invoice.payment.orderId}`)
  if (invoice.payment.amount != null) {
    lines.push(`  Amount: ${invoice.payment.amount} ${invoice.payment.currency ?? ''}`.trimEnd())
  }
  lines.push(`  Status: ${invoice.payment.status}`)
  if (invoice.payment.via) lines.push(`  Via: ${invoice.payment.via}`)
  if (invoice.payment.paidAt) lines.push(`  Paid at: ${invoice.payment.paidAt}`)
  if (invoice.shopUid) lines.push(`  Shop UID: ${invoice.shopUid}`)
  return lines.join('\n')
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/** Resend sender — skipped (with a warning) when RESEND_API_KEY is unset.
    Returns true only when the email was actually accepted. */
async function sendEmail({ invoice, to }) {
  if (!process.env.RESEND_API_KEY) {
    console.warn('invoice: RESEND_API_KEY not set — email skipped')
    return false
  }
  const resend = new Resend(process.env.RESEND_API_KEY)
  const result = await resend.emails.send({
    from:
      process.env.RESEND_UPDATES_FROM ||
      process.env.RESEND_FROM_EMAIL ||
      'NearZoop <updates@nearzoop.teamobliq.in>',
    to: [to],
    subject: `Your NearZoop invoice ${invoice.invoiceNo}`,
    text: invoiceText(invoice),
    html: `<div style="font-family:Arial,sans-serif;line-height:1.5;color:#1C1B19;max-width:40rem"><h2 style="margin:0 0 4px">NearZoop — Registration invoice</h2><p style="color:#666;margin:0 0 16px">Invoice ${escapeHtml(invoice.invoiceNo)}</p><pre style="font-family:inherit;white-space:pre-wrap;background:#FBF6EC;border:1px solid #E8DFC8;border-radius:8px;padding:16px">${escapeHtml(invoiceText(invoice))}</pre></div>`,
  })
  if (result?.error) {
    console.warn(`invoice: email send failed: ${result.error.message}`)
    return false
  }
  return true
}

async function waPost(phoneNumberId, token, payload) {
  const res = await fetch(`https://graph.facebook.com/v23.0/${phoneNumberId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  const json = await res.json().catch(() => null)
  if (!res.ok) {
    const code = json?.error?.code ?? null
    const title = json?.error?.error_data?.details || json?.error?.message || res.status
    console.warn(`invoice: WhatsApp send failed: ${res.status} code=${code} ${String(title).slice(0, 200)}`)
    return { ok: false, error: `${code ?? res.status}: ${title}` }
  }
  return { ok: true, waId: json?.messages?.[0]?.id ?? null }
}
const waResult = async (promise) => promise

/** Meta WhatsApp sender. `to` MUST be digits only (no '+') — the '+91…'
    form returned by whatsappRecipient() previously was rejected by Meta.
    Returns { ok, error? } — only true when Meta accepted the message.
    A free-text message only lands inside the 24h customer-service
    window (user messaged us first); outside it Meta returns 131047.
    When WHATSAPP_INVOICE_TEMPLATE_NAME is set, an approved utility
    template is tried first and free text is the fallback. */
async function sendWhatsApp({ invoice, to }) {
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID
  const token = process.env.WHATSAPP_ACCESS_TOKEN
  if (!phoneNumberId || !token) {
    console.warn('invoice: WHATSAPP_PHONE_NUMBER_ID / WHATSAPP_ACCESS_TOKEN not set — skipped')
    return { ok: false, error: 'whatsapp env not set' }
  }
  // Approved Utility template (WhatsApp Manager) — body params are
  // [buyer, shop, invoiceNo, amount, status, paymentId, paidAt]; its
  // URL button is static (/busdash) so no button parameter is needed.
  // While approval is pending Meta rejects the template send and the
  // free-text fallback below still runs.
  const templateName = process.env.WHATSAPP_INVOICE_TEMPLATE_NAME || 'nearzoop_payment_receipt'
  if (templateName) {
    const amount = invoice.payment.amount != null
      ? `${invoice.payment.amount} ${invoice.payment.currency ?? ''}`.trimEnd()
      : '—'
    const params = [
      invoice.buyer.name,
      invoice.shopName || invoice.buyer.name,
      invoice.invoiceNo,
      amount,
      invoice.payment.status ?? 'captured',
      invoice.payment.paymentId ?? '—',
      invoice.payment.paidAt ?? invoice.issuedAt,
    ]
    const tpl = await waResult(waPost(phoneNumberId, token, {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'template',
      template: {
        name: templateName,
        language: { code: process.env.WHATSAPP_INVOICE_TEMPLATE_LANGUAGE || 'en' },
        components: [
          { type: 'body', parameters: params.map((text) => ({ type: 'text', text: String(text) })) },
        ],
      },
    }))
    if (tpl.ok) return tpl
  }
  return waPost(phoneNumberId, token, {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'text',
    text: { body: invoiceText(invoice) },
  })
}

/** WhatsApp `to` from the account's whatsappNumber, falling back to the
    shop's customer phone. Meta requires digits only — NEVER a leading
    '+', which it rejects. Accepts "+91…", "91…"(12 digits) or 10 digits
    on input and always returns bare international digits. */
function whatsappRecipient(user, shop) {
  const raw = user?.whatsappNumber ?? shop?.customerPhone ?? null
  if (!raw) return null
  const digits = String(raw).replace(/\D/g, '')
  if (digits.startsWith('91') && digits.length === 12) return digits
  if (digits.length === 10) return `91${digits}`
  if (digits.length > 10) return digits
  return null
}

/** Delivers the invoice for a settled shop: reads the shop, its captured
    payment and the merchant account, builds the invoice, sends it by
    email (when the account has an email) and by WhatsApp (when a
    recipient number is known), then marks the payment invoiceSent so
    replays skip the delivery. Never throws — delivery is best-effort. */
export async function deliverInvoice({ firestore, shopUid }) {
  try {
    const shopSnap = await firestore.collection('shops').doc(shopUid).get()
    if (!shopSnap.exists()) return
    const shop = shopSnap.data()
    if (!shop.paymentDone || !shop.paymentId) return
    const paymentSnap = await firestore.collection('payments').doc(shop.paymentId).get()
    if (!paymentSnap.exists()) return
    const payment = paymentSnap.data()
    const userSnap = await firestore.collection('users').doc(shopUid).get()
    const user = userSnap.exists() ? userSnap.data() : null
    const invoice = buildInvoice({ shop, payment, user, shopUid })

    // Per-channel delivery state. Legacy docs only carry invoiceSent,
    // which the old code wrote even when BOTH sends failed (and payments
    // settled before this feature existed have no flag at all) — so a
    // missing granular flag always means "not confirmed": re-send.
    // A duplicate invoice is harmless; a missing one is not.
    const emailTo = invoice.buyer.email
    let emailDone = payment.invoiceEmailSent === true
    if (!emailTo) emailDone = true // nothing to send
    let whatsappDone = payment.invoiceWhatsAppSent === true
    const to = whatsappRecipient(user, shop)
    if (!to) whatsappDone = true // no reachable number — nothing to send
    if (emailDone && whatsappDone) return

    const patch = { invoiceAttemptedAt: new Date().toISOString() }
    if (!emailDone && emailTo) {
      try {
        if (await sendEmail({ invoice, to: emailTo })) {
          emailDone = true
          patch.invoiceEmailSent = true
        } else {
          patch.invoiceEmailError = 'resend rejected the send (see function logs)'
        }
      } catch (err) {
        console.warn(`invoice: email delivery failed: ${err?.message ?? err}`)
        patch.invoiceError = `email: ${err?.message ?? err}`
      }
    }
    let waId = payment.invoiceWaId ?? null
    if (!whatsappDone && to) {
      try {
        const result = await sendWhatsApp({ invoice, to })
        if (result?.ok) {
          whatsappDone = true
          patch.invoiceWhatsAppSent = true
          waId = result.waId ?? null
          if (waId) patch.invoiceWaId = waId
        } else if (result?.error) {
          patch.invoiceWhatsAppError = result.error
        }
      } catch (err) {
        console.warn(`invoice: WhatsApp delivery failed: ${err?.message ?? err}`)
        patch.invoiceWhatsAppError = String(err?.message ?? err)
      }
    }
    // Fully delivered (or nothing left to deliver): stop retrying.
    patch.invoiceSent = emailDone && whatsappDone
    try {
      await paymentSnap.ref.update(patch)
    } catch (err) {
      console.warn(`invoice: could not mark invoice delivery: ${err?.message ?? err}`)
    }
  } catch (err) {
    console.warn(`invoice: delivery failed: ${err?.message ?? err}`)
  }
}
