import React, { useEffect, useId, useRef, useState } from 'react'
import { createLoopApi } from './api.js'
import { PresetEditor } from './PresetEditor.jsx'
import { ViewTabs } from './ViewTabs.jsx'

const api = createLoopApi()
const workspaceViews = [{ id: 'stages', label: '阶段模型' }, { id: 'flow', label: '执行流程' }, { id: 'structure', label: '预设结构' }]
const emptyPolicy = () => ({ enabled: false, routes: {} })
const copyPolicy = policy => ({ enabled: policy?.enabled === true, routes: Object.fromEntries(Object.entries(policy?.routes || {}).map(([id, route]) => [id, { ...route }])) })
const layerPolicy = (detail, scope) => copyPolicy(detail.policies?.[scope] ?? (scope === 'session' ? { enabled: detail.effectivePolicy?.enabled === true, routes: {} } : emptyPolicy()))
const routeName = route => route?.provider && route?.model ? `${route.provider} / ${route.model}` : '继承宿主选择'
const kindName = { model: '模型', tool: '工具', program: '程序' }
const statusName = { running: '执行中', started: '已开始', complete: '完成', completed: '完成', success: '成功', failed: '失败', error: '失败', cancelled: '已取消', pending: '等待中' }
const effortOptions = model => Array.isArray(model?.reasoning?.efforts) ? model.reasoning.efforts : []
const canRouteNode = node => node?.kind === 'model' && node.control === 'route' && !node.executionNodeId
const modelStages = graph => (graph?.nodes || []).filter(node => node.kind === 'model')
function configuredStage(detail, node) {
  if (node.executionNodeId) return { route: node.configuredRoute, source: '执行图' }
  if (!detail.effectivePolicy?.enabled) return { route: null, source: '默认' }
  const route = detail.effectivePolicy.routes?.[node.id]
  return { route, source: route ? (detail.policies?.session?.routes?.[node.id] ? '本会话' : '预设') : '默认' }
}

export function LoopIcon({ size = 18 }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="8" y="2" width="8" height="5" rx="1.7" /><rect x="8" y="17" width="8" height="5" rx="1.7" /><path d="M12 7v10m4-13h2a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3h-2M8 20H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3h2m-2-2 2 2-2 2m12 12-2 2 2 2" /></svg>
}

export function HeaderEntry({ openLoop }) {
  return <button className="dsh-loop-entry" type="button" aria-label="打开 Loop Studio" title="打开 Loop Studio" onClick={openLoop}><LoopIcon /><span>Loop</span></button>
}

function NodeIcon({ kind }) {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{kind === 'model' ? <><rect x="5" y="5" width="14" height="14" rx="4" /><path d="M9 1v4m6-4v4M9 19v4m6-4v4M1 9h4m-4 6h4m14-6h4m-4 6h4M9 10h6m-6 4h4" /></> : kind === 'tool' ? <path d="m14 6 4 4m-10 3-5 5a2.1 2.1 0 0 0 3 3l5-5m-2-5a6 6 0 0 1 8-8l-4 4 4 4 4-4a6 6 0 0 1-8 8Z" /> : <><rect x="3" y="5" width="18" height="14" rx="3" /><path d="m7 9 3 3-3 3m6 0h4" /></>}</svg>
}

const traceMatchesNode = (item, node, graphId) => item.nodeId === node.id && (!node.executionNodeId || item.graphId === graphId)

