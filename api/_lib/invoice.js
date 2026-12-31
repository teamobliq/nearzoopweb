/**
 * Registration invoice for a settled annual listing fee.
 *
 * settleFee (in settle.js) writes the payment record (status
 * 'captured') and flips the merchant's userType to 'business'; this module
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
export function buildInvoice({ shop, payment, user, shopUid }) {
  const paymentId = payment?.paymentId ?? shop?.paymentId ?? null
  return {
    invoiceNo: `INV-${String(paymentId ?? 'shop')}`,
    issuedAt: payment?.at ?? new Date().toISOString(),
    seller: 'NearZoop',
    plan: {
      name: 'Annual listing plan',
      feeAmount: payment?.amount ?? null,
      feeCurrency: payment?.currency ?? null,
      validUntil: shop?.feeExpiresAt ?? null,
    },
    buyer: {
      name: shop?.ownerName || shop?.name || '—',
      email: user?.email ?? null,
      phone: shop?.customerPhone ?? null,
      address: shop?.address ?? null,
      gstin: shop?.gstin ?? null,
      category: shop?.category ?? null,
    },
    payment: {
      paymentId,
      orderId: payment?.orderId ?? null,
      amount: payment?.amount ?? null,
      currency: payment?.currency ?? null,
      status: payment?.status ?? 'captured',
      via: payment?.via ?? null,
      paidAt: payment?.at ?? null,
    },
    shopUid: shopUid ?? null,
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

/** Resend sender — skipped (with a warning) when RESEND_API_KEY is unset. */
async function sendEmail({ invoice, to }) {
  if (!process.env.RESEND_API_KEY) {
    console.warn('invoice: RESEND_API_KEY not set — email skipped')
    return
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
  })
  if (result?.error) {
    console.warn(`invoice: email send failed: ${result.error.message}`)
  }
}

/** Meta WhatsApp sender — skipped (with a warning) when the env is unset. */
async function sendWhatsApp({ invoice, to }) {
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID
  const token = process.env.WHATSAPP_ACCESS_TOKEN
  if (!phoneNumberId || !token) {
    console.warn('invoice: WHATSAPP_PHONE_NUMBER_ID / WHATSAPP_ACCESS_TOKEN not set — skipped')
    return
  }
  const res = await fetch(`https://graph.facebook.com/v23.0/${phoneNumberId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'text',
      text: { body: invoiceText(invoice) },
    }),
  })
  if (!res.ok) {
    const json = await res.json().catch(() => null)
    console.warn(`invoice: WhatsApp send failed: ${res.status} ${JSON.stringify(json)?.slice(0, 200)}`)
  }
}

/** WhatsApp `to` from the account's whatsappNumber, falling back to the
    shop's customer phone. Accepts "+91…", "91…"(12 digits) or 10 digits. */
function whatsappRecipient(user, shop) {
  const raw = user?.whatsappNumber ?? shop?.customerPhone ?? null
  if (!raw) return null
  const text = String(raw).trim()
  if (text.startsWith('+')) return text
  const digits = text.replace(/\D/g, '')
  if (digits.startsWith('91') && digits.length === 12) return `+${digits}`
  if (digits.length === 10) return `+91${digits}`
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
    if (payment.invoiceSent) return
    const userSnap = await firestore.collection('users').doc(shopUid).get()
    const user = userSnap.exists() ? userSnap.data() : null
    const invoice = buildInvoice({ shop, payment, user, shopUid })

    if (user?.email) {
      try {
        await sendEmail({ invoice, to: user.email })
      } catch (err) {
        console.warn(`invoice: email delivery failed: ${err?.message ?? err}`)
      }
    }
    const to = whatsappRecipient(user, shop)
    if (to) {
      try {
        await sendWhatsApp({ invoice, to })
      } catch (err) {
        console.warn(`invoice: WhatsApp delivery failed: ${err?.message ?? err}`)
      }
    }
    try {
      await paymentSnap.ref.update({ invoiceSent: true })
    } catch (err) {
      console.warn(`invoice: could not mark invoiceSent: ${err?.message ?? err}`)
    }
  } catch (err) {
    console.warn(`invoice: delivery failed: ${err?.message ?? err}`)
  }
}
