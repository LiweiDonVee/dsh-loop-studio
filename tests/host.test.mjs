import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createLoopHost } from '../src/host.mjs'
import { createPolicyStore } from '../src/store.mjs'
import { createRoutingJournal } from '../src/routing-journal.mjs'
import { createStarterExecutionPlan } from '../src/plan.mjs'

const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const selection = value => ({ provider: value.provider, model: value.model, ...(value.reasoningEffort === undefined ? {} : { reasoningEffort: value.reasoningEffort }) })
class Scope {
  listeners = new Map()
  on(name, fn, options) {
    const list = this.listeners.get(name) ?? []
    if (options?.prepend) list.unshift(fn); else list.push(fn)
    this.listeners.set(name, list)
    return () => { const index = list.indexOf(fn); if (index >= 0) list.splice(index, 1) }
  }
  emit(name, ...args) { for (const fn of this.listeners.get(name)?.slice() ?? []) fn(...args) }
  async waterfall(name, args, initial) {
    const list = [...this.listeners.get(name) ?? []]
    const next = async index => index < list.length ? list[index](...args, () => next(index + 1)) : initial
    return next(0)
  }
}
class ReactLoopAgent {
  constructor(root, id) {
    this.id = id; this.ctx = new Scope(); this.status = 'idle'
    this.options = { provider: 'fixture', model: 'baseline', maxTokens: 512 }
    this.records = []; this.pending = null; this.lastUsed = null
    this.preparedRequest = false
    this.session = { id, header: { id, agentPreset: 'standard' }, snapshotEvents: () => this.records,
      requestHeader: () => this.header, append: (type, data) => {
        if (this.publishing) throw new Error('session append cannot reenter')
        const event = { type, data: structuredClone(data), seq: this.records.length, time: Date.now() }
        this.records.push(event)
        if (type === 'model/selection') this.pending = selection(data)
        if (type === 'request/header') {
          this.header = structuredClone(data.header); this.lastUsed = selection(data.header.config)
          if (equal(this.pending, this.lastUsed)) this.pending = null
        }
        this.publishing = true
        try { root.emit('session/event', this.session, event); this.ctx.emit('session/event', this.session, event) }
        finally { this.publishing = false }
        return event
      } }
    this.model = { current: () => structuredClone(this.pending ?? this.lastUsed ?? selection(this.options)),
      select: value => { if (!equal(this.pending ?? this.lastUsed, selection(value))) this.session.append('model/selection', selection(value)) } }
  }
}
const first = { provider: 'fixture', model: 'first', maxTokens: 111 }
const continuation = { provider: 'fixture', model: 'continuation', maxTokens: 222 }
async function fixture(t, options = {}) {
  const ctx = new Scope(), home = await mkdtemp(join(tmpdir(), 'loop-rc1-unit-'))
  const agents = new Map(['one', 'two'].map(id => [id, new ReactLoopAgent(ctx, id)]))
  if (options.defaultCap) for (const agent of agents.values()) {
    delete agent.options.maxTokens
    agent.session.append('request/header', { reason: 'change', header: { config: { provider: 'fixture', model: 'baseline', maxTokens: 256 }, tools: [] } })
  }
  ctx.agents = { list: () => [...agents.values()], get: id => agents.get(id) }
  ctx.connection = { browserPeer: { principal: { kind: 'owner' } } }
  ctx.llm = { listProviders: () => [{ id: 'fixture' }], listModels: async () => [{ id: 'first', name: 'First' }], resolveModelInfo: async () => ({}) }
  const services = { agentLoop: {}, agentPresets: { inspectCompositions: () => [{ id: 'standard' }], compositionInventory: async () => [{ id: 'standard', isDefault: true, rows: [] }] } }
  ctx.get = name => services[name]
  ctx.typertGateway = { stream: async request => (async function* () {
    assert.equal(request.peer, ctx.connection.browserPeer)
    const agent = agents.get(request.args.request.address.sessionId)
    yield { type: 'snapshot', header: agent.session.header, records: agent.records.map(event => ({ type: 'event', event })), cursor: agent.records.length - 1, hasMore: false }
  })() }
  const store = await createPolicyStore({ home }), journal = options.journal ?? createRoutingJournal({ home })
  const host = await createLoopHost(ctx, { store, journal, structures: options.structures })
  t.after(async () => { await host.close(); await rm(home, { recursive: true, force: true }) })
  let revision = 0
  const save = async (routes, enabled = true, extra = {}) => {
    const value = await host.savePolicy({ sessionId: 'one', scope: 'session', expectedRevision: revision, policy: { enabled, routes }, ...extra })
    revision = value.revision
  }
  return { ctx, agents, host, home, journal, save, store }
}
async function prepare(agent, turn, step, { claimed = true } = {}) {
  if (step === 1) agent.session.append('turn/start', { turn })
  if (claimed) agent.ctx.emit('agent/inbox/claimed', { agent, turn, message: { id: 'fixture' } })
  const fixed = agent.model.current(), signal = new AbortController().signal
  await agent.ctx.waterfall('system-prompt/assemble', [{}, { agent, signal, modelSelection: fixed }], { variables: { ...fixed }, sections: [] })
  await agent.ctx.waterfall('agent/pre-step', [{ agent, turn, step, signal, modelSelection: fixed }], { kind: 'enter', messages: [{}] })
  agent.session.append('step/start', { turn, step })
  return async () => {
    const controls = agent.preparedRequest ? agent.header?.config : agent.options
    const config = await agent.ctx.waterfall('agent/request', [{ agent, turn, step, signal }], { ...controls, ...fixed })
    assert.deepEqual(selection(config), fixed)
    const header = agent.adapterDefaultCap && config.maxTokens === undefined
      ? { config: { ...config, maxTokens: agent.adapterDefaultCap }, tools: [], adapterDefaults: { maxTokens: true } }
      : { config, tools: [] }
    agent.session.append('request/header', { reason: 'change', header })
    agent.preparedRequest = true
    return config
  }
}
test('rc.1 first and empty-inbox continuation use durable selection without affecting other agents', async t => {
  const { host, agents, save } = await fixture(t), agent = agents.get('one')
  await save({ 'host.first': first, 'host.continuation': continuation })
  assert.deepEqual(await (await prepare(agent, 1, 1))(), first)
  agent.ctx.emit('tools/result', {})
  agent.session.append('step/end', { turn: 1, step: 1 })
  assert.deepEqual(await (await prepare(agent, 1, 2, { claimed: false }))(), continuation)
  assert.equal(agents.get('two').model.current().model, 'baseline')
  assert.equal((await host.inspect('one')).routingCapability, 'supported')
})
test('same-step retry keeps its identity and cap after a policy edit', async t => {
  const { agents, save } = await fixture(t), agent = agents.get('one')
  await save({ 'host.first': first, 'host.continuation': continuation })
  const request = await prepare(agent, 1, 1)
  await save({ 'host.first': { ...first, model: 'edited', maxTokens: 333 }, 'host.continuation': continuation })
  assert.deepEqual(await request(), first)
  assert.deepEqual(await request(), first)
})
test('session disable restores the original user selection', async t => {
  const { agents, save } = await fixture(t), agent = agents.get('one')
  await save({ 'host.first': first, 'host.continuation': continuation })
  await (await prepare(agent, 1, 1))()
  await save({}, false)
  assert.equal(agent.model.current().model, 'baseline')
})
test('active unload preserves the captured request and restores future model and cap', async t => {
  const { agents, save, host } = await fixture(t), agent = agents.get('one')
  await save({ 'host.first': first, 'host.continuation': continuation })
  const request = await prepare(agent, 1, 1)
  await host.close()
  assert.equal(agent.model.current().model, 'baseline')
  assert.deepEqual(await request(), first)
  agent.session.append('step/end', { turn: 1, step: 1 })
  assert.deepEqual(await (await prepare(agent, 1, 2))(), { provider: 'fixture', model: 'baseline', maxTokens: 512 })
})
test('an external pending selection survives unload', async t => {
  const { agents, save, host } = await fixture(t), agent = agents.get('one')
  await save({ 'host.first': first })
  agent.model.select({ provider: 'fixture', model: 'user-choice' })
  await host.close()
  assert.equal(agent.model.current().model, 'user-choice')
})
test('adapter-default cleanup header releases the final request listener after unload', async t => {
  const { agents, save, host } = await fixture(t, { defaultCap: true }), agent = agents.get('one')
  agent.adapterDefaultCap = 1024
  await save({ 'host.first': { provider: 'fixture', model: 'baseline', maxTokens: 111 } })
  const request = await prepare(agent, 1, 1)
  await host.close(); await request()
  agent.session.append('step/end', { turn: 1, step: 1 })
  await (await prepare(agent, 1, 2))()
  assert.equal(agent.ctx.listeners.get('agent/request').length, 0)
})
test('cold cap-only routing restores adapter default after policy disable', async t => {
  const { agents, save } = await fixture(t, { defaultCap: true }), agent = agents.get('one')
  const cap = { provider: 'fixture', model: 'baseline', maxTokens: 111 }
  await save({ 'host.first': cap, 'host.continuation': cap })
  assert.equal((await (await prepare(agent, 1, 1))()).maxTokens, 111)
  agent.session.append('step/end', { turn: 1, step: 1 })
  await save({}, false)
  assert.equal((await (await prepare(agent, 1, 2))()).maxTokens, undefined)
})
test('journal I/O failure rejects policy refresh and the next step', async t => {
  const { agents, save } = await fixture(t, { journal: { read: () => null, write() { throw new Error('journal fixture failure') }, clear() {} } })
  await assert.rejects(save({ 'host.first': first }), /journal fixture failure/)
  await assert.rejects(prepare(agents.get('one'), 1, 1), /journal fixture failure/)
})
test('unknown Model drivers remain observe-only', async t => {
  const { ctx, agents, host } = await fixture(t)
  const agent = agents.get('one'); ctx.emit('agent/disposed', { agent }); agent.model = undefined; ctx.emit('agent/created', { agent })
  assert.equal((await host.inspect('one')).routingCapability, 'unknown-driver')
  host.registerParticipant({ id: 'writer', nodes: [{ id: 'render', label: 'Writer', kind: 'model', control: 'route' }] })
  const routes = await host.inspectRoutes('one')
  assert.equal(routes.routingCapability, 'unknown-driver')
  assert.equal(routes.stages.find(node => node.id === 'host.first').control, 'observe')
  assert.equal(routes.stages.find(node => node.id === 'writer.render').control, 'route')
  await assert.rejects(host.savePolicy({ sessionId: 'one', scope: 'session', expectedRevision: 0, policy: { enabled: true, routes: { 'host.first': first } } }), { code: 'unsupported-node' })
})
test('participant routes are namespaced and raw bodies never enter trace metadata', async t => {
  const { host } = await fixture(t)
  const dispose = host.registerParticipant({ id: 'writer', nodes: [{ id: 'render', label: 'Writer', kind: 'model', control: 'route' }] })
  host.recordTrace({ sessionId: 'one', nodeId: 'writer.render', provider: 'fixture', model: 'writer', text: 'PRIVATE_BODY' })
  const detail = await host.inspect('one')
  assert.equal(detail.graph.nodes.find(node => node.id === 'writer.render').control, 'route')
  assert.ok(!JSON.stringify(detail.trace).includes('PRIVATE_BODY'))
  dispose()
})

