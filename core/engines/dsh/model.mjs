// Cordis streaming middleware. Managed model calls go back over the private command
// pipe. No model credentials, provider addresses or policy decisions come from DSH.
import { randomUUID } from 'node:crypto'

const streams = new Map()
const permitted = new Set(['cowork', 'ask_user_question'])

function weight(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? '')
  let units = 0
  for (const ch of text) if (!/\s/.test(ch)) units += ch.charCodeAt(0) < 128 ? 1 : 4
  return Math.ceil(units / 4)
}

function contextUsage(options, tools) {
  const counts = { system: weight(options.system || ''), tools: weight(tools), user: 0, assistant: 0, results: 0, injected: 0 }
  let media = false
  for (const message of options.messages) {
    const role = { user: 'user', assistant: 'assistant', tool: 'results', system: 'system' }[message.role] || 'injected'
    for (const block of message.content) {
      if (block.type === 'image' || block.type === 'file') media = true
      else counts[role] += weight(block.text || block.arguments || '')
    }
  }
  return { status: 'available', method: 'pre_provider_text_estimate_v1', counts,
    total: Object.values(counts).reduce((n, x) => n + x, 0), has_media: media }
}

export function acceptFrame(run, p) {
  const stream = streams.get(p.key)
  if (stream?.run !== run) throw new Error('模型请求已结束。')
  stream.receive(p)
}

// Controlled jobs have their own process. Publish just the frozen Cowork model
// through DSH's provider API, including enterprise IDs absent from its catalog.
export function managedCatalog(ctx, LlmAdapter) {
  let model
  const provider = 'cowork'
  ctx.llm.registerAdapter([provider], new class extends LlmAdapter {
    async listModels() { return model ? [model] : [] }
    async resolveModel(route, id) {
      if (route !== provider || id !== model?.id) throw new Error('本次任务未授权此模型。')
      return model
    }
    stream() { throw new Error('受控模型必须通过 Cowork 授权通道请求。') }
  }())
  return ({ model: id, vision }) => {
    if (!id || (model && model.id !== id)) throw new Error('受控任务的模型已变化。')
    model = { provider, id, name: id, inputModalities: vision ? ['text', 'image'] : ['text'] }
    return provider
  }
}

export function registerModelBridge(ctx, managed, owner, notify) {
  ctx.on('llm/stream', async function* (options, next) {
    const run = options.sessionId && owner(ctx.agents.get(options.sessionId))
    if (run?.cancelled) throw new Error('此任务已停止。')
    if (!run && managed) throw new Error('受控请求缺少活动的 Cowork 任务。')
    const tools = (options.tools || []).filter(t => !managed || permitted.has(t.name))
    if (run && run.session === options.sessionId && !options.purpose) {
      const usage = contextUsage(options, tools)
      // A managed request can use a different provider behind the DSH route.
      const limit = !managed && run.agent?.session?.requestContext?.()?.contextWindow
      const capacity = { budget_source: 'engine', used_tokens: usage.total,
        unestimated_images: usage.has_media ? 1 : 0,
        ...(Number.isSafeInteger(limit) && limit > 0 ? { effective_tokens: limit } : {}) }
      // Only native requests need a snapshot here. Managed ones are
      // captured by the host provider after applying its data policy.
      const snapshot = managed ? undefined : {
        model: options.model, provider: options.provider, reasoningEffort: options.reasoningEffort,
        system: options.system, tools, messages: options.messages.map(({role, content, toolCallId}) => ({
          role, toolCallId, content: content.map(({type, text, name, arguments: args, id}) =>
            ({type, text, name, arguments: args, id})),
        })),
      }
      notify(run, 'context', { usage, capacity, snapshot })
    }
    if (!managed) return yield* next()
    if (options.signal?.aborted || run.cancelled) throw new Error('任务已停止。')
    const key = randomUUID()
    const frames = []
    let wake
    const receive = p => { frames.push(p); wake?.() }
    const abort = () => receive({error: '模型调用已取消。'})
    streams.set(key, { run, receive })
    options.signal?.addEventListener('abort', abort, { once: true })
    try {
      notify(run, 'model', { key, system: options.system, messages: options.messages, tools, purpose: options.purpose })
      while (true) {
        if (!frames.length) await new Promise(resolve => { wake = resolve })
        const p = frames.shift()
        if (p.error) throw new Error(p.error)
        yield p.chunk
        if (p.chunk.type === 'finish') return
      }
    } finally {
      streams.delete(key)
      options.signal?.removeEventListener('abort', abort)
      notify(run, 'model/closed', {key})
    }
  }, { prepend: true })

  if (managed) ctx.on('tools/pre-execute', (exec, next) => {
    if (!owner(exec.agent) || !permitted.has(exec.name))
      return {kind: 'deny', reason: '此任务仅允许通过 cowork 调用宿主已授权的工具。'}
    return next()
  }, { prepend: true })
}
