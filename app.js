const post = document.querySelector('#post')
const search = document.querySelector('#search')
const results = document.querySelector('#results')
const notice = document.querySelector('#notice')
const cancel = document.querySelector('#cancel')
const submit = document.querySelector('#submit')
const minerals = ['코룸', '리프톤', '세렌트']
let trades = []
let editing = null
let busy = false

document.querySelectorAll('.minerals').forEach(select => {
  select.add(new Option(select.required ? '선택' : '전체', ''))
  minerals.forEach(mineral => select.add(new Option(mineral + ' 주괴', mineral)))
})

function format(amount) {
  const sets = Math.floor(amount / 64)
  const rest = amount % 64
  if (!sets) return rest + '개'
  return sets + '세트' + (rest ? ' ' + rest + '개' : '')
}

async function request(path, method = 'GET', body) {
  const response = await fetch(path, {
    method,
    headers: method === 'GET' ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = await response.json()
  if (!response.ok) throw new Error(data.error)
  return data
}

function render() {
  const filters = new FormData(search)
  const amount = Number(filters.get('amount'))
  search.elements.exact.disabled = amount < 1
  const visible = trades.filter(trade =>
    (!filters.get('give') || filters.get('give') === trade.want)
    && (!filters.get('want') || filters.get('want') === trade.give)
    && (!amount || !filters.has('exact') || trade.amount === amount),
  )
  if (amount) visible.sort((a, b) => Number(b.amount === amount) - Number(a.amount === amount))
  document.querySelector('#count').textContent = visible.length + '건'
  results.replaceChildren()
  if (!visible.length) {
    const empty = document.createElement('li')
    empty.textContent = '조건에 맞는 교환글이 없어요.'
    results.append(empty)
  }
  for (const trade of visible) {
    const row = document.createElement('li')
    const details = document.createElement('strong')
    details.textContent = trade.give + ' 주괴 → ' + trade.want + ' 주괴'
    const summary = document.createElement('span')
    summary.textContent = format(trade.amount) + '씩 · ' + trade.nickname
    row.append(details, summary)
    if (trade.mine) {
      const actions = document.createElement('div')
      actions.className = 'actions'
      for (const [action, label] of [['edit', '수정'], ['delete', '등록 취소']]) {
        const button = document.createElement('button')
        button.type = 'button'
        button.dataset.action = action
        button.dataset.id = trade.id
        button.textContent = label
        actions.append(button)
      }
      row.append(actions)
    }
    results.append(row)
  }
}

async function refresh() {
  trades = await request('/trades')
  render()
}

function quantity() {
  return Number(post.elements.amount.value)
    + (post.elements.unit.value === 'sets' ? 64 * Number(post.elements.sets.value) : 0)
}

function updateQuantity() {
  const sets = post.elements.unit.value === 'sets'
  document.querySelector('#set-field').hidden = !sets
  post.elements.sets.disabled = !sets
  post.elements.amount.min = sets ? 0 : 1
  post.elements.amount.max = sets ? 63 : 1000000
  document.querySelector('#amount-label').textContent = sets ? '낱개' : '교환 수량'
  const amount = quantity()
  document.querySelector('#preview').textContent = amount > 0 ? '서로 ' + format(amount) + '씩 교환' : ''
}

function setForm(trade) {
  post.reset()
  editing = trade?.id ?? null
  if (trade) {
    for (const name of ['nickname', 'give', 'want', 'amount']) post.elements[name].value = trade[name]
  }
  submit.textContent = trade ? '수정 저장' : '교환글 등록'
  document.querySelector('#form-title').textContent = submit.textContent
  cancel.hidden = !trade
  updateQuantity()
}

async function save(action, message) {
  if (busy) return
  busy = true
  submit.disabled = true
  try {
    await action()
    notice.textContent = message
    await refresh()
  } catch (error) {
    notice.textContent = error.message
  } finally {
    busy = false
    submit.disabled = false
  }
}

post.addEventListener('input', updateQuantity)
search.addEventListener('input', render)
cancel.addEventListener('click', () => setForm())
post.addEventListener('submit', event => {
  event.preventDefault()
  const { nickname, give, want } = Object.fromEntries(new FormData(post))
  const amount = quantity()
  if (give === want || amount < 1 || amount > 1000000) {
    notice.textContent = '서로 다른 주괴를 고르고 수량을 확인해 주세요.'
    return
  }
  const id = editing
  save(async () => {
    await request(id ? '/trades/' + id : '/trades', id ? 'PUT' : 'POST', { nickname, give, want, amount })
    setForm()
  }, id ? '수정했어요.' : '교환글을 등록했어요.')
})

results.addEventListener('click', event => {
  const button = event.target.closest('button[data-id]')
  if (!button || busy) return
  if (button.dataset.action === 'edit') {
    setForm(trades.find(trade => trade.id === button.dataset.id))
    post.elements.nickname.focus()
  } else if (confirm('이 교환글을 취소할까요?')) {
    save(async () => {
      await request('/trades/' + button.dataset.id, 'DELETE')
      if (editing === button.dataset.id) setForm()
    }, '교환글을 취소했어요.')
  }
})
refresh().catch(error => { notice.textContent = error.message })