test('structure operations authorize the current session before reaching the editor', async t => {
  let calls = 0
  const { ctx, host } = await fixture(t, { structures: { listStructures() { calls++; return { drafts: [] } } } })
  assert.deepEqual(await host.listStructures({ sessionId: 'one' }), { drafts: [] })
  ctx.typertGateway.stream = async () => { throw Object.assign(new Error('denied'), { code: 'gateway/forbidden' }) }
  await assert.rejects(host.listStructures({ sessionId: 'two' }), { code: 'gateway/forbidden' })
  assert.equal(calls, 1)
})

test('a bound publication changes live graph and trace IDs without taking over independent participant routes', async t => {
  const { ctx, agents, host, save } = await fixture(t)
  const agent = agents.get('one'), presetId = 'loop-studio.fixture'
  const execution = createStarterExecutionPlan()
  execution.nodes[0].route = { provider: 'fixture', model: 'published' }
  execution.nodes[0].instruction = 'PRIVATE_PLAN_INSTRUCTION'
  const marker = { publication: { presetId, version: 1 }, execution }
  ctx.get('agentPresets').serviceFor = candidate => candidate === agent ? marker : undefined
  ctx.get('agentPresets').compositionInventory = async () => [{ id: presetId, rows: [] }]
  const dispose = host.registerParticipant({ id: 'writer', nodes: [{ id: 'render', label: 'Writer', kind: 'model', control: 'route' }] })
  agent.session.append('agent-preset/selected', { agentPreset: presetId })
  await Promise.resolve()
  const route = { provider: 'fixture', model: 'writer' }
  await save({ 'host.first': first, 'writer.render': route })
  assert.equal(agent.model.current().model, 'baseline')
  assert.deepEqual(host.resolveRoute({ sessionId: 'one', nodeId: 'writer.render' }), route)
  agent.session.append('turn/start', { turn: 1 })
  const detail = await host.inspect('one')
  assert.deepEqual(detail.executionPublication, { presetId, version: 1, mode: 'graph' })
  assert.equal(detail.graph.entryNodeId, 'host.execution.model')
  assert.equal(detail.graph.nodes.find(node => node.id === 'writer.render').control, 'route')
  assert.deepEqual(detail.graph.nodes[0].configuredRoute, execution.nodes[0].route)
  assert.equal(detail.trace.find(item => item.type === 'turn/start').nodeId, detail.graph.entryNodeId)
  assert.equal(detail.trace.find(item => item.type === 'turn/start').graphId, detail.graph.id)
  assert.doesNotMatch(JSON.stringify(detail), /PRIVATE_PLAN_INSTRUCTION/u)
  const routes = await host.inspectRoutes('one')
  assert.deepEqual(routes.stages, detail.graph.nodes.filter(node => node.kind === 'model'))
  assert.equal(routes.stages.find(node => node.id === 'host.execution.model').control, 'observe')
  assert.equal(routes.stages.find(node => node.id === 'writer.render').control, 'route')
  await save({ 'writer.render': route })
  dispose()
})

