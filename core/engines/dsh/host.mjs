// Cordis host extension. Only the parent process owns the command pipe.
// Load dependencies from the selected engine generation, never the Electron app.
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { existsSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'

import { registerModelBridge, acceptFrame, managedCatalog } from './model.mjs'

const runtime = resolve(process.argv[2])
const home = resolve(process.env.DSH_HOME)
const require = createRequire(join(runtime, 'package.json'))
const load = name => import(pathToFileURL(require.resolve('@deepseek-ai/' + name)).href)
const write = process.stdout.write.bind(process.stdout)
const send = frame => write('\n@cowork ' + JSON.stringify(frame) + '\n')
const runs = new Map()
const questions = new Map()
let app, controller, ui, defineTool, managed, selectManaged
const errorText = err => err?.message || String(err)

async function boot(request) {
  if (app) throw new Error('DSH 已启动')
  managed = request.managed === true
  const { initProfile, loadProfileDirectory, loadLayeredEnv } = await load('dsh-app-boot')
  const { runProfile } = await load('dsh/profile-boot')
  const INSTALL_ANCHOR = join(runtime, 'bridge', 'package.json')
  const authentication = await load('dsh-host-authentication-desktop')
  ;({ defineTool } = await load('dsh-tools'))
  const { PROFILE_TEMPLATES } = await load('dsh-official-bundles')
  const projectDir = join(home, 'profiles', 'desktop')
  mkdirSync(projectDir, { recursive: true })
  if (!existsSync(join(projectDir, 'package.json'))) initProfile(projectDir, PROFILE_TEMPLATES.web.bundles)
  const profile = loadProfileDirectory('dsh', projectDir, INSTALL_ANCHOR)
  if (profile.skippedBundles?.length) throw new Error('DSH 插件与当前版本不兼容，请检查插件依赖。')
  const environment = loadLayeredEnv('dsh')
  app = await runProfile({
    environment, profile: 'desktop', resolvedProfile: { profile, installAnchor: INSTALL_ANCHOR },
    patchFiles: ['./cowork.patch.yml', ...(managed ? ['./managed.patch.yml'] : [])]
      .map(file => fileURLToPath(new URL(file, import.meta.url))),
    args: ['--no-open', '--host', '127.0.0.1', '--port', '0'],
    packageManager: { command: process.execPath, args: ['--expose-internals', join(runtime, 'node_modules', 'pnpm', 'bin', 'pnpm.cjs')] },
  })
  const { ctx } = app
  const secret = randomBytes(32).toString('base64url')
  await ctx.plugin(authentication, { readSecret: () => secret }).await()
  const admission = ctx.connection.authentication.authenticate({ headers: { cookie: 'dsh-desktop-session=' + secret } })
  if ('rejection' in admission) throw new Error('DSH 桌面认证未就绪')
  await ctx.plugin({ name: 'cowork-bridge', inject: ['sessionController', 'tools', 'agents', 'llm', 'workingDirectory', 'subagents', 'attachments'], apply: bridge }).await()
  if (!controller) throw new Error('DSH 会话服务未就绪')
  ui = { url: ctx.webServer.protocol + '//127.0.0.1:' + ctx.webServer.port + '/', secret }
  return { protocol: 1, version: require('@deepseek-ai/dsh/package.json').version }
}

function notify(run, type, data) {
  send({ run: run.id, session: run.session, type, data })
}
function finish(run) {
  if (runs.get(run.session) !== run || run.pending || run.children.size || !run.reason || run.agent?.status !== 'idle') return
  runs.delete(run.session)
  for (const [key, task] of questions) if (task.run === run) task.close()
  notify(run, 'end', run.reason)
  run.settled?.()
}

async function bridge(ctx) {
  controller = ctx.sessionController
  if (managed) selectManaged = managedCatalog(ctx, (await load('dsh-llm')).LlmAdapter)
  // Only a native subagent can inherit the initiating run's approvals.
  // Forked conversations and unrelated agents must never share a tool context.
  function owner(agent) {
    const visited = new Set()
    while (agent && !visited.has(agent.id)) {
      if (runs.has(agent.id)) return runs.get(agent.id)
      visited.add(agent.id)
      const header = agent.session?.header
      if (header?.origin !== 'subagent' || !header.parentSession) return
      agent = ctx.agents.get(header.parentSession)
    }
  }
  ctx.tools.register(defineTool({
    name: 'cowork',
    description: 'Find and invoke Cowork skills for office documents, browser, knowledge and workspace tasks. For past chats or decisions, search for history_search and history_read to verify and cite the original messages. Search first to obtain the allowed tool names and JSON schemas, then call a returned tool.',
    parameters: {
      action: { type: 'string', required: true, description: 'search or call' },
      query: { type: 'string', description: 'Search by capability or tool name.' },
      name: { type: 'string', description: 'Exact Cowork tool name returned by search.' },
      arguments: { type: 'object', additionalProperties: true, description: 'Tool arguments as a JSON object.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: {
        text: { type: 'string', required: true },
        images: { type: 'array', items: { type: 'object', additionalProperties: true } },
      } },
      render: (_args, value) => [{ type: 'text', text: value.text },
        ...(value.images || []).map(attachment => ({ type: 'image', attachment }))],
    },
    async execute(args, exec) {
      const run = owner(exec.agent)
      if (!run) throw new Error('此工具只接受来自 Cowork 当前任务的请求。')
      const key = randomUUID()
      const value = await new Promise((resolve, reject) => {
        const close = value => {
          if (!questions.delete(key)) return
          exec.signal.removeEventListener('abort', abort)
          if (!value || value.error) reject(new Error(value?.error || 'Cowork 已停止执行。'))
          else resolve(value)
        }
        const abort = () => close()
        questions.set(key, { run, close })
        if (exec.signal.aborted) return abort()
        exec.signal.addEventListener('abort', abort, { once: true })
        notify(run, 'cowork', { key, args, callId: exec.callId, isSubagent: exec.agent.id !== run.session })
      })
      if (!value.images?.length) return value
      const blocks = await ctx.attachments.admitPromptContent(value.images)
      return { text: value.text, images: blocks.map(block => block.attachment) }
    },
  }))
  ctx.on('tools/pre-execute', async (exec, next) => {
    const run = owner(exec.agent)
    if (run?.cancelled) throw new Error('此任务已停止。')
    const decision = await next()
    if (run?.cancelled) throw new Error('此任务已停止。')
    if (!run || run.fullAccess || decision.kind !== 'allow' ||
        ['cowork', 'ask_user_question', 'read_file', 'list_dir', 'grep', 'glob'].includes(exec.name)) return decision
    return { kind: 'ask', reason: 'DSH 请求执行 ' + exec.name + '\n' + JSON.stringify(exec.arguments).slice(0, 1800) }
  }, { prepend: true })
  // Run only after DSH has accepted the execution policy and any user approval.
  // Wait for a durable before-image before allowing a native edit to start.
  if (!managed) ctx.on('tools/execute', async (exec, next) => {
    const run = owner(exec.agent)
    if (!run || !['write', 'edit', 'apply_patch'].includes(exec.name)) return next()
    const key = randomUUID()
    const cwd = await ctx.workingDirectory.ensure(exec.agent, exec.signal)
    try {
      await new Promise((resolve, reject) => {
        const close = value => {
          if (!questions.delete(key)) return
          exec.signal.removeEventListener('abort', abort)
          if (value?.ok) resolve()
          else reject(new Error(value?.error || '未能确认文件记录。'))
        }
        const abort = () => close()
        questions.set(key, { run, close })
        if (exec.signal.aborted) return abort()
        exec.signal.addEventListener('abort', abort, { once: true })
        notify(run, 'files/begin', { key, cwd, name: exec.name, path: exec.arguments.file_path,
          patch: exec.name === 'apply_patch' ? exec.arguments.input : undefined })
      })
      return await next()
    } finally {
      notify(run, 'files/end', {key})
    }
  })
  registerModelBridge(ctx, managed, owner, notify)
  // Keep the parent lease until its own child activations have settled. A
  // subsequent activation of the same session must not receive stale controls.
  ctx.on('subagent/start', info => {
    const run = owner(ctx.agents.get(info.parentSessionId))
    if (!run) return
    run.children.set(info.id, info.runId)
    const agent = ctx.agents.get(info.id)
    const name = agent ? ctx.subagents.namesOf(agent).self : info.id
    notify(run, 'child/state', { agent_id: info.id, activation: info.runId, status: 'running',
      name, local: info.local })
    if (run.cancelled) ctx.subagents.interrupt(info.id, {kind: 'user'})
  })
  ctx.on('subagent/end', info => {
    const run = owner(ctx.agents.get(info.parentSessionId))
    if (!run || run.children.get(info.id) !== info.runId) return
    run.children.delete(info.id)
    const status = {completed: 'completed', aborted: 'interrupted', 'max-tokens': 'incomplete'}[info.stopReason] || 'failed'
    notify(run, 'child/state', { agent_id: info.id, activation: info.runId, status,
      output: textOf({content: info.lastAssistantMessage || []}), reason: info.stopReason })
    queueMicrotask(() => finish(run))
  })
  ctx.on('agent/status', ({ agent, status }) => {
    const run = runs.get(agent.id)
    if (!run) return
    run.agent = agent
    if (status === 'running') run.reason = undefined
    if (status === 'idle') queueMicrotask(() => finish(run))
  })
  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    const run = runs.get(agent.id)
    if (!run) return
    if (frame.type === 'start') return notify(run, 'request/start', { attempt: frame.attemptId })
    if (frame.type === 'end' && frame.outcome?.kind === 'abandoned')
      return notify(run, 'request/abandoned', { attempt: frame.attemptId })
    if (frame.type !== 'chunk') return
    const chunk = frame.chunk
    if (['text-delta', 'reasoning-delta'].includes(chunk.type)) {
      notify(run, 'delta', { attempt: frame.attemptId, index: frame.index, kind: chunk.type, text: chunk.text })
    }
  })
  ctx.on('session/event', (session, event) => {
    const run = runs.get(session.id)
    const { type, data, seq } = event
    if (!run) {
      const parent = owner(ctx.agents.get(session.id))
      if (!parent || !parent.children.has(session.id)) return
      if ((type === 'assistant/message' || type === 'assistant/attempt') && data.usage)
        notify(parent, 'child/usage', { child: session.id, seq, usage: data.usage })
      // On interrupt DSH can retain an inbox for later continuation. The
      // current turn has ended even if the activation stays resident.
      if (type === 'turn/end' && data.reason?.kind === 'aborted') {
        const activation = parent.children.get(session.id)
        parent.children.delete(session.id)
        notify(parent, 'child/state', { agent_id: session.id, activation, status: 'interrupted' })
        queueMicrotask(() => finish(parent))
      }
      if (type === 'assistant/message' || (type === 'user/message'
          && ['user', 'agent-message'].includes(data.source?.kind))) {
        const message = data.message || data
        const text = Array.isArray(message.content) ? textOf(message) : ''
        if (text && !message.context) notify(parent, 'child/state', { agent_id: session.id,
          activation: parent.children.get(session.id), role: message.role, text, message_seq: seq })
      }
      return
    }
    if (type === 'turn/end') {
      run.reason = data.reason
      queueMicrotask(() => finish(run))
    } else if (type === 'llm/retry') {
      notify(run, type, { seq, retry: data.retry, delay: data.delayMs })
    } else if (type === 'assistant/message') {
      notify(run, type, { seq, text: textOf(data.message), usage: data.usage, interrupted: !!data.interrupted })
    } else if (type === 'assistant/attempt') {
      notify(run, type, { seq, usage: data.usage, interrupted: true })
    } else if (type === 'tool/call') {
      notify(run, type, { seq, id: data.callId, name: data.name, args: data.arguments })
    } else if (type === 'tool/result') {
      notify(run, type, { seq, id: data.message.toolCallId, result: textOf(data.message), failed: !!data.message.isError })
    }
  })
  for (const type of ['approval/request', 'user-questions/request']) {
    ctx.on(type, (req, next) => {
      const run = owner(req.agent)
      if (!run) return next()
      const key = randomUUID()
      return new Promise(resolve => {
        const close = value => {
          if (!questions.delete(key)) return
          req.signal?.removeEventListener('abort', abort)
          resolve(value ?? (type === 'approval/request' ? 'cancelled' : { answers: [] }))
        }
        const abort = () => { close(); notify(run, 'withdraw', { key }) }
        questions.set(key, { run, close })
        if (req.signal?.aborted) return abort()
        req.signal?.addEventListener('abort', abort, { once: true })
        notify(run, type, { key, tool: req.toolName, callId: req.callId || req.wait?.callId,
          reason: req.displayReason?.zh || req.reason, questions: req.questions })
      })
    }, { prepend: true })
  }
}

