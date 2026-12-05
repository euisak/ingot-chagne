import { createHash, randomBytes } from 'node:crypto'

const SESSION_SECONDS = 30 * 24 * 60 * 60
const FLOW_SECONDS = 10 * 60
const SESSION_COOKIE = 'ingot_session'
const FLOW_COOKIE = 'ingot_oauth'

function randomToken() {
  return randomBytes(32).toString('base64url')
}

function digest(value) {
  return createHash('sha256').update(value).digest('base64url')
}

function readToken(req, name) {
  return req.headers.cookie?.match(new RegExp('(?:^|;\\s*)' + name + '=([A-Za-z0-9_-]{43})(?:;|$)'))?.[1]
}

export function createDiscordAuth(store, env = process.env, request = fetch) {
  const { DISCORD_CLIENT_ID: clientId, DISCORD_CLIENT_SECRET: secret, DISCORD_REDIRECT_URI: callback } = env
  const redirectUri = callback ? new URL(callback) : null
  const enabled = Boolean(clientId && secret && redirectUri)
  if (redirectUri && (redirectUri.pathname !== '/auth/discord/callback' || redirectUri.search || redirectUri.hash
    || redirectUri.username || redirectUri.password || !(redirectUri.protocol === 'https:' ||
      (redirectUri.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(redirectUri.hostname))))) {
    throw new Error('DISCORD_REDIRECT_URI must point to /auth/discord/callback over HTTPS or local HTTP.')
  }

  const flows = new Map()
  const cookie = (name, value, maxAge, sameSite) => [
    name + '=' + value, 'Path=/', 'HttpOnly', 'SameSite=' + sameSite, 'Max-Age=' + maxAge,
    ...(redirectUri?.protocol === 'https:' ? ['Secure'] : []),
  ].join('; ')
  const redirect = (res, location) => {
    res.writeHead(303, { Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' })
    res.end()
  }

  function invalidate(req) {
    const token = readToken(req, SESSION_COOKIE)
    if (token) store.deleteSession(digest(token))
  }

  function logout(req, res) {
    invalidate(req)
    res.appendHeader('Set-Cookie', cookie(SESSION_COOKIE, '', 0, 'Lax'))
  }

  return {
    enabled,
    owner(req) {
      const token = readToken(req, SESSION_COOKIE)
      return enabled && token ? store.sessionOwner(digest(token)) : undefined
    },
    logout,
    start(res) {
      const now = Date.now()
      for (const [key, flow] of flows) if (flow.expires <= now) flows.delete(key)
      if (flows.size >= 1000) return redirect(res, '/?auth=failed')
      const key = randomToken()
      const state = randomToken()
      const verifier = randomToken()
      // The browser cookie binds the one-use state and PKCE verifier to this login.
      flows.set(key, { state, verifier, expires: now + FLOW_SECONDS * 1000 })
      res.appendHeader('Set-Cookie', cookie(FLOW_COOKIE, key, FLOW_SECONDS, 'Lax'))
      const authorize = new URL('https://discord.com/oauth2/authorize')
      authorize.search = new URLSearchParams({
        client_id: clientId, redirect_uri: redirectUri.href, response_type: 'code',
        scope: 'identify', state, code_challenge: digest(verifier), code_challenge_method: 'S256',
      })
      return redirect(res, authorize.href)
    },
    async finish(req, res, params) {
      const key = readToken(req, FLOW_COOKIE)
      const flow = flows.get(key)
      flows.delete(key)
      res.appendHeader('Set-Cookie', cookie(FLOW_COOKIE, '', 0, 'Lax'))
      const code = params.get('code')
      const issuer = params.get('iss')
      if (!flow || flow.expires <= Date.now() || flow.state !== params.get('state')
        || (issuer && issuer !== 'https://discord.com')) return redirect(res, '/?auth=failed')
      if (!code) return redirect(res, '/?auth=cancelled')

      try {
        const tokenResponse = await request('https://discord.com/api/oauth2/token', {
          method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            client_id: clientId, client_secret: secret, grant_type: 'authorization_code',
            code, redirect_uri: redirectUri.href, code_verifier: flow.verifier,
          }),
          signal: AbortSignal.timeout(10000),
        })
        if (!tokenResponse.ok) return redirect(res, '/?auth=failed')
        const { access_token: accessToken } = await tokenResponse.json()
        if (typeof accessToken !== 'string' || !accessToken) return redirect(res, '/?auth=failed')

        const userResponse = await request('https://discord.com/api/v10/users/@me', {
          headers: { Authorization: 'Bearer ' + accessToken }, signal: AbortSignal.timeout(10000),
        })
        if (!userResponse.ok) return redirect(res, '/?auth=failed')
        const { id } = await userResponse.json()
        if (typeof id !== 'string' || !/^\d{17,20}$/.test(id)) return redirect(res, '/?auth=failed')

        // Persist only a hash of our own session token. Discord tokens stay in this request.
        const token = randomToken()
        store.createSession(digest(token), 'discord:' + id, Date.now() + SESSION_SECONDS * 1000)
        invalidate(req)
        res.appendHeader('Set-Cookie', cookie(SESSION_COOKIE, token, SESSION_SECONDS, 'Lax'))
        return redirect(res, '/')
      } catch {
        return redirect(res, '/?auth=failed')
      }
    },
  }
}
