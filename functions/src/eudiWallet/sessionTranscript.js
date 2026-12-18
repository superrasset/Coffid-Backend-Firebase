const { encode: cborEncode } = require('cbor-x')
const crypto = require('node:crypto')

/**
 * Empreinte RFC 7638 (SHA-256) de la clé publique de chiffrement, déduite de la clé privée.
 *
 * @param {string} privateKeyPem  PEM PKCS8 EC P-256
 * @returns {Buffer}
 */
function encryptionKeyThumbprint(privateKeyPem) {
  const { crv, kty, x, y } = crypto.createPublicKey(privateKeyPem).export({ format: 'jwk' })
  return crypto.createHash('sha256').update(JSON.stringify({ crv, kty, x, y })).digest()
}

/**
 * SessionTranscript d'une présentation OID4VP par deeplink (OpenID4VP 1.0, annexe B.2.6.1).
 * Les valeurs doivent être exactement celles du Request Object signé ; clientId garde son préfixe.
 *
 * @returns {Buffer} CBOR
 */
function buildOpenID4VPSessionTranscript({ clientId, nonce, jwkThumbprint, responseUri }) {
  if (!clientId || !nonce || !jwkThumbprint || !responseUri) {
    throw new Error('SessionTranscript OID4VP : paramètre manquant')
  }
  const info = cborEncode([clientId, nonce, jwkThumbprint, responseUri])
  const infoHash = crypto.createHash('sha256').update(info).digest()
  return Buffer.from(cborEncode([null, null, ['OpenID4VPHandover', infoHash]]))
}

module.exports = { encryptionKeyThumbprint, buildOpenID4VPSessionTranscript }