function textOf(message) {
  return message.content.filter(x => x.type === 'text').map(x => x.text).join('')
}

async function dispatch(p) {
  if (p.action === 'init') return boot(p)
  if (p.action === 'shutdown') {
    await app?.shutdown.shutdown(0)
    process.exit(0)
  }
  if (!controller) throw new Error('DSH 未就绪')
  if (p.action === 'check') {
    for (const method of ['create', 'selectModel', 'prompt', 'cancel', 'follow']) {
      if (typeof controller[method] !== 'function') throw new Error('缺少原生 DSH 接口 ' + method)
    }
    if (typeof app.ctx.subagents?.namesOf !== 'function' || typeof app.ctx.llm?.stream !== 'function' || typeof app.ctx.workingDirectory?.ensure !== 'function'
        || typeof app.ctx.subagents?.prompt !== 'function' || typeof app.ctx.subagents?.interrupt !== 'function')
      throw new Error('DSH 模型或工作目录接口不兼容。')
    if (!app.ctx.pluginManager) throw new Error('DSH 插件管理器未就绪')
    if (app.ctx.get('coworkClient')?.protocol !== 1) throw new Error('DSH 未加载 Cowork 插件管理扩展。')
    const bundles = await app.ctx.pluginManager.listBundles()
    if (!Array.isArray(bundles) || !bundles.length) throw new Error('DSH 插件清单不可用。')
    const invalid = bundles.filter(b => b.enabled && (b.error || b.availability === 'missing'))
    if (invalid.length) throw new Error('DSH 插件未能加载：' + invalid.map(b => b.name).join('、'))
    return { ready: true, bundles: bundles.map(bundle => bundle.name),
      enabled: bundles.filter(b => b.enabled).map(b => b.name) }
  }
  if (p.action === 'client') return ui
  if (p.action === 'plugins') {
    // Public inventory only. Keep source URLs, install targets and raw diagnostics inside DSH.
    const localize = value => [value, value?.['zh-CN'], value?.zh, value?.en].find(v => typeof v === 'string' && v) || ''
    const bundles = await app.ctx.pluginManager.listBundles()
    return bundles.filter(b => b.enabled || b.installed || b.availability === 'installation').map(b => {
      const title = localize(b.meta?.title)
      const base = b.name === '@deepseek-ai/dsh-base' && (!title || title === b.name)
      return {
        name: b.name, version: localize(b.version),
        title: base ? 'DSH 基础功能' : title || b.name,
        description: base ? '提供会话、工具和子智能体等内置功能。' : localize(b.meta?.description) || localize(b.description),
        state: b.error || b.availability === 'missing' ? 'unavailable' : b.enabled ? 'enabled' : 'disabled',
      }
    })
  }
  if (p.action === 'open') {
    const provider = managed ? selectManaged(p) : p.provider
    const sessionId = p.session || (await controller.create({ cwd: p.cwd })).sessionId
    if (runs.has(sessionId)) throw new Error('此 DSH 会话仍在运行')
    const selection = await controller.selectModel({ sessionId, provider, model: p.model,
      ...(p.effort ? { reasoningEffort: p.effort } : {}) })
    if (p.effort && selection?.selected?.reasoningEffort !== p.effort)
      throw new Error('DSH 未确认所选推理深度，请重新选择。')
    return { sessionId }
  }
  if (p.action === 'prompt') {
    if (runs.has(p.session)) throw new Error('此 DSH 会话已有运行中的任务')
    runs.set(p.session, { session: p.session, id: p.run, pending: 0, children: new Map(), fullAccess: p.fullAccess === true })
  }
  const run = runs.get(p.session)
  // Teardown is idempotent. A late cancellation must never reach a newer run.
  if (p.action === 'settle' && run?.id !== p.run) return { stopped: true }
  if (!run || run.id !== p.run) throw new Error('DSH 任务已结束或标识不匹配')
  if (p.action === 'model/frame') { acceptFrame(run, p); return {} }
  if (p.action === 'respond') {
    const reply = questions.get(p.key)
    if (reply?.run !== run) throw new Error('DSH 提问已失效')
    reply.close(p.value)
    return {}
  }
  if (p.action === 'child') {
    if (run.cancelled || !p.activation || run.children.get(p.child) !== p.activation)
      throw new Error('该子任务已结束，请刷新任务详情。')
    if (p.operation === 'interrupt') {
      app.ctx.subagents.interrupt(p.child, {kind: 'user'})
      return {accepted: true}
    }
    if (p.operation !== 'send' || !p.request || !p.text?.trim()) throw new Error('请输入子任务补充内容。')
    return await app.ctx.subagents.prompt({ childSessionId: p.child, requestId: p.request,
      delivery: 'steer', content: [{type: 'text', text: p.text}] }, new AbortController().signal)
  }
  if (p.action === 'cancel' || p.action === 'settle') {
    run.cancelled = true
    for (const id of run.children.keys()) app.ctx.subagents.interrupt(id, {kind: 'user'})
    run.agent?.cancel({ kind: 'user' })
    if (p.action === 'settle') {
      if (runs.get(p.session) === run) await new Promise(resolve => { run.settled = resolve; finish(run) })
      return { stopped: true }
    }
    return {}
  }
  if (!['prompt', 'steer'].includes(p.action) || run.cancelled) throw new Error('DSH 任务不能接收新消息')
  run.pending++
  try {
    const result = await controller.prompt({ sessionId: p.session, requestId: p.request,
      content: p.content, mode: p.action === 'prompt' ? 'queue' : 'steer' }, new AbortController().signal)
    if (run.cancelled) run.agent?.cancel({ kind: 'user' })
    return result
  } catch (err) {
    if (p.action === 'prompt' && !run.agent) {
      runs.delete(run.session)
      run.settled?.()
    }
    throw err
  } finally {
    run.pending--
    queueMicrotask(() => finish(run))
  }
}

const input = createInterface({ input: process.stdin, crlfDelay: Infinity })
input.on('line', line => {
  const p = JSON.parse(line)
  dispatch(p).then(value => send({ id: p.id, value }), err => send({ id: p.id, error: errorText(err) }))
})
input.on('close', () => {
  const deadline = setTimeout(() => process.exit(1), 3000)
  deadline.unref()
  void dispatch({ action: 'shutdown' })
})
