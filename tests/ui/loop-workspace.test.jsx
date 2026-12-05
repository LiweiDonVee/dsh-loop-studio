import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LoopWorkspace } from '../../src/LoopWorkspace.jsx'
import { createLoopApi } from '../../src/api.js'
import { apply, TAB_ID, TAB_KIND } from '../../src/client.jsx'

vi.mock('../../src/styles.css', () => ({ default: '.dsh-loop-workspace{}' }))

function snapshot(sessionId = 'a', changes = {}) {
  return {
    revision: 7,
    selectedPresetId: 'standard',
    presets: [{ id: 'standard', name: 'Standard' }],
    composition: [{ entryId: 'agent', moduleName: 'Native agent', enabled: true }],
    graph: {
      schemaVersion: 1, id: 'host-loop-v1',
      nodes: [
        { id: 'host.prepare', label: '准备上下文', kind: 'program', control: 'observe', source: 'host' },
        { id: 'host.first', label: '首个模型请求', kind: 'model', control: 'route', source: 'host' },
        { id: 'host.tools', label: '工具执行', kind: 'tool', control: 'observe', source: 'host' },
        { id: 'host.continuation', label: '后续模型请求', kind: 'model', control: 'route', source: 'host' },
        { id: 'host.finish', label: '回合结束', kind: 'program', control: 'observe', source: 'host' },
      ],
      edges: [
        { id: 'prepare-first', from: 'host.prepare', to: 'host.first' },
        { id: 'first-tools', from: 'host.first', to: 'host.tools', label: '调用工具' },
        { id: 'tools-next', from: 'host.tools', to: 'host.continuation' },
        { id: 'next-tools', from: 'host.continuation', to: 'host.tools', label: '继续调用' },
        { id: 'first-finish', from: 'host.first', to: 'host.finish', label: '直接完成' },
        { id: 'next-finish', from: 'host.continuation', to: 'host.finish', label: '完成' },
      ],
    },
    policies: { session: null, preset: null },
    effectivePolicy: { enabled: false, routes: {} },
    models: [
      { provider: 'cloud', id: 'fast', name: 'Fast' },
      { provider: 'local', id: 'quality', name: 'Quality', reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] } },
    ],
    trace: [{ id: `${sessionId}-request`, type: 'assistant/message', nodeId: 'host.first', timestamp: 1720000000000, step: 1, provider: 'cloud', model: 'fast', status: 'completed', tokens: { inputTokens: 120, outputTokens: 30 } }],
    running: false,
    routingCapability: 'supported',
    diagnostics: [],
    ...changes,
  }
}

const modelValue = (provider, model) => JSON.stringify([provider, model])
const chooseModel = (provider, model) => fireEvent.change(screen.getByLabelText('模型'), { target: { value: modelValue(provider, model) } })

