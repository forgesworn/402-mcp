import { z } from 'zod'
import { chargeExpiresAt, parseIETFPaymentChallenge } from '../ietf-payment/parse.js'
import { parseX402Challenge } from '../x402/parse.js'
import { parseXCashuChallenge } from '../xcashu/parse.js'
import { parseLnurlcashChallenge } from '../xlnurlcash/parse.js'

/** Inspect public prices only. Do not fetch linked resources, expose bearer data or cache a payment. */
export function paymentOffers(headers: Headers) {
  const offers: Record<string, unknown>[] = []
  const lightning = parseIETFPaymentChallenge(headers.get('www-authenticate') ?? '')
  if (lightning?.amountSats && !lightning.invalid && chargeExpiresAt(lightning) > Date.now()) {
    offers.push({ method: 'lightning', intent: 'charge', costSats: lightning.amountSats,
      header: lightning.header ?? 'Authorization', expiresAt: chargeExpiresAt(lightning) })
  }
  const cashu = parseXCashuChallenge(headers.get('x-cashu') ?? '')
  const note = parseLnurlcashChallenge(headers.get('x-lnurlcash') ?? '')
  if (cashu) offers.push({ method: 'xcashu', costSats: cashu.amount })
  if (note) offers.push({ method: 'lnurlcash', costSats: note.amount })
  const evm = parseX402Challenge(null, headers)
  if (evm) offers.push({ method: 'x402', scheme: 'exact', network: evm.network, asset: evm.assetAddress,
    receiver: evm.receiver, amountAtomic: evm.amountSmallestUnit?.toString(), amountUsd: evm.amountUsd,
    bazaar: evm.bazaar ?? false })
  return offers
}

const offer = z.object({
  method: z.string().regex(/^[a-z]{1,32}$/),
  intent: z.enum(['charge', 'session']),
  amount: z.string().regex(/^(0|[1-9][0-9]{0,77})$/).nullable(),
  currency: z.string().regex(/^[a-zA-Z0-9:._-]{1,100}$/),
})

/** Discovery metadata is advisory. A runtime challenge is always required to pay. */
export function openApiOffers(value: unknown) {
  const spec = z.object({ openapi: z.string().startsWith('3.'), paths: z.record(z.string(), z.unknown()) }).parse(value)
  const operations: Record<string, unknown>[] = []
  for (const [path, item] of Object.entries(spec.paths)) {
    if (!/^\/[a-zA-Z0-9/{}._~-]{0,512}$/.test(path) || !item || typeof item !== 'object') continue
    for (const [verb, operation] of Object.entries(item) as [string, unknown][]) {
      if (!['get', 'head', 'post', 'put', 'patch', 'delete', 'options', 'trace'].includes(verb)) continue
      if (!operation || typeof operation !== 'object' || !('x-payment-info' in operation)) continue
      const info = operation['x-payment-info']
      if (!info || typeof info !== 'object') continue
      const list = 'offers' in info ? info.offers : [info]
      if (!Array.isArray(list)) continue
      const offers = list.slice(0, 32).flatMap((entry: unknown) => {
        const parsed = offer.safeParse(entry)
        return parsed.success ? [parsed.data] : []
      })
      if (offers.length) operations.push({ path, method: verb.toUpperCase(), offers })
      if (operations.length === 200) return { operations, truncated: true }
    }
  }
  return { operations, truncated: false }
}
