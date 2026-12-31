import jwt from 'jsonwebtoken'
import { createKeySet } from './jwks.mjs'
import log from './logger.mjs'

function addPEMHeaders (headerlessPEMKey) {
  return `-----BEGIN CERTIFICATE-----\n${headerlessPEMKey}\n-----END CERTIFICATE-----`
}

function addRSAPublicKeyPEMHeaders(headerlessPEMKey) {
  const nlHeaderlessPEMKey = headerlessPEMKey.replace(/(.{64})/g, '$1\n');

  return `-----BEGIN PUBLIC KEY-----\n${nlHeaderlessPEMKey}\n-----END PUBLIC KEY-----`;
}

const { RTCSTATS_JWT_PUBLIC_KEY } = process.env
const { RTCSTATS_JWT_EGHT_PUBLIC_KEY } = process.env
const { RTCSTATS_JWT_EGHT_JWKS_URL } = process.env
const { RTCSTATS_JWT_EGHT_ISSUER } = process.env

const formattedKeyJaaS = addPEMHeaders(RTCSTATS_JWT_PUBLIC_KEY)
const formattedKeyEGHT = addRSAPublicKeyPEMHeaders(RTCSTATS_JWT_EGHT_PUBLIC_KEY || '')

// The key set also holds keys that sign other token types. The issuer tells them apart.
if (RTCSTATS_JWT_EGHT_JWKS_URL && !RTCSTATS_JWT_EGHT_ISSUER) {
  throw new Error('RTCSTATS_JWT_EGHT_ISSUER is required when RTCSTATS_JWT_EGHT_JWKS_URL is set')
}

const keySetEGHT = RTCSTATS_JWT_EGHT_JWKS_URL && createKeySet(RTCSTATS_JWT_EGHT_JWKS_URL)
const verifyOptionsEGHT = {
  algorithms: ['RS256'],
  ...(RTCSTATS_JWT_EGHT_ISSUER && { issuer: RTCSTATS_JWT_EGHT_ISSUER })
}

async function getEGHTKey (bearerToken) {
  const kid = jwt.decode(bearerToken, { complete: true })?.header?.kid

  if (keySetEGHT && kid) {
    const key = await keySetEGHT.getKey(kid)

    if (key || keySetEGHT.isLoaded()) {
      return key
    }
  }

  return formattedKeyEGHT
}


function isValidJaaSToken(authorization) {
  try {
    const bearerToken = authorization.substring(7)
    const decodedToken = jwt.verify(bearerToken, formattedKeyJaaS)

    return decodedToken;    
  } catch (error) {
    log.error(`JAAS Bearer authorization failed: ${JSON.stringify(error)}`)
  }
}

async function isValidEGHTToken(authorization) {
  try {
    const bearerToken = authorization.substring(7)
    const decodedToken = jwt.verify(bearerToken, await getEGHTKey(bearerToken), verifyOptionsEGHT)

    return decodedToken;    
  } catch (error) {
    log.error(`EGHT Bearer authorization failed: ${JSON.stringify(error)}`)
  }
}

export default async (req, res, next) => {
  const { headers: { authorization = '' } = {} } = req

  if (authorization.startsWith('Bearer ')) {
    const decodedToken = isValidJaaSToken(authorization) || await isValidEGHTToken(authorization);
    
    if (decodedToken) {
      req.user = decodedToken
      return next()
    }

    res.status(401).json({ error: 'Unauthorized' })
  } else {
    log.warn(`Bearer authorization token not present, found: ${authorization}`)

    res.status(401).json({ error: 'Unauthorized' })
  }
}
