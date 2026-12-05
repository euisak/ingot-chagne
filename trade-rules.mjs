export const MINERALS = Object.freeze(['코룸', '리프톤', '세렌트'])
export const SET_SIZE = 64
export const MAX_QUANTITY = 1_000_000
export const JAVA_NAME_PATTERN = /^[A-Za-z0-9_]{3,16}$/

// Store and compare the piece total so different input formats match the same trade.
export function totalPieces(sets, pieces) {
  if (!/^[0-9]*$/.test(sets) || !/^[0-9]*$/.test(pieces)) return null
  const total = Number(sets) * SET_SIZE + Number(pieces)
  return Number.isSafeInteger(total) && total <= MAX_QUANTITY ? total : null
}

export function validPair(give, want) {
  return MINERALS.includes(give) && MINERALS.includes(want) && give !== want
}

export function normalizeDisplayName(name) {
  return name.trim().normalize('NFC')
}