test('the route DTO preserves model stages and excludes composition, graph and trace payloads', async t => {
  const { ctx, agents, host } = await fixture(t)
  ctx.get('agentPresets').compositionInventory = async () => [{ id: 'standard', name: 'Standard', isDefault: true,
    rows: [{ entryId: 'fixture', moduleName: 'fixture', config: { prompt: 'PRIVATE_COMPOSITION' } }] }]
  ctx.llm.resolveModelInfo = async () => ({ reasoning: { efforts: [{ id: 'high', name: 'High', description: 'Think' }], defaultEffort: 'high' } })
  agents.get('one').session.append('turn/start', { turn: 1 })
  const full = await host.inspect('one'), routes = await host.inspectRoutes('one')
  assert.deepEqual(Object.keys(routes).sort(), ['schemaVersion', 'revision', 'selectedPresetId', 'presetName', 'stages', 'policies', 'effectivePolicy', 'models', 'routingCapability'].sort())
  assert.equal(routes.schemaVersion, 1)
  assert.equal(routes.presetName, 'Standard')
  assert.deepEqual(routes.stages, full.graph.nodes.filter(node => node.kind === 'model'))
  for (const key of ['revision', 'selectedPresetId', 'policies', 'effectivePolicy', 'models', 'routingCapability']) assert.deepEqual(routes[key], full[key])
  assert.doesNotMatch(JSON.stringify(routes), /PRIVATE_COMPOSITION|turn\/start/u)
})

