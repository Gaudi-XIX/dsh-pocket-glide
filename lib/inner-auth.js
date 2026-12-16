/**
 * The inner credential for the phone bridge's loop back into the Host.
 *
 * Every request the bridge makes to the Host's own `/api` surface re-issues to
 * 127.0.0.1, where the connection plugin decides who is asking. That surface
 * carries no loopback exemption, so the bridge cannot simply appear out of
 * nowhere: something the Host itself installed has to vouch for it.
 *
 * That something is this pair. At startup the bridge generates one secret in
 * this process and registers an AuthenticationProvider that recognises exactly
 * one header carrying it; every inner call attaches the same header. No
 * credential is redeemed from the Host any more, so there is no launch token to
 * exchange, no cookie to cache, and no TTL to age out — the secret is a
 * constant for the life of the process, and the provider that accepts it lives
 * exactly as long as its registration.
 *
 * The secret never leaves the process: it is not logged, not persisted, and not
 * returned to a phone. A phone reaching the Host goes through the pairing
 * credential, which the Host verifies on its own.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto'

/**
 * Request header carrying this process's credential. Written here and only
 * here; consumers spread the header object `createInnerAuth()` returns instead
 * of naming it.
 */
export const INNER_AUTH_HEADER = 'x-dsh-pocket-inner'

/** Bytes of entropy behind one process secret. */
const SECRET_BYTES = 32

/**
 * Build the bridge-side credential handle.
 *
 * `ready()` answers synchronously with the same frozen header object for the
 * life of the process, so every consumer — the unary fetch path, the mux
 * carrier and the session stream — presents an identical, never-expiring
 * credential.
 * @returns {{
 *   ready: () => Promise<Readonly<Record<string, string>>>,
 *   invalidate: () => void,
 *   credential: Readonly<Record<string, string>>
 * }}
 */
export function createInnerAuth() {
  const credential = Object.freeze({ [INNER_AUTH_HEADER]: randomBytes(SECRET_BYTES).toString('hex') })
  return {
    ready: async () => credential,
    // Kept because the unary 401 retry and both carrier modules call it when a
    // handshake is refused. Nothing cached can go stale now, and regenerating
    // the secret here would strand the provider's own copy on the old value —
    // so the retry they trigger re-presents the same accepted credential, which
    // is exactly what the old cookie path did whenever the exchange was refused.
    invalidate: () => {},
    credential
  }
}

/**
 * Build the AuthenticationProvider the Host registers.
 *
 * A request either presents the process secret — and is answered with the
 * provider's own owner Peer — or is left to the next provider by returning
 * undefined. Nothing here throws: a Host that is tearing down can no longer mint
 * the Peer, and a refusal from this provider must stay a refusal rather than
 * become the registry's 503 for a failed verifier.
 * @param {object} options
 * @param {{ createPeer: (options: { principal: { kind: 'owner' } }) => object }} options.connection
 * @param {Readonly<Record<string, string>>} options.credential the header object from `createInnerAuth()`
 */
export function createInnerAuthProvider({ connection, credential }) {
  const entries = Object.entries(credential)
  if (entries.length !== 1) throw new Error('inner-auth: credential must carry exactly one header')
  const [header, secret] = entries[0]
  const expected = Buffer.from(secret, 'utf8')
  /** The Peer handed to every request this provider admits; minted once, reused. */
  let owner

  return {
    authenticate(request) {
      try {
        const presented = readHeader(request?.headers, header)
        if (presented === undefined) return undefined
        const given = Buffer.from(presented, 'utf8')
        if (given.length !== expected.length || !timingSafeEqual(given, expected)) return undefined
        if (owner === undefined) owner = connection.createPeer({ principal: { kind: 'owner' } })
        return owner
      } catch {
        return undefined
      }
    }
  }
}

/**
 * Read one header out of either representation the registry passes through:
 * a Fetch `Headers` instance on the HTTP path, or the plain record the node:http
 * carrier hands over (whose names keep the caller's casing).
 * @param {unknown} headers
 * @param {string} name lower-case header name
 * @returns {string | undefined}
 */
function readHeader(headers, name) {
  if (headers === undefined || headers === null) return undefined
  if (typeof headers === 'object' && typeof headers.get === 'function') {
    const value = headers.get(name)
    return typeof value === 'string' ? value : undefined
  }
  if (typeof headers !== 'object') return undefined
  const key = Object.keys(headers).find((candidate) => candidate.toLowerCase() === name)
  if (key === undefined) return undefined
  const value = headers[key]
  if (typeof value === 'string') return value
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0]
  return undefined
}
