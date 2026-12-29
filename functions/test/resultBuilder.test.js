const { test } = require('node:test')
const assert = require('node:assert/strict')
const { buildResult } = require('../src/utils/resultBuilder')
const wallet = require('../src/eudiWallet/eudiMapping')

const FIELDS = ['firstname', 'lastname', 'birthdate', 'nationality', 'sex', 'majority', 'age_over_21']
const scan = (data, fields = ['nationality', 'sex']) => {
  const { verificationMethod, ...rest } = buildResult(fields, data, 'ocr')
  return rest
}

test('scan et portefeuille renvoient les mêmes valeurs pour la même personne', () => {
  const { verificationMethod, ...fromWallet } = wallet.buildResult(
    { given_name: 'Jeanne', family_name: 'MARTIN', birth_date: '1990-07-13', nationality: ['FR'], sex: 2 }, FIELDS)
  const fromScan = scan({ firstname: 'Jeanne', lastname: 'MARTIN', birthDate: '1990-07-13', nationality: 'Française', sex: 'F' }, FIELDS)
  assert.deepEqual(fromScan, fromWallet)
  assert.deepEqual(fromScan, {
    firstname: 'Jeanne', lastname: 'MARTIN', birthDate: '1990-07-13', nationality: 'FR', sex: 'F', majority: true, age_over_21: true,
  })
})

test('nationalité : codes et libellés français', () => {
  for (const value of ['FR', 'FRA', 'fra', 'FRANÇAISE', 'Française']) assert.equal(scan({ nationality: value }).nationality, 'FR')
  assert.equal(scan({ nationality: 'FR, DE' }).nationality, 'FR, DE')
})

test('nationalité : la MRZ complète un libellé non reconnu', () => {
  // Exemples ICAO 9303 (pays fictif UTO remplacé), titulaire différent du pays émetteur pour la carte
  const passport = { mrz1: 'P<MARERIKSSON<<ANNA<MARIA'.padEnd(44, '<'), mrz2: 'L898902C36MAR7408122F1204159ZE184226B<<<<<10' }
  const card = { mrz1: 'I<FRAD231458907'.padEnd(30, '<'), mrz2: '7408122F1204159D<<<<<<<<<<<<<6' }
  const oldFrenchId = { mrz1: 'IDFRAMARTIN'.padEnd(36, '<'), mrz2: '9'.padEnd(36, '0') }
  assert.equal(scan({ nationality: 'Marocaine', ...passport }).nationality, 'MA')
  assert.equal(scan({ nationality: 'DEUTSCH', ...card }).nationality, 'DE')
  assert.equal(scan({ ...oldFrenchId }).nationality, 'FR')
})

test('valeurs non reconnues : texte conservé pour la nationalité, champ absent pour le sexe', () => {
  assert.deepEqual(scan({ nationality: 'Marocaine', sex: '?' }), { nationality: 'Marocaine' })
  assert.deepEqual(scan({}), {})
})
