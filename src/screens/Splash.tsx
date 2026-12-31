import { useEffect, useRef, useState } from 'react'
import { onAuthStateChanged, type User } from 'firebase/auth'
import { auth } from '../firebase'
import logoUrl from '../assets/logo.svg'
import { cacheCoords, FALLBACK_FIX } from '../business/geocode'

type Coords = { lat: number; lng: number }

type Props = {
  /** Called only when location permission is granted: the fix, plus the
      Firebase session restored while the splash ran (null for guests). */
  onProceed: (coords: Coords, user: User | null) => void
}

/** Splash asks for location access once its hold timer runs out. */
type Phase = 'hold' | 'locating' | 'found'

/** Both pre-found phases read the same: the locality isn't known yet. */
const STATUS_TEXT = 'Finding your locality…'

/** Reverse-geocodes the fix into a locality name via Nominatim (OpenStreetMap,
    free and keyless). Narrowest area first, city as the last resort. Fails
    silently — the celebration then shows a plain "Location found". */
async function resolveLocality(
  coords: Coords,
  onName: (name: string) => void,
): Promise<void> {
  const query = new URLSearchParams({
    format: 'jsonv2',
    lat: coords.lat.toFixed(6),
    lon: coords.lng.toFixed(6),
    zoom: '16',
    addressdetails: '1',
    'accept-language': 'en',
  })
  try {
    const res = await fetch(
      `https://nominatim.openstreetmap.org/reverse?${query.toString()}`,
      { signal: AbortSignal.timeout(4000) },
    )
    if (!res.ok) return
    const data = (await res.json()) as {
      address?: Partial<Record<string, string>>
    }
    const parts = data.address ?? {}
    const name =
      parts.neighbourhood ??
      parts.suburb ??
      parts.quarter ??
      parts.city_district ??
      parts.village ??
      parts.town ??
      parts.city
    if (name) onName(name)
  } catch {
    // Offline, slow, or blocked — the tick still celebrates without a name.
  }
}

function Splash({ onProceed }: Props) {
  const [phase, setPhase] = useState<Phase>('hold')
  const [locality, setLocality] = useState<string | null>(null)
  const [showFound, setShowFound] = useState(false)
  const [fallback, setFallback] = useState(false)
  const asking = useRef(false)
  const proceeded = useRef(false)
  const geoId = useRef<number | null>(null)
  // Firebase restores the session asynchronously — buffer the first auth
  // resolution so the handoff routes on the real session instead of peeking
  // at `auth.currentUser` before it exists.
  const authReady = useRef<Promise<User | null> | null>(null)

  useEffect(() => {
    let resolve!: (user: User | null) => void
    authReady.current = new Promise((r) => {
      resolve = r
    })
    const unsubscribe = onAuthStateChanged(auth, (user) => resolve(user))
    return () => {
      unsubscribe()
      if (geoId.current !== null) navigator.geolocation.clearWatch(geoId.current)
    }
  }, [])

  /** No location permission (or none available): not a dead end. The app
      runs on a fallback fix (Gariahat, Kolkata — the design neighbourhood)
      and moves straight on to the next screen. */
  function finishWithoutLocation() {
    if (proceeded.current) return
    proceeded.current = true
    const coords: Coords = { lat: FALLBACK_FIX.lat, lng: FALLBACK_FIX.lng }
    cacheCoords(coords)
    asking.current = false
    setFallback(true)
    setLocality('Gariahat, Kolkata')
    setPhase('found')
    window.setTimeout(() => setShowFound(true), 900)
    window.setTimeout(() => {
      void authReady.current?.then((user) => onProceed(coords, user))
    }, 2300)
  }

  async function ask() {
    if (asking.current) return
    asking.current = true

    setPhase('locating')

    try {
      if (!('geolocation' in navigator)) {
        finishWithoutLocation()
        return
      }

      // Skip the browser prompt if the site is already blocked/allowed.
      try {
        const permission = await navigator.permissions.query({ name: 'geolocation' })
        if (permission.state === 'denied') {
          finishWithoutLocation()
          return
        }
      } catch {
        // Permissions API not available — fall through to the prompt path.
      }

      navigator.geolocation.getCurrentPosition(
        (position) => {
          if (proceeded.current) return
          proceeded.current = true
          if (geoId.current !== null) navigator.geolocation.clearWatch(geoId.current)
          const coords: Coords = {
            lat: position.coords.latitude,
            lng: position.coords.longitude,
          }
          // Cache for the upcoming location/map screens.
          cacheCoords(coords)
          asking.current = false
          // Celebrate the fix: arc morphs to the tick, the locality name
          // resolves in the background, then hand over to the next screen.
          setPhase('found')
          void resolveLocality(coords, setLocality)
          window.setTimeout(() => setShowFound(true), 900)
          window.setTimeout(() => {
            // Route only once the session restore has resolved — it lands
            // well inside the celebration beat.
            void authReady.current?.then((user) => onProceed(coords, user))
          }, 2300)
        },
        () => finishWithoutLocation(),
        { timeout: 15000, enableHighAccuracy: false, maximumAge: 300000 },
      )
    } catch {
      finishWithoutLocation()
    }
  }

  // Hold for a random beat (3–6 s), then ask for location access.
  useEffect(() => {
    if (phase !== 'hold') return
    const timer = window.setTimeout(() => {
      void ask()
    }, 3000 + Math.random() * 3000)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase])

  return (
    <main className="splash">
      <div className="splash-body">
        <img className="splash-mark" src={logoUrl} alt="NearZoop logo" />
        <h1 className="splash-title">
          <span>Near</span>
          <span>Zoop</span>
        </h1>
        <p className="splash-tagline">Offers in your locality, right now.</p>
      </div>

      <footer className="splash-status" role="status">
        <span
          className={`splash-indicator${phase === 'found' ? ' is-found' : ''}`}
          aria-hidden="true"
        >
          <svg viewBox="0 0 48 48" focusable="false">
            <circle className="splash-indicator-ring" cx="24" cy="24" r="20" />
            <path className="splash-indicator-tick" d="M15 25l6.5 6.5L33 18.5" />
          </svg>
        </span>
        <span>
          {phase === 'found' && showFound
            ? fallback
              ? `Location unavailable — showing ${locality ?? 'a default area'}`
              : locality
                ? `Location found: ${locality}`
                : 'Location found'
            : STATUS_TEXT}
        </span>
      </footer>
    </main>
  )
}

export default Splash
