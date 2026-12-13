import { execFileSync } from 'child_process'
import os from 'os'
import { NextRequest, NextResponse } from 'next/server'
import { clientIp, parseIdentifier, rateLimit } from '@/lib/security'

const ZERO_BIN = `${os.homedir()}/.zero/bin`

export async function POST(req: NextRequest) {
  const limited = rateLimit(`review:${clientIp(req)}`, 30, 10 * 60_000)
  if (!limited.ok) return NextResponse.json({ ok: false, error: 'Too many requests. Please wait a moment.' }, { status: 429, headers: { 'Retry-After': String(limited.retryAfterSec) } })
  const body = await req.json().catch(() => null)
  const runId = parseIdentifier(body?.runId)
  const rating = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 5 ? String(v) : null)
  const accuracy = rating(body?.accuracy)
  const value = rating(body?.value)
  if (!runId || !accuracy || !value) return NextResponse.json({ ok: false, error: 'Invalid review' }, { status: 400 })
  try {
    const output = execFileSync(
      'zero',
      ['review', runId, '--success', '--accuracy', accuracy, '--value', value, '--reliability', accuracy],
      {
        env: { ...process.env, PATH: `${ZERO_BIN}:${process.env.PATH}` },
        timeout: 15000,
        encoding: 'utf8',
      }
    )
    return NextResponse.json({ ok: true, output })
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message }, { status: 500 })
  }
}