function LoopGraph({ graph, selectedId, onSelect, trace, graphRef, executionPublication }) {
  const markerId = `loop-arrow-${useId().replace(/:/g, '')}`
  const nodes = graph.nodes || []
  const nodesById = new Map(nodes.map(node => [node.id, node]))
  const positions = new Map(nodes.map((node, index) => [node.id, { index, y: 70 + index * 106 }]))
  const height = Math.max(160, nodes.length * 106 + 36)
  const latestNode = trace.findLast(item => {
    const node = nodesById.get(item.nodeId)
    return node && traceMatchesNode(item, node, graph.id)
  })?.nodeId
  const latestVersion = executionPublication?.latestVersion
  return <section ref={graphRef} className="loop-graph" aria-label="执行流程">
    <div className="loop-section-heading"><h2>执行流程</h2>{executionPublication ? <span className="loop-plan-versions">
      <span>当前会话 · 编排 v{executionPublication.version}</span>
      {latestVersion !== undefined && latestVersion !== executionPublication.version && <span>最新发布 v{latestVersion}</span>}
    </span> : <span>{nodes.length} 个节点</span>}</div>
    <div className="loop-graph-legend"><span><i className="loop-dot loop-dot-model" />模型节点</span><span><i className="loop-dot" />程序 / 工具</span><span><i className="loop-dot loop-dot-observed" />最近观测</span></div>
    <div className="loop-graph-map" style={{ height }}>
      <svg className="loop-edges" viewBox={`0 0 360 ${height}`} preserveAspectRatio="none" role="img" aria-label={executionPublication ? '当前会话的发布编排连线' : '当前预设的执行连线'}>
        <defs><marker id={markerId} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="m1 1 5 3-5 3" fill="none" stroke="currentColor" strokeWidth="1.4" /></marker></defs>
        {(graph.edges || []).map((edge, index) => {
          const from = positions.get(edge.from)
          const to = positions.get(edge.to)
          if (!from || !to) return null
          const straight = to.index === from.index + 1
          const backward = to.index <= from.index
          const lane = backward ? 22 + index % 2 * 8 : 338 - index % 2 * 8
          const x = backward ? 72 : 288
          const self = edge.from === edge.to
          const path = straight ? `M180 ${from.y + 36} V${to.y - 40}` : `M${x} ${from.y + (self ? 16 : 0)} H${lane} V${to.y - (self ? 16 : 0)} H${x + (backward ? -3 : 3)}`
          const textX = backward ? lane - 8 : lane + 12
          const textY = (from.y + to.y) / 2
          return <g key={edge.id}><path d={path} markerEnd={`url(#${markerId})`} /><title>{nodesById.get(edge.from)?.label} → {nodesById.get(edge.to)?.label}{edge.label ? ` · ${edge.label}` : ''}</title>{edge.label && (straight ? <text x="192" y={textY + 3}>{edge.label}</text> : <text x={textX} y={textY} textAnchor="middle" transform={`rotate(-90 ${textX} ${textY})`}>{edge.label}</text>)}</g>
        })}
      </svg>
      {nodes.map((node, index) => {
        const planned = Boolean(node.executionNodeId)
        const observed = latestNode === node.id
        const label = planned ? (node.id === graph.entryNodeId ? '回合入口' : kindName[node.kind] || node.kind)
          : `${kindName[node.kind] || node.kind} · ${canRouteNode(node) ? '可配置' : '仅观察'}`
        return <button type="button" key={node.id} data-loop-node={node.id} data-loop-plan-node={planned || undefined}
          aria-label={node.label} aria-pressed={selectedId === node.id} title={planned ? node.label : undefined}
          className={`loop-node loop-node-${node.kind}${observed ? ' is-observed' : ''}`} style={{ top: index * 106 + 34 }} onClick={() => onSelect(node.id)}>
          <span className="loop-node-icon"><NodeIcon kind={node.kind} /></span>
          <span className="loop-node-text"><strong>{node.label}</strong><small>{label}</small></span>
          {observed && <i className="loop-observed-mark" title="最近观测" />}
        </button>
      })}
    </div>
    {!nodes.length && <p className="loop-note">此预设尚未声明可展示的节点。</p>}
    <p className="loop-graph-caption">{executionPublication ? '此图显示当前会话已装配的编排。选择节点查看配置与实际请求。' : '连线来自已识别的执行流程。选择节点查看配置与实际请求。'}</p>
  </section>
}

