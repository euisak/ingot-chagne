import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { openTradeStore } from './trade-store.mjs'
import { JAVA_NAME_PATTERN, MAX_QUANTITY, normalizeDisplayName, validPair } from './trade-rules.mjs'

const data = new URL('./data/', import.meta.url)
mkdirSync(data, { recursive: true })
const store = openTradeStore(process.env.INGOT_SWAP_DB || new URL('trades.db', data))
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

async function readTrade(req) {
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

  let data
  try {
    data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new RequestError(400, '입력을 확인해 주세요.')
  }
  const { nickname, displayName = '', give, want, amount } = data ?? {}
  if (typeof nickname !== 'string' || !JAVA_NAME_PATTERN.test(nickname) || nickname.length !== nickname.trim().length) {
    throw new RequestError(400, 'Java 이름은 영문·숫자·밑줄(_) 3~16자로 입력해 주세요.')
  }
  if (typeof displayName !== 'string' || /[\p{Cc}\p{Cf}]/u.test(displayName.trim())) {
    throw new RequestError(400, '띵타이쿤 닉네임을 확인해 주세요.')
  }
  if (!validPair(give, want) || !Number.isSafeInteger(amount) || amount < 1 || amount > MAX_QUANTITY) {
    throw new RequestError(400, '서로 다른 주괴를 고르고 수량을 확인해 주세요.')
  }
  return { nickname, displayName: normalizeDisplayName(displayName), give, want, amount }
}

createServer(async (req, res) => {
  try {
    const path = new URL(req.url, 'http://localhost').pathname
    const asset = assets.get(path)
    if (req.method === 'GET' && asset) {
      const [file, contentType] = asset
      const body = readFileSync(new URL(file, import.meta.url))
      res.writeHead(200, { 'Content-Type': contentType })
      return res.end(body)
    }

    // A browser cookie owns posts until Discord sign-in is connected.
    const owner = req.headers.cookie?.match(/(?:^|;\s*)trade_owner=([a-f0-9-]{36})(?:;|$)/)?.[1]
    if (path === '/trades' && req.method === 'GET') return sendJson(res, 200, store.list(owner))

    const id = path.match(/^\/trades\/([a-f0-9-]{36})$/)?.[1]
    const creating = path === '/trades' && req.method === 'POST'
    const editing = id && req.method === 'PUT'
    const deleting = id && req.method === 'DELETE'
    if (!creating && !editing && !deleting) throw new RequestError(404, '페이지를 찾을 수 없어요.')
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) {
      throw new RequestError(415, '요청 형식이 올바르지 않아요.')
    }

    if (creating) {
      const trade = await readTrade(req)
      const author = owner ?? randomUUID()
      store.create(randomUUID(), author, trade)
      if (!owner) res.setHeader('Set-Cookie', 'trade_owner=' + author + '; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000')
      return sendJson(res, 201, {})
    }

    if (!owner) throw new RequestError(404, '내 교환글을 찾을 수 없어요.')
    const changed = editing ? store.update(id, owner, await readTrade(req)) : store.remove(id, owner)
    if (!changed) throw new RequestError(404, '내 교환글을 찾을 수 없어요.')
    return sendJson(res, 200, {})
  } catch (error) {
    if (error instanceof RequestError) return sendJson(res, error.status, { error: error.message })
    console.error(error)
    return sendJson(res, 500, { error: '잠시 후 다시 시도해 주세요.' })
  }
}).listen(Number(process.env.PORT ?? 3000), '127.0.0.1', function () {
  console.log('http://127.0.0.1:' + this.address().port)
})
