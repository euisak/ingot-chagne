import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openTradeStore } from './trade-store.mjs'

const author = 'discord:100000000000000001'
const requester = 'discord:100000000000000002'
const other = 'discord:100000000000000003'
const trade = { nickname: 'MinerTest', displayName: '', give: '코룸', want: '세렌트', amount: 64 }
const listQuery = { view: 'all', page: 1, sort: 'newest' }

test('posting limit persists after deletion and resets at KST midnight', t => {
  const store = openTradeStore(':memory:')
  t.after(() => store.close())
  let now = Date.parse('2026-12-05T14:59:59Z')
  t.mock.method(Date, 'now', () => now)
  for (let i = 0; i < 5; i++) store.create('post-' + i, author, trade)
  assert.equal(store.remove('post-0', author), true)
  assert.throws(() => store.create('sixth', author, trade), /최대 5개/)
  assert.equal(store.update('post-1', author, { ...trade, amount: 80 }), true)
  store.create('different-account', requester, trade)
  now += 1000
  store.create('after-midnight', author, trade)
})

test('accepted match blocks deletion until cancellation and reopens the original post', t => {
  const store = openTradeStore(':memory:')
  t.after(() => store.close())
  store.create('post', author, trade)
  store.requestMatch('match', requester, 'post')
  assert.equal(store.changeMatch('match', other, 'accept'), false)
  assert.throws(() => store.changeMatch('match', requester, 'accept'), /현재 상태/)
  assert.equal(store.changeMatch('match', author, 'accept'), true)
  assert.equal(store.page(author, listQuery).total, 0)
  assert.equal(store.page(author, { ...listQuery, view: 'mine' }).total, 1)
  assert.throws(() => store.remove('post', author), /취소하거나 완료한 뒤/)
  assert.equal(store.changeMatch('match', requester, 'cancel'), true)
  assert.equal(store.page(author, listQuery).items[0].id, 'post')
  assert.equal(store.remove('post', author), true)
  assert.equal(store.matches(requester)[0].state, 'cancelled')
})

test('deletion is available after both users mark the trade complete', t => {
  const store = openTradeStore(':memory:')
  t.after(() => store.close())
  store.create('post', author, trade)
  store.requestMatch('match', requester, 'post')
  store.changeMatch('match', author, 'accept')
  store.changeMatch('match', author, 'complete')
  assert.throws(() => store.remove('post', author), /취소하거나 완료한 뒤/)
  store.changeMatch('match', requester, 'complete')
  assert.equal(store.matches(author)[0].state, 'completed')
  assert.equal(store.page(author, listQuery).total, 0)
  assert.equal(store.remove('post', author), true)
  assert.equal(store.matches(requester)[0].state, 'completed')
})
