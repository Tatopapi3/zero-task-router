// Guards for the API routes. These routes can run shell commands and sign
// USDC payments, and the site is public, so every input is validated and
// every route is rate limited.

export function clientIp(req: Request): string {
  const forwarded = req.headers.get('x-forwarded-for')
  if (forwarded) return forwarded.split(',')[0].trim()
  return req.headers.get('x-real-ip') ?? 'unknown'
}

type Bucket = { count: number; resetAt: number }
const buckets = new Map<string, Bucket>()

/** Fixed-window limiter in module memory: a speed bump per warm instance, not a global quota. */
export function rateLimit(key: string, limit: number, windowMs: number, now: number = Date.now()) {
  if (buckets.size > 5000) {
    for (const [k, b] of buckets) if (b.resetAt <= now) buckets.delete(k)
  }
  const bucket = buckets.get(key)
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs })
    return { ok: true as const }
  }
  if (bucket.count >= limit) {
    return { ok: false as const, retryAfterSec: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)) }
  }
  bucket.count += 1
  return { ok: true as const }
}

/** Hard ceiling for one payment, in USDC. A user-supplied maxPay can only go lower. */
export const MAX_PAY_USDC = 0.25
/** Hard ceiling for everything one server instance will pay per day, in USDC. */
export const DAILY_SPEND_CAP_USDC = 2

export const USDC_BASE = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'

/** A positive number up to MAX_PAY_USDC, defaulting to 0.10. Anything else is rejected (null). */
export function parseMaxPay(value: unknown): number | null {
  if (value === undefined) return 0.1
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null
  return Math.min(value, MAX_PAY_USDC)
}

/** https URL to a public host, or null. Blocks localhost, private ranges and IP literals (SSRF). */
export function parsePublicHttpsUrl(value: unknown): URL | null {
  if (typeof value !== 'string' || value.length > 500) return null
  let url: URL
  try { url = new URL(value) } catch { return null }
  if (url.protocol !== 'https:' || url.username || url.password) return null
  const host = url.hostname.toLowerCase()
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) return null
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':') || host.startsWith('[')) return null
  if (!host.includes('.')) return null
  return url
}

/** Identifiers passed to the Zero CLI: digits or a short slug, nothing a shell could read as syntax. */
export function parseIdentifier(value: unknown): string | null {
  const s = String(value ?? '')
  return /^[A-Za-z0-9_.-]{1,64}$/.test(s) ? s : null
}

let spentToday = 0
let spendDay = ''
/** Reserve `amount` USDC against this instance's daily cap. Returns false (and reserves nothing) if over. */
export function reserveSpend(amount: number, now: Date = new Date()): boolean {
  const day = now.toISOString().slice(0, 10)
  if (day !== spendDay) { spendDay = day; spentToday = 0 }
  if (spentToday + amount > DAILY_SPEND_CAP_USDC) return false
  spentToday += amount
  return true
}
/** Never sign a payment we haven't checked. The server holds a funded wallet and the URL comes from
 *  the browser, so a hostile 402 response must not be able to name its own price, token or network. */
export function assertPayable(requirements: { network: string; asset: string; maxAmountRequired: string }, maxPay: number) {
  if (requirements.network !== 'base') throw new Error('Refusing to pay on an unexpected network')
  if (requirements.asset.toLowerCase() !== USDC_BASE.toLowerCase()) throw new Error('Refusing to pay in an unexpected token')
  const atomic = Number(requirements.maxAmountRequired)
  if (!Number.isFinite(atomic) || atomic <= 0) throw new Error('Invalid payment amount')
  const usdc = atomic / 1_000_000 // USDC has 6 decimals
  if (usdc > maxPay) throw new Error(`Price $${usdc} is above your limit of $${maxPay}`)
  if (!reserveSpend(usdc)) throw new Error('This server has reached its daily payment cap')
}

export function _resetSpend() { spentToday = 0; spendDay = '' }
