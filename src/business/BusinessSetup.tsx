import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react'
import ImageCropDialog from './ImageCropDialog'
import VerifyCode from '../screens/VerifyCode'
import { sendEmailOtp, verifyEmailOtp } from './emailOtp'
import LocationPicker, { type LocationFix } from './LocationPicker'
import { verifyGstin } from './gstin'
import { deleteImage, nextImagePath, uploadImage } from './images'
import {
  createOrder,
  loadCheckout,
  razorpayKeyId,
  verifyPayment,
  type RazorpayOrder,
} from './razorpay'
import { hoursLabel, validateHours } from './setupShared'
import type { DayHours, OpeningHours, ShopPatch, ShopRecord } from './shop'

type Props = {
  /** Saved shop draft, used when a returning merchant resumes the wizard. */
  initial?: ShopRecord | null
  /** Merchant uid — owns the Storage paths for their photos. */
  uid: string
  /** Registered business number (10 digits) — pre-fills "Phone for customers". */
  phone: string
  /** Substep to open on (retrying document upload re-enters at step 4;
      an unpaid saved shop re-enters at the payment step). */
  startStep?: 0 | 1 | 2 | 3 | 4 | 5
  /** Fires on every Continue/Submit with that step's fields; the wizard only
      advances once the returned promise resolves. `completedStep` is the
      wizard substep just finished. */
  onSave: (patch: ShopPatch, completedStep: 0 | 1 | 2 | 3 | 4) => Promise<void>
  /** Set when saving failed — shown above the CTA. */
  submitError?: string
  /** Shop being activated — woven into the payment step's copy. */
  shopName?: string
  /** Merchant's name — prefills Razorpay's contact details. */
  ownerName?: string
  /** Signs the merchant out of every wizard step. */
  onSignOut: () => void
  /** Runs after Razorpay reports success AND the server-side verification
      settles the fee: updates the UI and navigates. Throws on failure so
      the payment step can retry verification with the same signature —
      the money is already taken and verification is idempotent. */
  onPaid: (paymentId: string) => Promise<void>
}

type DocType = 'gstin' | 'licence' | 'udyam' | 'signboard'

const CATEGORIES = [
  'Food',
  'Mishti',
  'Fashion',
  'Groceries',
  'Electronics',
  'Beauty',
  'Services',
]

const DOCS: Array<{
  id: DocType
  name: string
  sub: string
  recommended?: boolean
}> = [
  { id: 'gstin', name: 'GSTIN', sub: 'Fastest — checked against the GST portal', recommended: true },
  { id: 'licence', name: 'Trade licence (KMC)', sub: 'Photo of your licence' },
  { id: 'udyam', name: 'Udyam registration', sub: 'MSME certificate' },
  { id: 'signboard', name: 'Shop photo with signboard', sub: 'If you have none of the above' },
]

const DOC_PHOTO_LABEL: Record<Exclude<DocType, 'gstin'>, string> = {
  licence: 'Trade licence photo',
  udyam: 'Udyam certificate',
  signboard: 'Signboard photo',
}

/** Structural check only: 15 uppercase letters/digits = valid format. */
/** Structural GSTIN check: 2 state digits, PAN (5 letters, 4 digits, 1
    letter), entity code, 'Z', checksum char. The authoritative legal-name
    match happens server-side once a verification backend exists. */
const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/

const STEP_INFO = [
  { title: 'Set up your shop', caption: 'Step 1 of 6 · Shop details' },
  { title: 'Verify your email', caption: 'Step 2 of 6 · Email verification' },
  { title: 'Where’s your shop?', caption: 'Step 3 of 6 · Location & hours' },
  { title: 'Your WhatsApp number', caption: 'Step 4 of 6 · WhatsApp updates' },
  { title: 'Verify your shop', caption: 'Step 5 of 6 · Verification' },
  { title: 'Pay to go live', caption: 'Step 6 of 6 · Payment' },
]

function ChevronSvg({ className }: { className: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M9.5 5 16 12l-6.5 7" />
    </svg>
  )
}

function CheckIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="#12894B"
      strokeWidth={3.2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m5 12.5 4.5 4.5L19 7" />
    </svg>
  )
}

function ClockSmallIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="#D08708"
      strokeWidth={2.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3.2 2.2" />
    </svg>
  )
}

function ArrowIcon() {
  return (
    <svg
      className="biz-cta-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4.5 12h15" />
      <path d="m13.5 6 6 6-6 6" />
    </svg>
  )
}

/** Upload-any-photo box: hatched placeholder that becomes a live preview.
    Choosing an image only STAGES it (local preview) — the parent uploads to
    Firebase Storage when the step's Continue runs. Pass `aspect` to force the crop
    dialog. */
