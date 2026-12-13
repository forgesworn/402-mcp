import { decodePaymentRequest } from '@cashu/cashu-ts'

export interface XCashuChallenge {
  amount: number
  unit: 'sat'
  mints: string[]
}

/** NUT-24, using the NUT-18 creqA encoding. */
export function isXCashuChallenge(headers: Headers): boolean {
  return headers.get('x-cashu')?.startsWith('creqA') ?? false
}

export function parseXCashuChallenge(header: string): XCashuChallenge | null {
  if (header.length > 8192 || !/^creqA[A-Za-z0-9_-]+={0,2}$/.test(header)) return null
  try {
    const bytes = Buffer.from(header.slice(5), 'base64url')
    // Older booths sent JSON under the same prefix. Never reinterpret malformed CBOR as JSON.
    const data = bytes[0] === 0x7b
      ? JSON.parse(bytes.toString()) as Record<string, unknown>
      : decodePaymentRequest(header).toRawRequest()
    const { a: amount, u: unit, m: mints } = data
    if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount <= 0 || unit !== 'sat') return null
    if (!Array.isArray(mints) || !mints.length || !mints.every(m => typeof m === 'string' && m.length)) return null
    // A direct bearer token cannot honour a spending condition or a different transport.
    if (data.nut10 || data.t) return null
    return { amount, unit, mints: mints as string[] }
  } catch {
    return null
  }
}
