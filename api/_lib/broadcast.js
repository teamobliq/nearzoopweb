/**
 * Admin broadcast notifications — shared delivery engine.
 *
 * Reuses the existing infrastructure exactly as notify-followers.js and
 * rate-prompt.js do:
 *   - inbox: customerNotifications/{uid}/items/{deterministicId},
 *     Admin-SDK only (client rules deny create);
 *   - push: fcmTokens/{uid}/tokens/{token} via sendEachForMulticast,
 *     dead tokens pruned. Tokens are read platform-agnostically (doc id
 *     is the token string), so app tokens registered later into the same
 *     collection work unchanged.
 *
 * Server-only. Admin auth relies on the server-only ADMIN_EMAILS env
 * (comma-separated) — never the VITE_ allow-list.
 */

import { FieldValue } from 'firebase-admin/firestore'
import { getMessaging } from 'firebase-admin/messaging'

export const CATEGORIES = {
  nearby: 'nearby',
  'saved-ending': 'savedEnding',
  'followed-shops': 'followedShops',
  'coupon-reminders': 'couponReminders',
  'report-updates': 'reportUpdates',
  broadcast: null, // master switch only
}

const BATCH_LIMIT = 400
const MULTICAST_LIMIT = 500
const PRUNE_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
  'messaging/invalid-argument',
])

/** Server-only admin allow-list. Empty env = nobody (fail closed). */
export function adminEmails() {
  return (process.env.ADMIN_EMAILS ?? '')
    .split(',')
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean)
}

export function isAdminEmail(email) {
  const value = typeof email === 'string' ? email.toLowerCase() : ''
  return Boolean(value) && adminEmails().includes(value)
}

function isNonEmptyString(v) {
  return typeof v === 'string' && v.trim().length > 0
}

/** Validates a send-broadcast body. Returns { error } or { value }. */
export function validateBroadcast(body) {
  const b = body ?? {}
  const campaignId = typeof b.campaignId === 'string' ? b.campaignId.trim() : ''
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(campaignId)) {
    return { error: 'campaignId is required (1-80 chars: letters, digits, - or _).' }
  }
  const title = typeof b.title === 'string' ? b.title.trim() : ''
  if (!title || title.length > 80) return { error: 'Title is required (max 80 characters).' }
  const text = typeof b.body === 'string' ? b.body.trim() : ''
  if (!text || text.length > 200) return { error: 'Body is required (max 200 characters).' }
  const category = typeof b.category === 'string' ? b.category : 'broadcast'
  if (!(category in CATEGORIES)) return { error: `Unknown category "${category}".` }
  const campaignName = typeof b.campaignName === 'string' ? b.campaignName.trim().slice(0, 80) : ''

  const seg = b.segment ?? {}
  let segment = null
  if (seg.type === 'all-customers') {
    segment = { type: 'all-customers' }
  } else if (seg.type === 'shop-followers') {
    if (!isNonEmptyString(seg.shopUid)) return { error: 'segment.shopUid is required for shop followers.' }
    segment = { type: 'shop-followers', shopUid: seg.shopUid.trim() }
  } else if (seg.type === 'category-engaged') {
    if (!isNonEmptyString(seg.category)) return { error: 'segment.category is required.' }
    segment = { type: 'category-engaged', category: seg.category.trim() }
  } else if (seg.type === 'explicit') {
    const uids = Array.isArray(seg.uids) ? seg.uids.filter(isNonEmptyString).map((u) => u.trim()) : []
    if (uids.length === 0 || uids.length > 100) {
      return { error: 'Explicit segment needs 1-100 uids.' }
    }
    segment = { type: 'explicit', uids: [...new Set(uids)] }
  } else {
    return { error: 'Unknown segment type.' }
  }

  const dl = b.deepLink ?? { type: 'none' }
  let deepLink = { type: 'none' }
  if (dl.type === 'offer') {
    if (!isNonEmptyString(dl.shopUid) || !isNonEmptyString(dl.offerId)) {
      return { error: 'deepLink.shopUid and deepLink.offerId are required.' }
    }
    deepLink = { type: 'offer', shopUid: dl.shopUid.trim(), offerId: dl.offerId.trim() }
  } else if (dl.type === 'fixed') {
    if (!['home', 'coupons', 'saved'].includes(dl.target)) {
      return { error: 'deepLink.target must be home, coupons or saved.' }
    }
    deepLink = { type: 'fixed', target: dl.target }
  } else if (dl.type !== 'none') {
    return { error: 'Unknown deepLink type.' }
  }

  const scheduledAt =
    typeof b.scheduledAt === 'number' && Number.isFinite(b.scheduledAt) ? b.scheduledAt : null
  const testUid = isNonEmptyString(b.testUid) ? b.testUid.trim() : null

  return {
    value: { campaignId, campaignName, title, body: text, category, segment, deepLink, scheduledAt, testUid },
  }
}