function PhotoBox({
  tag,
  url,
  preview,
  busy,
  onPicked,
  aspect,
}: {
  tag: string
  url: string | null
  /** Staged local image, shown until the parent commits it. */
  preview?: string | null
  /** Dims the box while the parent is saving/uploading. */
  busy?: boolean
  onPicked: (source: File | string) => void
  aspect?: number
}) {
  const [pending, setPending] = useState<File | null>(null)
  const shown = preview ?? url

  return (
    <div className={`biz-photobox${busy ? ' is-busy' : ''}`}>
      {shown && <img src={shown} alt="" />}
      <span className="biz-phototag">{shown ? 'tap to change' : tag}</span>
      <input
        className="biz-photoinput"
        type="file"
        accept="image/*"
        aria-label={tag}
        disabled={busy}
        onChange={(event: ChangeEvent<HTMLInputElement>) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (!file) return
          if (aspect) {
            setPending(file)
          } else {
            onPicked(file)
          }
        }}
      />
      {pending && (
        <ImageCropDialog
          file={pending}
          aspect={aspect ?? 1}
          onCancel={() => setPending(null)}
          onDone={(dataUrl) => {
            setPending(null)
            onPicked(dataUrl)
          }}
        />
      )}
    </div>
  )
}

/** Returns an onPicked handler that stages an image and previews it locally. */
function stagePhoto(
  setStage: (value: File | string | null) => void,
  setPreview: (value: string | null) => void,
) {
  return (source: File | string) => {
    setStage(source)
    setPreview(typeof source === 'string' ? source : URL.createObjectURL(source))
  }
}

/** One expandable opening-hours group — a summary row that opens into
    opens/closes time inputs with a "closed all day" switch. */
function HoursGroup({
  label,
  value,
  open,
  onToggle,
  onChange,
}: {
  label: string
  value: DayHours
  open: boolean
  onToggle: () => void
  onChange: (value: DayHours) => void
}) {
  const closed = value === 'closed'
  const times = value !== null && value !== 'closed' ? value : null

  return (
    <div className={`biz-hoursgroup${open ? ' is-open' : ''}`}>
      <button
        type="button"
        className="biz-hoursrow"
        aria-expanded={open}
        onClick={onToggle}
      >
        <span className="biz-hoursrow-main">
          <span className="biz-hoursname">{label}</span>
          <span
            className={`biz-hourstime${hoursLabel(value) === 'Not set' ? ' is-empty' : ''}`}
          >
            {hoursLabel(value)}
          </span>
        </span>
        <ChevronSvg className="biz-chev" />
      </button>
      {open ? (
        <div className="biz-hoursedit">
          <input
            type="time"
            className="biz-timeinput"
            aria-label={`${label} opening time`}
            value={times?.opens ?? ''}
            disabled={closed}
            onChange={(event) =>
              onChange({ opens: event.target.value, closes: times?.closes ?? '' })
            }
          />
          <span className="biz-hoursdash" aria-hidden="true">
            –
          </span>
          <input
            type="time"
            className="biz-timeinput"
            aria-label={`${label} closing time`}
            value={times?.closes ?? ''}
            disabled={closed}
            onChange={(event) =>
              onChange({ opens: times?.opens ?? '', closes: event.target.value })
            }
          />
          <label className="biz-hoursclosed">
            <input
              type="checkbox"
              checked={closed}
              onChange={(event) => onChange(event.target.checked ? 'closed' : null)}
            />
            Closed all day
          </label>
        </div>
      ) : null}
    </div>
  )
}

