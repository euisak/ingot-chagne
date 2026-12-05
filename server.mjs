import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

const data = new URL('./data/', import.meta.url)
mkdirSync(data, { recursive: true })
const db = new DatabaseSync(new URL('trades.db', data))
db.exec(`CREATE TABLE IF NOT EXISTS trades (
  id TEXT PRIMARY KEY, owner TEXT NOT NULL, nickname TEXT NOT NULL,
  give TEXT NOT NULL, want TEXT NOT NULL, amount INTEGER NOT NULL,
  created INTEGER NOT NULL
)`)
const minerals = ['코룸', '리프톤', '세렌트']
const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/style.css', ['style.css', 'text/css']],
])

createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname
  const respond = (status, payload) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify(payload))
  }

  try {
    if (req.method === 'GET' && assets.has(path)) {
      const [file, type] = assets.get(path)
      res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' })
      return res.end(readFileSync(new URL(file, import.meta.url)))
    }

    const owner = req.headers.cookie?.match(/(?:^|;\s*)trade_owner=([a-f0-9-]{36})(?:;|$)/)?.[1]
    if (path === '/trades' && req.method === 'GET') {
      return respond(200, db.prepare(`
        SELECT id, nickname, give, want, amount, owner = ? AS mine
        FROM trades ORDER BY created DESC
      `).all(owner ?? ''))
    }

    const id = path.match(/^\/trades\/([a-f0-9-]{36})$/)?.[1]
    const creating = path === '/trades' && req.method === 'POST'
    const editing = id && req.method === 'PUT'
    const deleting = id && req.method === 'DELETE'
    if (!creating && !editing && !deleting) return respond(404, { error: '페이지를 찾을 수 없어요.' })
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) {
      return respond(415, { error: '요청 형식이 올바르지 않아요.' })
    }
    if (!creating && (!owner || !db.prepare('SELECT 1 FROM trades WHERE id = ? AND owner = ?').get(id, owner))) {
      return respond(404, { error: '내 교환글을 찾을 수 없어요.' })
    }
    if (deleting) {
      db.prepare('DELETE FROM trades WHERE id = ? AND owner = ?').run(id, owner)
      return respond(200, {})
    }

    let body = ''
    for await (const chunk of req) {
      body += chunk
      if (body.length > 4096) return respond(413, { error: '입력이 너무 길어요.' })
    }
    let trade
    try { trade = JSON.parse(body) } catch { return respond(400, { error: '입력을 확인해 주세요.' }) }
    const { nickname, give, want, amount } = trade ?? {}
    if (typeof nickname !== 'string' || !/^[a-zA-Z0-9_]{3,16}$/.test(nickname)
      || !minerals.includes(give) || !minerals.includes(want) || give === want
      || !Number.isSafeInteger(amount) || amount < 1 || amount > 1000000) {
      return respond(400, { error: '닉네임, 서로 다른 주괴, 1~1,000,000개의 수량을 확인해 주세요.' })
    }
    if (editing) {
      db.prepare('UPDATE trades SET nickname = ?, give = ?, want = ?, amount = ? WHERE id = ? AND owner = ?')
        .run(nickname, give, want, amount, id, owner)
      return respond(200, {})
    }
    const newOwner = owner ?? randomUUID()
    db.prepare('INSERT INTO trades VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(randomUUID(), newOwner, nickname, give, want, amount, Date.now())
    if (!owner) res.setHeader('Set-Cookie', 'trade_owner=' + newOwner + '; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000')
    return respond(201, {})
  } catch (error) {
    console.error(error)
    respond(500, { error: '잠시 후 다시 시도해 주세요.' })
  }
}).listen(process.env.PORT || 3000, '127.0.0.1', function () {
  console.log('http://127.0.0.1:' + this.address().port)
})
