/** Chain IDs for supported EVM networks. */
const CHAIN_IDS: Record<string, number> = {
  base: 8453,
  'base-sepolia': 84532,
  ethereum: 1,
  optimism: 10,
  arbitrum: 42161,
  polygon: 137,
}

/**
 * Decimal places for USD stablecoins, where a USD amount is also the token
 * amount. Assets priced in anything else (ETH, for one) are left out: turning
 * a USD figure into their smallest unit would need an exchange rate, and
 * treating dollars as ether would ask for thousands of times the price.
 */
const ASSET_DECIMALS: Record<string, number> = {
  usdc: 6,
  usdt: 6,
  dai: 18,
}

/** Whether an asset's amount can be read straight from a USD price. */
export function isUsdStablecoin(asset: string): boolean {
  return Object.hasOwn(ASSET_DECIMALS, asset.toLowerCase())
}

export interface X402Challenge {
  x402Version?: 2
  bazaar?: boolean
  assetAddress?: string
  receiver: string
  network: string
  asset: string
  amountUsd: number
  /** EVM chain ID for the network (e.g. 8453 for Base). */
  chainId: number | null
  /** Amount in smallest asset unit (e.g. 1000000 for 1 USDC); null unless the asset is a USD stablecoin. */
  amountSmallestUnit: bigint | null
}

const ETH_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/

// Never infer a token's identity or precision from an untrusted symbol.
const USDC: Record<string, string> = {
  'eip155:8453': '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
  'eip155:84532': '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
  'eip155:137': '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359',
}

export function isX402Challenge(headers: Headers): boolean {
  return headers.has('payment-required') || headers.get('x-payment-required')?.toLowerCase() === 'x402'
}

function parseV2(encoded: string): X402Challenge | null {
  if (encoded.length > 32768 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return null
  try {
    const wire = JSON.parse(Buffer.from(encoded, 'base64').toString()) as {
      x402Version?: unknown
      extensions?: { bazaar?: { info?: unknown; schema?: unknown } }
      accepts?: Record<string, unknown>[]
    } | null
    if (wire?.x402Version !== 2 || !Array.isArray(wire.accepts)) return null
    for (const item of wire.accepts) {
      if (item?.scheme !== 'exact' || typeof item.network !== 'string' || !Object.hasOwn(USDC, item.network)) continue
      const assetAddress = USDC[item.network]
      if (typeof item.asset !== 'string' || item.asset.toLowerCase() !== assetAddress.toLowerCase()) continue
      if (typeof item.payTo !== 'string' || !ETH_ADDRESS_RE.test(item.payTo)) continue
      if (typeof item.amount !== 'string' || !/^[1-9][0-9]{0,15}$/.test(item.amount) || !Number.isSafeInteger(Number(item.amount))) continue
      return {
        bazaar: !!(wire.extensions?.bazaar?.info && wire.extensions.bazaar.schema),
        x402Version: 2, receiver: item.payTo, network: item.network, asset: 'usdc', assetAddress,
        chainId: Number(item.network.slice(7)), amountSmallestUnit: BigInt(item.amount),
        amountUsd: Number(item.amount) / 1_000_000,
      }
    }
  } catch { /* Refuse invalid offers without interpreting the legacy body. */ }
  return null
}

/** Prefer x402 v2. Older services use X-Payment-Required: x402 and a dollar-denominated body. */
export function parseX402Challenge(body: unknown, headers?: Headers): X402Challenge | null {
  const encoded = headers?.get('payment-required')
  if (typeof encoded === 'string') return parseV2(encoded)
  if (body === null || typeof body !== 'object') return null

  const root = body as Record<string, unknown>
  const x402 = root.x402
  if (x402 === null || typeof x402 !== 'object') return null

  const data = x402 as Record<string, unknown>

  const receiver = typeof data.receiver === 'string' ? data.receiver.trim() : null
  const network = typeof data.network === 'string' ? data.network.trim().toLowerCase() : null
  const asset = typeof data.asset === 'string' ? data.asset.trim().toLowerCase() : null

  // Accept both amount_usd and amountUsd
  const rawAmount = data.amount_usd ?? data.amountUsd
  const amountUsd = typeof rawAmount === 'number' && Number.isFinite(rawAmount) && rawAmount > 0
    ? rawAmount
    : null

  if (!receiver || !network || !asset || amountUsd === null) return null

  // Validate Ethereum address format
  if (!ETH_ADDRESS_RE.test(receiver)) return null

  const chainId = CHAIN_IDS[network] ?? null
  const decimals = isUsdStablecoin(asset) ? ASSET_DECIMALS[asset] : undefined
  const amountSmallestUnit = decimals !== undefined
    ? BigInt(Math.round(amountUsd * 10 ** decimals))
    : null

  return {
    receiver,
    network,
    asset,
    amountUsd,
    chainId,
    amountSmallestUnit,
  }
}

/**
 * Formerly built an EIP-681 link, but one with no token contract or amount
 * sends the wrong asset or nothing at all. Kept so existing imports resolve.
 *
 * @deprecated Returns null. A correct link needs the token contract address,
 * which the challenge does not carry.
 */
export function buildPaymentDeeplink(_challenge: X402Challenge): string | null {
  return null
}