function istParts(ms) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(new Date(ms))
  const get = (t) => Number(parts.find((p) => p.type === t)?.value)
  let hour = get('hour')
  if (hour === 24) hour = 0
  return { year: get('year'), month: get('month'), day: get('day'), hour, minute: get('minute') }
}

/** Returns epoch ms when quiet hours end, or null when not in quiet hours.
    Minutes are minutes since midnight in Asia/Kolkata wall-clock. */
export function quietEndsAt(prefs, nowMs = Date.now()) {
  if (!prefs || prefs.quietEnabled !== true) return null
  const start = prefs.quietStartMin
  const end = prefs.quietEndMin
  if (typeof start !== 'number' || typeof end !== 'number') return null
  if (start === end) return null
  const p = istParts(nowMs)
  const nowMin = p.hour * 60 + p.minute
  const inWindow = start < end
    ? nowMin >= start && nowMin < end
    : nowMin >= start || nowMin < end // overnight window
  if (!inWindow) return null
  // Window end in IST wall-clock -> UTC epoch (IST = UTC+5:30).
  let { year, month, day } = p
  if (start > end && nowMin >= start) {
    // Ends tomorrow (IST).
    const tomorrow = new Date(Date.UTC(year, month - 1, day) + 86_400_000)
    year = tomorrow.getUTCFullYear()
    month = tomorrow.getUTCMonth() + 1
    day = tomorrow.getUTCDate()
  }
  return Date.UTC(year, month - 1, day, Math.floor(end / 60), end % 60) - (5 * 60 + 30) * 60_000
}

/** Preference gate. Defaults are permissive (missing prefs = all on),
    except an explicit false. Test sends bypass gates for the test uid. */
export function gateFor(userData, category, isTest) {
  if (isTest) return { skip: false, pushAfter: null }
  const prefs =
    userData?.profile?.notificationPrefs ?? userData?.notificationPrefs ?? null
  if (prefs) {
    if (prefs.all === false) return { skip: true, reason: 'master-off' }
    const key = CATEGORIES[category]
    if (key && prefs[key] === false) return { skip: true, reason: 'category-off' }
  }
  const pushAfter = quietEndsAt(prefs)
  return { skip: false, pushAfter }
}

async function shopUidSet(firestore) {
  const snap = await firestore.collection('shops').get()
  return new Set(snap.docs.map((d) => d.id))
}

/** Resolves a segment to a de-duped uid list (server-side, Admin SDK). */
export async function resolveRecipients(firestore, segment) {
  if (segment.type === 'explicit') return segment.uids
  if (segment.type === 'shop-followers') {
    const snap = await firestore
      .collection('shops').doc(segment.shopUid)
      .collection('followers').get()
    return snap.docs.map((d) => d.id)
  }
  if (segment.type === 'category-engaged') {
    // Cheaply queryable path: shops in the category -> coupons they issued
    // (collection-group by shopUid) -> claimants. Saved-offers docs carry
    // no shop/category fields, so claiming is the segment source.
    const shopsSnap = await firestore
      .collection('shops').where('category', '==', segment.category).get()
    const shopIds = shopsSnap.docs.map((d) => d.id)
    const uids = new Set()
    for (let i = 0; i < shopIds.length; i += 30) {
      const chunk = shopIds.slice(i, i + 30)
      if (!chunk.length) continue
      const coupons = await firestore
        .collectionGroup('coupons').where('shopUid', 'in', chunk).get()
      for (const doc of coupons.docs) {
        const cid = doc.data()?.customerUid
        if (typeof cid === 'string' && cid) uids.add(cid)
      }
    }
    return [...uids]
  }
  // all-customers: every users doc that is not a business and not a shop
  // owner. Missing userType counts as a (legacy) customer.
  const [usersSnap, owners] = await Promise.all([
    firestore.collection('users').get(),
    shopUidSet(firestore),
  ])
  return usersSnap.docs
    .filter((d) => d.data()?.userType !== 'business' && !owners.has(d.id))
    .map((d) => d.id)
}