test('repeated observation authorizes a minimal history window without reading settings or catalogs', async t => {
  const { ctx, agents, host, store } = await fixture(t)
  const budgets = [], stream = ctx.typertGateway.stream
  ctx.typertGateway.stream = request => { budgets.push(request.args.request.maxMessages); return stream(request) }
  agents.get('one').session.append('turn/start', { turn: 1 })
  const full = await host.inspect('one')
  ctx.get('agentPresets').compositionInventory = () => { assert.fail('observe must not read compositions') }
  ctx.llm.listProviders = () => { assert.fail('observe must not read models') }
  store.read = () => { assert.fail('observe must not read settings') }
  for (let i = 0; i < 3; i++) assert.deepEqual(await host.observe('one'), { trace: full.trace, running: false })
  agents.get('one').status = 'running'
  assert.equal((await host.observe('one')).running, true)
  assert.deepEqual(budgets, [100, 1, 1, 1, 1])
  ctx.typertGateway.stream = async () => { throw Object.assign(new Error('denied'), { code: 'gateway/forbidden' }) }
  await assert.rejects(host.observe('one'), { code: 'gateway/forbidden' })
  await assert.rejects(host.inspectRoutes('one'), { code: 'gateway/forbidden' })
})

test('route inspection never imports historical trace while a full inspection seeds it', async t => {
  const { ctx, agents, host } = await fixture(t)
  const agent = agents.get('one')
  ctx.emit('agent/disposed', { agent })
  agent.records.push({ type: 'turn/start', data: { turn: 1 }, seq: 0, time: Date.now() })
  await host.inspectRoutes('one')
  assert.deepEqual((await host.observe('one')).trace, [])
  const full = await host.inspect('one')
  assert.equal(full.trace.length, 1)
  assert.deepEqual((await host.observe('one')).trace, full.trace)
})

