import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { parseL402Challenge } from '../l402/parse.js'
import { detectServer } from '../l402/detect.js'
import type { ChallengeCache } from '../l402/challenge-cache.js'
import type { DecodedInvoice } from '../l402/bolt11.js'
import type { ResilientFetchOptions } from '../fetch/resilient-fetch.js'
import { openApiOffers, paymentOffers } from './payment-offers.js'
import { safeErrorMessage } from './safe-error.js'

export interface DiscoverDeps {
  fetchFn: (url: string | URL, init?: RequestInit, options?: ResilientFetchOptions) => Promise<Response>
  cache: ChallengeCache
  decodeBolt11: (invoice: string) => DecodedInvoice
}

/** Probes an L402 endpoint to discover pricing and server type without making a payment. */
export async function handleDiscover(
  args: { url: string; method?: string; openApi?: boolean },
  deps: DiscoverDeps,
) {
  try {
    const response = await deps.fetchFn(args.url, { method: args.openApi ? 'GET' : args.method ?? 'GET' })
    if (args.openApi && response.status === 200) {
      const terms = openApiOffers(await response.json())
      return { content: [{ type: 'text' as const, text: JSON.stringify({ advisory: true, ...terms }) }] }
    }

    if (response.status !== 402) {
      return {
        content: [{
          type: 'text' as const,
          text: JSON.stringify({
            error: `Expected 402 but got ${response.status}. This endpoint may not require payment.`,
            status: response.status,
          }),
        }],
        isError: true as const,
      }
    }

    const authHeader = response.headers.get('www-authenticate') ?? ''
    const challenge = parseL402Challenge(authHeader)

    const offers = paymentOffers(response.headers)
    if (!challenge && offers.length) {
      return { content: [{ type: 'text' as const, text: JSON.stringify({ url: args.url, status: 402, offers }) }] }
    }
    if (!challenge) {
      return {
        content: [{
          type: 'text' as const,
          text: JSON.stringify({ error: 'No valid L402 challenge in WWW-Authenticate header' }),
        }],
        isError: true as const,
      }
    }

    let body: unknown = {}
    try {
      body = await response.json()
    } catch {
      // Body may not be JSON
    }

    const decoded = deps.decodeBolt11(challenge.invoice)
    const serverInfo = detectServer(response.headers, body)

    // Cache the challenge for later use by l402-pay
    deps.cache.set({
      invoice: challenge.invoice,
      macaroon: challenge.macaroon,
      paymentHash: decoded.paymentHash ?? '',
      costSats: decoded.costSats,
      expiresAt: Date.now() + decoded.expiry * 1000,
      url: args.url,
    })

    const result: Record<string, unknown> = {
      url: args.url,
      offers: [{ method: 'l402', costSats: decoded.costSats }, ...offers],
      costSats: decoded.costSats,
      invoice: challenge.invoice,
      macaroon: challenge.macaroon,
      paymentHash: decoded.paymentHash,
    }

    if (serverInfo.type === 'toll-booth') {
      result.server = 'toll-booth'
      const bodyObj = body as Record<string, unknown>
      if (bodyObj.credit_tiers && Array.isArray(bodyObj.credit_tiers)) {
        result.creditTiers = bodyObj.credit_tiers
      }
    }

    return {
      content: [{
        type: 'text' as const,
        text: JSON.stringify(result, null, 2),
      }],
    }
  } catch (err) {
    return {
      content: [{
        type: 'text' as const,
        text: JSON.stringify({ error: safeErrorMessage(err) }),
      }],
      isError: true as const,
    }
  }
}

/** Registers the l402-discover tool with the MCP server. */
export function registerDiscoverTool(
  server: McpServer,
  deps: DiscoverDeps,
): void {
  server.registerTool(
    'l402-discover',
    {
      description: 'Probe an endpoint for L402, MPP Lightning, x402 v2, xCashu and LNURLcash prices. Only L402 invoices are cached for l402-pay. Set openApi for advisory offers from a supplied OpenAPI URL. No payment is made.',
      annotations: { readOnlyHint: true, openWorldHint: true },
      inputSchema: {
        url: z.url().describe('Endpoint or OpenAPI document URL'),
        openApi: z.boolean().optional().describe('Use GET on this OpenAPI document and read x-payment-info offers. No external references are followed.'),
        method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']).optional().default('GET').describe('HTTP method to use'),
      },
    },
    async (args) => handleDiscover(args, deps),
  )
}
