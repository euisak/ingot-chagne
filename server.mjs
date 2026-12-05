import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { openTradeStore } from './trade-store.mjs'
import { TradeConflict } from './trade-activity.mjs'
import { createDiscordAuth } from './discord-auth.mjs'
import { JAVA_NAME_PATTERN, MAX_QUANTITY, MINERALS, normalizeAvailability, normalizeDisplayName, validPair } from './trade-rules.mjs'

const data = new URL('./data/', import.meta.url)
mkdirSync(data, { recursive: true })
const store = openTradeStore(process.env.INGOT_SWAP_DB || new URL('trades.db', data))
const auth = createDiscordAuth(store)
const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/trade-rules.mjs', ['trade-rules.mjs', 'text/javascript; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/ingots.png', ['ingots.png', 'image/png']],
])

class RequestError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function sendJson(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(payload))
}

function requireJson(req) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) {
    throw new RequestError(415, '요청 형식이 올바르지 않아요.')
  }
}

async function readJson(req) {
  requireJson(req)
  const chunks = []
  let bytes = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length
    if (bytes > 4096) {
      req.resume()
      throw new RequestError(413, '입력이 너무 길어요.')
    }
    chunks.push(chunk)
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) ?? {}
  } catch {
    throw new RequestError(400, '입력을 확인해 주세요.')
  }
}

function readProfile({ nickname, displayName = '' }) {
  if (typeof nickname !== 'string' || !JAVA_NAME_PATTERN.test(nickname) || nickname.length !== nickname.trim().length) {
    throw new RequestError(400, 'Java 이름은 영문·숫자·밑줄(_) 3~16자로 입력해 주세요.')
  }
  if (typeof displayName !== 'string' || /[\p{Cc}\p{Cf}]/u.test(displayName.trim())) {
    throw new RequestError(400, '띵타이쿤 닉네임을 확인해 주세요.')
  }
  return { nickname, displayName: normalizeDisplayName(displayName) }
}

function readTrade({ give, want, amount, availability }, profile) {
  if (!validPair(give, want) || !Number.isSafeInteger(amount) || amount < 1 || amount > MAX_QUANTITY) {
    throw new RequestError(400, '서로 다른 주괴를 고르고 수량을 확인해 주세요.')
  }
  const slots = availability === undefined ? undefined : normalizeAvailability(availability)
  if (slots === null) throw new RequestError(400, '가능 시간은 한국 시간으로 오늘부터 모레까지 30분 단위로 선택해 주세요.')
  return { ...profile, give, want, amount, availability: slots }
}

function requireOwner(accountOwner) {
  if (!accountOwner) throw new RequestError(401, 'Discord로 로그인해 주세요.')
  return accountOwner
}

function requireProfile(owner) {
  const profile = store.profile(requireOwner(owner))
  if (!profile) throw new RequestError(409, '먼저 프로필을 등록해 주세요.')
  return profile
}

function readPage(params) {
  const view = params.get('view') ?? 'all'
  const give = params.get('give') ?? ''
  const want = params.get('want') ?? ''
  const amount = Number(params.get('amount') ?? 0)
  const page = Number(params.get('page') ?? 1)
  if (!['all', 'mine', 'matches'].includes(view)
    || (give && !MINERALS.includes(give)) || (want && !MINERALS.includes(want))
    || !Number.isSafeInteger(amount) || amount < 0 || amount > MAX_QUANTITY
    || !Number.isSafeInteger(page) || page < 1) {
    throw new RequestError(400, '검색 조건이나 페이지 번호를 확인해 주세요.')
  }
  if (view === 'matches') {
    if (!validPair(give, want) || amount === 0) throw new RequestError(400, '교환 품목과 수량을 확인해 주세요.')
    // A candidate offers what the draft wants and wants what the draft offers.
    return { view, give: want, want: give, amount, page, sort: 'newest' }
  }
  return { view, give, want, amount, page, sort: params.get('sort') }
}