/** Reads user docs in chunks; returns Map uid -> data (missing -> null). */
async function readUsers(firestore, uids) {
  const map = new Map()
  for (let i = 0; i < uids.length; i += 100) {
    const chunk = uids.slice(i, i + 100)
    const snaps = await Promise.all(chunk.map((uid) => firestore.collection('users').doc(uid).get()))
    snaps.forEach((snap, idx) => map.set(chunk[idx], snap.exists ? snap.data() : null))
  }
  return map
}

async function collectTokens(firestore, uids) {
  const out = [] // { token, uid, ref }
  for (let i = 0; i < uids.length; i += 50) {
    const chunk = uids.slice(i, i + 50)
    const snaps = await Promise.all(
      chunk.map((uid) =>
        firestore.collection('fcmTokens').doc(uid).collection('tokens').get()
          .catch(() => null),
      ),
    )
    snaps.forEach((snap, idx) => {
      if (!snap) return
      for (const doc of snap.docs) out.push({ token: doc.id, uid: chunk[idx], ref: doc.ref })
    })
  }
  return out
}

function itemRef(firestore, uid, campaignId) {
  return firestore
    .collection('customerNotifications').doc(uid)
    .collection('items').doc(`broadcast-${campaignId}-${uid}`)
}

async function resolveDeepLink(firestore, deepLink) {
  const out = {}
  if (deepLink.type === 'offer') {
    out.shopUid = deepLink.shopUid
    out.offerId = deepLink.offerId
    try {
      const [shopSnap, offerSnap] = await Promise.all([
        firestore.collection('shops').doc(deepLink.shopUid).get(),
        firestore.collection('shops').doc(deepLink.shopUid).collection('offers').doc(deepLink.offerId).get(),
      ])
      if (shopSnap.exists) out.shopName = shopSnap.data()?.name ?? undefined
      if (offerSnap.exists) out.offerTitle = offerSnap.data()?.title ?? undefined
    } catch { /* names are cosmetic */ }
    out.url = `/${encodeURIComponent(deepLink.shopUid)}/${encodeURIComponent(deepLink.offerId)}`
  } else if (deepLink.type === 'fixed') {
    out.target = deepLink.target
    // Web SW opens this URL; the Flutter app reads the inbox `target` field.
    out.url = deepLink.target === 'coupons' ? '/?screen=coupons'
      : deepLink.target === 'saved' ? '/?screen=saved'
      : '/'
  }
  return out
}

/** Pushes to token entries, prunes dead ones, stamps item docs pushed.
    Returns { sent, failed, pruned }. */
async function pushToTokens(firestore, entries, { title, body, data, campaignId }) {
  let sent = 0
  let failed = 0
  let pruned = 0
  for (let i = 0; i < entries.length; i += MULTICAST_LIMIT) {
    const chunk = entries.slice(i, i + MULTICAST_LIMIT)
    try {
      const result = await getMessaging().sendEachForMulticast({
        tokens: chunk.map((e) => e.token),
        notification: { title, body },
        data,
      })
      sent += result.successCount
      failed += result.failureCount
      const dead = []
      const pushedUids = new Set()
      result.responses.forEach((response, idx) => {
        if (response.success) pushedUids.add(chunk[idx].uid)
        else if (PRUNE_CODES.has(response.error?.code ?? '')) dead.push(chunk[idx].ref)
      })
      const batch = firestore.batch()
      let dirty = false
      for (const ref of dead) { batch.delete(ref); dirty = true; pruned += 1 }
      if (campaignId) {
        for (const uid of pushedUids) {
          batch.set(itemRef(firestore, uid, campaignId), {
            pushSentAt: FieldValue.serverTimestamp(),
            pushDeferred: false,
            pushAfter: FieldValue.delete(),
          }, { merge: true })
          dirty = true
        }
      }
      if (dirty) await batch.commit()
    } catch (err) {
      console.error('broadcast: multicast failed:', err?.message ?? err)
      failed += chunk.length
    }
  }
  return { sent, failed, pruned }
}

/**
 * Sends one campaign (or returns its stored counts when already sent).
 * Params: { firestore, campaignId, campaignName, title, body, category,
 * segment, deepLink, testUid, sentBy, dryRun }
 */
