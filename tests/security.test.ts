import { beforeEach, describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'fs'
import { join } from 'path'
import {
  DAILY_SPEND_CAP_USDC, MAX_PAY_USDC, USDC_BASE, _resetSpend, assertPayable, parseIdentifier,
  parseMaxPay, parsePublicHttpsUrl, rateLimit, reserveSpend,
} from '@/lib/security'

describe('parsePublicHttpsUrl (SSRF and shell-metacharacter safety)', () => {
  it('accepts public https URLs', () => {
    expect(parsePublicHttpsUrl('https://weather.withzero.ai/run')?.hostname).toBe('weather.withzero.ai')
  })
  it.each([
    'http://example.com', 'https://localhost/x', 'https://127.0.0.1/x', 'https://10.0.0.5/x',
    'https://[::1]/x', 'https://169.254.169.254/latest/meta-data', 'https://user:pw@example.com/',
    'https://intranet/x', 'https://svc.internal/x', 'file:///etc/passwd', 'not a url', '', 42, null,
    'https://example.com/' + 'a'.repeat(600),
  ])('rejects %s', (v) => expect(parsePublicHttpsUrl(v)).toBeNull())
})

describe('parseIdentifier', () => {
  it('accepts ids and slugs', () => {
    expect(parseIdentifier(3)).toBe('3')
    expect(parseIdentifier('run_abc-1.2')).toBe('run_abc-1.2')
  })
  it.each(['1; rm -rf /', '$(whoami)', '`id`', '1 && curl evil', 'a b', '', '../x', 'x'.repeat(65)])(
    'rejects %s', (v) => expect(parseIdentifier(v)).toBeNull())
})

describe('parseMaxPay', () => {
  it('defaults, and can only lower the hard ceiling', () => {
    expect(parseMaxPay(undefined)).toBe(0.1)
    expect(parseMaxPay(0.05)).toBe(0.05)
    expect(parseMaxPay(1000)).toBe(MAX_PAY_USDC)
  })
  it.each([0, -1, NaN, Infinity, '0.1', null, {}])('rejects %s', (v) => expect(parseMaxPay(v)).toBeNull())
})

describe('assertPayable: never sign what we have not checked', () => {
  beforeEach(() => _resetSpend())
  const ok = { network: 'base', asset: USDC_BASE, maxAmountRequired: '10000' } // $0.01

  it('allows a small USDC-on-Base price within the limit', () => {
    expect(() => assertPayable(ok, 0.1)).not.toThrow()
  })
  it('refuses a price above the limit (a hostile 402 naming its own price)', () => {
    expect(() => assertPayable({ ...ok, maxAmountRequired: '5000000' }, 0.1)).toThrow(/above your limit/)
  })
  it('refuses another network or token', () => {
    expect(() => assertPayable({ ...ok, network: 'polygon' }, 0.1)).toThrow(/network/)
    expect(() => assertPayable({ ...ok, asset: '0xdeadbeef' }, 0.1)).toThrow(/token/)
  })
  it.each(['0', '-5', 'abc', ''])('refuses an invalid amount %s', (amount) => {
    expect(() => assertPayable({ ...ok, maxAmountRequired: amount }, 0.1)).toThrow(/Invalid/)
  })
  it('stops at the daily cap', () => {
    const price = { ...ok, maxAmountRequired: '250000' } // $0.25
    for (let i = 0; i < DAILY_SPEND_CAP_USDC / 0.25; i++) assertPayable(price, 0.25)
    expect(() => assertPayable(price, 0.25)).toThrow(/daily payment cap/)
  })
})

describe('reserveSpend', () => {
  beforeEach(() => _resetSpend())
  it('resets on a new day', () => {
    expect(reserveSpend(DAILY_SPEND_CAP_USDC, new Date('2026-12-13T10:00:00Z'))).toBe(true)
    expect(reserveSpend(0.01, new Date('2026-12-13T11:00:00Z'))).toBe(false)
    expect(reserveSpend(0.01, new Date('2026-12-14T00:00:01Z'))).toBe(true)
  })
})

describe('rateLimit', () => {
  it('blocks after the limit and recovers after the window', () => {
    expect(rateLimit('t', 2, 1000, 0).ok).toBe(true)
    expect(rateLimit('t', 2, 1000, 1).ok).toBe(true)
    expect(rateLimit('t', 2, 1000, 2).ok).toBe(false)
    expect(rateLimit('t', 2, 1000, 1001).ok).toBe(true)
  })
})

describe('source hygiene', () => {
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((f) => {
      const p = join(dir, f)
      return statSync(p).isDirectory() ? (f === 'node_modules' || f === '.next' ? [] : walk(p)) : [p]
    })
  const files = [...walk('app'), ...walk('lib')].filter((f) => /\.(ts|tsx)$/.test(f))

  it('has no private key in source', () => {
    for (const f of files) expect(readFileSync(f, 'utf8'), f).not.toMatch(/0x[0-9a-fA-F]{64}(?![0-9a-fA-F])/)
  })
  it('never builds a shell command string', () => {
    for (const f of files) expect(readFileSync(f, 'utf8'), f).not.toMatch(/\bexecSync\b/)
  })
})
