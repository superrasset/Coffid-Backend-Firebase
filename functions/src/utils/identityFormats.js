/**
 * Formats communs du `result`, quel que soit le parcours (scan ou portefeuille) :
 *   sex         → 'M' | 'F' | 'X'
 *   nationality → code pays ISO 3166-1 à 2 lettres ('FR'), séparés par ', ' si plusieurs
 */

// Codes à 3 lettres (ISO 3166-1 + codes propres aux MRZ, ICAO 9303) → 2 lettres
const ALPHA3_TO_ALPHA2 = Object.fromEntries((
  'ABW:AW AFG:AF AGO:AO AIA:AI ALA:AX ALB:AL AND:AD ARE:AE ARG:AR ARM:AM ASC:AC ASM:AS ' +
  'ATA:AQ ATF:TF ATG:AG AUS:AU AUT:AT AZE:AZ BDI:BI BEL:BE BEN:BJ BES:BQ BFA:BF BGD:BD ' +
  'BGR:BG BHR:BH BHS:BS BIH:BA BLM:BL BLR:BY BLZ:BZ BMU:BM BOL:BO BRA:BR BRB:BB BRN:BN ' +
  'BTN:BT BVT:BV BWA:BW CAF:CF CAN:CA CCK:CC CHE:CH CHL:CL CHN:CN CIV:CI CMR:CM COD:CD ' +
  'COG:CG COK:CK COL:CO COM:KM CPT:CP CPV:CV CRI:CR CRQ:CQ CUB:CU CUW:CW CXR:CX CYM:KY ' +
  'CYP:CY CZE:CZ D:DE DEU:DE DGA:DG DJI:DJ DMA:DM DNK:DK DOM:DO DZA:DZ ECU:EC EGY:EG ERI:ER ' +
  'ESH:EH ESP:ES EST:EE ETH:ET FIN:FI FJI:FJ FLK:FK FRA:FR FRO:FO FSM:FM GAB:GA GBD:GB ' +
  'GBN:GB GBO:GB GBP:GB GBR:GB GBS:GB GEO:GE GGY:GG GHA:GH GIB:GI GIN:GN GLP:GP GMB:GM ' +
  'GNB:GW GNQ:GQ GRC:GR GRD:GD GRL:GL GTM:GT GUF:GF GUM:GU GUY:GY HKG:HK HMD:HM HND:HN ' +
  'HRV:HR HTI:HT HUN:HU IDN:ID IMN:IM IND:IN IOT:IO IRL:IE IRN:IR IRQ:IQ ISL:IS ISR:IL ' +
  'ITA:IT JAM:JM JEY:JE JOR:JO JPN:JP KAZ:KZ KEN:KE KGZ:KG KHM:KH KIR:KI KNA:KN KOR:KR ' +
  'KWT:KW LAO:LA LBN:LB LBR:LR LBY:LY LCA:LC LIE:LI LKA:LK LSO:LS LTU:LT LUX:LU LVA:LV ' +
  'MAC:MO MAF:MF MAR:MA MCO:MC MDA:MD MDG:MG MDV:MV MEX:MX MHL:MH MKD:MK MLI:ML MLT:MT ' +
  'MMR:MM MNE:ME MNG:MN MNP:MP MOZ:MZ MRT:MR MSR:MS MTQ:MQ MUS:MU MWI:MW MYS:MY MYT:YT ' +
  'NAM:NA NCL:NC NER:NE NFK:NF NGA:NG NIC:NI NIU:NU NLD:NL NOR:NO NPL:NP NRU:NR NZL:NZ ' +
  'OMN:OM PAK:PK PAN:PA PCN:PN PER:PE PHL:PH PLW:PW PNG:PG POL:PL PRI:PR PRK:KP PRT:PT ' +
  'PRY:PY PSE:PS PYF:PF QAT:QA REU:RE RKS:XK ROU:RO RUS:RU RWA:RW SAU:SA SDN:SD SEN:SN ' +
  'SGP:SG SGS:GS SHN:SH SJM:SJ SLB:SB SLE:SL SLV:SV SMR:SM SOM:SO SPM:PM SRB:RS SSD:SS ' +
  'STP:ST SUR:SR SVK:SK SVN:SI SWE:SE SWZ:SZ SXM:SX SYC:SC SYR:SY TAA:TA TCA:TC TCD:TD ' +
  'TGO:TG THA:TH TJK:TJ TKL:TK TKM:TM TLS:TL TON:TO TTO:TT TUN:TN TUR:TR TUV:TV TWN:TW ' +
  'TZA:TZ UGA:UG UKR:UA UMI:UM URY:UY USA:US UZB:UZ VAT:VA VCT:VC VEN:VE VGB:VG VIR:VI ' +
  'VNM:VN VUT:VU WLF:WF WSM:WS XEA:EA XIC:IC XKK:XK YEM:YE ZAF:ZA ZMB:ZM ZWE:ZW '
).trim().split(' ').map(pair => pair.split(':')))

const ALPHA2 = new Set(Object.values(ALPHA3_TO_ALPHA2))

// Seul libellé lu sur les cartes françaises sans MRZ exploitable
const FRENCH_LABELS = new Set(['FRANCAISE', 'FRANCAIS', 'FRENCH', 'FRANCE'])

const SEX = { M: 'M', MALE: 'M', 1: 'M', F: 'F', FEMALE: 'F', 2: 'F', X: 'X' }

function normalizeSex(value) {
  return SEX[String(value ?? '').trim().toUpperCase()] || null
}

function toCountryCode(value) {
  const code = String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/</g, '').trim().toUpperCase()
  if (ALPHA2.has(code)) return code
  if (FRENCH_LABELS.has(code)) return 'FR'
  return ALPHA3_TO_ALPHA2[code] || null
}

/** Nationalité inscrite dans la MRZ : passeport (TD3), carte (TD1), ancienne CNI française (2 × 36). */
function nationalityFromMrz(line1, line2) {
  const l1 = String(line1 ?? '').replace(/\s/g, '')
  const l2 = String(line2 ?? '').replace(/\s/g, '')
  if (l1.startsWith('P') && l2.length === 44) return toCountryCode(l2.slice(10, 13))
  if (l1.length === 30 && l2.length === 30) return toCountryCode(l2.slice(15, 18))
  if (l1.length === 36 && l1.startsWith('IDFRA')) return 'FR'
  return null
}

/** Texte imprimé si aucun code n'est reconnu : mieux vaut une valeur brute qu'une donnée perdue. */
function normalizeNationality(value, mrz1, mrz2) {
  const text = String(value ?? '').trim()
  const codes = text ? text.split(',').map(toCountryCode) : []
  if (codes.length && codes.every(Boolean)) return codes.join(', ')
  return nationalityFromMrz(mrz1, mrz2) || text || null
}

module.exports = { normalizeSex, normalizeNationality }
