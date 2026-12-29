const { test } = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const { verifyMdoc } = require('../src/eudiWallet/mdocVerifier')
const { buildResult } = require('../src/eudiWallet/eudiMapping')
const { encryptionKeyThumbprint, buildOpenID4VPSessionTranscript } = require('../src/eudiWallet/sessionTranscript')
const fixture = require('./fixtures/pid.json')

const PID = 'eu.europa.ec.eudi.pid.1'
const trustedIacaKeys = [new crypto.X509Certificate(fixture.iacaPem).publicKey]
const transcriptParams = { ...fixture.transcript, jwkThumbprint: Buffer.from(fixture.transcript.jwkThumbprint, 'hex') }
const verify = (name, params = transcriptParams, options = {}) =>
  verifyMdoc(Buffer.from(fixture[name], 'base64url'), PID, params && buildOpenID4VPSessionTranscript(params), { trustedIacaKeys, ...options })

test('SessionTranscript conforme à l\'exemple OpenID4VP 1.0 B.2.6.1', () => {
  const actual = buildOpenID4VPSessionTranscript({
    clientId: 'x509_san_dns:example.com',
    nonce: 'exc7gBkxjx1rdc9udRrveKvSsJIq80avlXeLHhGwqtA',
    jwkThumbprint: Buffer.from('4283ec927ae0f208daaa2d026a814f2b22dca52cf85ffa8f3f8626c6bd669047', 'hex'),
    responseUri: 'https://example.com/response',
  })
  assert.equal(actual.toString('hex'), '83f6f682714f70656e494434565048616e646f7665725820048bc053c00442af9b8eed494cefdd9d95240d254b046b11b68013722aad38ac')
})

test('empreinte de clé identique à celle de jose (RFC 7638)', async () => {
  const { calculateJwkThumbprint } = await import('jose')
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const pem = privateKey.export({ format: 'pem', type: 'pkcs8' })
  assert.equal(encryptionKeyThumbprint(pem).toString('base64url'), await calculateJwkThumbprint(publicKey.export({ format: 'jwk' })))
})

test('accepte un PID valide signé par le téléphone', async () => {
  const { verified, attributes } = await verify('valid')
  assert.equal(verified, true)
  assert.deepEqual(buildResult(attributes, ['firstname', 'nationality', 'sex', 'majority']), {
    verificationMethod: 'france_identite', firstname: 'Maëlis', nationality: 'FR', sex: 'F', majority: true,
  })
})

test('rejette une réponse rejouée sur une autre demande', async () => {
  for (const change of [{ nonce: 'autre' }, { responseUri: 'https://api.coffid.com/api/vp/response/autre' }, { clientId: 'api.coffid.com' }]) {
    assert.equal((await verify('valid', { ...transcriptParams, ...change })).reason, 'holder_binding_invalid')
  }
})

test('holder binding absent : rejeté par défaut, toléré en mode observation', async () => {
  assert.equal((await verify('valid', null)).verified, false)
  assert.equal((await verify('valid', null, { enforceHolderBinding: false })).verified, true)
  assert.equal((await verify('valid', { ...transcriptParams, nonce: 'autre' }, { enforceHolderBinding: false })).verified, true)
})

test('PID expiré ou pas encore valide : rejeté par défaut, toléré en mode observation', async () => {
  assert.equal((await verify('expired', transcriptParams, { enforceHolderBinding: false })).reason, 'expired')
  assert.equal((await verify('notYetValid')).reason, 'not_yet_valid')
  assert.equal((await verify('expired', transcriptParams, { enforceValidity: false })).verified, true)
})

test('rejette un PID non signé par France Identité', async () => {
  const { verified, reason } = await verify('valid', transcriptParams, { trustedIacaKeys: null })
  assert.equal(verified, false)
  assert.equal(reason, 'iaca_unknown')
})

// ── wallet_sandbox : quels certificats France Identité sont acceptés ──────────
{
  const { loadFallbackKeys, getIacaKeys } = require('../src/eudiWallet/mdocVerifier')
  const fp = keys => keys.map(k => crypto.createHash('sha256').update(k.export({ type: 'spki', format: 'der' })).digest('hex'))
  const [preprod, prod] = fp(loadFallbackKeys('sandbox'))

  test('une tâche normale en production accepte seulement l’app officielle', async () => {
    assert.deepEqual(fp(await getIacaKeys('prod')), [prod])
    assert.notEqual(prod, preprod)
  })
  test('une tâche wallet_sandbox accepte Partenaires et l’app officielle', async t => {
    t.mock.method(globalThis, 'fetch', async () => { throw new Error('hors ligne') })
    assert.deepEqual(fp(await getIacaKeys('sandbox')), [preprod, prod])
    // Le jeu de test, une fois en cache, ne doit pas servir aux tâches normales.
    assert.deepEqual(fp(await getIacaKeys('prod')), [prod])
  })
}