createServer(async (req, res) => {
  try {
    const { pathname: path, searchParams } = new URL(req.url, 'http://localhost')
    const asset = assets.get(path)
    if (req.method === 'GET' && asset) {
      const [file, contentType] = asset
      const body = readFileSync(new URL(file, import.meta.url))
      res.writeHead(200, { 'Content-Type': contentType })
      return res.end(body)
    }

    const legacyOwner = req.headers.cookie?.match(/(?:^|;\s*)trade_owner=([a-f0-9-]{36})(?:;|$)/)?.[1]
    const accountOwner = auth.owner(req)
    const owner = accountOwner ?? (auth.enabled ? undefined : legacyOwner)
    if (path === '/auth/discord' && req.method === 'GET' && auth.enabled) return auth.start(res)
    if (path === '/auth/discord/callback' && req.method === 'GET' && auth.enabled) {
      return await auth.finish(req, res, searchParams)
    }
    if (path === '/session' && req.method === 'GET') {
      return sendJson(res, 200, {
        enabled: auth.enabled,
        signedIn: Boolean(accountOwner),
        profile: accountOwner ? store.profile(accountOwner) : null,
        legacyCount: accountOwner ? store.legacyCount(legacyOwner) : 0,
      })
    }
    if (path === '/session' && req.method === 'DELETE') {
      requireJson(req)
      auth.logout(req, res)
      return sendJson(res, 200, {})
    }
    if (path === '/profile' && req.method === 'PUT') {
      requireOwner(accountOwner)
      const profile = readProfile(await readJson(req))
      store.saveProfile(accountOwner, profile)
      return sendJson(res, 200, profile)
    }
    if (path === '/trades/claim' && req.method === 'POST') {
      requireProfile(accountOwner)
      await readJson(req)
      // Only explicitly claim posts proven by the old browser's cookie.
      const moved = store.claimLegacy(legacyOwner, accountOwner)
      res.appendHeader('Set-Cookie', 'trade_owner=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0')
      return sendJson(res, 200, { moved })
    }
    if (path === '/trades' && req.method === 'GET') return sendJson(res, 200, store.list(owner))
    if (path === '/trades/page' && req.method === 'GET') {
      return sendJson(res, 200, store.page(owner, readPage(searchParams)))
    }
    if (path === '/matches' && req.method === 'GET') {
      return sendJson(res, 200, store.matches(requireOwner(accountOwner)))
    }
    if (path === '/matches' && req.method === 'POST') {
      requireProfile(accountOwner)
      const { tradeId } = await readJson(req)
      if (typeof tradeId !== 'string' || !/^[a-f0-9-]{36}$/.test(tradeId)
        || !store.requestMatch(randomUUID(), accountOwner, tradeId)) {
        throw new RequestError(404, '이 교환글은 현재 매칭을 신청할 수 없어요.')
      }
      return sendJson(res, 201, {})
    }
    const matchId = path.match(/^\/matches\/([a-f0-9-]{36})$/)?.[1]
    if (matchId && req.method === 'PATCH') {
      requireOwner(accountOwner)
      const { action } = await readJson(req)
      if (!store.changeMatch(matchId, accountOwner, action)) throw new RequestError(404, '매칭 기록을 찾을 수 없어요.')
      return sendJson(res, 200, {})
    }

    const id = path.match(/^\/trades\/([a-f0-9-]{36})$/)?.[1]
    const creating = path === '/trades' && req.method === 'POST'
    const editing = id && req.method === 'PUT'
    const deleting = id && req.method === 'DELETE'
    if (!creating && !editing && !deleting) throw new RequestError(404, '페이지를 찾을 수 없어요.')
    if (auth.enabled) requireOwner(accountOwner)
    if (deleting) {
      requireJson(req)
      if (!owner || !store.remove(id, owner)) throw new RequestError(404, '내 교환글을 찾을 수 없어요.')
      return sendJson(res, 200, {})
    }

    const data = await readJson(req)
    const trade = readTrade(data, auth.enabled ? requireProfile(accountOwner) : readProfile(data))
    if (creating) {
      const author = owner ?? randomUUID()
      store.create(randomUUID(), author, trade)
      if (!owner) res.setHeader('Set-Cookie', 'trade_owner=' + author + '; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000')
      return sendJson(res, 201, {})
    }

    if (!owner) throw new RequestError(404, '내 교환글을 찾을 수 없어요.')
    const changed = store.update(id, owner, trade)
    if (!changed) throw new RequestError(404, '내 교환글을 찾을 수 없어요.')
    return sendJson(res, 200, {})
  } catch (error) {
    if (error instanceof RequestError) return sendJson(res, error.status, { error: error.message })
    if (error instanceof TradeConflict) return sendJson(res, 409, { error: error.message })
    console.error(error)
    return sendJson(res, 500, { error: '잠시 후 다시 시도해 주세요.' })
  }
}).listen(Number(process.env.PORT ?? 3000), '127.0.0.1', function () {
  console.log('http://127.0.0.1:' + this.address().port)
})
