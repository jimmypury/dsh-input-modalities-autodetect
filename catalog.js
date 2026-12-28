import { detect, fetchJson } from './detect.js'

// Preserve model IDs exactly, including nested namespaces and version suffixes.
// An unqualified ID is usable across providers only when the answers agree.
export function createIndex() {
  const byId = new Map()
  function add(provider, id, row) {
    const value = detect(row)
    if (!value || typeof id !== 'string' || !id) return
    if (!byId.has(id)) byId.set(id, new Map())
    byId.get(id).set(provider, value)
  }
  function lookup(provider, id) {
    const exact = byId.get(id)
    if (exact?.has(provider)) return exact.get(provider)
    const slash = id.indexOf('/')
    const suffix = slash > 0 ? byId.get(id.slice(slash + 1)) : undefined
    const namespace = id.slice(0, slash)
    if (!exact && suffix?.has(namespace)) return suffix.get(namespace)
    const candidates = exact ?? suffix
    if (!candidates) return
    const first = candidates.values().next().value
    for (const inputs of candidates.values()) if (String(inputs) !== String(first)) return
    return first
  }
  return { add, lookup }
}

async function publicIndex(signal) {
  const body = await fetchJson('https://models.dev/api.json', {}, signal, 32 * 1024 * 1024)
  if (!body || Array.isArray(body) || !Object.values(body).some(entry => entry?.models)) throw new Error('Invalid catalog')
  const index = createIndex()
  for (const [provider, entry] of Object.entries(body)) {
    for (const [id, row] of Object.entries(entry?.models ?? {})) index.add(provider, id, row)
  }
  return index
}

async function nativeIndex(llm, signal) {
  const index = createIndex()
  for (const route of llm.listConfigurableProviders()) {
    if (route.settingsNs !== 'llm-pi-ai' || route.declared !== false) continue
    signal.throwIfAborted()
    try {
      // A provider-only discovery reads pi-ai's installed catalog. Passing
      // a base URL here could instead initiate a network request.
      const rows = await llm.discoverModels('llm-pi-ai', { provider: route.provider }, signal)
      for (const row of rows) index.add(route.provider, row.id, row)
    } catch {
      signal.throwIfAborted()
      // Other installed providers may still describe this model.
    }
  }
  return index
}

// DSH serializes scans. Keep the normalized indexes for an hour and use a
// short retry interval on network failure. Cancellation never poisons a cache.
export function createCatalogs(llm) {
  const cache = new Map()
  async function load(source, read, signal) {
    signal.throwIfAborted()
    const cached = cache.get(source)
    if (cached?.expires > Date.now()) return cached.index
    try {
      const index = await read(signal)
      signal.throwIfAborted()
      cache.set(source, { index, expires: Date.now() + 3600000 })
      return index
    } catch {
      signal.throwIfAborted()
      cache.set(source, { expires: Date.now() + 60000 })
    }
  }
  return {
    clear: () => cache.clear(),
    async resolve(provider, id, signal, previousSource) {
      const remote = await load('models.dev', publicIndex, signal)
      const value = remote?.lookup(provider, id)
      if (value) return { source: 'models.dev', value }
      if (!remote && previousSource === 'models.dev') return { note: '公共目录暂不可用，保留上次结果' }
      const native = await load('pi-ai', stop => nativeIndex(llm, stop), signal)
      const installed = native?.lookup(provider, id)
      if (installed) return { source: 'pi-ai', value: installed }
      if (!remote) return { note: 'models.dev 暂不可用，内置目录未命中，保留原设置' }
    }
  }
}