function createClient(initial = snapshot(), autoConnect = true) {
  let current = initial
  const listeners = new Map()
  const disposers = []
  return {
    listeners, disposers,
    inspect: vi.fn(async () => current),
    savePolicy: vi.fn(async (_id, input) => {
      current = { ...current, revision: current.revision + 1, policies: { ...current.policies, [input.scope]: input.policy }, effectivePolicy: input.policy }
      return { revision: current.revision }
    }),
    resetPolicy: vi.fn(async (_id, input) => {
      const policies = { ...current.policies, [input.scope]: null }
      current = { ...current, revision: current.revision + 1, policies, effectivePolicy: policies.session ?? policies.preset ?? { enabled: false, routes: {} } }
      return { revision: current.revision }
    }),
    subscribe: vi.fn((id, callback) => {
      listeners.set(id, callback)
      const dispose = vi.fn(() => listeners.delete(id))
      disposers.push(dispose)
      if (autoConnect) queueMicrotask(() => callback({ type: 'connected', sessionId: id }))
      return dispose
    }),
  }
}

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('native Loop Studio workspace', () => {
  it('opens the real stage list, searches grouped models, and keeps the selected draft across views and scopes', async () => {
    const preset = { enabled: true, routes: { 'host.continuation': { provider: 'cloud', model: 'fast' } } }
    const client = createClient(snapshot('a', { policies: { session: null, preset }, effectivePolicy: preset }))
    render(<LoopWorkspace sessionId="a" client={client} />)
    const first = await screen.findByRole('button', { name: '首个模型请求' })
    expect(screen.getByRole('tab', { name: '阶段模型' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByRole('button', { name: '工具执行' })).toBeNull()
    expect(within(first).getByText('默认')).toBeVisible()
    expect(within(screen.getByRole('button', { name: '后续模型请求' })).getByText('预设')).toBeVisible()
    expect(screen.getByLabelText('模型').querySelectorAll('optgroup')).toHaveLength(2)
    fireEvent.change(screen.getByLabelText('搜索模型'), { target: { value: 'QUALITY' } })
    expect(screen.queryByRole('option', { name: 'Fast · fast' })).toBeNull()
    expect(screen.getByRole('option', { name: 'Quality · quality' })).toBeVisible()
    chooseModel('local', 'quality')
    fireEvent.change(screen.getByLabelText('推理强度'), { target: { value: 'high' } })
    fireEvent.click(screen.getByRole('tab', { name: '执行流程' }))
    expect(screen.getByRole('button', { name: '首个模型请求' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByLabelText('推理强度')).toHaveValue('high')
    fireEvent.click(screen.getByRole('tab', { name: '阶段模型' }))
    expect(within(screen.getByRole('button', { name: '首个模型请求' })).getByText('草稿 · local / quality')).toBeVisible()
    fireEvent.change(screen.getByLabelText('保存范围'), { target: { value: 'preset' } })
    expect(screen.getByLabelText('模型')).toHaveValue('')
    chooseModel('cloud', 'fast')
    fireEvent.change(screen.getByLabelText('保存范围'), { target: { value: 'session' } })
    expect(screen.getByLabelText('推理强度')).toHaveValue('high')
    fireEvent.change(screen.getByLabelText('保存范围'), { target: { value: 'preset' } })
    expect(screen.getByLabelText('模型')).toHaveValue(modelValue('cloud', 'fast'))
  })

  it('keeps unlisted configured models visible while searching and distinguishes identical IDs by provider', async () => {
    const policy = { enabled: true, routes: { 'host.first': { provider: 'offline', model: 'retired' } } }
    const client = createClient(snapshot('a', { policies: { session: policy, preset: null }, effectivePolicy: policy, models: [
      { provider: 'one', id: 'shared', name: 'Shared' }, { provider: 'two', id: 'shared', name: 'Shared' },
    ] }))
    render(<LoopWorkspace sessionId="a" client={client} />)
    await screen.findByRole('button', { name: '首个模型请求' })
    expect(screen.getByLabelText('模型')).toHaveValue(modelValue('offline', 'retired'))
    fireEvent.change(screen.getByLabelText('搜索模型'), { target: { value: 'two' } })
    expect(screen.getByRole('option', { name: 'offline / retired（当前配置 · 不在模型目录）' })).toBeVisible()
    expect(screen.getByLabelText('模型').querySelector('optgroup').label).toBe('two')
    chooseModel('two', 'shared')
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
    await waitFor(() => expect(client.savePolicy.mock.calls[0][1].policy.routes['host.first']).toEqual({ provider: 'two', model: 'shared' }))
  })

  it('enables a new layer on an explicit model pick and inherits only the selected stage', async () => {
    const client = createClient()
    render(<LoopWorkspace sessionId="a" client={client} />)
    await screen.findByRole('button', { name: '首个模型请求' })
    chooseModel('local', 'quality')
    expect(screen.getByRole('checkbox', { name: '启用模型接管' })).toBeChecked()
    fireEvent.click(screen.getByRole('button', { name: '后续模型请求' }))
    chooseModel('cloud', 'fast')
    fireEvent.click(screen.getByRole('button', { name: '此阶段恢复继承' }))
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
    await waitFor(() => expect(client.savePolicy.mock.calls[0][1].policy).toEqual({ enabled: true, routes: { 'host.first': { provider: 'local', model: 'quality' } } }))
    expect(within(screen.getByRole('button', { name: '首个模型请求' })).getByText('本会话')).toBeVisible()
  })

  it('keeps an explicitly disabled saved layer disabled when choosing a model', async () => {
    const client = createClient(snapshot('a', { policies: { session: { enabled: false, routes: {} }, preset: null } }))
    render(<LoopWorkspace sessionId="a" client={client} />)
    await screen.findByRole('button', { name: '首个模型请求' })
    chooseModel('local', 'quality')
    expect(screen.getByRole('checkbox', { name: '启用模型接管' })).not.toBeChecked()
    expect(screen.getByText(/此范围的模型接管已关闭/)).toBeVisible()
  })

  it('uses declared participant permissions on an unknown driver and never edits observed tool nodes', async () => {
    const base = snapshot('a', { routingCapability: 'unknown-driver' })
    base.graph.nodes = [
      { id: 'rp.plan', label: '规划', kind: 'model', control: 'route', source: 'rp' },
      { id: 'rp.writer', label: '正文', kind: 'model', control: 'route', source: 'rp' },
      { id: 'rp.observe', label: '旁观模型', kind: 'model', control: 'observe', source: 'rp' },
      { id: 'rp.tool', label: '记录工具', kind: 'tool', control: 'observe', source: 'rp' },
    ]
    const client = createClient(base)
    render(<LoopWorkspace sessionId="a" client={client} />)
    fireEvent.click(await screen.findByRole('button', { name: '规划' }))
    chooseModel('local', 'quality')
    fireEvent.click(screen.getByRole('button', { name: '正文' }))
    chooseModel('cloud', 'fast')
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
    await waitFor(() => expect(client.savePolicy.mock.calls[0][1].policy.routes).toEqual({ 'rp.plan': { provider: 'local', model: 'quality' }, 'rp.writer': { provider: 'cloud', model: 'fast' } }))
    fireEvent.click(screen.getByRole('button', { name: '旁观模型' }))
    expect(screen.queryByLabelText('模型')).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: '执行流程' }))
    fireEvent.click(screen.getByRole('button', { name: '记录工具' }))
    expect(screen.queryByRole('button', { name: '保存配置' })).toBeNull()
  })

  it('batches trace bursts into observation reads without rereading configuration or replacing a dirty draft', async () => {
    const client = createClient()
    client.observe = vi.fn(async () => ({ trace: [{ nodeId: 'host.first', provider: 'observed', model: 'actual' }], running: true }))
    render(<LoopWorkspace sessionId="a" client={client} />)
    await screen.findByRole('button', { name: '首个模型请求' })
    expect(client.inspect).toHaveBeenCalledTimes(1)
    chooseModel('local', 'quality')
    await act(async () => { for (let i = 0; i < 100; i++) client.listeners.get('a')({ type: 'changed', reason: 'trace', sessionId: 'a' }) })
    expect(client.observe).toHaveBeenCalledTimes(1)
    expect(client.inspect).toHaveBeenCalledTimes(1)
    expect(screen.getByLabelText('模型')).toHaveValue(modelValue('local', 'quality'))
    expect(screen.getByLabelText('最近实际请求')).toHaveTextContent('observed / actual')
    expect(screen.getByText('正在执行')).toBeVisible()
    await act(async () => client.listeners.get('a')({ type: 'changed', reason: 'configuration', sessionId: 'a' }))
    expect(client.inspect).toHaveBeenCalledTimes(2)
    await act(async () => client.listeners.get('a')({ type: 'changed', sessionId: 'a' }))
    expect(client.inspect).toHaveBeenCalledTimes(3)
    expect(screen.getByLabelText('模型')).toHaveValue(modelValue('local', 'quality'))
  })

  it('queues a change received during the initial inspection and rereads on reconnection', async () => {
    const client = createClient()
    let finishInitial
    client.inspect.mockImplementationOnce(() => new Promise(resolve => { finishInitial = resolve }))
    render(<LoopWorkspace sessionId="a" client={client} />)
    await waitFor(() => expect(client.inspect).toHaveBeenCalledTimes(1))
    await act(async () => {
      client.listeners.get('a')({ type: 'connected', sessionId: 'a' })
      client.listeners.get('a')({ type: 'changed', reason: 'configuration', sessionId: 'a' })
      finishInitial(snapshot())
    })
    expect(client.inspect).toHaveBeenCalledTimes(2)
    await act(async () => client.listeners.get('a')({ type: 'connected', sessionId: 'a' }))
    expect(client.inspect).toHaveBeenCalledTimes(3)
  })

  it('reads even without a stream handshake and closes the update gap when it connects later', async () => {
    const client = createClient(snapshot(), false)
    render(<LoopWorkspace sessionId="a" client={client} />)
    await screen.findByRole('button', { name: '首个模型请求' })
    expect(client.inspect).toHaveBeenCalledTimes(1)
    expect(screen.getByText('等待连接')).toBeVisible()
    client.inspect.mockResolvedValue(snapshot('a', { revision: 8, selectedPresetId: 'new', presets: [{ id: 'new', name: 'New preset' }] }))
    await act(async () => client.listeners.get('a')({ type: 'connected', sessionId: 'a' }))
    expect(client.inspect).toHaveBeenCalledTimes(2)
    expect(screen.getByText('New preset', { exact: true })).toBeVisible()
    expect(screen.getByText('已同步')).toBeVisible()
  })

  it('retries initial configuration on an event after a failed first read', async () => {
    const client = createClient()
    client.inspect.mockRejectedValueOnce(new Error('读取失败'))
    client.observe = vi.fn()
    render(<LoopWorkspace sessionId="a" client={client} />)
    await screen.findByRole('alert')
    await act(async () => client.listeners.get('a')({ type: 'changed', reason: 'trace', sessionId: 'a' }))
    expect(client.inspect).toHaveBeenCalledTimes(2)
    expect(client.observe).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '首个模型请求' })).toBeVisible()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('does not merge an observation after a newer configuration refresh was requested', async () => {
    const client = createClient()
    let finishObservation, finishConfiguration
    client.observe = vi.fn(() => new Promise(resolve => { finishObservation = resolve }))
    render(<LoopWorkspace sessionId="a" client={client} />)
    await screen.findByRole('button', { name: '首个模型请求' })
    await act(async () => client.listeners.get('a')({ type: 'changed', reason: 'trace', sessionId: 'a' }))
    client.inspect.mockImplementationOnce(() => new Promise(resolve => { finishConfiguration = resolve }))
    await act(async () => {
      client.listeners.get('a')({ type: 'changed', reason: 'configuration', sessionId: 'a' })
      finishObservation({ trace: [{ nodeId: 'host.first', provider: 'stale', model: 'old' }], running: true })
    })
    expect(screen.getByLabelText('最近实际请求')).toHaveTextContent('cloud / fast')
    expect(screen.queryByText('正在执行')).toBeNull()
    await act(async () => finishConfiguration(snapshot('a', { revision: 8, trace: [{ nodeId: 'host.first', provider: 'new', model: 'current' }] })))
    expect(screen.getByLabelText('最近实际请求')).toHaveTextContent('new / current')
  })

  it('aborts an old session observation and omits a null preset precondition', async () => {
    const client = createClient()
    let finishObservation
    client.observe = vi.fn(() => new Promise(resolve => { finishObservation = resolve }))
    const view = render(<LoopWorkspace sessionId="a" client={client} />)
    await screen.findByRole('button', { name: '首个模型请求' })
    await act(async () => client.listeners.get('a')({ type: 'changed', reason: 'trace', sessionId: 'a' }))
    const signal = client.observe.mock.calls[0][1]
    client.inspect.mockResolvedValue(snapshot('b', { selectedPresetId: null, presets: [] }))
    view.rerender(<LoopWorkspace sessionId="b" client={client} />)
    await screen.findByRole('button', { name: '首个模型请求' })
    await act(async () => finishObservation({ trace: [{ nodeId: 'host.first', provider: 'stale', model: 'old' }], running: true }))
    expect(signal.aborted).toBe(true)
    expect(screen.getByLabelText('最近实际请求')).toHaveTextContent('cloud / fast')
    chooseModel('local', 'quality')
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
    await waitFor(() => expect(client.savePolicy).toHaveBeenCalled())
    expect(client.savePolicy.mock.calls[0][1]).not.toHaveProperty('expectedPresetId')
  })

  it('saves the selected model node with the current revision and confirms the saved route', async () => {
    const client = createClient()
    render(<LoopWorkspace sessionId="a" client={client} />)
    fireEvent.click(await screen.findByRole('button', { name: /首个模型请求/ }))
    fireEvent.click(screen.getByRole('checkbox', { name: '启用模型接管' }))
    chooseModel('local', 'quality')
    chooseModel('local', 'quality')
    fireEvent.change(screen.getByLabelText('推理强度'), { target: { value: 'high' } })
    fireEvent.change(screen.getByLabelText('输出 token 上限'), { target: { value: '2048' } })
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
    await waitFor(() => expect(client.savePolicy).toHaveBeenCalledWith('a', {
      scope: 'session', expectedPresetId: 'standard', expectedRevision: 7,
      policy: { enabled: true, routes: { 'host.first': { provider: 'local', model: 'quality', reasoningEffort: 'high', maxTokens: 2048 } } },
    }, expect.any(AbortSignal)))
    expect(await screen.findByText('配置已保存')).toBeVisible()
    expect(screen.getByLabelText('模型')).toHaveValue(modelValue('local', 'quality'))
    expect(screen.getByLabelText('模型')).toHaveValue(modelValue('local', 'quality'))
  })

  it('restores session inheritance and uses the new revision for a subsequent explicit disable', async () => {
    const client = createClient(snapshot('a', {
      policies: { session: { enabled: true, routes: { 'host.first': { provider: 'cloud', model: 'fast' } } }, preset: { enabled: true, routes: { 'host.first': { provider: 'local', model: 'quality' } } } },
      effectivePolicy: { enabled: true, routes: { 'host.first': { provider: 'cloud', model: 'fast' } } },
    }))
    render(<LoopWorkspace sessionId="a" client={client} />)
    fireEvent.click(await screen.findByRole('button', { name: /首个模型请求/ }))
    fireEvent.click(screen.getByRole('button', { name: '恢复此范围继承' }))
    await waitFor(() => expect(screen.getByLabelText('当前配置')).toHaveTextContent('local / quality'))
    expect(screen.getByLabelText('模型')).toHaveValue('')
    expect(client.resetPolicy).toHaveBeenCalledWith('a', { scope: 'session', expectedPresetId: 'standard', expectedRevision: 7 }, expect.any(AbortSignal))
    fireEvent.click(screen.getByRole('checkbox', { name: '启用模型接管' }))
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
    await waitFor(() => expect(client.savePolicy).toHaveBeenCalledWith('a', {
      scope: 'session', expectedPresetId: 'standard', expectedRevision: 8, policy: { enabled: false, routes: {} },
    }, expect.any(AbortSignal)))
    expect(await screen.findByText('配置已保存')).toBeVisible()
    expect(screen.getByRole('checkbox', { name: '启用模型接管' })).not.toBeChecked()
  })

  it('saves the selected preset layer without copying a session route into its defaults', async () => {
    const client = createClient(snapshot('a', {
      policies: { session: { enabled: true, routes: { 'host.continuation': { provider: 'local', model: 'quality' } } }, preset: null },
      effectivePolicy: { enabled: true, routes: { 'host.continuation': { provider: 'local', model: 'quality' } } },
    }))
    render(<LoopWorkspace sessionId="a" client={client} />)
    fireEvent.click(await screen.findByRole('button', { name: /首个模型请求/ }))
    fireEvent.change(screen.getByLabelText('保存范围'), { target: { value: 'preset' } })
    fireEvent.click(screen.getByRole('checkbox', { name: '启用模型接管' }))
    chooseModel('cloud', 'fast')
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
    await waitFor(() => expect(client.savePolicy).toHaveBeenCalledWith('a', {
      scope: 'preset', presetId: 'standard', expectedPresetId: 'standard', expectedRevision: 7,
      policy: { enabled: true, routes: { 'host.first': { provider: 'cloud', model: 'fast' } } },
    }, expect.any(AbortSignal)))
  })

  it('shows observed routes separately and keeps tools, programs and host-declared observation read only', async () => {
    const client = createClient(snapshot('a', { effectivePolicy: { enabled: true, routes: { 'host.first': { provider: 'local', model: 'quality' } } } }))
    const view = render(<LoopWorkspace sessionId="a" client={client} />)
    fireEvent.click(await screen.findByRole('button', { name: /首个模型请求/ }))
    expect(screen.getByLabelText('当前配置')).toHaveTextContent('local / quality')
    expect(screen.getByLabelText('最近实际请求')).toHaveTextContent('cloud / fast')
    expect(screen.getByText('输入 120 · 输出 30')).toBeVisible()
    fireEvent.click(screen.getByRole('tab', { name: '执行流程' }))
    fireEvent.click(screen.getByRole('button', { name: '工具执行' }))
    expect(screen.getByText('此节点仅供观察')).toBeVisible()
    expect(screen.queryByLabelText('搜索模型')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '准备上下文' }))
    expect(screen.queryByLabelText('模型')).toBeNull()
    view.unmount()
    render(<LoopWorkspace sessionId="a" client={createClient(snapshot('a', { graph: { ...snapshot().graph, nodes: snapshot().graph.nodes.map(node => ({ ...node, control: 'observe' })) }, routingCapability: 'unknown-driver', diagnostics: ['自定义驱动未声明模型选择扩展点'] }))} />)
    fireEvent.click(await screen.findByRole('button', { name: /首个模型请求/ }))
    expect(screen.getByText('自定义驱动未声明模型选择扩展点')).toBeVisible()
    expect(screen.queryByLabelText('搜索模型')).toBeNull()
    expect(screen.queryByRole('button', { name: '保存配置' })).toBeNull()
  })

  it('ignores late inspection responses after switching sessions and releases subscriptions on hide and unmount', async () => {
    const client = createClient()
    let resolveOld
    client.inspect.mockImplementation(id => id === 'a' ? new Promise(resolve => { resolveOld = resolve }) : Promise.resolve(snapshot(id, { selectedPresetId: 'b-preset', presets: [{ id: 'b-preset', name: 'Session B preset' }] })))
    const view = render(<LoopWorkspace sessionId="a" client={client} />)
    await waitFor(() => expect(client.inspect).toHaveBeenCalledWith('a', expect.any(AbortSignal)))
    const oldSignal = client.inspect.mock.calls[0][1]
    view.rerender(<LoopWorkspace sessionId="b" client={client} />)
    await screen.findByText('Session B preset')
    await act(async () => resolveOld(snapshot('a')))
    expect(oldSignal.aborted).toBe(true)
    expect(screen.queryByText('Standard')).toBeNull()
    expect(client.subscribe.mock.calls.map(call => call[0])).toEqual(['a', 'b'])
    view.rerender(<LoopWorkspace sessionId="b" visible={false} client={client} />)
    expect(client.disposers[0]).toHaveBeenCalledOnce()
    expect(client.disposers[1]).toHaveBeenCalledOnce()
    view.rerender(<LoopWorkspace sessionId="b" client={client} />)
    await waitFor(() => expect(client.subscribe).toHaveBeenCalledTimes(3))
    view.unmount()
    expect(client.disposers[2]).toHaveBeenCalledOnce()
  })

  it('refreshes metadata without overwriting an unsaved route, and clears unsupported reasoning when the model changes', async () => {
    const client = createClient()
    render(<LoopWorkspace sessionId="a" client={client} />)
    fireEvent.click(await screen.findByRole('button', { name: /首个模型请求/ }))
    fireEvent.click(screen.getByRole('checkbox', { name: '启用模型接管' }))
    chooseModel('local', 'quality')
    fireEvent.change(screen.getByLabelText('推理强度'), { target: { value: 'high' } })
    act(() => client.listeners.get('a')({ type: 'changed', sessionId: 'a' }))
    await waitFor(() => expect(client.inspect).toHaveBeenCalledTimes(2))
    expect(screen.getByLabelText('推理强度')).toHaveValue('high')
    chooseModel('cloud', 'fast')
    expect(screen.queryByLabelText('推理强度')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
    await waitFor(() => expect(client.savePolicy.mock.calls[0][1].policy).toEqual({ enabled: true, routes: { 'host.first': { provider: 'cloud', model: 'fast' } } }))
  })

  it('shows revision conflicts without discarding the draft', async () => {
    const client = createClient()
    client.savePolicy.mockRejectedValue(new Error('配置版本已更新，请刷新后重试'))
    render(<LoopWorkspace sessionId="a" client={client} />)
    fireEvent.click(await screen.findByRole('button', { name: /首个模型请求/ }))
    chooseModel('local', 'quality')
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('配置版本已更新，请刷新后重试')
    expect(screen.getByLabelText('模型')).toHaveValue(modelValue('local', 'quality'))
    expect(screen.queryByText('配置已保存')).toBeNull()
  })

  it('changes one session node without pinning inherited preset routes at other nodes', async () => {
    const preset = { enabled: true, routes: { 'host.continuation': { provider: 'local', model: 'quality', reasoningEffort: 'high' } } }
    const client = createClient(snapshot('a', { policies: { session: null, preset }, effectivePolicy: preset }))
    render(<LoopWorkspace sessionId="a" client={client} />)
    fireEvent.click(await screen.findByRole('button', { name: /首个模型请求/ }))
    chooseModel('cloud', 'fast')
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
    await waitFor(() => expect(client.savePolicy.mock.calls[0][1].policy).toEqual({ enabled: true, routes: { 'host.first': { provider: 'cloud', model: 'fast' } } }))
  })

  it('does not apply a late save completion to a different session', async () => {
    const client = createClient()
    let finishSave
    client.savePolicy.mockImplementation(() => new Promise(resolve => { finishSave = resolve }))
    const view = render(<LoopWorkspace sessionId="a" client={client} />)
    fireEvent.click(await screen.findByRole('button', { name: /首个模型请求/ }))
    chooseModel('local', 'quality')
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
    const oldSignal = client.savePolicy.mock.calls[0][2]
    view.rerender(<LoopWorkspace sessionId="b" client={client} />)
    await screen.findByRole('button', { name: /首个模型请求/ })
    await act(async () => finishSave({ revision: 8 }))
    expect(oldSignal.aborted).toBe(true)
    expect(screen.queryByText('配置已保存')).toBeNull()
    expect(screen.getByLabelText('模型')).toHaveValue('')
    expect(screen.getByRole('button', { name: '保存配置' })).toBeEnabled()
  })

  it('waits for the saved revision when a metadata refresh was already in flight', async () => {
    const client = createClient()
    let finishOldRefresh
    let finishSavedRefresh
    client.inspect.mockResolvedValueOnce(snapshot())
    client.inspect.mockImplementationOnce(() => new Promise(resolve => { finishOldRefresh = resolve }))
    client.inspect.mockImplementationOnce(() => new Promise(resolve => { finishSavedRefresh = resolve }))
    render(<LoopWorkspace sessionId="a" client={client} />)
    fireEvent.click(await screen.findByRole('button', { name: /首个模型请求/ }))
    act(() => client.listeners.get('a')({ type: 'changed', sessionId: 'a' }))
    chooseModel('local', 'quality')
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
    await screen.findByText('配置已保存')
    expect(screen.getByRole('button', { name: '正在保存…' })).toBeDisabled()
    await act(async () => finishOldRefresh(snapshot()))
    await waitFor(() => expect(client.inspect).toHaveBeenCalledTimes(3))
    expect(screen.getByRole('button', { name: '正在保存…' })).toBeDisabled()
    await act(async () => finishSavedRefresh(snapshot('a', { revision: 8, policies: { session: { enabled: false, routes: { 'host.first': { provider: 'local', model: 'quality' } } }, preset: null } })))
    expect(screen.getByRole('button', { name: '保存配置' })).toBeEnabled()
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
    await waitFor(() => expect(client.savePolicy.mock.calls[1][1].expectedRevision).toBe(8))
  })

  it('keeps the draft base revision across remote changes and preserves a conflict until explicit reload', async () => {
    const original = { enabled: true, routes: { 'host.first': { provider: 'cloud', model: 'fast' } } }
    let current = snapshot('a', { policies: { session: original, preset: null }, effectivePolicy: original })
    const client = createClient()
    client.inspect.mockImplementation(async () => current)
    client.savePolicy.mockImplementation(async (_id, input) => {
      if (input.expectedRevision !== current.revision) throw Object.assign(new Error('配置版本已更新，请重新载入配置'), { code: 'revision-conflict' })
      current = { ...current, revision: current.revision + 1, policies: { session: input.policy, preset: null }, effectivePolicy: input.policy }
      return { revision: current.revision }
    })
    render(<LoopWorkspace sessionId="a" client={client} />)
    fireEvent.click(await screen.findByRole('button', { name: '后续模型请求' }))
    chooseModel('local', 'quality')
    fireEvent.change(screen.getByLabelText('推理强度'), { target: { value: 'high' } })
    const remotePolicy = { enabled: true, routes: { 'host.first': { provider: 'local', model: 'quality', reasoningEffort: 'low' } } }
    current = snapshot('a', { revision: 8, policies: { session: remotePolicy, preset: null }, effectivePolicy: remotePolicy })
    await act(async () => client.listeners.get('a')({ type: 'changed', sessionId: 'a' }))
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('配置版本已更新')
    expect(client.savePolicy.mock.calls[0][1].expectedRevision).toBe(7)
    expect(current.policies.session).toEqual(remotePolicy)
    expect(screen.getByLabelText('推理强度')).toHaveValue('high')
    expect(screen.getByRole('button', { name: '保存配置' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '恢复此范围继承' })).toBeDisabled()
    expect(screen.getByLabelText('保存范围')).toBeDisabled()
    await act(async () => client.listeners.get('a')({ type: 'changed', sessionId: 'a' }))
    expect(screen.getByRole('alert')).toHaveTextContent('配置版本已更新')
    expect(screen.getByLabelText('推理强度')).toHaveValue('high')
    fireEvent.click(screen.getByRole('button', { name: '关闭错误提示' }))
    expect(screen.getByRole('button', { name: '保存配置' })).toBeDisabled()
    client.inspect.mockRejectedValueOnce(new Error('暂时离线'))
    fireEvent.click(screen.getByRole('button', { name: '重新载入配置' }))
    await waitFor(() => expect(screen.getByRole('button', { name: '重新载入配置' })).toBeEnabled())
    expect(screen.getByLabelText('推理强度')).toHaveValue('high')
    expect(screen.getByRole('button', { name: '保存配置' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: '重新载入配置' }))
    await waitFor(() => expect(screen.getByLabelText('模型')).toHaveValue(''))
    expect(screen.queryByRole('alert')).toBeNull()
    chooseModel('cloud', 'fast')
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
    await waitFor(() => expect(client.savePolicy.mock.calls[1][1].expectedRevision).toBe(8))
    expect(current.policies.session.routes['host.first']).toEqual({ provider: 'local', model: 'quality', reasoningEffort: 'low' })
  })

  it('requires explicit reload before a dirty preset draft can target a newly selected preset in the same session', async () => {
    let current = snapshot('a', { selectedPresetId: 'preset-a', presets: [{ id: 'preset-a', name: 'Preset A' }, { id: 'preset-b', name: 'Preset B' }] })
    const client = createClient()
    client.inspect.mockImplementation(async () => current)
    client.savePolicy.mockImplementation(async (_id, input) => {
      current = { ...current, revision: current.revision + 1, policies: { session: null, preset: input.policy }, effectivePolicy: input.policy }
      return { revision: current.revision }
    })
    render(<LoopWorkspace sessionId="a" client={client} />)
    fireEvent.click(await screen.findByRole('button', { name: '首个模型请求' }))
    fireEvent.change(screen.getByLabelText('保存范围'), { target: { value: 'preset' } })
    fireEvent.click(screen.getByRole('checkbox', { name: '启用模型接管' }))
    chooseModel('local', 'quality')
    const policyB = { enabled: true, routes: { 'host.first': { provider: 'cloud', model: 'fast' } } }
    current = { ...current, revision: 8, selectedPresetId: 'preset-b', policies: { session: null, preset: policyB }, effectivePolicy: policyB }
    await act(async () => client.listeners.get('a')({ type: 'changed', sessionId: 'a' }))
    expect(screen.getByText('Preset B', { exact: true })).toBeVisible()
    expect(screen.getByLabelText('模型')).toHaveValue(modelValue('local', 'quality'))
    expect(screen.getByRole('button', { name: '保存配置' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
    expect(client.savePolicy).not.toHaveBeenCalled()
    expect(screen.getByText(/当前预设已切换/)).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: '重新载入配置' }))
    await waitFor(() => expect(screen.getByLabelText('模型')).toHaveValue(modelValue('cloud', 'fast')))
    chooseModel('local', 'quality')
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
    await waitFor(() => expect(client.savePolicy).toHaveBeenCalledWith('a', {
      scope: 'preset', presetId: 'preset-b', expectedPresetId: 'preset-b', expectedRevision: 8,
      policy: { enabled: true, routes: { 'host.first': { provider: 'local', model: 'quality' } } },
    }, expect.any(AbortSignal)))
  })
})

