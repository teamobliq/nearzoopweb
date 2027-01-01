/** Registration invoice, rebuilt on demand from Firestore.
    Mirrors api/_lib/invoice.js buildInvoice (keep the two in sync) —
    the server already sends the copy by email and WhatsApp when the
    fee settles; this powers the download button on the merchant's
    status screen. */

import { doc, getDoc } from 'firebase/firestore'
import { db } from '../firebase'
import type { ShopRecord } from './shop'

export type InvoiceBuyer = {
  name: string
  email: string | null
  phone: string | null
  address: string | null
  gstin: string | null
  category: string | null
}

export type InvoicePlan = {
  name: string
  feeAmount: number | null
  feeCurrency: string | null
  validUntil: string | null
}

export type InvoicePayment = {
  paymentId: string | null
  orderId: string | null
  amount: number | null
  currency: string | null
  status: string | null
  via: string | null
  paidAt: string | null
}

export type InvoiceData = {
  invoiceNo: string
  issuedAt: string
  seller: string
  plan: InvoicePlan
  buyer: InvoiceBuyer
  payment: InvoicePayment
  shopUid: string | null
  /** WhatsApp copy confirmed delivered (false for legacy payments). */
  whatsappSent: boolean
  emailSent: boolean
}

/** The loose input shapes the builder accepts — the server writes the
    same fields, just through the Admin SDK's looser types. */
type InvoiceSource = {
  shop?: Partial<ShopRecord> | null
  payment?: {
    paymentId?: string | null
    orderId?: string | null
    amount?: number | null
    currency?: string | null
    status?: string | null
    via?: string | null
    at?: string | null
    invoiceWhatsAppSent?: boolean | null
    invoiceEmailSent?: boolean | null
  } | null
  user?: { email?: string | null; profile?: { email?: string | null } | null } | null
  shopUid?: string | null
}

/** Builds the invoice from the settled shop, the captured payment and
    the merchant's account. Every payment detail is carried: payment
    id, order id, amount, currency, status, channel, paid-at — plus
    the shop and buyer details. */
/** Payments store the Razorpay amount in paise (100 = ₹1) — invoices
    carry major units (rupees) so displays never show paise as INR. */
function toMajor(amount: number | null | undefined, currency: string | null | undefined): number | null {
  if (amount == null) return null
  return currency === 'INR' ? Number((amount / 100).toFixed(2)) : amount
}

export function buildInvoice({ shop, payment, user, shopUid }: InvoiceSource): InvoiceData {
  const sourceShop = shop ?? null
  const sourcePayment = payment ?? null
  const paymentId = sourcePayment?.paymentId ?? sourceShop?.paymentId ?? null
  return {
    invoiceNo: `INV-${String(paymentId ?? 'shop')}`,
    issuedAt: sourcePayment?.at ?? new Date().toISOString(),
    seller: 'NearZoop',
    plan: {
      name: 'Annual listing plan',
      feeAmount: toMajor(sourcePayment?.amount, sourcePayment?.currency),
      feeCurrency: sourcePayment?.currency ?? null,
      validUntil: sourceShop?.feeExpiresAt ?? null,
    },
    buyer: {
      name: sourceShop?.ownerName || sourceShop?.name || '—',
      email: user?.email || user?.profile?.email || null,
      phone: sourceShop?.customerPhone ?? null,
      address: sourceShop?.address ?? null,
      gstin: sourceShop?.gstin ?? null,
      category: sourceShop?.category ?? null,
    },
    payment: {
      paymentId,
      orderId: sourcePayment?.orderId ?? null,
      amount: toMajor(sourcePayment?.amount, sourcePayment?.currency),
      currency: sourcePayment?.currency ?? null,
      status: sourcePayment?.status ?? 'captured',
      via: sourcePayment?.via ?? null,
      paidAt: sourcePayment?.at ?? null,
    },
    shopUid: shopUid ?? null,
    whatsappSent: sourcePayment?.invoiceWhatsAppSent === true,
    emailSent: sourcePayment?.invoiceEmailSent === true,
  }
}

function esc(value: string | null | undefined): string {
  if (!value) return '—'
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function row(label: string, value: string): string {
  return `      <tr><th style="text-align:left;padding:4px 16px;white-space:nowrap">${esc(label)}</th><td style="padding:4px 0">${esc(value)}</td></tr>`
}

/** Renders the invoice as a standalone HTML document — the download. */
export function invoiceHtml(invoice: InvoiceData): string {
  const rows: Array<[string, string]> = [
    ['Invoice', invoice.invoiceNo],
    ['Issued', invoice.issuedAt],
    ['Shop UID', invoice.shopUid ?? '—'],
    ['Seller', invoice.seller],
    ['Buyer name', invoice.buyer.name],
    ['Buyer email', invoice.buyer.email ?? '—'],
    ['Buyer phone', invoice.buyer.phone ?? '—'],
    ['Buyer address', invoice.buyer.address ?? '—'],
    ['Buyer GSTIN', invoice.buyer.gstin ?? '—'],
    ['Buyer category', invoice.buyer.category ?? '—'],
    ['Plan', invoice.plan.name],
    ['Plan fee', invoice.plan.feeAmount != null ? `${invoice.plan.feeAmount} ${invoice.plan.feeCurrency ?? ''}` : '—'],
    ['Plan valid until', invoice.plan.validUntil ?? '—'],
    ['Payment ID', invoice.payment.paymentId ?? '—'],
    ['Order ID', invoice.payment.orderId ?? '—'],
    ['Amount', invoice.payment.amount != null ? `${invoice.payment.amount} ${invoice.payment.currency ?? ''}` : '—'],
    ['Status', invoice.payment.status ?? '—'],
    ['Via', invoice.payment.via ?? '—'],
    ['Paid at', invoice.payment.paidAt ?? '—'],
  ]
  const body = rows.map(([label, value]) => row(label, value)).join('\n')
  return `<!DOCTYPE html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>${esc(invoice.invoiceNo)} — NearZoop invoice</title>
  </head>
  <body style="font-family:Arial,sans-serif;color:#1C1B19;padding:2rem;max-width:40rem">
    <h1>NearZoop — Registration invoice</h1>
    <p>Invoice: ${esc(invoice.invoiceNo)} · Issued: ${esc(invoice.issuedAt)}</p>
    <table>
${body}
    </table>
  </body>
</html>
`
}

/** Loads the invoice for a shop uid: the shop, its captured payment and
    the merchant account. Null when the shop has no settled payment. */
export async function loadInvoice(uid: string): Promise<InvoiceData | null> {
  const shopSnap = await getDoc(doc(db, 'shops', uid))
  if (!shopSnap.exists()) return null
  const shop = shopSnap.data() as ShopRecord
  if (!shop.paymentDone || !shop.paymentId) return null
  const userSnap = await getDoc(doc(db, 'users', uid))
  const paymentSnap = await getDoc(doc(db, 'payments', shop.paymentId))
  if (!paymentSnap.exists()) return null
  return buildInvoice({
    shop,
    payment: paymentSnap.data() as NonNullable<InvoiceSource['payment']>,
    user: userSnap.exists() ? (userSnap.data() as { email?: string | null; profile?: { email?: string | null } | null }) : null,
    shopUid: uid,
  })
}
