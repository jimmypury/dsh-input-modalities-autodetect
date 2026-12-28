import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { apply, scan } from '../index.js'
import { detect, parseListing, providerInputs } from '../detect.js'
import { createCatalogs, createIndex } from '../catalog.js'

const text = ['text'], both = ['text', 'image']
const id = 'auto/example'
const signal = new AbortController().signal
const row = { id, modalities: { input: [...both, 'pdf', 'audio'], output: text } }
const ns = 'llm-pi-ai'

test('input types are normalized without confusing output, audio or file support with vision', () => {
  assert.deepEqual(detect(row), both)
  assert.deepEqual(detect({ architecture: { input_modalities: ['IMAGE', 'text', 'text'] } }), both)
  assert.deepEqual(detect({ inputModalities: text, output_modalities: ['image'] }), text)
  assert.deepEqual(detect({ capabilities: { vision: true } }), both)
  assert.deepEqual(detect({ supports_vision: false }), text)
  for (const item of [null, {}, { name: 'vision' }, { modalities: { output: both } },
    { input: ['audio'] }, { input: [false] }, { input: both, supportsVision: false },
    { input_modalities: both, modalities: { input: text } }]) assert.equal(detect(item), undefined)
})

test('alias IDs, duplicate conflicts and Google resource IDs', () => {
  const aliases = parseListing({ models: { alias: row } })
  assert.deepEqual(aliases.get('alias'), both)
  assert.equal(aliases.has(id), false)
  assert.equal(parseListing([row, { id, input: text }, row]).get(id), undefined)
  assert.deepEqual(parseListing({ models: [{ name: 'models/demo', input: both }] }, true).get('demo'), both)
  assert.throws(() => parseListing({ error: 'unavailable' }))
})

async function fixture(t) {
  const requests = [], writes = []
  const state = { body: { data: [row] }, status: 200, catalog: { vendor: { models: {} } },
    remote: [], native: [], installed: [], builtin: [] }
  const server = createServer((req, res) => {
    requests.push({ url: req.url, headers: req.headers })
    res.writeHead(state.status, { location: '/redirect' })
    res.end(JSON.stringify(state.body))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections() }))
  const realFetch = globalThis.fetch
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url).startsWith(`http://127.0.0.1:${server.address().port}/`)) return realFetch(url, options)
    state.remote.push({ url, options })
    if (state.remoteError) throw new Error('offline')
    return Response.json(state.catalog)
  })
  const profile = { baseURL: `http://127.0.0.1:${server.address().port}/v1/`, api: 'openai-responses',
    apiKeyEnv: 'TEST', headers: { 'X-Example': 'ok' }, models: [{ id, reasoningEfforts: { high: 'high' } }] }
  const section = { ns, revision: 1, value: { providers: { demo: profile } } }
  const ctx = {
    llm: {
      listConfigurableProviders: () => [{ provider: 'demo', declared: true, settingsPath: ['providers', 'demo'], settingsNs: ns },
        ...state.builtin.map(provider => ({ provider, declared: false, settingsNs: ns })),
        { provider: 'unrelated', declared: false, settingsNs: 'other' }],
      discoverModels: async (name, request, stop) => {
        state.native.push({ name, request, stop })
        if (request.provider === 'broken') throw new Error('Unavailable')
        return state.installed
      }
    },
    credentials: { resolve: async ref => ref === 'TEST' ? { value: 'test-only' } : undefined },
    settings: {
      describe: () => [structuredClone(section)],
      mutate: async (name, ops, revision) => {
        assert.equal(name, ns)
        assert.equal(revision, section.revision)
        writes.push(ops)
        for (const { op, path, value } of ops) {
          assert.equal(op, 'set')
          assert.deepEqual(path, ['providers', 'demo', 'models', path[3], 'input'])
          profile.models[Number(path[3])].input = value
        }
        section.revision++
        state.listener?.(ns, section.revision)
      }
    },
    commands: { register: cmd => { state.cmd = cmd } },
    on: (event, fn) => { assert.equal(event, 'settings/document-updated'); state.listener = fn },
    effect: fn => { state.dispose = fn() },
    logger: { info() {}, warn() {} },
    storage: { backend: new Map([['json', { kv: { open: async () => ({
      loadAll: async () => ({ global: state.records }), setGlobal: async r => { state.records = r }, close: async () => {}
    }) } }]]) }
  }
  return { ctx, requests, profile, section, state, writes }
}