export async function sendBroadcast(params) {
  const { firestore, campaignId } = params
  const isTest = Boolean(params.testUid)
  const campaignRef = firestore.collection('notificationCampaigns').doc(campaignId)
  const existing = await campaignRef.get()
  const existingData = existing.exists ? existing.data() : null
  if (existingData?.status === 'sent' || existingData?.status === 'partial') {
    return { alreadySent: true, counts: existingData.counts ?? null, status: existingData.status }
  }

  const link = await resolveDeepLink(firestore, params.deepLink)
  const uids = isTest
    ? [params.testUid]
    : await resolveRecipients(firestore, params.segment)
  const userDocs = await readUsers(firestore, uids)

  const eligible = []
  let skippedByPrefs = 0
  let deferred = 0
  for (const uid of uids) {
    const gate = gateFor(userDocs.get(uid), params.category, isTest)
    if (gate.skip) { skippedByPrefs += 1; continue }
    eligible.push({ uid, pushAfter: gate.pushAfter })
    if (gate.pushAfter) deferred += 1
  }

  const counts = {
    targeted: uids.length,
    skippedByPrefs,
    inboxWritten: 0,
    pushSent: 0,
    pushFailed: 0,
    tokensPruned: 0,
    deferred,
  }
  if (params.dryRun) return { dryRun: true, counts }

  if (!existingData || existingData.status === 'scheduled') {
    await campaignRef.set({
      campaignId,
      campaignName: params.campaignName ?? '',
      title: params.title,
      body: params.body,
      category: params.category,
      segment: params.segment,
      deepLink: params.deepLink,
      sentBy: params.sentBy ?? '',
      isTest,
      status: 'sending',
      createdAtMs: Date.now(),
      sentAt: new Date().toISOString(),
      counts,
    }, { merge: true })
  }

  // Inbox writes — deterministic ids + merge make retries idempotent.
  for (let i = 0; i < eligible.length; i += BATCH_LIMIT) {
    const chunk = eligible.slice(i, i + BATCH_LIMIT)
    const batch = firestore.batch()
    for (const { uid, pushAfter } of chunk) {
      batch.set(itemRef(firestore, uid, campaignId), {
        kind: 'broadcast',
        category: params.category,
        campaignId,
        title: params.title,
        body: params.body,
        ...(link.shopUid ? { shopUid: link.shopUid } : {}),
        ...(link.offerId ? { offerId: link.offerId } : {}),
        ...(link.shopName ? { shopName: link.shopName } : {}),
        ...(link.offerTitle ? { offerTitle: link.offerTitle } : {}),
        ...(link.target ? { target: link.target } : {}),
        read: false,
        at: FieldValue.serverTimestamp(),
        ...(pushAfter ? { pushAfter, pushDeferred: true } : {}),
      }, { merge: true })
    }
    await batch.commit()
    counts.inboxWritten += chunk.length
  }

  // Push now for everyone not deferred.
  const pushUids = eligible.filter((e) => !e.pushAfter).map((e) => e.uid)
  if (pushUids.length) {
    const entries = await collectTokens(firestore, pushUids)
    if (entries.length) {
      const data = {
        type: 'broadcast',
        category: params.category,
        campaignId,
        ...(link.shopUid ? { shopUid: link.shopUid } : {}),
        ...(link.offerId ? { offerId: link.offerId } : {}),
        ...(link.target ? { target: link.target } : {}),
        url: link.url ?? '/',
      }
      const res = await pushToTokens(firestore, entries, {
        title: params.title, body: params.body, data, campaignId,
      })
      counts.pushSent = res.sent
      counts.pushFailed = res.failed
      counts.tokensPruned = res.pruned
    }
  }

  const status = counts.pushFailed > 0 && counts.pushSent === 0 && counts.inboxWritten > 0
    ? 'partial'
    : 'sent'
  await campaignRef.set({ status, counts, sentAt: new Date().toISOString() }, { merge: true })
  return { alreadySent: false, counts, status }
}

