import { describe, it, expect, vi, afterEach } from 'vitest'
import { callbackUrl, noteUrl } from '../../src/wallet/lnurlcash-ops.js'

const RealURL = URL
const BAD = 'https://unreadable.example/'
const READBACK = 'unreadable-read-back:'
const mutated: string[] = []

/** A URL whose parsed form cannot be read back, and which records part mutations. */
function stubUnreadableUrl(): void {
  class StubURL extends RealURL {
    constructor(input: string | URL, base?: string | URL) {
      if (String(input).startsWith(READBACK)) throw new TypeError('Invalid URL')
      super(input, base)
    }
    override get href(): string {
      return this.hostname === 'unreadable.example' ? READBACK + super.href : super.href
    }
    override get searchParams(): URLSearchParams {
      const params = super.searchParams
      return new Proxy(params, {
        get(target, prop) {
          if (prop === 'set' || prop === 'append') {
            return () => { mutated.push(String(prop)) }
          }
          const value = Reflect.get(target, prop, target)
          return typeof value === 'function' ? value.bind(target) : value
        },
      })
    }
  }
  vi.stubGlobal('URL', StubURL)
}

afterEach(() => {
  vi.unstubAllGlobals()
  mutated.length = 0
})

describe('callbackUrl', () => {
  it('appends params to an ordinary URL', () => {
    expect(callbackUrl('https://mint.example/cb?x=1', { k1: 'a', pr: 'b' })).toBe(
      'https://mint.example/cb?x=1&k1=a&pr=b',
    )
  })

  it('throws on a URL that cannot be read back, before changing any part', () => {
    stubUnreadableUrl()
    expect(() => callbackUrl(BAD, { k1: 'a' })).toThrow(TypeError)
    expect(mutated).toEqual([])
  })
})

describe('noteUrl', () => {
  it('builds the withdraw URL for an ordinary mint', () => {
    expect(noteUrl({ mint: 'https://mint.example', secret: 'ab', amountMsat: 5 })).toBe(
      'https://mint.example/w?k1=ab&amount=5',
    )
  })

  it('throws on a mint that cannot be read back, before changing any part', () => {
    stubUnreadableUrl()
    expect(() => noteUrl({ mint: BAD, secret: 'ab', amountMsat: 5 })).toThrow(TypeError)
    expect(mutated).toEqual([])
  })
})
