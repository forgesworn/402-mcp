import { z } from 'zod'
import { tryDecodeBolt11 } from 'farrier-kit/bolt11'

/**
 * IETF Payment authentication challenge parser (draft-httpauth-payment-01).
 *
 * Detects and parses `WWW-Authenticate: Payment` challenges. When the method
 * is `lightning`, decodes the base64url charge request to extract the BOLT11
 * invoice and payment hash.
 */

export interface IETFPaymentChallenge {
  /** HMAC-SHA256 challenge binding ID. */
  id: string
  /** Protection space (e.g. 'api.example.com'). */
  realm: string
  /** Payment method (e.g. 'lightning'). */
  method: string
  /** Payment intent (e.g. 'charge', 'session'). */
  intent: string
  /** Base64url-encoded JCS charge request. */
  request: string
  /** RFC 3339 expiry timestamp. */
  expires?: string
  header?: 'Payment-Authorization'
  digest?: string
  opaque?: string
  invalid?: boolean
  invoiceExpiresAt?: number
  /** Human-readable service description. */
  description?: string
  // Decoded from request when method is 'lightning':
  /** BOLT11 invoice string. */
  invoice?: string
  /** Payment hash (64-char hex). */
  paymentHash?: string
  /** Amount in satoshis. */
  amountSats?: number
}

/**
 * Detects whether a 402 response contains an IETF Payment challenge.
 * Handles multi-scheme WWW-Authenticate headers (e.g. L402 + Payment).
 */
export function isIETFPaymentChallenge(headers: Headers): boolean {
  const auth = headers.get('www-authenticate') ?? ''
  return /(?:^|,\s*)Payment\s/i.test(auth)
}

const lightningRequest = z.object({
  amount: z.string().regex(/^[1-9][0-9]*$/),
  currency: z.literal('sat'),
  methodDetails: z.object({
    invoice: z.string(), paymentHash: z.string().optional(), network: z.string().optional(),
  }),
})

/** Split auth-params outside quoted strings, preserving separate Payment challenges. */
function challenges(header: string) {
  const groups: Map<string, string>[] = []
  let current: Map<string, string> | undefined
  let quoted = false
  let start = 0
  for (let i = 0; i <= header.length; i++) {
    if (quoted && header[i] === '\\') { i++; continue }
    if (header[i] === '"') quoted = !quoted
    if (i !== header.length && (quoted || header[i] !== ',')) continue
    let field = header.slice(start, i).trim()
    start = i + 1
    const scheme = /^([\w-]+)\s+(?=[^\s=])/.exec(field)
    if (scheme) {
      current = undefined
      if (scheme[1].toLowerCase() !== 'payment') continue
      current = new Map()
      groups.push(current)
      field = field.slice(scheme[0].length)
    }
    if (!current) continue
    const param = /^([\w-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s",]+))$/.exec(field)
    if (!param || current.has(param[1].toLowerCase())) {
      groups.pop()
      current = undefined
      continue
    }
    current.set(param[1].toLowerCase(), param[2]?.replace(/\\(.)/g, '$1') ?? param[3])
  }
  return groups
}

export function parseIETFPaymentChallenge(header: string): IETFPaymentChallenge | null {
  let other: IETFPaymentChallenge | null = null
  for (const params of challenges(header)) {
    const { id, realm, method, intent, request, expires, description, header: selected, opaque, digest } = Object.fromEntries(params)
    if (!id || !realm || !method || !intent || !request) continue
    if (selected !== undefined && selected !== 'Payment-Authorization') continue
    const result: IETFPaymentChallenge = { id, realm, method, intent, request, expires, description, opaque, digest }
    if (selected) result.header = 'Payment-Authorization'
    if (method !== 'lightning' || intent !== 'charge') {
      other ??= result
      continue
    }
    try {
      const decoded = lightningRequest.parse(JSON.parse(Buffer.from(request, 'base64url').toString()))
      const details = decoded.methodDetails
      result.invoice = details.invoice
      result.paymentHash = details.paymentHash
      result.amountSats = Number(decoded.amount)
      const invoice = tryDecodeBolt11(result.invoice)
      const network = invoice && ({ bc: 'mainnet', bcrt: 'regtest', tbs: 'signet' } as Record<string, string>)[invoice.network]
      if (!invoice || !network || !Number.isSafeInteger(result.amountSats) || invoice.amountSats !== result.amountSats
        || (details.network === undefined ? 'mainnet' : details.network) !== network
        || (details.paymentHash !== undefined && details.paymentHash !== invoice.paymentHashHex)
        || digest !== undefined) {
        // No body digest implementation. Never pay a challenge we cannot verify.
        result.invalid = true
      } else {
        result.paymentHash = invoice.paymentHashHex
        result.invoiceExpiresAt = (invoice.timestamp + invoice.expirySeconds) * 1000
      }
    } catch { result.invalid = true }
    return result
  }
  return other
}

export function chargeExpiresAt(challenge: IETFPaymentChallenge): number {
  return Math.min(
    challenge.expires === undefined ? Infinity : Date.parse(challenge.expires),
    challenge.invoiceExpiresAt ?? Infinity,
  )
}
