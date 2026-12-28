import { createHash } from 'node:crypto'
import { providerInputs } from './detect.js'
import { createCatalogs } from './catalog.js'

export const inject = ['settings', 'llm', 'credentials', 'piAiProviders', 'commands', 'storage']
const ns = 'llm-pi-ai'
const descriptor = { name: 'input_modalities_autodetect', version: 1, tables: [], hasGlobal: true }
const sectionOf = ctx => ctx.settings.describe().find(section => section.ns === ns)
const supported = new Set(['openai-responses', 'openai-completions', 'anthropic-messages', 'google-generative-ai'])
const keyOf = (provider, id) => createHash('sha256').update(JSON.stringify([provider, id])).digest('hex')
const same = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i])

export async function scan(ctx, signal, previous = {}, catalogs = createCatalogs(ctx.llm)) {
  const section = sectionOf(ctx)
  if (!section?.value?.providers) throw new Error('Missing pi-ai settings')
  const records = {}, report = [], ops = []
  for (const route of ctx.llm.listConfigurableProviders()) {
    const { provider, settingsPath } = route
    if (route.settingsNs !== ns || settingsPath?.length !== 2 || settingsPath[0] !== 'providers' || settingsPath[1] !== provider) continue
    if (!Object.hasOwn(section.value.providers, provider)) continue
    const profile = section.value.providers[provider]
    // Leave inherited catalogs and standalone provider rows to their owners.
    if (!profile.models?.length || !profile.baseURL || !supported.has(profile.api)) continue
    let listing, unavailable = Boolean(route.error)
    for (const [index, model] of profile.models.entries()) {
      signal.throwIfAborted()
      const { id, input } = model
      const key = keyOf(provider, id)
      const item = { label: `${provider}/${id}`, value: input }
      report.push(item)
      // Version 1.0 saved bare arrays. Its only source was the provider API.
      const saved = previous[key]
      const old = Array.isArray(saved) ? { source: 'api', value: saved } : saved
      if (input?.length && !same(input, old?.value)) {
        item.note = '保留手动设置'
        continue
      }
      if (input?.length) {
        records[key] = old
        item.source = old.source
      }
      if (!listing && !unavailable) {
        try { listing = await providerInputs(profile, ctx.credentials, signal) }
        catch { signal.throwIfAborted(); unavailable = true }
      }
      const declared = listing?.get(id)
      const blocked = listing?.has(id) && !declared
      let result = declared && { source: 'api', value: declared }
      if (!result && !blocked && !route.error && item.source !== 'api') {
        result = await catalogs.resolve(provider, id, signal, item.source)
      }
      if (!result?.value) {
        if (blocked) item.note = '输入声明冲突或不兼容，保留原设置'
        else if (result?.note) item.note = result.note
        else if (unavailable) item.note = '列表不可用，保留原设置'
        else if (item.source === 'api') item.note = '保留上次供应商声明'
        else item.note = '无明确声明，保留原设置'
        item.skipped = true
        continue
      }
      const { source, value } = result
      records[key] = result
      item.source = source
      item.value = value
      item.changed = !same(input, value)
      item.note = item.changed ? '已更新' : '已同步'
      if (item.changed) ops.push({ op: 'set', path: [...settingsPath, 'models', String(index), 'input'], value })
    }
  }
  signal.throwIfAborted()
  // Model indices belong to this revision only. Never replay them on a newer document.
  if (sectionOf(ctx)?.revision !== section.revision) throw new Error('Stale settings')
  if (ops.length) await ctx.settings.mutate(ns, ops, section.revision)
  return { records, report, revision: section.revision, changed: ops.length }
}