test('one request and one revision-guarded batch, keeping manual inputs and reasoning', async t => {
  const { ctx, requests, profile, state, writes } = await fixture(t)
  profile.models.push({ id: 'manual', input: text }, { id: 'missing', input: [] }, { id: 'other' })
  state.body.data.push({ ...row, id: 'manual' }, { id: 'other', input: text })
  const first = await scan(ctx, signal)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, '/v1/models')
  assert.equal(requests[0].headers.authorization, 'Bearer test-only')
  assert.equal(requests[0].headers['x-example'], 'ok')
  assert.deepEqual(profile.models.map(m => m.input), [both, text, [], text])
  assert.deepEqual(profile.models[0].reasoningEfforts, { high: 'high' })
  assert.equal(writes[0].length, 2)
  assert.equal((await scan(ctx, signal, first.records)).changed, 0)
  assert.equal(writes.length, 1)
  state.body.data[0] = { id, input: text }
  const second = await scan(ctx, signal, first.records)
  assert.deepEqual(profile.models[0].input, text)
  profile.models[0].input = both
  const third = await scan(ctx, signal, second.records)
  assert.equal(third.report[0].note, '保留手动设置')
  assert.deepEqual(profile.models[0].input, both)
})

test('preserves automatic values during failure, refusing redirects and missing keys', async t => {
  const { ctx, requests, profile, state } = await fixture(t)
  const first = await scan(ctx, signal)
  state.status = 302
  const failed = await scan(ctx, signal, first.records)
  assert.deepEqual(failed.records, first.records)
  assert.equal(failed.changed, 0)
  assert.equal(requests.length, 2)
  profile.apiKeyEnv = 'MISSING'
  await assert.rejects(providerInputs(profile, ctx.credentials, signal))
  assert.equal(requests.length, 2)
})

test('provider-specific authorization and base paths', async t => {
  const { ctx, requests, profile } = await fixture(t)
  for (const api of ['anthropic-messages', 'google-generative-ai']) await providerInputs({ ...profile, api }, ctx.credentials, signal)
  assert.equal(requests[0].url, '/v1/models?limit=1000')
  assert.equal(requests[0].headers['x-api-key'], 'test-only')
  assert.equal(requests[1].url, '/v1/models?pageSize=1000')
  assert.equal(requests[1].headers['x-goog-api-key'], 'test-only')
  assert.equal(requests[1].headers.authorization, undefined)
})

test('cancellation, concurrent settings edits and native catalogs never write', async t => {
  const { ctx, profile, section, writes, requests } = await fixture(t)
  await assert.rejects(scan(ctx, AbortSignal.abort()))
  ctx.credentials.resolve = async () => { section.revision++; return { value: 'test-only' } }
  await assert.rejects(scan(ctx, signal), /Stale/)
  profile.models = []
  await scan(ctx, signal)
  assert.equal(writes.length, 0)
  assert.equal(requests.length, 1)
})

test('command search, cache, refresh, isolation from /efforts and teardown', async t => {
  const { ctx, state, requests, writes } = await fixture(t)
  apply(ctx)
  t.after(() => state.dispose())
  assert.equal(state.cmd.name, 'modalities')
  const run = rawInput => state.cmd.handler({ rawInput, signal })
  assert.match((await run('find EXAMPLE')).text, /文本 \+ 图片/)
  assert.equal((await run('2')).kind, 'error')
  assert.equal((await run('unknown')).kind, 'error')
  assert.equal(requests.length, 1)
  await run('refresh')
  assert.equal(requests.length, 2)
  assert.equal(writes.length, 1)
  assert.doesNotMatch(JSON.stringify(state.records), /test-only|127\.0\.0\.1/)
  state.dispose()
  assert.equal((await run('refresh')).kind, 'error')
})

test('plugin package and translations', () => {
  const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8')
  const manifest = JSON.parse(read('package.json'))
  assert.ok(read(manifest.dsh.bundle.patch).includes(`name: '${manifest.name}'`))
  for (const lang of ['en', 'zh']) assert.match(JSON.parse(read(`locale/${lang}.json`)).meta.description, /\/modalities/)
  assert.match(read(manifest.exports['./icon']), /^<svg /)
  assert.ok(manifest.files.includes('catalog.js'))
})

test('catalog matching preserves namespaces, versions and ambiguous cross-provider IDs', () => {
  const index = createIndex()
  index.add('a', 'model-v1', { input: text })
  index.add('b', 'model-v1', { input: both })
  assert.equal(index.lookup('custom', 'model-v1'), undefined)
  assert.equal(index.lookup('custom', 'auto/model-v1'), undefined)
  assert.deepEqual(index.lookup('a', 'model-v1'), text)
  assert.deepEqual(index.lookup('custom', 'b/model-v1'), both)
  index.add('other', 'b/model-v1', { input: text })
  assert.deepEqual(index.lookup('custom', 'b/model-v1'), text)
  assert.deepEqual(index.lookup('custom', 'auto/b/model-v1'), text)
  assert.equal(index.lookup('custom', 'b/model'), undefined)
  assert.equal(index.lookup('custom', 'auto/b/model-v2'), undefined)
})

