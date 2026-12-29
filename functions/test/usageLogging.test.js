// L'usage de l'API doit partir vers coffid-business avec la clé configurée.
const { test, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const https = require('node:https')

process.env.USAGE_LOGGING_API_KEY = 'configured-key'
process.env.USAGE_LOGGING_URL = 'https://business.invalid/logApiUsage'

const stub = (name, exports) => {
  const path = require.resolve(name)
  require.cache[path] = { id: path, filename: path, loaded: true, exports }
}
stub('firebase-functions/v2/https', { onRequest: (_options, handler) => handler })
stub('firebase-admin/firestore', {
  getFirestore: () => ({ collection: () => ({ add: async () => ({ id: 'task_1' }) }) }),
})
stub('../src/auth/authMiddleware', {
  authenticateRequest: async (req) => {
    req.authContext = {
      scopes: ['identity:generate'], customer_id: 'cus_1', subscription_id: 'sub_1',
      organization_id: 'org_1', organization_name: 'Acme', client_id: 'client_1', key_id: 'key_1',
    }
  },
  requireScope: () => () => {},
})

let sent
https.request = (options) => ({ on() {}, write: (body) => sent.push({ options, body: JSON.parse(body) }), end() {} })
beforeEach(() => { sent = [] })

const callApi = async () => {
  const path = require.resolve('../src/qr/generateQrCode')
  delete require.cache[path]
  const exported = require(path)
  const handler = exported.generateQrCode || exported
  const res = { status(code) { this.code = code; return this }, json(body) { this.body = body }, set() {}, send() {} }
  await handler({ method: 'POST', headers: {}, body: { q: ['firstname'] } }, res)
  return res
}

test('envoie l’usage avec la clé configurée', async () => {
  const res = await callApi()
  assert.equal(res.code, 200)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].options.headers.Authorization, 'Bearer configured-key')
  assert.equal(sent[0].body.stripe_customer_id, 'cus_1')
  assert.equal(sent[0].body.organization_id, 'org_1')
})

test('sans clé, n’envoie rien et ne bloque pas l’API', async () => {
  delete process.env.USAGE_LOGGING_API_KEY
  const res = await callApi()
  assert.equal(res.code, 200)
  assert.equal(sent.length, 0)
})