function present(result, arg) {
  const query = arg.startsWith('find ') ? arg.slice(5).trim().toLowerCase() : ''
  const page = query ? 1 : Number(arg || 1)
  const rows = result.report.filter(r => r.label.toLowerCase().includes(query))
  const pages = Math.max(1, Math.ceil(rows.length / 10))
  if (!Number.isInteger(page) || page < 1 || page > pages) return { kind: 'error', text: `请输入 1 到 ${pages} 的页码。` }
  const images = rows.filter(r => r.value?.includes('image')).length
  const lines = [`${rows.length} 个模型，${images} 个已启用图片，${rows.filter(r => r.changed).length} 个已更新，${rows.filter(r => r.skipped).length} 个跳过。`]
  if (!rows.length) lines.push(query ? '未找到匹配的模型。' : '请先在设置中保存自定义供应商的 API 地址、协议和模型列表。')
  else if (!query) lines.push(`第 ${page}/${pages} 页。`)
  else if (rows.length > 10) lines.push('仅显示前 10 条，请输入更完整的模型 ID 缩小范围。')
  for (const row of rows.slice((page - 1) * 10, page * 10)) {
    const inputs = row.value?.map(v => v === 'image' ? '图片' : '文本').join(' + ') || '继承默认值'
    const source = row.source === 'api' ? '供应商' : row.source
    lines.push([row.label.replace(/[\r\n\t]/g, ' '), inputs, source, row.note].filter(Boolean).join(' · '))
  }
  if (!query && page < pages) lines.push(`下一页 /modalities ${page + 1}`)
  lines.push('查找 /modalities find 关键词　重新探测 /modalities refresh')
  return { kind: 'success', text: lines.join('\n') }
}

export function apply(ctx) {
  const controller = new AbortController()
  const { signal } = controller
  const catalogs = createCatalogs(ctx.llm)
  let latest, timer, queue = Promise.resolve()
  function enqueue(fn) {
    const run = queue.then(() => { signal.throwIfAborted(); return fn() })
    queue = run.catch(() => {
      if (!signal.aborted) ctx.logger.warn('输入类型探测未完成，请使用 /modalities refresh 重试。')
    })
    return run
  }
  async function refresh(stop) {
    const store = await ctx.storage.backend.get('json').kv.open(descriptor)
    try {
      const previous = (await store.loadAll()).global ?? {}
      const next = await scan(ctx, stop, previous, catalogs)
      if (JSON.stringify(previous) !== JSON.stringify(next.records)) await store.setGlobal(next.records)
      stop.throwIfAborted()
      const section = sectionOf(ctx)
      // Another plugin can save reasoning controls concurrently. Re-scan on
      // any revision beyond our own write instead of caching a stale report.
      if (section?.revision !== next.revision + Number(next.changed > 0)) schedule()
      else next.revision = section.revision
      latest = next
      if (next.changed) ctx.logger.info(`已更新 ${next.changed} 个模型的输入类型。`)
    } finally { await store.close() }
  }
  function startTimer() {
    clearTimeout(timer)
    timer = setTimeout(() => {
      enqueue(() => {
        if (!latest || latest.revision !== sectionOf(ctx)?.revision) return refresh(signal)
      })
    }, 1200)
  }
  function schedule() {
    if (signal.aborted) return
    // DSH rc.4 carries its reload transaction through timers. Start outside it.
    const scope = ctx.get?.('hmr')?.executing
    if (scope?.getStore?.() && typeof scope.exit === 'function') return scope.exit(startTimer)
    startTimer()
  }
  ctx.commands.register({
    name: 'modalities', description: '查看模型文本和图片输入类型，或重新探测并保存',
    input: { hint: '页码 | find 关键词 | refresh' },
    handler: ({ rawInput, signal: request }) => enqueue(async () => {
      const stop = AbortSignal.any([signal, request])
      stop.throwIfAborted()
      const arg = rawInput.trim()
      if (!/^(?:refresh|\d+|find .+)?$/.test(arg)) return { kind: 'error', text: '用法 /modalities [页码 | find 关键词 | refresh]' }
      if (arg === 'refresh') catalogs.clear()
      if (arg === 'refresh' || !latest || latest.revision !== sectionOf(ctx)?.revision) await refresh(stop)
      return present(latest, arg === 'refresh' ? '' : arg)
    }).catch(() => ({ kind: 'error', text: '探测未完成，请检查供应商设置和本地存储后发送 /modalities refresh。' }))
  })
  ctx.on('settings/document-updated', updated => { if (updated === ns) schedule() })
  ctx.effect(() => {
    schedule()
    return () => { clearTimeout(timer); controller.abort() }
  })
}
