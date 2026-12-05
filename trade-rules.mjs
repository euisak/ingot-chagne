export const MINERALS = Object.freeze(['코룸', '리프톤', '세렌트'])
export const SET_SIZE = 64
export const MAX_QUANTITY = 1_000_000
export const JAVA_NAME_PATTERN = /^[A-Za-z0-9_]{3,16}$/
export const DAY_MS = 24 * 60 * 60 * 1000
export const SLOT_MS = 30 * 60 * 1000
export const AVAILABILITY_DAYS = 3
const SEOUL_OFFSET = 9 * 60 * 60 * 1000

export function seoulDay(now = Date.now()) {
  return Math.floor((now + SEOUL_OFFSET) / DAY_MS) * DAY_MS - SEOUL_OFFSET
}

export function normalizeAvailability(slots, now = Date.now()) {
  const start = seoulDay(now)
  const end = start + AVAILABILITY_DAYS * DAY_MS
  if (!Array.isArray(slots) || slots.length > AVAILABILITY_DAYS * DAY_MS / SLOT_MS
    || slots.some(slot => !Number.isSafeInteger(slot) || slot % SLOT_MS || slot < start || slot >= end)) {
    return null
  }
  return [...new Set(slots)].filter(slot => slot >= now).sort((left, right) => left - right)
}

export function availabilityWindows(slots, now = Date.now()) {
  const windows = []
  for (const start of slots.filter(slot => slot + SLOT_MS > now)) {
    const day = seoulDay(start)
    const previous = windows.at(-1)
    if (previous?.day === day && previous.end === start) previous.end += SLOT_MS
    else windows.push({ day, start, end: start + SLOT_MS })
  }
  return windows
}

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