describe('Loop Studio native transport', () => {
  it('posts trace observation separately from the configuration inspection', async () => {
    const send = vi.fn(async () => ({ ok: true, json: async () => ({ trace: [], running: false }) }))
    const client = createLoopApi(send)
    const signal = new AbortController().signal
    expect(await client.observe('stage-session', signal)).toEqual({ trace: [], running: false })
    expect(JSON.parse(send.mock.calls[0][1].body)).toEqual({ action: 'observe', sessionId: 'stage-session' })
    expect(send.mock.calls[0][1].signal).toBe(signal)
  })

  it('posts the policy DTO through the host endpoint and reports revision failures', async () => {
    const requests = []
    const client = createLoopApi(async (url, input) => {
      requests.push({ url, input })
      return requests.length === 1 ? { ok: true, json: async () => ({ revision: 8 }) } : { ok: false, json: async () => ({ error: { code: 'revision-conflict', message: '配置版本已更新' } }) }
    })
    const controller = new AbortController()
    const policy = { enabled: true, routes: { 'host.first': { provider: 'local', model: 'quality' } } }
    expect(await client.savePolicy('a/b', { scope: 'session', expectedPresetId: 'standard', expectedRevision: 7, policy }, controller.signal)).toEqual({ revision: 8 })
    expect(requests[0].url.pathname).toBe('/api/loop-studio/request')
    expect(requests[0].input.signal).toBe(controller.signal)
    expect(JSON.parse(requests[0].input.body)).toEqual({ action: 'savePolicy', sessionId: 'a/b', scope: 'session', expectedPresetId: 'standard', expectedRevision: 7, policy })
    await expect(client.resetPolicy('a/b', { scope: 'session', expectedPresetId: 'standard', expectedRevision: 7 }, controller.signal)).rejects.toMatchObject({ code: 'revision-conflict', message: '配置版本已更新' })
  })

  it('filters metadata events by session and closes the native event source', () => {
    const streams = []
    class Source extends EventTarget {
      constructor(url) { super(); this.url = url; this.close = vi.fn(); streams.push(this) }
    }
    vi.stubGlobal('EventSource', Source)
    const received = []
    const close = createLoopApi().subscribe('a/b', event => received.push(event), vi.fn())
    const stream = streams[0]
    expect(stream.url.searchParams.get('sessionId')).toBe('a/b')
    stream.dispatchEvent(new MessageEvent('changed', { data: JSON.stringify({ sessionId: 'another' }) }))
    stream.dispatchEvent(new MessageEvent('changed', { data: '{' }))
    stream.dispatchEvent(new MessageEvent('connected', { data: JSON.stringify({ sessionId: 'a/b' }) }))
    stream.dispatchEvent(new MessageEvent('changed', { data: JSON.stringify({ sessionId: 'a/b' }) }))
    expect(received).toEqual([{ sessionId: 'a/b', type: 'connected' }, { sessionId: 'a/b', type: 'changed' }])
    close()
    expect(stream.close).toHaveBeenCalledOnce()
  })
})

