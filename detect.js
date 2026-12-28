// Only input declarations count. An image generator may accept text alone.
function declaration(row) {
  if (!row || typeof row !== 'object') return
  const lists = [row.modalities?.input, row.input_modalities, row.inputModalities,
    row.architecture?.input_modalities, row.capabilities?.input_modalities, row.input]
  const flags = [row.supports_vision, row.supportsVision, row.supports_image_input,
    row.capabilities?.vision, row.capabilities?.image_input].filter(v => typeof v === 'boolean')
  const declarations = new Set()
  for (const list of lists) {
    if (!Array.isArray(list) || !list.length || list.some(v => typeof v !== 'string')) continue
    const types = list.map(v => v.trim().toLowerCase())
    const supported = ['text', 'image'].filter(v => types.includes(v))
    if (supported.length) declarations.add(supported.join(','))
  }
  // undefined means missing metadata. null means contradictory or unsupported
  // input declarations, which must block less specific catalog answers.
  if (declarations.size > 1 || new Set(flags).size > 1) return null
  const value = declarations.values().next().value?.split(',')
  if (value) {
    if (!flags.length || value.includes('image') === flags[0]) return value
  } else if (flags.length && !lists.some(list => Array.isArray(list) && list.length)) {
    return flags[0] ? ['text', 'image'] : ['text']
  }
  if (lists.some(list => Array.isArray(list) && list.length)) return null
}

export function detect(row) {
  return declaration(row) ?? undefined
}

export function parseListing(body, google = false) {
  const rows = Array.isArray(body) ? body : body?.data ?? body?.models
  if (!rows || typeof rows !== 'object') throw new Error('Invalid listing')
  const map = new Map()
  const entries = Array.isArray(rows)
    ? rows.map(row => [row?.id ?? row?.name, row]) : Object.entries(rows)
  for (const [key, row] of entries) {
    if (typeof key !== 'string' || !key) continue
    const id = google ? key.replace(/^models\//, '') : key
    const inputs = declaration(row)
    if (inputs === undefined) continue
    const value = inputs ?? undefined
    // Conflicting duplicate IDs must not become order-dependent.
    if (map.has(id) && String(map.get(id)) !== String(value)) map.set(id, undefined)
    else map.set(id, value)
  }
  return map
}

export async function providerInputs(profile, credentials, signal) {
  const url = new URL(profile.baseURL)
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid URL')
  const anthropic = profile.api === 'anthropic-messages'
  const google = profile.api === 'google-generative-ai'
  const path = url.pathname.replace(/\/+$/, '')
  url.pathname = anthropic ? path.replace(/\/v1$/, '') + '/v1/models' : path + '/models'
  const headers = new Headers(profile.headers)
  if (anthropic) {
    url.searchParams.set('limit', '1000')
    if (!headers.has('anthropic-version')) headers.set('anthropic-version', '2023-06-01')
  }
  if (google) url.searchParams.set('pageSize', '1000')
  if (profile.apiKeyEnv) {
    const key = (await credentials.resolve(profile.apiKeyEnv))?.value?.trim()
    if (!key) throw new Error('Missing credential')
    if (anthropic) headers.set('x-api-key', key)
    else if (google) headers.set('x-goog-api-key', key)
    else headers.set('authorization', `Bearer ${key}`)
  }
  return parseListing(await fetchJson(url, headers, signal), google)
}

export async function fetchJson(url, headers, signal, maxBytes = 16 * 1024 * 1024) {
  const response = await fetch(url, {
    headers, redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(8000)])
  })
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    throw new Error('Listing unavailable')
  }
  let size = 0
  const chunks = []
  for await (const chunk of response.body) {
    size += chunk.byteLength
    if (size > maxBytes) throw new Error('Listing too large')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString())
}