export default function BusinessSetup({
  initial,
  uid,
  phone,
  startStep = 0,
  onSave,
  submitError,
  shopName = '',
  ownerName = '',
  onPaid,
  onSignOut,
}: Props) {
  const [substep, setSubstep] = useState<0 | 1 | 2 | 3 | 4 | 5>(startStep)
  const [name, setName] = useState(initial?.name ?? '')
  const [category, setCategory] = useState<string | null>(initial?.category ?? null)
  const [owner, setOwner] = useState(initial?.ownerName ?? '')
  const [email, setEmail] = useState('')
  const [emailError, setEmailError] = useState('')
  const [otpEmail, setOtpEmail] = useState('')
  const otpStartedRef = useRef(false)
  const [customerPhone, setCustomerPhone] = useState(
    initial?.customerPhone ? `+91 ${initial.customerPhone}` : phone ? `+91 ${phone}` : '',
  )
  const [address, setAddress] = useState(initial?.address ?? '')
  const [manualCoords, setManualCoords] = useState('')
  const [latlng, setLatLng] = useState<{ lat: number; lng: number } | null>(
    typeof initial?.lat === 'number' && typeof initial?.lng === 'number'
      ? { lat: initial.lat, lng: initial.lng }
      : null,
  )
  const addressTouched = useRef(false) // merchant typed a custom address
  const addressAuto = useRef(false) // current text came from the map
  const [hours, setHours] = useState<OpeningHours>(
    initial?.openingHours ?? { monSat: null, sunday: null },
  )
  const [openHoursRow, setOpenHoursRow] = useState<'monSat' | 'sunday' | null>(null)
  const [hoursError, setHoursError] = useState('')
  const [stepError, setStepError] = useState('')
  const [docError, setDocError] = useState('')
  const [showPhone, setShowPhone] = useState(true)
  const [shopPhoto, setShopPhoto] = useState<string | null>(initial?.shopPhotoUrl ?? null)
  const [shopPhotoStage, setShopPhotoStage] = useState<File | string | null>(null)
  const [shopPhotoPreview, setShopPhotoPreview] = useState<string | null>(null)
  const [docPhoto, setDocPhoto] = useState<string | null>(initial?.docPhotoUrl ?? null)
  const [docPhotoStage, setDocPhotoStage] = useState<File | string | null>(null)
  const [docPhotoPreview, setDocPhotoPreview] = useState<string | null>(null)
  const [photoError, setPhotoError] = useState('')
  const [doc, setDoc] = useState<DocType>(initial?.docKind ?? 'gstin')
  const [gstin, setGstin] = useState(initial?.gstin ?? '')
  /** WhatsApp updates: reuse the phone number from step 1, or a new one. */
  const [waMode, setWaMode] = useState<'same' | 'new'>('same')
  const [waNumber, setWaNumber] = useState('')
  const [saving, setSaving] = useState(false)
  const [verifying, setVerifying] = useState(false)
  const [payOpening, setPayOpening] = useState(false)
  const [payConfirming, setPayConfirming] = useState(false)
  const [payError, setPayError] = useState('')
  /** Full payload kept when verification fails, so "try again" can re-run
      the (idempotent) server-side verification with the same signature. */
  const [payRetry, setPayRetry] = useState<{
    paymentId: string
    orderId: string
    signature: string
  } | null>(null)
  const gstinValid = GSTIN_RE.test(gstin)
  const parsedManual = manualCoords
    .split(',')
    .map((part) => Number(part.trim()))
  const manual =
    parsedManual.length === 2 && parsedManual.every((value) => Number.isFinite(value))
      ? { lat: parsedManual[0], lng: parsedManual[1] }
      : null
  const finalCoords = latlng ?? manual
  // The "same as phone number" WhatsApp target: the customer phone from
  // step 1, falling back to the number used to sign in. Normalised to
  // +91XXXXXXXXXX when it's a plain 10-digit (or 91-prefixed) number.
  const phoneDigits = (customerPhone || phone).replace(/\D/g, '')
  const sameWaDigits =
    phoneDigits.startsWith('91') && phoneDigits.length === 12
      ? phoneDigits.slice(2)
      : phoneDigits
  const sameWaNumber =
    sameWaDigits.length === 10 ? `+91${sameWaDigits}` : customerPhone.trim() || phone
  /** Normalises a typed WhatsApp number to +91XXXXXXXXXX, or null if invalid. */
  function normalizeWaNumber(raw: string): string | null {
    const digits = raw.replace(/\D/g, '')
    const local = digits.startsWith('91') && digits.length === 12 ? digits.slice(2) : digits
    return local.length === 10 ? `+91${local}` : null
  }

  useEffect(() => {
    window.scrollTo(0, 0)
  }, [substep])

  // Entering the email step sends a code once; going back resets the guard
  // so returning sends a fresh one.
  useEffect(() => {
    if (substep !== 1) {
      otpStartedRef.current = false
      return
    }
    if (otpStartedRef.current) return
    otpStartedRef.current = true
    setOtpEmail(email.trim())
    setSaving(true)
    void sendEmailOtp(email.trim())
      .catch((err: unknown) =>
        setEmailError(
          err instanceof Error ? err.message : "Couldn't send the code. Try again.",
        ),
      )
      .finally(() => setSaving(false))
  }, [substep, email])

  /** Uploads the staged storefront image (if any) and returns its hosted URL. */
  async function commitShopPhoto(): Promise<string | null> {
    if (!shopPhotoStage) return shopPhoto
    try {
      const hosted = await uploadImage(shopPhotoStage, nextImagePath(uid, 'shop'))
      setShopPhoto(hosted)
      setShopPhotoStage(null)
      setShopPhotoPreview(null)
      return hosted
    } catch (err) {
      setPhotoError(
        err instanceof Error ? err.message : 'Upload failed. Try again.',
      )
      throw err
    }
  }

  /** Uploads the staged document photo (if any) and returns its hosted URL. */
  async function commitDocPhoto(): Promise<string | null> {
    if (!docPhotoStage) return docPhoto
    try {
      const hosted = await uploadImage(docPhotoStage, nextImagePath(uid, 'documents'))
      setDocPhoto(hosted)
      setDocPhotoStage(null)
      setDocPhotoPreview(null)
      return hosted
    } catch (err) {
      setPhotoError(
        err instanceof Error ? err.message : 'Upload failed. Try again.',
      )
      throw err
    }
  }

  /** The map reports the pin's fix: remember the coordinates and mirror the
      resolved street address into the field — unless the merchant typed their
      own, which we never overwrite. */
  function handleLocation(fix: LocationFix): void {
    setLatLng({ lat: fix.lat, lng: fix.lng })
    if (!fix.address) return
    if (addressTouched.current && !addressAuto.current) return
    setAddress(fix.address)
    addressAuto.current = true
  }

  function updateHours(day: 'monSat' | 'sunday', value: DayHours): void {
    setHoursError('')
    setHours((current) => ({ ...current, [day]: value }))
  }

  /** Opens Razorpay's checkout for the annual ₹1 fee. An order is
      created server-side first (the amount can only move there); the
      handler verifies the result with the server before anything is
      settled — a closed sheet just returns here, and nothing is charged
      unless Razorpay reports success. */
  async function startPayment(): Promise<void> {
    if (payOpening || payConfirming) return
    setPayError('')
    setPayOpening(true)
    const loaded = await loadCheckout()
    const Razorpay = window.Razorpay
    if (!loaded || !Razorpay) {
      setPayOpening(false)
      setPayError(
        "Couldn't reach Razorpay. Check your connection and try again.",
      )
      return
    }
    let order: RazorpayOrder
    try {
      order = await createOrder()
    } catch {
      setPayOpening(false)
      setPayError(
        "Couldn't start the payment — check your connection and try again.",
      )
      return
    }
    const keyId = order.keyId || razorpayKeyId()
    if (!keyId) {
      setPayOpening(false)
      setPayError(
        "Couldn't start the payment — check your connection and try again.",
      )
      return
    }
    const checkout = new Razorpay({
      key: keyId,
      amount: order.amount,
      currency: order.currency,
      order_id: order.orderId,
      name: 'NearZoop',
      description: 'Annual shop verification fee — ₹1 / year',
      ...(ownerName || phone
        ? {
            prefill: {
              ...(ownerName ? { name: ownerName } : {}),
              ...(phone ? { contact: `+91${phone}` } : {}),
            },
          }
        : {}),
      theme: { color: '#fb4b32' },
      handler: (response) => {
        setPayOpening(false)
        const paymentId = response.razorpay_payment_id
        const orderId = response.razorpay_order_id
        const signature = response.razorpay_signature
        if (!paymentId || !orderId || !signature) {
          // Checkout reported success but gave us nothing verifiable — never
          // fabricate the details. Ask for help instead of settling.
          setPayError(
            `Payment went through but no signature came back — contact support with reference ${paymentId ?? 'unknown'}`,
          )
          return
        }
        void confirmPayment({ paymentId, orderId, signature })
      },
      modal: { ondismiss: () => setPayOpening(false) },
    })
    checkout.open()
  }

  /** Verifies the payment server-side (idempotent, safe to retry) and only
      then tells the parent to settle the local state. On failure the
      signature is kept so the verification — never the payment — can be
      retried with the same reference. */
  async function confirmPayment(args: {
    paymentId: string
    orderId: string
    signature: string
  }): Promise<void> {
    setPayConfirming(true)
    setPayRetry(null)
    try {
      await verifyPayment({
        razorpay_order_id: args.orderId,
        razorpay_payment_id: args.paymentId,
        razorpay_signature: args.signature,
      })
    } catch {
      setPayConfirming(false)
      setPayRetry(args)
      setPayError(
        `Payment could not be verified server-side. If money was deducted, contact support with reference ${args.paymentId}.`,
      )
      return
    }
    try {
      await onPaid(args.paymentId)
      // Success: the parent navigates away and the wizard unmounts.
    } catch {
      setPayConfirming(false)
      setPayRetry(args)
    }
  }

  /** Persists step 1's fields — called only after the email code verifies. */
  async function saveBusinessDetails() {
    const previousPhoto = shopPhoto
    const shopPhotoUrl = await commitShopPhoto()
    await onSave(
      {
        name: name.trim(),
        category: category ?? '',
        ownerName: owner.trim(),
        email: email.trim(),
        customerPhone: customerPhone.trim(),
        showPhone,
        shopPhotoUrl,
      },
      0,
    )
    if (shopPhotoUrl && shopPhotoUrl !== previousPhoto) {
      void deleteImage(previousPhoto)
    }
  }

  /** Called by VerifyCode once the server confirms the 6-digit code. */
  async function confirmEmail(code: string) {
    await verifyEmailOtp(code)
    await saveBusinessDetails()
    setSubstep(2)
  }

  async function handleContinue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving || verifying || payOpening || payConfirming) return
    const completed = substep
    setStepError('')
    if (completed === 0) {
      if (!name.trim()) {
        setStepError('Enter your shop name.')
        return
      }
      if (!category) {
        setStepError('Choose a category.')
        return
      }
      if (!owner.trim()) {
        setStepError("Enter the owner / manager's name.")
        return
      }
      const phoneDigits = customerPhone.replace(/\D/g, '')
      if (phoneDigits.length < 10) {
        setStepError('Enter a valid phone number for customers.')
        return
      }
      if (!shopPhoto && !shopPhotoStage) {
        setStepError('Add a shop front photo.')
        return
      }
      const value = email.trim()
      if (!value) {
        setEmailError('Enter your email address to register your shop.')
        return
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
        setEmailError('Enter a valid email address.')
        return
      }
      setEmailError('')
      setOtpEmail(value)
      setSubstep(1)
      return
    }
    // Step 2 is the dedicated email verification screen — it has its own
    // Verify & continue action, so the form footer does nothing here.
    if (completed === 1) return
    if (completed === 2) {
      if (!address.trim()) {
        setStepError('Enter your shop address.')
        return
      }
      if (!finalCoords) {
        setStepError('Place the map pin, or enter latitude and longitude below.')
        return
      }
      if (hours.monSat === null || hours.sunday === null) {
        setHoursError('Set hours for both Mon — Sat and Sunday (or mark closed).')
        return
      }
      const hoursErrorText = validateHours(hours)
      if (hoursErrorText) {
        setHoursError(hoursErrorText)
        return
      }
    }
    if (completed === 3) {
      // WhatsApp step: "same" reuses the phone number already given;
      // "new" must carry a valid 10-digit number of its own.
      if (waMode === 'new' && !normalizeWaNumber(waNumber)) {
        setStepError('Enter a valid 10-digit WhatsApp number, or choose "Same as Phone Number".')
        return
      }
      if (waMode === 'same' && !normalizeWaNumber(sameWaNumber)) {
        setStepError('We couldn\'t find your phone number — choose "New Number" and type your WhatsApp number.')
        return
      }
    }
    if (completed === 4) {
      if (!doc) {
        setDocError('Choose a verification document.')
        return
      }
      // The document is the point of this step — block submitting without it.
      if (doc === 'gstin' && !gstinValid) {
        setDocError('Enter your 15-character GSTIN to submit.')
        return
      }
      if (doc !== 'gstin' && !docPhotoStage && !docPhoto) {
        setDocError('Add a photo of your document to submit.')
        return
      }
    }
    if (completed === 5) {
      // The payment step: open Razorpay's checkout; the handler takes it
      // from there. Nothing to save here.
      await startPayment()
      return
    }
    setSaving(true)
    setPhotoError('')
    try {
      if (completed === 2) {
        await onSave(
          {
            address: address.trim(),
            ...(finalCoords ? { lat: finalCoords.lat, lng: finalCoords.lng } : {}),
            // Null when nothing was set — also how a previously saved
            // schedule gets cleared on re-edit.
            openingHours:
              hours.monSat === null && hours.sunday === null ? null : hours,
          },
          2,
        )
      } else if (completed === 3) {
        // WhatsApp number for updates — saveShop routes it to users/{uid}.
        const whatsappNumber =
          waMode === 'same' ? normalizeWaNumber(sameWaNumber) : normalizeWaNumber(waNumber)
        await onSave({ whatsappNumber: whatsappNumber ?? undefined }, 3)
      } else if (doc === 'gstin') {
        // Auto-verify against the GST network before anything is saved.
        setVerifying(true)
        const check = await verifyGstin(gstin)
        if (!check.ok && check.reason === 'not-found') {
          setDocError(
            "This GSTIN isn't on the GST portal. Check the number and try again.",
          )
          return
        }
        if (check.ok && check.status !== 'Active') {
          setDocError(
            `This GSTIN is ${check.status.toLowerCase()} on the GST portal — ` +
              'verification needs an active registration.',
          )
          return
        }
        if (check.ok) {
          // Checked against the GST portal — but a person still approves
          // the shop, so the verdict stays 'pending' until the admin acts.
          await onSave(
            {
              docKind: 'gstin',
              gstin,
              docPhotoUrl: null,
              gstinLegalName: check.legalName,
            },
            4,
          )
          void deleteImage(docPhoto)
        } else {
          // Lookup unreachable (key, credits, rate limit, network) — don't
          // block the merchant; fall back to the manual-review path.
          await onSave({ docKind: 'gstin', gstin, docPhotoUrl: null }, 4)
          void deleteImage(docPhoto)
        }
      } else {
        const previousDoc = docPhoto
        const docPhotoUrl = await commitDocPhoto()
        await onSave(
          {
            docKind: doc,
            gstin: '',
            docPhotoUrl,
          },
          4,
        )
        if (docPhotoUrl && docPhotoUrl !== previousDoc) {
          void deleteImage(previousDoc)
        }
      }
    } catch {
      // Upload or save failed — the error is surfaced; stay on this step.
      return
    } finally {
      setSaving(false)
      setVerifying(false)
    }
    // Every save-point step simply advances to the next one: location (2)
    // → WhatsApp (3) → documents (4) → payment (5). (A paid merchant
    // re-submitting after a failed check is navigated away by the parent
    // before this runs; the update is then a harmless no-op.)
    setSubstep((completed + 1) as 0 | 1 | 2 | 3 | 4 | 5)
  }

  const info = STEP_INFO[substep]

  return (
    <main className="biz-page">
      <form
        className="biz-shell"
        onSubmit={handleContinue}
        onInput={() => setStepError('')}
        noValidate
      >
        <header>
          <div className="biz-steptop">
            <h1 className="biz-steptitle">{info.title}</h1>
            <button type="button" className="biz-stepout" onClick={onSignOut}>
              Not you? <strong>Sign out</strong>
            </button>
          </div>
          <div className="biz-progress" aria-hidden="true">
            {[0, 1, 2, 3, 4, 5].map((segment) => (
              <span
                key={segment}
                className={`biz-seg${segment <= substep ? ' is-done' : ''}`}
              />
            ))}
          </div>
          <p className="biz-stepcap">{info.caption}</p>
        </header>

        {substep === 1 ? (
          <>
            <p className="biz-intro">
              We sent a 6-digit code to your email. Enter it to confirm the
              address your shop updates will go to.
            </p>
            {emailError && (
              <p className="biz-photoerror" role="alert">{emailError}</p>
            )}
            <VerifyCode
              phone={otpEmail}
              sub={`We emailed a 6-digit code to ${otpEmail}.`}
              submitLabel="Verify email & continue"
              onSubmit={confirmEmail}
              onResend={async () => {
                await sendEmailOtp(otpEmail)
              }}
            />
            <button
              type="button"
              className="biz-linkbtn"
              onClick={() => {
                setEmailError('')
                setSubstep(0)
              }}
            >
              Use a different email
            </button>
          </>
        ) : substep === 3 ? (
          <>
            <p className="biz-intro">
              We’ll send shop updates, verification news and important alerts
              to this WhatsApp number.
            </p>

            <label className="biz-label biz-field">
              WhatsApp number for updates <span className="biz-required">*</span>
            </label>
            <div
              className="biz-choicelist"
              role="radiogroup"
              aria-label="WhatsApp number for updates"
            >
              <button
                type="button"
                role="radio"
                aria-checked={waMode === 'same'}
                className={`biz-choice${waMode === 'same' ? ' is-selected' : ''}`}
                onClick={() => {
                  setWaMode('same')
                  setStepError('')
                }}
                disabled={saving}
              >
                <span
                  className={`biz-radio${waMode === 'same' ? ' is-selected' : ''}`}
                  aria-hidden="true"
                >
                  {waMode === 'same' && <span className="biz-radio-dot" />}
                </span>
                <span className="biz-choice-text">
                  <span className="biz-choice-name">Same as Phone Number</span>
                  <span className="biz-choice-sub">
                    {sameWaNumber
                      ? `Updates go to ${sameWaNumber}`
                      : 'Use the phone number you gave us'}
                  </span>
                </span>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={waMode === 'new'}
                className={`biz-choice${waMode === 'new' ? ' is-selected' : ''}`}
                onClick={() => {
                  setWaMode('new')
                  setStepError('')
                }}
                disabled={saving}
              >
                <span
                  className={`biz-radio${waMode === 'new' ? ' is-selected' : ''}`}
                  aria-hidden="true"
                >
                  {waMode === 'new' && <span className="biz-radio-dot" />}
                </span>
                <span className="biz-choice-text">
                  <span className="biz-choice-name">New Number</span>
                  <span className="biz-choice-sub">
                    Type a different WhatsApp number
                  </span>
                </span>
              </button>
            </div>

            {waMode === 'new' && (
              <>
                <label className="biz-label biz-field" htmlFor="biz-whatsapp">
                  WhatsApp number <span className="biz-required">*</span>
                </label>
                <input
                  id="biz-whatsapp"
                  className="biz-input-plain"
                  type="tel"
                  value={waNumber}
                  maxLength={14}
                  inputMode="tel"
                  placeholder="+91 …"
                  aria-label="WhatsApp number"
                  onChange={(event) =>
                    setWaNumber(event.target.value.replace(/[^0-9+ ]/g, '').slice(0, 14))
                  }
                />
                <p className="biz-hint">
                  We’ll only message this number about your shop — never spam.
                </p>
              </>
            )}
          </>
        ) : substep === 4 ? (
          <>
            <p className="biz-intro">
              Verified shops get a badge customers trust. You can post offers
              while we check — they go live once you’re verified.
            </p>

            <label className="biz-label biz-field">
              Choose one document <span className="biz-required">*</span>
            </label>
            <div
              className="biz-choicelist"
              role="radiogroup"
              aria-label="Choose one document"
            >
              {DOCS.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  role="radio"
                  aria-checked={doc === entry.id}
                  className={`biz-choice${doc === entry.id ? ' is-selected' : ''}`}
                  onClick={() => {
                    setDoc(entry.id)
                    setDocError('')
                  }}
                  disabled={saving}
                >
                  <span
                    className={`biz-radio${doc === entry.id ? ' is-selected' : ''}`}
                    aria-hidden="true"
                  >
                    {doc === entry.id && <span className="biz-radio-dot" />}
                  </span>
                  <span className="biz-choice-text">
                    <span className="biz-choice-name">{entry.name}</span>
                    <span className="biz-choice-sub">{entry.sub}</span>
                  </span>
                  {entry.recommended && <span className="biz-pill">Recommended</span>}
                </button>
              ))}
            </div>

            {doc === 'gstin' ? (
              <>
                <label className="biz-label biz-field" htmlFor="biz-gstin">
                  GSTIN <span className="biz-required">*</span>
                </label>
                <div className="biz-inputrow">
                  <input
                    id="biz-gstin"
                    className="biz-input-plain"
                    value={gstin}
                    maxLength={15}
                    placeholder="Your 15-character GSTIN"
                    autoCapitalize="characters"
                    spellCheck={false}
                    onChange={(event) => {
                      setGstin(
                        event.target.value
                          .toUpperCase()
                          .replace(/[^0-9A-Z]/g, '')
                          .slice(0, 15),
                      )
                      setDocError('')
                    }}
                  />
                  {gstinValid && (
                    <span className="biz-pill">
                      <svg
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={3}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="m5 12.5 4.5 4.5L19 7" />
                      </svg>
                      Valid format
                    </span>
                  )}
                </div>
                <p className="biz-hint">
                  15 characters. The GST portal’s legal name goes to our
                  review team with your shop details.
                </p>
              </>
            ) : (
              <>
                <label className="biz-label biz-field">
                  {DOC_PHOTO_LABEL[doc]} <span className="biz-required">*</span>
                </label>
                <PhotoBox
                  tag="tap to add photo"
                  url={docPhoto}
                  preview={docPhotoPreview}
                  busy={saving}
                  onPicked={(source) => {
                    setDocError('')
                    stagePhoto(setDocPhotoStage, setDocPhotoPreview)(source)
                  }}
                />
                <p className="biz-hint">
                  We check the photo by hand — usually within a day.
                </p>
              </>
            )}
          </>
        ) : null}

        {substep === 2 ? (
          <div className="biz-locrow">
            <LocationPicker center={finalCoords} onPick={handleLocation} />

            <div className="biz-locfields">
              <label className="biz-label biz-field" htmlFor="biz-coords">
                Exact coordinates (if the map won't load)
              </label>
              <input
                id="biz-coords"
                className="biz-input-plain"
                value={manualCoords}
                placeholder="22.5186, 88.3655"
                inputMode="decimal"
                onChange={(event) => setManualCoords(event.target.value)}
              />
              <p className="biz-hint">Latitude, longitude — used only when no map pin is set.</p>

              <label className="biz-label biz-field" htmlFor="biz-address">
                Address <span className="biz-required">*</span>
              </label>
              <div className="biz-inputrow">
                <svg
                  className="biz-inputrow-icon"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="#6a6152"
                  strokeWidth={2.2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M12 21c4-4.6 7-8 7-11.5A7 7 0 1 0 5 9.5C5 13 8 16.4 12 21Z" />
                  <circle cx="12" cy="9.5" r="2.4" />
                </svg>
                <input
                  id="biz-address"
                  className="biz-input-plain"
                  value={address}
                  placeholder="Shop no., street, area, PIN code"
                  aria-label="Shop address"
                  onChange={(event) => {
                    setAddress(event.target.value)
                    addressTouched.current = true
                    addressAuto.current = false
                  }}
                />
              </div>

              <label className="biz-label biz-field">
                Opening hours <span className="biz-required">*</span>
              </label>
              <div className="biz-hours">
                <HoursGroup
                  label="Mon — Sat"
                  value={hours.monSat}
                  open={openHoursRow === 'monSat'}
                  onToggle={() =>
                    setOpenHoursRow((current) => (current === 'monSat' ? null : 'monSat'))
                  }
                  onChange={(value) => updateHours('monSat', value)}
                />
                <HoursGroup
                  label="Sunday"
                  value={hours.sunday}
                  open={openHoursRow === 'sunday'}
                  onToggle={() =>
                    setOpenHoursRow((current) => (current === 'sunday' ? null : 'sunday'))
                  }
                  onChange={(value) => updateHours('sunday', value)}
                />
              </div>
              {hoursError ? <p className="biz-hourserror">{hoursError}</p> : null}
              <p className="biz-hint">
                Customers see “Open now / Closed” from this.
              </p>
            </div>
          </div>
        ) : null}

        {substep === 0 ? (
          <>
            <label className="biz-label biz-field" htmlFor="biz-name">
              Shop name <span className="biz-required">*</span>
            </label>
            <input
              id="biz-name"
              className="biz-input"
              value={name}
              maxLength={60}
              placeholder="Your shop name"
              onChange={(event) => setName(event.target.value)}
            />
            <p className="biz-hint">As written on your signboard.</p>

            <label className="biz-label biz-field" id="biz-category-label">
              Category <span className="biz-required">*</span>
            </label>
            <div
              className="biz-chips"
              role="radiogroup"
              aria-labelledby="biz-category-label"
            >
              {CATEGORIES.map((entry) => (
                <button
                  key={entry}
                  type="button"
                  role="radio"
                  aria-checked={category === entry}
                  className={`biz-chipbtn${category === entry ? ' is-selected' : ''}`}
                  onClick={() => setCategory(entry)}
                >
                  {entry}
                </button>
              ))}
            </div>

            <label className="biz-label biz-field" htmlFor="biz-owner">
              Owner / manager name <span className="biz-required">*</span>
            </label>
            <input
              id="biz-owner"
              className="biz-input"
              value={owner}
              maxLength={60}
              placeholder="Full name"
              onChange={(event) => setOwner(event.target.value)}
            />

            <label className="biz-label biz-field" htmlFor="biz-email">
              Email address <span className="biz-required">*</span>
            </label>
            <input
              id="biz-email"
              className="biz-input"
              type="email"
              value={email}
              maxLength={120}
              placeholder="you@yourshop.com"
              autoComplete="email"
              aria-invalid={Boolean(emailError)}
              aria-describedby={emailError ? 'biz-email-error' : undefined}
              onChange={(event) => {
                setEmail(event.target.value)
                setEmailError('')
              }}
            />
            <p className="biz-hint">
              Required for your registration and important shop updates.
            </p>
            {emailError && (
              <p id="biz-email-error" className="biz-photoerror">{emailError}</p>
            )}

            <label className="biz-label biz-field" htmlFor="biz-phone">
              Phone for customers <span className="biz-required">*</span>
            </label>
            <div className="biz-inputrow">
              <input
                id="biz-phone"
                className="biz-input-plain"
                value={customerPhone}
                maxLength={14}
                inputMode="tel"
                aria-label="Phone for customers"
                onChange={(event) =>
                  setCustomerPhone(event.target.value.replace(/[^0-9+ ]/g, '').slice(0, 14))
                }
              />
              <span className={`biz-toggle${showPhone ? ' is-on' : ''}`}>
                <input
                  className="biz-toggle-input"
                  type="checkbox"
                  checked={showPhone}
                  aria-label="Show this phone to customers"
                  onChange={(event) => setShowPhone(event.target.checked)}
                />
                <span className="biz-toggle-knob" aria-hidden="true" />
              </span>
            </div>
            <p className="biz-hint">Shown on your shop page with a Call button.</p>

            <label className="biz-label biz-field">
              Shop front photo <span className="biz-required">*</span>
            </label>
            <PhotoBox
              tag="tap to add photo"
              url={shopPhoto}
              preview={shopPhotoPreview}
              busy={saving}
              onPicked={stagePhoto(setShopPhotoStage, setShopPhotoPreview)}
              aspect={4 / 3}
            />
            <p className="biz-hint">
              Landscape 4:3 looks best — the whole shopfront in frame.
            </p>
          </>
        ) : null}

        {substep === 5 ? (
          <>
            <p className="biz-intro">
              An annual listing fee of ₹1 activates{shopName ? ` “${shopName}”` : ' your shop'}
              {' '}for customers and keeps it listed for one year. A GSTIN is
              checked against the portal when it is reachable; if it isn't, a
              person reviews your document instead. Every shop is personally
              reviewed, usually within 24 hours.
            </p>

            <ul className="biz-checklist">
              <li className="biz-checkrow">
                <span className="biz-chipicon biz-chipicon-done">
                  <CheckIcon />
                </span>
                <span className="biz-checklabel">Shop details</span>
                <span className="biz-checkstate">Done</span>
              </li>
              <li className="biz-checkrow">
                <span className="biz-chipicon biz-chipicon-done">
                  <CheckIcon />
                </span>
                <span className="biz-checklabel">Location &amp; hours</span>
                <span className="biz-checkstate">Done</span>
              </li>
              <li className="biz-checkrow">
                <span className="biz-chipicon biz-chipicon-checking">
                  <ClockSmallIcon />
                </span>
                <span className="biz-checklabel">Verification fee</span>
                <span className="biz-checkstate">₹1 / year · due now</span>
              </li>
            </ul>

            {payError && <p className="biz-photoerror">{payError}</p>}

            {payRetry && (
              <>
                <p className="biz-photoerror">
                  Payment {payRetry.paymentId} was received but confirming it
                  failed. Check your connection, then try again — you won't
                  be charged twice.
                </p>
                <button
                  type="button"
                  className="biz-linkbtn"
                  onClick={() => payRetry && void confirmPayment(payRetry)}
                >
                  Try confirming again
                </button>
              </>
            )}

            <p className="biz-payfine">
              ₹1 per year · Non-refundable · Auto-refunded within 2 days
              if verification is rejected · Secured by Razorpay
            </p>

            {!razorpayKeyId() && (
              <p className="biz-payfine">
                Payments are unavailable right now. Please try again later or
                contact support.
              </p>
            )}
          </>
        ) : null}

        {(submitError || photoError || stepError || docError) && (
          <p className="biz-photoerror" role="alert">
            {submitError || photoError || stepError || docError}
          </p>
        )}

        {substep !== 1 && (
        <div className="biz-formfoot">
          <button
            type="submit"
            className="btn-primary biz-btn"
            disabled={
              saving ||
              verifying ||
              payOpening ||
              payConfirming ||
              (substep === 5 && !razorpayKeyId())
            }
          >
            {payConfirming
              ? 'Confirming…'
              : payOpening
                ? 'Opening Razorpay…'
                : verifying
                  ? 'Checking GSTIN…'
                  : saving
                    ? 'Saving…'
                    : substep === 5
                      ? (
                        <>
                          <ArrowIcon />
                          Pay ₹1 — yearly listing
                        </>
                      )
                      : (
                        'Continue'
                      )}
          </button>
        </div>
        )}
      </form>
    </main>
  )
}