/** Flushes deferred pushes whose quiet-hours window has ended. */
export async function flushDeferredPushes(firestore, nowMs = Date.now()) {
  // 'items' is the subcollection under customerNotifications/{uid}/items.
  const snap = await firestore
    .collectionGroup('items')
    .where('pushAfter', '<=', nowMs)
    .limit(500)
    .get()
  // Guard: only broadcast items we created (other 'items' collections may exist).
  const docs = snap.docs.filter((d) => {
    const data = d.data()
    return data?.kind === 'broadcast' && typeof data?.campaignId === 'string'
  })
  if (!docs.length) return { flushed: 0, sent: 0, failed: 0, pruned: 0 }

  // Group by campaign (title/body/data per campaign).
  const byCampaign = new Map()
  for (const doc of docs) {
    const d = doc.data()
    const cid = d.campaignId
    if (!byCampaign.has(cid)) byCampaign.set(cid, { title: d.title ?? 'NearZoop', body: d.body ?? '', items: [] })
    byCampaign.get(cid).items.push(doc)
  }

  let sent = 0
  let failed = 0
  let pruned = 0

  for (const [cid, group] of byCampaign) {
    const uids = [...new Set(group.items.map((d) => d.ref.parent.parent?.id).filter(Boolean))]
    // Collect tokens once per user.
    const entries = []
    for (let i = 0; i < uids.length; i += 50) {
      const chunk = uids.slice(i, i + 50)
      const snaps = await Promise.all(
        chunk.map((uid) => firestore.collection('fcmTokens').doc(uid).collection('tokens').get().catch(() => null)),
      )
      snaps.forEach((ts, idx) => {
        if (!ts) return
        for (const t of ts.docs) entries.push({ token: t.id, uid: chunk[idx], ref: t.ref })
      })
    }

    if (entries.length) {
      const sample = group.items[0].data()
      const url = sample.shopUid && sample.offerId
        ? `/${encodeURIComponent(sample.shopUid)}/${encodeURIComponent(sample.offerId)}`
        : sample.target === 'coupons' ? '/?screen=coupons'
        : sample.target === 'saved' ? '/?screen=saved'
        : '/'
      const res = await pushToTokens(firestore, entries, {
        title: group.title,
        body: group.body,
        data: {
          type: 'broadcast',
          category: sample.category ?? 'broadcast',
          campaignId: cid,
          ...(sample.shopUid ? { shopUid: sample.shopUid } : {}),
          ...(sample.offerId ? { offerId: sample.offerId } : {}),
          ...(sample.target ? { target: sample.target } : {}),
          url,
        },
        campaignId: cid,
      })
      sent += res.sent
      failed += res.failed
      pruned += res.pruned
    }

    // Clear deferral for users with no tokens (pushToTokens already cleared the rest).
    const noTokenUids = uids.filter((uid) => !entries.some((e) => e.uid === uid))
    if (noTokenUids.length) {
      const batch = firestore.batch()
      for (const uid of noTokenUids) {
        const item = group.items.find((d) => d.ref.parent.parent?.id === uid)
        if (item) {
          batch.set(item.ref, { pushDeferred: false, pushAfter: FieldValue.delete(), pushSkipped: 'no-token' }, { merge: true })
        }
      }
      await batch.commit().catch(() => {})
    }

    // Best-effort campaign bookkeeping.
    try {
      await firestore.collection('notificationCampaigns').doc(cid).set({
        'counts.deferredFlushed': FieldValue.increment(group.items.length),
      }, { merge: true })
    } catch { /* audit only */ }
  }

  return { flushed: docs.length, sent, failed, pruned }
}

/** Cron entry: send due scheduled campaigns, then flush deferred pushes. */
export async function processScheduled(firestore, nowMs = Date.now()) {
  const snap = await firestore
    .collection('notificationCampaigns')
    .where('status', '==', 'scheduled')
    .limit(20)
    .get()
  const results = []
  for (const doc of snap.docs) {
    const c = doc.data()
    if (typeof c.scheduledAt !== 'number' || c.scheduledAt > nowMs) continue
    try {
      const res = await sendBroadcast({
        firestore,
        campaignId: doc.id,
        campaignName: c.campaignName ?? '',
        title: c.title,
        body: c.body,
        category: c.category,
        segment: c.segment,
        deepLink: c.deepLink ?? { type: 'none' },
        sentBy: c.sentBy ?? '',
      })
      results.push({ campaignId: doc.id, status: res.status ?? 'sent' })
    } catch (err) {
      console.error('broadcast: scheduled campaign failed:', doc.id, err?.message ?? err)
      await doc.ref.set({ status: 'failed' }, { merge: true }).catch(() => {})
      results.push({ campaignId: doc.id, status: 'failed' })
    }
  }
  const flushed = await flushDeferredPushes(firestore, nowMs)
  return { campaigns: results, ...flushed }
}
