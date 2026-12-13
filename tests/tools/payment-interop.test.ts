import { describe, expect, it } from 'vitest'
import { parseXCashuChallenge } from '../../src/xcashu/parse.js'
import { isX402Challenge, parseX402Challenge } from '../../src/x402/parse.js'
import { formatX402PaymentRequest } from '../../src/x402/payment.js'
import { parseIETFPaymentChallenge } from '../../src/ietf-payment/parse.js'
import { buildIETFPaymentCredential } from '../../src/ietf-payment/credential.js'

const offer = {
  scheme: 'exact', network: 'eip155:84532', amount: '20000',
  asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e', payTo: '0x' + '1'.repeat(40),
  maxTimeoutSeconds: 60, extra: { name: 'USDC', version: '2' },
}
function headers(accepts = [offer]) {
  const wire = { x402Version: 2, accepts, resource: { url: 'https://api.test/data' } }
  return new Headers({ 'Payment-Required': Buffer.from(JSON.stringify(wire)).toString('base64') })
}

describe('payment wire formats', () => {
  it('understands the NUT-18 CBOR request, with or without padding', () => {
    for (const pad of ['', '==']) {
      expect(parseXCashuChallenge('creqAo2FhCmF1Y3NhdGFtgXFodHRwczovL21pbnQudGVzdA' + pad))
        .toEqual({ amount: 10, unit: 'sat', mints: ['https://mint.test'] })
    }
  })

  it('quotes the USDC contract in atomic units, never as a direct transfer', () => {
    expect(isX402Challenge(headers())).toBe(true)
    const parsed = parseX402Challenge({}, headers([ { ...offer, asset: offer.payTo }, offer ]))
    expect(parsed).toMatchObject({ amountUsd: 0.02, amountSmallestUnit: 20000n, chainId: 84532, asset: 'usdc' })
    const { json } = formatX402PaymentRequest(parsed!)
    expect(json).toMatchObject({ amountAtomic: '20000', assetAddress: offer.asset, x402Version: 2 })
    expect(json.message).not.toMatch(/send to|transaction hash/i)
  })

  it.each([{ amount: '1e6' }, { network: 'base-sepolia' }, { asset: offer.payTo }, { scheme: 'upto' }])(
    'never downgrades an unsupported v2 offer to an unrelated body %o', change => {
      const body = { x402: { receiver: offer.payTo, asset: 'usdc', amount_usd: 2, network: 'base' } }
      expect(parseX402Challenge(body, headers([{ ...offer, ...change }]))).toBeNull()
    },
  )

  it('echoes the separate Payment header, keeps quotes intact and distinguishes intents', () => {
    const request = Buffer.from(JSON.stringify({ amount: '1', currency: 'sat', methodDetails: { invoice: 'lnbc1' } })).toString('base64url')
    const params = 'realm="test", method="lightning", intent="charge", request="' + request + '"'
    const auth = 'Payment id="session", ' + params.replace('charge', 'session') + ', Payment id="pay", ' + params
      + ', description="A, B", opaque="YWJj", header="Payment-Authorization"'
    const parsed = parseIETFPaymentChallenge(auth)!
    expect(parsed).toMatchObject({ id: 'pay', header: 'Payment-Authorization', description: 'A, B' })
    const echo = JSON.parse(Buffer.from(buildIETFPaymentCredential(parsed, 'a'.repeat(64)), 'base64url').toString())
    expect(echo.challenge).toMatchObject({ header: 'Payment-Authorization', opaque: 'YWJj' })
    expect(parseIETFPaymentChallenge('Payment id="a", ' + params + ', header="Cookie"')).toBeNull()
    expect(parseIETFPaymentChallenge('Payment id="a", ' + params + ', id="b"')).toBeNull()
  })
})