test('provider text, conflicts, unsupported inputs and manual overrides bypass both catalogs', async t => {
  const { ctx, profile, state } = await fixture(t)
  profile.models = [{ id }, { id: 'conflict' }, { id: 'audio' }, { id: 'manual', input: text }]
  state.body.data = [{ id, input: text }, { id: 'conflict', input: both, supports_vision: false }, { id: 'audio', input: ['audio'] }]
  state.builtin = ['vendor']
  const result = await scan(ctx, signal)
  assert.deepEqual(profile.models.map(m => m.input), [text, undefined, undefined, text])
  assert.equal(result.report[0].source, 'api')
  assert.equal(state.remote.length + state.native.length, 0)
})

test('models.dev downloads once without private data and outranks native discovery', async t => {
  const { ctx, state, profile } = await fixture(t)
  profile.models.push({ id: 'other' })
  state.body.data = [{ id }]
  state.catalog.vendor.models = { example: row, other: { modalities: { input: text } } }
  state.builtin = ['vendor']
  const catalogs = createCatalogs(ctx.llm)
  const first = await scan(ctx, signal, {}, catalogs)
  assert.deepEqual(first.report.map(r => r.source), ['models.dev', 'models.dev'])
  assert.deepEqual(profile.models.map(m => m.input), [both, text])
  assert.equal((await scan(ctx, signal, first.records, catalogs)).changed, 0)
  assert.equal(state.remote.length, 1)
  assert.equal(state.remote[0].url, 'https://models.dev/api.json')
  assert.deepEqual(state.remote[0].options.headers, {})
  assert.equal(state.remote[0].options.redirect, 'error')
  assert.equal(state.native.length, 0)
})

test('native provider-only discovery works on public catalog miss and network failure', async t => {
  const { ctx, state, profile } = await fixture(t)
  state.status = 503
  state.builtin = ['broken', 'vendor']
  state.installed = [{ id: 'example', inputModalities: both }, { id: 'other', inputModalities: text }]
  profile.models.push({ id: 'other' })
  const first = await scan(ctx, signal)
  assert.deepEqual(first.report.map(r => r.source), ['pi-ai', 'pi-ai'])
  assert.deepEqual(profile.models.map(m => m.input), [both, text])
  assert.deepEqual(state.native, state.builtin.map(provider => ({ name: ns, request: { provider }, stop: signal })))
  state.remoteError = true
  const next = await scan(ctx, signal, first.records)
  assert.equal(next.changed, 0)
  assert.equal(next.report[0].source, 'pi-ai')
  assert.equal(state.remote.length, 2)
  assert.equal(state.native.length, 4)
})

test('stronger results supersede fallback, while failures preserve them and 1.0 records', async t => {
  const { ctx, state, profile } = await fixture(t)
  state.body.data = []
  state.builtin = ['vendor']
  state.installed = [{ id, inputModalities: text }]
  const first = await scan(ctx, signal)
  state.catalog.vendor.models[id] = row
  const second = await scan(ctx, signal, first.records)
  assert.equal(second.report[0].source, 'models.dev')
  assert.deepEqual(profile.models[0].input, both)
  state.remoteError = true
  const offline = await scan(ctx, signal, second.records)
  assert.deepEqual(offline.records, second.records)
  assert.match(offline.report[0].note, /公共目录暂不可用/)
  state.body.data = [{ id, input: text }]
  const provider = await scan(ctx, signal, second.records)
  assert.equal(provider.report[0].source, 'api')
  assert.deepEqual(profile.models[0].input, text)
  state.remoteError = false
  state.body.data = []
  const legacy = { [Object.keys(provider.records)[0]]: text }
  assert.deepEqual((await scan(ctx, signal, legacy)).records, provider.records)
  assert.deepEqual(profile.models[0].input, text)
})

test('refresh command clears caches, shows input source and preserves user changes', async t => {
  const { ctx, state, profile } = await fixture(t)
  state.body.data = [{ id }]
  state.builtin = ['vendor']
  state.installed = [{ id, inputModalities: text }]
  apply(ctx)
  t.after(() => state.dispose())
  const run = rawInput => state.cmd.handler({ rawInput, signal })
  assert.match((await run('')).text, /文本 · pi-ai/)
  state.installed = [{ id, inputModalities: both }]
  assert.match((await run('refresh')).text, /文本 \+ 图片 · pi-ai/)
  state.catalog.vendor.models[id] = row
  assert.match((await run('refresh')).text, /models\.dev/)
  profile.models[0].input = text
  assert.match((await run('refresh')).text, /保留手动设置/)
  assert.equal(state.remote.length, 3)
  assert.equal(state.native.length, 2)
})