test('model catalogs are single-flight, reused across views, and invalidated by the native adapter event', async t => {
  const { ctx, host } = await fixture(t)
  let providers = 0, models = 0, metadata = 0, release
  const gate = new Promise(resolve => { release = resolve })
  ctx.llm.listProviders = () => { providers++; return [{ id: 'fixture' }] }
  ctx.llm.listModels = async () => { models++; await gate; return [{ id: 'first', name: 'First' }] }
  ctx.llm.resolveModelInfo = async () => { metadata++; return {} }
  const firstRead = host.inspectRoutes('one'), secondRead = host.inspectRoutes('two')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(models, 1)
  release()
  await Promise.all([firstRead, secondRead])
  await host.inspect('one')
  assert.deepEqual([providers, models, metadata], [1, 1, 1])
  const events = []
  host.subscribe('one', event => events.push(event))
  ctx.emit('llm/adapters-updated')
  await host.inspectRoutes('one')
  assert.deepEqual([providers, models, metadata], [2, 2, 2])
  assert.deepEqual(events.map(event => event.reason), ['configuration'])
})

test('route inspection uses a live preset selection made while inventory is loading', async t => {
  const { ctx, agents, host } = await fixture(t)
  let release
  ctx.get('agentPresets').compositionInventory = () => new Promise(resolve => { release = resolve })
  const pending = host.inspectRoutes('one')
  await new Promise(resolve => setImmediate(resolve))
  agents.get('one').session.append('agent-preset/selected', { agentPreset: 'new-preset' })
  release([{ id: 'standard' }, { id: 'new-preset', name: 'New preset' }])
  const detail = await pending
  assert.equal(detail.selectedPresetId, 'new-preset')
  assert.equal(detail.presetName, 'New preset')
})

test('expectedPresetId rejects stale save and reset drafts without changing revision or policies', async t => {
  const { host, agents, store } = await fixture(t)
  agents.get('one').session.append('agent-preset/selected', { agentPreset: 'other' })
  const input = { sessionId: 'one', scope: 'session', expectedRevision: 0, expectedPresetId: 'standard' }
  await assert.rejects(host.savePolicy({ ...input, policy: { enabled: true, routes: {} } }), { code: 'revision-conflict', status: 409 })
  await assert.rejects(host.resetPolicy(input), { code: 'revision-conflict', status: 409 })
  assert.deepEqual(store.read({ sessionId: 'one' }), { revision: 0, policies: { session: null, preset: null } })
  assert.deepEqual(await host.savePolicy({ ...input, expectedPresetId: 'other', policy: { enabled: false, routes: {} } }), { revision: 1 })
})

test('a guarded preset policy rejects a selection change during scope validation', async t => {
  const { ctx, host, agents, store } = await fixture(t)
  let release
  ctx.get('agentPresets').compositionInventory = () => new Promise(resolve => { release = resolve })
  const pending = host.savePolicy({ sessionId: 'one', scope: 'preset', presetId: 'standard', expectedRevision: 0,
    expectedPresetId: 'standard', policy: { enabled: false, routes: {} } })
  await new Promise(resolve => setImmediate(resolve))
  agents.get('one').session.append('agent-preset/selected', { agentPreset: 'other' })
  release([{ id: 'standard' }, { id: 'other' }])
  await assert.rejects(pending, { code: 'revision-conflict', status: 409 })
  assert.equal(store.read().revision, 0)
})

test('null preset guards match unassigned sessions and reject a later native selection', async t => {
  const { ctx, host, agents } = await fixture(t)
  const agent = agents.get('one')
  ctx.emit('agent/disposed', { agent })
  delete agent.session.header.agentPreset
  ctx.get('agentPresets').inspectCompositions = () => []
  ctx.get('agentPresets').compositionInventory = async () => []
  ctx.emit('agent/created', { agent })
  assert.equal((await host.inspectRoutes('one')).selectedPresetId, null)
  const input = { sessionId: 'one', scope: 'session', expectedPresetId: null, expectedRevision: 0 }
  await host.savePolicy({ ...input, policy: { enabled: false, routes: {} } })
  agent.session.append('agent-preset/selected', { agentPreset: 'other' })
  await assert.rejects(host.resetPolicy({ ...input, expectedRevision: 1 }), { code: 'revision-conflict', status: 409 })
})

test('host notifications classify trace traffic separately from routing configuration', async t => {
  const { ctx, host, agents, save } = await fixture(t)
  const events = []
  host.subscribe('one', event => events.push(event.reason))
  const dispose = host.registerParticipant({ id: 'writer', nodes: [{ id: 'render', label: 'Writer', kind: 'model', control: 'route' }] })
  host.recordTrace({ sessionId: 'one', nodeId: 'writer.render', status: 'completed' })
  agents.get('one').session.append('turn/start', { turn: 1 })
  ctx.emit('agent/status', { agent: agents.get('one') })
  await save({}, false)
  dispose()
  assert.deepEqual(events, ['configuration', 'trace', 'trace', 'trace', 'configuration', 'configuration'])
})