describe('Loop Studio native entry points', () => {
  it('registers a keyed pane, native action entries and disposable styles', () => {
    const releases = []
    const registrations = new Map()
    const ctx = {
      effect: callback => { const dispose = callback(); if (dispose) releases.push(dispose) },
      sidebarRightTabs: { register: vi.fn(() => vi.fn()), get: () => undefined, subscribe: () => () => {} },
      sidebarRight: { openTab: vi.fn() },
      slots: {
        inject: (_name, callback) => callback(),
        register: (options, Component) => { registrations.set(options.name, { options, Component }); return vi.fn() },
      },
    }
    apply(ctx)
    expect(ctx.sidebarRightTabs.register.mock.calls[0][0]).toMatchObject({ id: TAB_ID, kind: TAB_KIND })
    expect(registrations.get('sidebar.right.pane.tab').options.key).toBe(TAB_ID)
    const style = document.head.querySelector('[data-dsh-loop-studio]')
    expect(style).toBeTruthy()
    for (const name of ['conversation.session.header.actions', 'conversation.hero.options']) {
      const entry = registrations.get(name)
      expect(entry.options.id).toBe(TAB_ID)
      const view = render(<entry.Component {...entry.options.inject()} />)
      fireEvent.click(screen.getByRole('button', { name: '打开 Loop Studio' }))
      view.unmount()
    }
    expect(ctx.sidebarRight.openTab.mock.calls).toEqual([[TAB_KIND], [TAB_KIND]])
    for (const release of releases.reverse()) release()
    expect(style.isConnected).toBe(false)
  })

  it('keeps header and hero entries standalone, then hides and restores both as Studio registers and unloads', () => {
    const releases = [], registrations = new Map(), listeners = new Set()
    let studio
    const ctx = {
      effect: callback => { const release = callback(); if (release) releases.push(release) },
      sidebarRightTabs: { register: () => () => {}, get: kind => kind === 'rp-studio' ? studio : undefined, subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener) } },
      sidebarRight: { openTab: vi.fn() },
      slots: { inject: (_name, callback) => callback(), register: (options, Component) => { registrations.set(options.name, { options, Component }); return () => {} } },
    }
    apply(ctx)
    const Header = registrations.get('conversation.session.header.actions'), Hero = registrations.get('conversation.hero.options')
    const view = render(<><Header.Component {...Header.options.inject()} /><Hero.Component {...Hero.options.inject()} /></>)
    const entryButtons = () => screen.queryAllByRole('button', { name: '打开 Loop Studio' })
    expect(entryButtons()).toHaveLength(2)
    fireEvent.click(entryButtons()[0])
    fireEvent.click(entryButtons()[1])
    expect(ctx.sidebarRight.openTab.mock.calls).toEqual([[TAB_KIND], [TAB_KIND]])
    act(() => { studio = { id: 'dsh-rp-studio/workspace', kind: 'rp-studio' }; listeners.forEach(listener => listener()) })
    expect(entryButtons()).toHaveLength(0)
    act(() => { studio = undefined; listeners.forEach(listener => listener()) })
    expect(entryButtons()).toHaveLength(2)
    view.unmount()
    expect(listeners.size).toBe(0)
    for (const release of releases.reverse()) release()
  })
})