function formatTime(timestamp) {
  if (timestamp === undefined || timestamp === null) return ''
  const date = new Date(timestamp)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

function tokensLabel(tokens) {
  if (typeof tokens === 'number') return `${tokens} tokens`
  if (!tokens || typeof tokens !== 'object') return '用量未报告'
  const input = tokens.input ?? tokens.inputTokens ?? tokens.promptTokens
  const output = tokens.output ?? tokens.outputTokens ?? tokens.completionTokens
  const total = tokens.total ?? tokens.totalTokens
  const parts = [typeof input === 'number' && `输入 ${input}`, typeof output === 'number' && `输出 ${output}`].filter(Boolean)
  return parts.join(' · ') || (typeof total === 'number' ? `合计 ${total} tokens` : '用量未报告')
}

function Activity({ trace, graph }) {
  return <section className="loop-activity" aria-label="实际执行记录"><div className="loop-section-heading"><h2>实际执行记录</h2><span>仅含观测元数据</span></div>{trace.length ? <ol className="loop-trace">{trace.slice(-40).reverse().map((item, index) => {
    const node = graph.nodes?.find(candidate => traceMatchesNode(item, candidate, graph.id))
    const duration = item.durationMs ?? item.elapsedMs
    return <li key={item.id ?? index}><span className={`loop-trace-dot ${item.status === 'error' || item.status === 'failed' ? 'is-error' : ''}`} /><div className="loop-trace-body"><div className="loop-trace-title"><strong>{item.toolName || node?.label || item.type}</strong><span>{statusName[item.status] || item.status || item.type}</span></div><p>{[item.step !== undefined ? `步骤 ${item.step}` : null, item.provider && item.model ? `${item.provider} / ${item.model}` : item.model, formatTime(item.timestamp)].filter(Boolean).join(' · ')}</p><small>{tokensLabel(item.tokens)}{typeof duration === 'number' ? ` · ${duration} ms` : ''}</small></div></li>
  })}</ol> : <div className="loop-empty-activity"><LoopIcon size={24} /><p>尚无实际执行记录</p><small>在当前会话发起请求后，这里会显示模型、工具和已报告用量。</small></div>}</section>
}

function Composition({ detail, presetName }) {
  return <details className="loop-composition"><summary><span>预设组成</span><span>{presetName} · {detail.composition?.length || 0} 项</span></summary><div className="loop-composition-body">{detail.composition?.length ? detail.composition.map((item, index) => <div className="loop-composition-row" key={item.entryId ?? index}><div><strong>{item.moduleName || item.entryId}</strong>{item.condition && <small>{typeof item.condition === 'string' ? item.condition : '包含启用条件'}</small>}</div><span>{item.enabled === 'conditional' ? '条件启用' : item.enabled ? '已启用' : '已停用'}{item.fiberState ? ` · ${item.fiberState}` : ''}</span></div>) : <p className="loop-note">宿主未提供组成信息。</p>}<p className="loop-note">预设声明与实际执行分别展示；条件项以本轮运行结果为准。</p></div></details>
}

function StageModels({ detail, selectedId, onSelect, draft, scope, dirty, listRef }) {
  const stages = modelStages(detail.graph)
  return <section ref={listRef} className="loop-stages" aria-label="阶段模型">
    <div className="loop-section-heading"><h2>阶段模型</h2><span>{stages.length} 个阶段</span></div>
    <p className="loop-stage-intro">为各个模型阶段选择模型，或单独恢复继承。选择阶段后查看和调整配置。</p>
    <div className="loop-stage-list">{stages.map(node => {
      const configured = configuredStage(detail, node)
      const changed = canRouteNode(node) && dirty && JSON.stringify(draft?.routes?.[node.id]) !== JSON.stringify(detail.policies?.[scope]?.routes?.[node.id])
      return <button key={node.id} type="button" className="loop-stage" data-loop-stage={node.id} aria-label={node.label} aria-pressed={selectedId === node.id} onClick={() => onSelect(node.id)}>
        <span className="loop-stage-heading"><strong>{node.label}</strong><span className="loop-stage-source">{configured.source}</span></span>
        <span className="loop-stage-route">{routeName(configured.route)}</span>
        <span className="loop-stage-meta">{canRouteNode(node) ? '可配置' : '仅观察'}{changed ? ' · 未保存' : ''}</span>
        {changed && <span className="loop-stage-draft">草稿 · {routeName(draft?.routes?.[node.id])}</span>}
      </button>
    })}</div>
    {!stages.length && <p className="loop-note">当前执行流程没有声明模型阶段。</p>}
    {detail.executionPublication && <p className="loop-note">执行图 · 当前会话编排 v{detail.executionPublication.version}{detail.executionPublication.latestVersion !== undefined && detail.executionPublication.latestVersion !== detail.executionPublication.version ? ` · 最新发布 v${detail.executionPublication.latestVersion}` : ''}。发布编排中的模型在预设结构内编辑。</p>}
  </section>
}

function ModelPicker({ models, route, disabled, inheritLabel, onChange }) {
  const [search, setSearch] = useState('')
  const selected = route?.provider && route?.model ? JSON.stringify([route.provider, route.model]) : ''
  const query = search.trim().toLocaleLowerCase()
  const matches = models.filter(model => `${model.provider} ${model.name || ''} ${model.id}`.toLocaleLowerCase().includes(query))
  const groups = Map.groupBy(matches, model => model.provider)
  const listed = models.some(model => model.provider === route?.provider && model.id === route?.model)
  const shown = matches.some(model => model.provider === route?.provider && model.id === route?.model)
  return <div className="loop-model-picker">
    <label className="loop-field"><span>搜索模型</span><input type="search" aria-label="搜索模型" placeholder="名称、提供方或模型 ID" value={search} disabled={disabled} onChange={event => setSearch(event.target.value)} /></label>
    <label className="loop-field"><span>模型</span><select aria-label="模型" value={selected} disabled={disabled} onChange={event => {
      if (!event.target.value) { onChange(null); return }
      const [provider, model] = JSON.parse(event.target.value)
      onChange({ provider, model, ...(route?.maxTokens !== undefined ? { maxTokens: route.maxTokens } : {}) })
    }}><option value="">{inheritLabel}</option>
      {selected && !shown && <option value={selected}>{routeName(route)}（{listed ? '当前选择' : '当前配置 · 不在模型目录'}）</option>}
      {[...groups].map(([provider, entries]) => <optgroup key={provider} label={provider}>{entries.map(model => <option key={model.id} value={JSON.stringify([provider, model.id])}>{model.name && model.name !== model.id ? `${model.name} · ` : ''}{model.id}</option>)}</optgroup>)}
    </select></label>
    {query && !matches.length && <p className="loop-boundary">没有匹配的模型。可清除搜索或继续使用当前配置。</p>}
  </div>
}

function NodeInspector({ detail, node, draft, scope, onScope, onDraft, busy, dirty, blocked, onSave, onReset, inspectorRef, onReturn, returnLabel, onEditExecution }) {
  if (!node) return <aside ref={inspectorRef} className="loop-inspector"><p className="loop-note">选择一个节点查看详情。</p></aside>
  const planned = Boolean(node.executionNodeId)
  const publication = detail.executionPublication
  const canRoute = canRouteNode(node)
  const observed = (detail.trace || []).findLast(item => item.model && traceMatchesNode(item, node, detail.graph.id))
  const { route: configured, source: configuredSource } = configuredStage(detail, node)
  const route = draft?.routes?.[node.id]
  const selectedModel = (detail.models || []).find(model => model.provider === route?.provider && model.id === route?.model)
  const efforts = effortOptions(selectedModel)
  const planSource = publication ? `发布编排 v${publication.version}` : '发布编排'
  const inherited = scope === 'session' && detail.policies?.preset?.enabled ? detail.policies.preset.routes?.[node.id] : null
  const inheritLabel = inherited ? `继承预设默认 · ${routeName(inherited)}` : '继承宿主选择'
  const editingDisabled = busy || blocked
  const changeRoute = next => {
    const routes = { ...draft.routes }
    if (next) routes[node.id] = next
    else delete routes[node.id]
    onDraft({ ...draft, routes, ...(next && !detail.policies?.[scope] && !dirty ? { enabled: true } : {}) })
  }
  return <aside ref={inspectorRef} className="loop-inspector" aria-label="节点详情">
    <button type="button" className="loop-return" onClick={onReturn}>← 返回{returnLabel}</button>
    <div className="loop-inspector-heading"><span className={`loop-kind loop-kind-${node.kind}`}>{kindName[node.kind] || node.kind}</span><span className="loop-source">来源 · {planned ? planSource : node.source}</span></div>
    <h2>{node.label}</h2>{node.description && <p className="loop-node-description">{node.description}</p>}
    {node.kind === 'model' && <div className="loop-route-comparison"><div aria-label="当前配置"><span>当前配置 <small>{configuredSource}</small></span><strong>{routeName(configured)}</strong></div><div aria-label="最近实际请求"><span>最近实际请求</span><strong>{observed ? routeName(observed) : '尚未观测到请求'}</strong></div></div>}
    {planned ? <div className="loop-observe-note">
      <p>在预设编辑中修改并发布编排后，新会话可采用新版本。</p>
      {onEditExecution && publication && <div className="loop-form-actions"><button type="button" className="loop-secondary" onClick={() => onEditExecution(publication.presetId)}>编辑执行编排</button></div>}
    </div> : canRoute && draft ? <form onSubmit={onSave} className="loop-route-form">
      <div className="loop-form-heading"><h3>模型配置</h3>{dirty && <span>未保存</span>}</div>
      <label className="loop-enable"><span><strong>启用模型接管</strong><small>控制{scope === 'session' ? '本会话' : '预设'}范围的全部阶段</small></span><input type="checkbox" aria-label="启用模型接管" checked={draft.enabled} disabled={editingDisabled} onChange={event => onDraft({ ...draft, enabled: event.target.checked })} /></label>
      {!draft.enabled && <p className="loop-boundary">此范围的模型接管已关闭；启用并保存后，阶段模型才会生效。</p>}
      <ModelPicker key={`${node.id}:${scope}`} models={detail.models || []} route={route} disabled={editingDisabled} inheritLabel={inheritLabel} onChange={changeRoute} />
      <button type="button" className="loop-inherit-stage loop-secondary" disabled={editingDisabled || !route} onClick={() => changeRoute(null)}>此阶段恢复继承</button>
      {efforts.length > 0 && <label className="loop-field"><span>推理强度</span><select aria-label="推理强度" value={route?.reasoningEffort || ''} disabled={editingDisabled} onChange={event => { const next = { ...route }; if (event.target.value) next.reasoningEffort = event.target.value; else delete next.reasoningEffort; changeRoute(next) }}><option value="">模型默认</option>{efforts.map(effort => <option key={effort.id} value={effort.id}>{effort.name || effort.id}</option>)}</select></label>}
      <label className="loop-field"><span>输出 token 上限 <small>可选</small></span><input type="number" aria-label="输出 token 上限" min="1" step="1" placeholder="使用宿主默认" disabled={editingDisabled || !route?.provider} value={route?.maxTokens ?? ''} onChange={event => changeRoute({ ...route, maxTokens: event.target.value })} /></label>
      <div className="loop-save-options"><label className="loop-field"><span>配置范围</span><select aria-label="保存范围" value={scope} disabled={editingDisabled} onChange={event => onScope(event.target.value)}><option value="session">当前会话</option><option value="preset" disabled={!detail.selectedPresetId}>此预设的默认配置</option></select></label><p>{scope === 'session' ? '会话配置优先于预设默认。恢复继承后使用预设默认或宿主选择。' : '应用于使用此预设且未覆盖配置的会话。当前会话的覆盖仍然优先。'}切换范围会保留各自的未保存修改。</p></div>
      <div className="loop-form-actions"><button className="loop-secondary" type="button" disabled={editingDisabled || !dirty && !detail.policies?.[scope]} onClick={onReset}>恢复此范围继承</button><button className="loop-primary" type="submit" disabled={editingDisabled}>{busy ? '正在保存…' : '保存配置'}</button></div>
      <p className="loop-boundary">配置在下次请求装配时生效。</p>
    </form> : <div className="loop-observe-note"><span className="loop-observe-icon"><NodeIcon kind={node.kind} /></span><h3>此节点仅供观察</h3><p>{detail.routingCapability === 'unknown-driver' ? '当前驱动尚未提供可接管的模型选择能力。组成与实际记录仍可查看。' : node.kind === 'model' ? '此模型调用由其来源管理，未开放路由配置。' : '程序与工具节点按预设执行。实际活动会显示在执行记录中。'}</p></div>}
  </aside>
}

function serializablePolicy(draft) {
  const routes = {}
  for (const [id, route] of Object.entries(draft.routes || {})) {
    if (!route.provider || !route.model) continue
    const result = { provider: route.provider, model: route.model }
    if (route.reasoningEffort) result.reasoningEffort = route.reasoningEffort
    if (route.maxTokens !== '' && route.maxTokens !== undefined && route.maxTokens !== null) {
      const maxTokens = Number(route.maxTokens)
      if (!Number.isSafeInteger(maxTokens) || maxTokens <= 0) throw new Error('输出 token 上限须为正整数。')
      result.maxTokens = maxTokens
    }
    routes[id] = result
  }
  return { enabled: draft.enabled === true, routes }
}

export function LoopWorkspace({ sessionId, visible = true, client = api }) {
  const modeId = useId()
  const [requestedDraft, setRequestedDraft] = useState(null)
  const [mode, setMode] = useState('stages')
  const [structureOpened, setStructureOpened] = useState(false)
  const [detail, setDetail] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [connected, setConnected] = useState(false)
  const [busy, setBusy] = useState(false)
  const [scope, setScope] = useState('session')
  const [selectedId, setSelectedId] = useState('host.first')
  const [draft, setDraft] = useState(null)
  const [dirty, setDirty] = useState(false)
  const [conflicted, setConflicted] = useState(false)
  const dirtyRef = useRef(false)
  const conflictRef = useRef(false)
  const draftLayers = useRef(new Map())
  const draftBase = useRef(null)
  const writeError = useRef(false)
  const scopeRef = useRef('session')
  const lifecycle = useRef(null)
  const refresh = useRef(() => {})
  const busyRef = useRef(false)
  const workspaceRef = useRef(null)
  const graphRef = useRef(null)
  const inspectorRef = useRef(null)

  useEffect(() => {
    if (!visible || !sessionId) { setLoading(false); return }
    const controller = new AbortController()
    const context = { controller, minRevision: 0, configGeneration: 0 }
    lifecycle.current = context
    let close = () => {}
    let readPromise = null
    let pendingConfig = false
    let pendingTrace = false
    let hasConnected = false
    let initialReadStarted = false
    let initialTimer
    dirtyRef.current = false
    draftBase.current = null
    writeError.current = false
    conflictRef.current = false
    draftLayers.current.clear()
    scopeRef.current = 'session'
    busyRef.current = false
    setDetail(null); setDraft(null); setLoading(true); setConnected(false); setError(''); setNotice(''); setBusy(false); setDirty(false); setConflicted(false); setScope('session'); setSelectedId('host.first')

    const load = (kind = 'configuration') => {
      if (controller.signal.aborted) return Promise.resolve()
      if (kind === 'trace' && client.observe && context.latestDetail) pendingTrace = true
      else { pendingConfig = true; context.configGeneration++ }
      if (readPromise) return readPromise
      // Batch synchronous event bursts; a full configuration read also includes trace.
      readPromise = Promise.resolve().then(async () => {
        do {
          const configuration = pendingConfig
          const generation = context.configGeneration
          pendingTrace = false
          pendingConfig = false
          try {
            const next = await (configuration ? client.inspect(sessionId, controller.signal) : client.observe(sessionId, controller.signal))
            if (controller.signal.aborted || lifecycle.current !== context) return
            if (!configuration) {
              // observe has no revision; never merge it across a requested config refresh.
              if (generation === context.configGeneration) setDetail(previous => previous ? { ...previous, trace: next.trace, running: next.running } : previous)
            } else if (next.revision >= context.minRevision) {
              context.minRevision = next.revision
              context.latestDetail = next
              context.configReads = (context.configReads || 0) + 1
              setDetail(next)
              setSelectedId(previous => next.graph.nodes.some(node => node.id === previous) ? previous : (modelStages(next.graph)[0]?.id ?? next.graph.entryNodeId ?? next.graph.nodes[0]?.id))
              if (!dirtyRef.current && !conflictRef.current) {
                draftBase.current = { revision: next.revision, presetId: next.selectedPresetId }
                setDraft(layerPolicy(next, scopeRef.current))
              }
            }
            if (!writeError.current) setError('')
            setLoading(false)
          } catch (cause) {
            if (!controller.signal.aborted) { if (!writeError.current) setError(cause.message || '无法读取 Loop Studio。'); setLoading(false) }
          }
        } while ((pendingConfig || pendingTrace) && !controller.signal.aborted)
      }).finally(() => { readPromise = null })
      return readPromise
    }
    refresh.current = load
    const startInitialRead = () => {
      if (initialReadStarted || controller.signal.aborted) return
      initialReadStarted = true
      clearTimeout(initialTimer)
      void load()
    }
    // Usually inspect after the stream handshake. If it is slow/unavailable, read
    // anyway, then reread on connection to close the interval without a stream.
    close = client.subscribe(sessionId, event => {
      if (controller.signal.aborted || event.sessionId && event.sessionId !== sessionId) return
      if (event.type === 'connected') {
        setConnected(true)
        if (hasConnected || initialReadStarted) void load()
        else startInitialRead()
        hasConnected = true
      } else if (event.type === 'changed') {
        if (!initialReadStarted) startInitialRead()
        else void load(event.reason === 'trace' ? 'trace' : 'configuration')
      }
    }, () => { if (!controller.signal.aborted) { setConnected(false); startInitialRead() } })
    initialTimer = setTimeout(startInitialRead, 100)
    return () => {
      controller.abort()
      clearTimeout(initialTimer)
      close()
      if (lifecycle.current === context) { lifecycle.current = null; refresh.current = () => {} }
    }
  }, [sessionId, visible, client])

  const editDraft = next => { dirtyRef.current = true; setDirty(true); setDraft(next); setNotice('') }
  const selectNode = id => {
    setSelectedId(id)
    if (workspaceRef.current?.clientWidth > 0 && workspaceRef.current.clientWidth < 680) inspectorRef.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' })
  }
  const changeScope = next => {
    if (conflictRef.current || next === scopeRef.current) return
    if (dirtyRef.current) draftLayers.current.set(scopeRef.current, { draft, base: draftBase.current })
    else draftLayers.current.delete(scopeRef.current)
    scopeRef.current = next; setScope(next)
    const cached = draftLayers.current.get(next)
    draftBase.current = cached?.base ?? { revision: detail.revision, presetId: detail.selectedPresetId }
    dirtyRef.current = Boolean(cached); setDirty(Boolean(cached))
    writeError.current = false; setError('')
    setDraft(cached?.draft ?? layerPolicy(detail, next)); setNotice('')
  }
  const reloadDraft = async () => {
    const context = lifecycle.current
    if (!detail || !context || busyRef.current) return
    busyRef.current = true; setBusy(true)
    // Preserve the draft until a fresh configuration has actually been read.
    try {
      const before = context.configReads || 0
      await refresh.current()
      if (context.controller.signal.aborted || lifecycle.current !== context) return
      const next = context.latestDetail
      if (!next || before === context.configReads) return
      draftLayers.current.delete(scopeRef.current)
      draftBase.current = { revision: next.revision, presetId: next.selectedPresetId }
      dirtyRef.current = false; setDirty(false)
      conflictRef.current = false; setConflicted(false)
      writeError.current = false; setError('')
      setDraft(layerPolicy(next, scopeRef.current)); setNotice('')
    }
    finally {
      if (!context.controller.signal.aborted && lifecycle.current === context) { busyRef.current = false; setBusy(false) }
    }
  }
  const persist = async reset => {
    const context = lifecycle.current
    const base = draftBase.current
    if (!detail || !context || !base || busyRef.current || conflictRef.current || base.presetId !== detail.selectedPresetId) return
    busyRef.current = true
    writeError.current = false
    setBusy(true); setError(''); setNotice('')
    try {
      const input = { scope, ...(scope === 'preset' ? { presetId: base.presetId } : {}), ...(typeof base.presetId === 'string' ? { expectedPresetId: base.presetId } : {}), expectedRevision: base.revision }
      const result = reset ? await client.resetPolicy(sessionId, input, context.controller.signal) : await client.savePolicy(sessionId, { ...input, policy: serializablePolicy(draft) }, context.controller.signal)
      if (context.controller.signal.aborted || lifecycle.current !== context) return
      context.minRevision = Math.max(context.minRevision, result.revision)
      draftBase.current = { revision: result.revision, presetId: base.presetId }
      dirtyRef.current = false; setDirty(false)
      draftLayers.current.delete(scope)
      setNotice(reset ? '已恢复继承' : '配置已保存')
      await refresh.current()
    } catch (cause) {
      if (!context.controller.signal.aborted && lifecycle.current === context) {
        writeError.current = true; setError(cause.message || '保存配置失败。')
        if (cause.code === 'revision-conflict') { conflictRef.current = true; setConflicted(true) }
      }
    } finally {
      if (!context.controller.signal.aborted && lifecycle.current === context) { busyRef.current = false; setBusy(false) }
    }
  }

  const preset = detail?.presets?.find(item => item.id === detail.selectedPresetId)
  const presetName = preset?.name || preset?.title || detail?.selectedPresetId || '未选择预设'
  const node = detail?.graph?.nodes.find(item => item.id === selectedId)
  const changedPreset = Boolean(dirty && detail && draftBase.current?.presetId !== detail.selectedPresetId)
  const draftWarning = changedPreset ? '当前预设已切换。草稿仍属于先前预设，重新载入后才能保存。' : conflicted || dirty && (writeError.current || detail?.revision !== draftBase.current?.revision) ? '草稿保留。重新载入配置会丢弃未保存修改，并读取当前配置。' : ''
  const openMode = next => {
    setMode(next)
    if (next === 'stages' && !modelStages(detail?.graph).some(item => item.id === selectedId)) setSelectedId(modelStages(detail?.graph)[0]?.id)
    if (next === 'structure') setStructureOpened(true)
  }
  const openPresetExecution = presetId => {
    if (!presetId) return
    setRequestedDraft({ presetId })
    openMode('structure')
    workspaceRef.current?.ownerDocument.getElementById(`${modeId}-structure`)?.focus()
  }
  const structureMode = mode === 'structure'
  const stagesMode = mode === 'stages'
  return <div ref={workspaceRef} className="dsh-loop-workspace" data-loop-session={sessionId}>
    <header className="loop-heading"><div className="loop-heading-title"><span className="loop-brand"><LoopIcon size={16} />LOOP STUDIO</span><h1>{structureMode ? '预设结构' : stagesMode ? '阶段模型' : 'Agent Loop'}</h1></div>{!structureMode && <button type="button" className="loop-refresh" aria-label="刷新执行流程" title="刷新执行流程" disabled={loading || busy || !sessionId} onClick={() => { void refresh.current() }}><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 7v5h-5M4 17v-5h5m10.4-3A8 8 0 0 0 5.7 5.7L4 8m16 8-1.7 2.3A8 8 0 0 1 4.6 15" /></svg></button>}</header>
    <ViewTabs id={modeId} label="Loop Studio 视图" className="loop-mode-tabs" options={workspaceViews} active={mode} onChange={openMode} />
    <div className="loop-view" role="tabpanel" id={`${modeId}-${stagesMode ? 'stages' : 'flow'}-panel`} aria-labelledby={`${modeId}-${stagesMode ? 'stages' : 'flow'}`} hidden={structureMode}>
    {error && <div role="alert" className="loop-error"><span>{error}</span><button type="button" aria-label="关闭错误提示" onClick={() => { if (!conflictRef.current) writeError.current = false; setError('') }}>×</button></div>}
    {notice && <div role="status" className="loop-notice">{notice}</div>}
    {!sessionId ? <div className="loop-loading">选择会话以查看执行流程。</div> : loading ? <div className="loop-loading" role="status">正在读取预设与执行流程…</div> : detail ? <div className="loop-scroll">
      <div className="loop-overview"><div><span className="loop-eyebrow">当前会话的预设</span><strong>{presetName}</strong></div><span className={`loop-live ${detail.running ? 'is-running' : connected ? 'is-connected' : ''}`}><i />{detail.running ? '正在执行' : connected ? '已同步' : '等待连接'}</span></div>
      {detail.diagnostics?.length > 0 && <div className="loop-diagnostics">{detail.diagnostics.map((item, index) => <p key={index}>{typeof item === 'string' ? item : item.message || item.code}</p>)}</div>}
      {draftWarning && <div className="loop-diagnostics"><p>{draftWarning}</p><div className="loop-form-actions"><button type="button" className="loop-secondary" disabled={busy} onClick={() => void reloadDraft()}>重新载入配置</button></div></div>}
      {!stagesMode && <Composition detail={detail} presetName={presetName} />}
      <div className="loop-main">{stagesMode ? <StageModels detail={detail} selectedId={selectedId} onSelect={selectNode} draft={draft} scope={scope} dirty={dirty} listRef={graphRef} /> : <LoopGraph graph={detail.graph} selectedId={selectedId} onSelect={selectNode} trace={detail.trace || []} executionPublication={detail.executionPublication} graphRef={graphRef} />}<NodeInspector detail={detail} node={node} onEditExecution={openPresetExecution} draft={draft} scope={scope} onScope={changeScope} onDraft={editDraft} busy={busy} dirty={dirty} blocked={changedPreset || conflicted} onSave={event => { event.preventDefault(); void persist(false) }} onReset={() => void persist(true)} inspectorRef={inspectorRef} returnLabel={stagesMode ? '阶段模型' : '执行流程'} onReturn={() => graphRef.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' })} /></div>
      <Activity trace={detail.trace || []} graph={detail.graph} />
    </div> : <div className="loop-loading">暂时无法读取此会话。点击刷新重试。</div>}
    </div>
    <div className="loop-view" role="tabpanel" id={`${modeId}-${stagesMode ? 'flow' : 'stages'}-panel`} aria-labelledby={`${modeId}-${stagesMode ? 'flow' : 'stages'}`} hidden />
    <div className="loop-view" role="tabpanel" id={`${modeId}-structure-panel`} aria-labelledby={`${modeId}-structure`} hidden={!structureMode}>
      {structureOpened && (sessionId ? <PresetEditor key={sessionId} sessionId={sessionId} active={visible && structureMode} client={client} currentPresetId={detail?.selectedPresetId} currentPresetName={presetName} models={detail?.models} requestedDraft={requestedDraft} onSelected={() => { void refresh.current() }} /> : <div className="loop-loading">选择会话后打开预设结构。</div>)}
    </div>
  </div>
}
