import { createPublicKey } from 'crypto'
import log from './logger.mjs'

const FETCH_TIMEOUT_MS = 5000

function parseKeys (body) {
  const keys = new Map()

  for (const jwk of body.keys || []) {
    if (jwk.kty !== 'RSA' || !jwk.kid || (jwk.use && jwk.use !== 'sig')) {
      continue
    }

    try {
      keys.set(jwk.kid, createPublicKey({ key: jwk, format: 'jwk' }))
    } catch (error) {
      log.warn(`Skipping unusable JWKS key ${jwk.kid}: ${error.message}`)
    }
  }

  return keys
}

/**
 * Keeps the last good keys when a refresh fails, so an outage of the JWKS endpoint does not reject valid tokens.
 */
export function createKeySet (url, { ttlMs = 60 * 60 * 1000, minRefreshMs = 30 * 1000 } = {}) {
  let keys = new Map()
  let loadedAt = -Infinity
  let attemptedAt = -Infinity
  let pending

  async function load () {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`)
      }

      const loaded = parseKeys(await response.json())

      if (!loaded.size) {
        throw new Error('no usable keys')
      }

      keys = loaded
      loadedAt = Date.now()
    } catch (error) {
      log.error(`Failed to load JWKS from ${url}: ${error.message}`)
    }
  }

  async function refresh () {
    if (!pending) {
      if (Date.now() - attemptedAt < minRefreshMs) {
        return
      }

      attemptedAt = Date.now()
      pending = load().finally(() => { pending = undefined })
    }

    await pending
  }

  return {
    async getKey (kid) {
      if (!keys.has(kid) || Date.now() - loadedAt >= ttlMs) {
        await refresh()
      }

      return keys.get(kid)
    },

    isLoaded () {
      return keys.size > 0
    }
  }
}
