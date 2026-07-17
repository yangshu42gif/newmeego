import { useState, useRef, useEffect } from 'react'
import { useStore } from './store'
import type { TaskStatus, AuthLevel, Member, KBType, FlowNode } from './types'
import { Dialog, type DialogConfig } from './Dialog'
import './App.css'

// ===== Constants =====
const STATUS_COLUMNS: { status: TaskStatus; label: string; color: string }[] = [
  { status: 'backlog', label: 'Backlog', color: '#5c5f6e' },
  { status: 'todo', label: 'To Do', color: '#3b82f6' },
  { status: 'in_progress', label: 'In Progress', color: '#f59e0b' },
  { status: 'in_review', label: 'In Review', color: '#a855f7' },
  { status: 'done', label: 'Done', color: '#22c55e' },
  { status: 'blocked', label: 'Blocked', color: '#ef4444' },
]

const AUTH_LEVELS: { value: AuthLevel; label: string; desc: string }[] = [
  { value: 'autonomous', label: 'Autonomous', desc: '直接执行，事后通知，不阻断' },
  { value: 'auto_notify', label: 'Auto + Notify', desc: '直接执行，实时推送进度' },
  { value: 'pre_approve', label: 'Pre-Approve', desc: '预批准范围内直接执行' },
  { value: 'proposal', label: 'Proposal', desc: '提案 → 审批 → 落地' },
  { value: 'read_only', label: 'Read-Only', desc: '只能读和建议，写操作需审批' },
]

const ALL_OPS = ['create_task', 'update_status', 'update_field', 'assign_member', 'submit_artifact', 'publish']

const STREAM_COLORS: Record<string, string> = {
  thinking: '#8b8e9c', action: '#6366f1', output: '#22c55e', error: '#ef4444', done: '#22c55e', info: '#06b6d4',
}

const NODE_ICONS: Record<string, string> = {
  start: '▶', task: '📋', review: '👁', approval: '✋', agent_work: '🤖', decision: '🔀', end: '✓',
}

function formatTime(iso: string): string {
  const d = new Date(iso)
  const now = new Date()
  const diff = now.getTime() - d.getTime()
  if (diff < 60000) return '刚刚'
  if (diff < 3600000) return `${Math.floor(diff / 60000)}分钟前`
  if (diff < 86400000) return `${Math.floor(diff / 3600000)}小时前`
  return d.toLocaleDateString('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function Avatar({ member, size = 24 }: { member: Member; size?: number }) {
  return (
    <div className="member-avatar" style={{ width: size, height: size, fontSize: size * 0.5, background: member.color }}>
      {member.avatar}
    </div>
  )
}

export default function App() {
  const {
    members, tasks, proposals, operations, agentSwitches, authorizations, notifications,
    streamEvents, kbEntries, timeline, chatMessages, conversations, flowTemplates, taskFlows,
    currentUserId, selectedTaskId, filterOwnerType,
    setSelectedTask, setFilterOwnerType,
    createTask, updateTaskStatus, updateTaskField, assignMember, removeMember, deleteTask, addArtifact,
    undo, redo, undoLastN,
    createProposal, approveProposal, rejectProposal,
    grantAuthorization, revokeAuthorization, updateAuthLevel,
    switchAgent,
    markNotificationRead, clearNotifications,
    startAgentStream, pushStreamEvent, clearStreamEvents,
    addKBEntry, updateKBEntry, deleteKBEntry, autoGenerateKB,
    addTimelineEntry,
    sendMessage, getOrCreateConversation,
    applyFlowTemplate, addFlowNode, removeFlowNode, completeFlowNode, suggestFlowTemplate,
  } = useStore()

  const [activeTab, setActiveTab] = useState<'board' | 'proposals' | 'auth' | 'knowledge' | 'flow'>('board')
  const [showNotif, setShowNotif] = useState(false)
  const [showCreateModal, setShowCreateModal] = useState(false)
  const [drawerTab, setDrawerTab] = useState<'detail' | 'stream' | 'timeline' | 'chat' | 'history' | 'proposals' | 'switch' | 'flow'>('detail')
  const [showSwitchPanel, setShowSwitchPanel] = useState(false)
  const [chatInput, setChatInput] = useState('')
  const [streamRunning, setStreamRunning] = useState(false)
  const [kbFilter, setKbFilter] = useState<KBType | 'all'>('all')
  const [dialog, setDialog] = useState<DialogConfig | null>(null)
  const notifRef = useRef<HTMLDivElement>(null)
  const chatEndRef = useRef<HTMLDivElement>(null)
  const streamEndRef = useRef<HTMLDivElement>(null)

  const showDialog = (cfg: DialogConfig) => setDialog(cfg)

  // Convenience wrappers that feel like the old prompt/confirm/alert
  const dialogPrompt = (title: string, opts?: { message?: string; placeholder?: string; defaultValue?: string; multiline?: boolean; confirmText?: string }) =>
    new Promise<string | null>((resolve) => {
      showDialog({ kind: 'prompt', title, message: opts?.message, placeholder: opts?.placeholder, defaultValue: opts?.defaultValue, multiline: opts?.multiline, confirmText: opts?.confirmText, onConfirm: (v) => resolve(v) })
      // We need to handle cancel — patch: store a cancel handler
    })
  const dialogConfirm = (title: string, message: string, opts?: { danger?: boolean; confirmText?: string; cancelText?: string }) =>
    new Promise<boolean>((resolve) => {
      showDialog({ kind: 'confirm', title, message, danger: opts?.danger, confirmText: opts?.confirmText, cancelText: opts?.cancelText, onConfirm: () => resolve(true) })
    })
  const dialogAlert = (title: string, message: string) =>
    new Promise<void>((resolve) => {
      showDialog({ kind: 'confirm', title, message, confirmText: '知道了', cancelText: '', onConfirm: () => resolve() })
    })
  const dialogSelect = (title: string, options: { value: string; label: string }[], opts?: { message?: string; defaultValue?: string; confirmText?: string }) =>
    new Promise<string | null>((resolve) => {
      showDialog({ kind: 'select', title, options, message: opts?.message, defaultValue: opts?.defaultValue, confirmText: opts?.confirmText, onConfirm: (v) => resolve(v) })
    })
  const dialogForm = (title: string, fields: { key: string; label: string; type?: 'text' | 'textarea' | 'select'; placeholder?: string; defaultValue?: string; options?: { value: string; label: string }[] }[], opts?: { confirmText?: string }) =>
    new Promise<Record<string, string> | null>((resolve) => {
      showDialog({ kind: 'form', title, fields, confirmText: opts?.confirmText, onConfirm: (v) => resolve(v) })
    })

  const closeDialog = () => {
    // For promise-based wrappers, resolve null/false on cancel
    if (dialog) {
      if (dialog.kind === 'prompt') dialog.onConfirm('')  // empty = cancelled
      else if (dialog.kind === 'select') dialog.onConfirm('')
      else if (dialog.kind === 'form') dialog.onConfirm({})
      else if (dialog.kind === 'confirm' && !dialog.onConfirm.toString().includes('resolve(true)')) {
        // confirm cancel — do nothing, promise already pending
      }
    }
    setDialog(null)
  }

  const currentUser = members.find(m => m.id === currentUserId)!
  const selectedTask = tasks.find(t => t.id === selectedTaskId) || null
  const unreadCount = notifications.filter(n => !n.read).length

  const filteredTasks = filterOwnerType === 'all' ? tasks : tasks.filter(t => t.ownerType === filterOwnerType)
  const getMember = (id: string) => members.find(m => m.id === id)
  const taskOps = selectedTask ? operations.filter(o => o.taskId === selectedTask.id) : []
  const taskProposals = selectedTask ? proposals.filter(p => p.taskId === selectedTask.id) : []
  const taskSwitches = selectedTask ? agentSwitches.filter(s => s.taskId === selectedTask.id) : []
  const taskStreamEvents = selectedTask ? streamEvents.filter(e => e.taskId === selectedTask.id) : []
  const taskTimeline = selectedTask ? timeline.filter(t => t.taskId === selectedTask.id) : []
  const taskChatMsgs = selectedTask ? chatMessages.filter(m => m.scope === 'task' && m.scopeId === selectedTask.id) : []
  const taskFlow = selectedTask ? taskFlows.find(f => f.taskId === selectedTask.id) : null

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) setShowNotif(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [])

  useEffect(() => { chatEndRef.current?.scrollIntoView({ behavior: 'smooth' }) }, [taskChatMsgs.length])
  useEffect(() => { streamEndRef.current?.scrollIntoView({ behavior: 'smooth' }) }, [taskStreamEvents.length])

  // Simulate agent streaming work
  const simulateAgentWork = (taskId: string, agentId: string) => {
    if (streamRunning) return
    setStreamRunning(true)
    const agent = getMember(agentId)
    const task = tasks.find(t => t.id === taskId)
    startAgentStream(taskId, agentId)

    const steps: { type: 'thinking' | 'action' | 'output' | 'done'; content: string; progress: number }[] = [
      { type: 'thinking', content: `分析任务需求: ${task?.title}...`, progress: 5 },
      { type: 'thinking', content: '检索知识库中相关文档和最佳实践...', progress: 10 },
      { type: 'action', content: '制定执行计划：\n1. 分析现有代码结构\n2. 设计模块接口\n3. 实现核心逻辑\n4. 编写测试用例', progress: 20 },
      { type: 'action', content: '正在分析现有代码结构...', progress: 30 },
      { type: 'output', content: '✅ 发现有 3 个可复用的模块，建议接入 AuthService 接口', progress: 40 },
      { type: 'action', content: '正在设计模块接口...', progress: 50 },
      { type: 'output', content: '✅ 接口设计完成，包含 token 签发、验证、刷新 3 个方法', progress: 60 },
      { type: 'action', content: '正在实现核心逻辑...', progress: 70 },
      { type: 'output', content: '✅ JWT 签发逻辑已完成，支持 HS256 算法', progress: 75 },
      { type: 'output', content: '✅ 验证中间件已完成，支持 token 过期检查', progress: 80 },
      { type: 'action', content: '正在编写测试用例...', progress: 85 },
      { type: 'output', content: '✅ 12 个测试用例全部通过，覆盖率 87%', progress: 90 },
      { type: 'thinking', content: '检查代码质量和安全性...', progress: 95 },
      { type: 'done', content: `🎉 ${agent?.name} 任务执行完成！所有测试通过，覆盖率达标。`, progress: 100 },
    ]

    let i = 0
    const interval = setInterval(() => {
      if (i >= steps.length) {
        clearInterval(interval)
        setStreamRunning(false)
        return
      }
      const step = steps[i]
      pushStreamEvent(taskId, agentId, step.type, step.content, step.progress)
      i++
    }, 800)
  }

  return (
    <div className="app">
      {/* ===== Topbar ===== */}
      <div className="topbar">
        <div className="topbar-logo">
          <span className="logo-icon">🤝</span>
          CoPilot PM <span style={{ fontSize: '10px', color: 'var(--text-faint)', fontWeight: 400 }}>V2</span>
        </div>
        <div className="topbar-tabs">
          <button className={`topbar-tab ${activeTab === 'board' ? 'active' : ''}`} onClick={() => setActiveTab('board')}>任务看板</button>
          <button className={`topbar-tab ${activeTab === 'proposals' ? 'active' : ''}`} onClick={() => setActiveTab('proposals')}>提案审批</button>
          <button className={`topbar-tab ${activeTab === 'auth' ? 'active' : ''}`} onClick={() => setActiveTab('auth')}>Agent 授权</button>
          <button className={`topbar-tab ${activeTab === 'knowledge' ? 'active' : ''}`} onClick={() => setActiveTab('knowledge')}>知识库</button>
          <button className={`topbar-tab ${activeTab === 'flow' ? 'active' : ''}`} onClick={() => setActiveTab('flow')}>流程模板</button>
        </div>
        <div className="topbar-right">
          <div ref={notifRef} style={{ position: 'relative' }}>
            <button className="notif-btn" onClick={() => setShowNotif(!showNotif)}>
              🔔{unreadCount > 0 && <span className="notif-badge">{unreadCount}</span>}
            </button>
            {showNotif && (
              <div className="notif-dropdown">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 14px', borderBottom: '1px solid var(--border)' }}>
                  <span style={{ fontSize: '13px', fontWeight: 600 }}>通知</span>
                  <button className="btn btn-ghost btn-sm" onClick={clearNotifications}>清空</button>
                </div>
                {notifications.length === 0 ? <div className="empty-state">暂无通知</div> : notifications.map(n => (
                  <div key={n.id} className={`notif-item ${n.read ? '' : 'unread'}`} onClick={() => markNotificationRead(n.id)}>
                    <div className="notif-item-title"><span className={`notif-level-dot ${n.level}`} />{n.title}</div>
                    <div className="notif-item-msg">{n.message}</div>
                    <div className="notif-item-time">{formatTime(n.timestamp)}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="user-chip"><Avatar member={currentUser} size={20} />{currentUser.name}</div>
        </div>
      </div>

      <div className="main">
        {/* ===== Sidebar ===== */}
        <div className="sidebar">
          <div className="sidebar-section">
            <div className="sidebar-label">筛选</div>
            <button className={`filter-btn ${filterOwnerType === 'all' ? 'active' : ''}`} onClick={() => setFilterOwnerType('all')}>
              <span className="filter-dot" style={{ background: 'var(--text-dim)' }} />全部任务</button>
            <button className={`filter-btn ${filterOwnerType === 'human' ? 'active' : ''}`} onClick={() => setFilterOwnerType('human')}>
              <span className="filter-dot" style={{ background: 'var(--blue)' }} />人类负责</button>
            <button className={`filter-btn ${filterOwnerType === 'agent' ? 'active' : ''}`} onClick={() => setFilterOwnerType('agent')}>
              <span className="filter-dot" style={{ background: 'var(--purple)' }} />Agent 负责</button>
            <button className={`filter-btn ${filterOwnerType === 'hybrid' ? 'active' : ''}`} onClick={() => setFilterOwnerType('hybrid')}>
              <span className="filter-dot" style={{ background: 'var(--cyan)' }} />人机混合</button>
          </div>
          <div className="sidebar-section">
            <div className="sidebar-label">成员</div>
            {members.map(m => (
              <div key={m.id} className="member-row">
                <Avatar member={m} size={24} /><span>{m.name}</span>
                <span className={`member-type-badge ${m.type}`}>{m.type === 'agent' ? 'AI' : '人'}</span>
              </div>
            ))}
          </div>
        </div>

        {/* ===== Content ===== */}
        <div className="content">
          {/* ===== Board ===== */}
          {activeTab === 'board' && (
            <>
              <div className="content-header">
                <span className="content-title">任务看板</span>
                <button className="btn btn-primary btn-sm" onClick={() => setShowCreateModal(true)}>+ 新建任务</button>
              </div>
              <div className="kanban">
                {STATUS_COLUMNS.map(col => {
                  const colTasks = filteredTasks.filter(t => t.status === col.status)
                  return (
                    <div key={col.status} className="kanban-column">
                      <div className="kanban-col-header">
                        <span style={{ color: col.color }}>● {col.label}</span>
                        <span className="kanban-col-count">{colTasks.length}</span>
                      </div>
                      {colTasks.map(task => {
                        const assignees = task.assigneeIds.map(id => getMember(id)).filter(Boolean) as Member[]
                        const agent = task.currentAgentId ? getMember(task.currentAgentId) : null
                        const flow = taskFlows.find(f => f.taskId === task.id)
                        const flowProgress = flow ? (flow.nodes.filter(n => n.status === 'done').length / flow.nodes.length * 100) : 0
                        return (
                          <div key={task.id} className="task-card" onClick={() => { setSelectedTask(task.id); setDrawerTab('detail') }}>
                            <div className="task-card-title">{task.title}</div>
                            <div className="task-card-desc">{task.description}</div>
                            {flow && flowProgress > 0 && (
                              <div style={{ margin: '6px 0' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '10px', color: 'var(--text-faint)', marginBottom: '2px' }}>
                                  <span>流程进度</span><span>{Math.round(flowProgress)}%</span>
                                </div>
                                <div style={{ height: '3px', background: 'var(--bg)', borderRadius: '2px', overflow: 'hidden' }}>
                                  <div style={{ height: '100%', width: `${flowProgress}%`, background: 'var(--accent)', borderRadius: '2px', transition: 'width 0.3s' }} />
                                </div>
                              </div>
                            )}
                            <div className="task-card-footer">
                              <div className="task-assignees">
                                {assignees.map(a => <div key={a.id} className="task-assignee" style={{ background: a.color }} title={a.name}>{a.avatar}</div>)}
                              </div>
                              <span className={`owner-badge ${task.ownerType}`}>{task.ownerType === 'human' ? '👤 人类' : task.ownerType === 'agent' ? '🤖 Agent' : '🤝 混合'}</span>
                            </div>
                            {agent && <div className="task-card-agent">{agent.avatar} 当前由 {agent.name} 执行</div>}
                          </div>
                        )
                      })}
                    </div>
                  )
                })}
              </div>
            </>
          )}

          {/* ===== Proposals ===== */}
          {activeTab === 'proposals' && (
            <>
              <div className="content-header"><span className="content-title">提案审批队列</span></div>
              <div style={{ padding: '16px 20px', overflowY: 'auto', flex: 1 }}>
                {proposals.length === 0 ? <div className="empty-state">暂无提案。Agent 在 Proposal 授权级别下操作时会在此生成提案等待审批。</div> : proposals.map(p => {
                  const proposer = getMember(p.proposerId); const task = tasks.find(t => t.id === p.taskId)
                  return (
                    <div key={p.id} className="proposal-card">
                      <div className="proposal-header">
                        <span className="proposal-type">{p.type}</span>
                        <span className={`proposal-status ${p.status}`}>{p.status}</span>
                      </div>
                      <div className="proposal-desc">{p.description}</div>
                      <div style={{ fontSize: '11px', color: 'var(--text-dim)', marginBottom: '8px' }}>提案人: {proposer?.avatar} {proposer?.name} · 任务: {task?.title} · {formatTime(p.createdAt)}</div>
                      {p.reviewComment && <div style={{ fontSize: '11px', color: 'var(--text-dim)', marginBottom: '8px', fontStyle: 'italic' }}>审批意见: {p.reviewComment}</div>}
                      {p.status === 'pending' && (
                        <div className="proposal-actions">
                          <button className="btn btn-success btn-sm" onClick={() => approveProposal(p.id)}>批准</button>
                          <button className="btn btn-danger btn-sm" onClick={async () => { const c = await dialogPrompt('拒绝提案', { message: '拒绝理由（可选）:', placeholder: '输入拒绝理由...', multiline: true, confirmText: '拒绝' }); rejectProposal(p.id, c || undefined) }}>拒绝</button>
                          <button className="btn btn-ghost btn-sm" onClick={() => { setSelectedTask(p.taskId); setActiveTab('board') }}>查看任务</button>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </>
          )}

          {/* ===== Auth ===== */}
          {activeTab === 'auth' && (
            <>
              <div className="content-header">
                <span className="content-title">Agent 授权管理</span>
                <button className="btn btn-primary btn-sm" onClick={async () => {
                  const vals = await dialogForm('新增授权', [
                  { key: 'agentId', label: 'Agent', type: 'select', placeholder: '选择 Agent...', options: members.filter(m => m.type === 'agent').map(m => ({ value: m.id, label: `${m.avatar} ${m.name}` })) },
                  { key: 'level', label: '授权级别', type: 'select', options: AUTH_LEVELS.map(l => ({ value: l.value, label: l.label })) },
                  ])
                if (!vals || !vals.agentId || !vals.level) return
                  grantAuthorization({ agentId: vals.agentId, granterId: currentUserId, level: vals.level as AuthLevel, operationTypes: ALL_OPS, riskThreshold: 'reversible', revocable: true })
                }}>+ 新增授权</button>
              </div>
              <div style={{ padding: '16px 20px', overflowY: 'auto', flex: 1 }}>
                <div style={{ fontSize: '12px', color: 'var(--text-dim)', marginBottom: '12px', padding: '10px', background: 'var(--bg-card)', borderRadius: 'var(--radius)' }}>
                  💡 授权层级由宽到严：Autonomous → Auto+Notify → Pre-Approve → Proposal → Read-Only。人类可随时撤销。
                </div>
                {authorizations.map(auth => {
                  const agent = getMember(auth.agentId); const granter = getMember(auth.granterId)
                  if (!agent || !granter) return null
                  return (
                    <div key={auth.id} className="auth-card" style={{ opacity: auth.active ? 1 : 0.5 }}>
                      <div className="auth-header">
                        <div className="auth-agent-info">
                          <Avatar member={agent} size={28} />
                          <div><div style={{ fontSize: '13px', fontWeight: 600 }}>{agent.name}</div><div style={{ fontSize: '10px', color: 'var(--text-faint)' }}>由 {granter.name} 授权</div></div>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <select className="auth-level-select" value={auth.level} onChange={e => updateAuthLevel(auth.id, e.target.value as AuthLevel)} disabled={!auth.active}>
                            {AUTH_LEVELS.map(l => <option key={l.value} value={l.value}>{l.label}</option>)}
                          </select>
                          {auth.active ? <button className="btn btn-danger btn-sm" onClick={() => revokeAuthorization(auth.id)}>撤销</button> : <span style={{ fontSize: '10px', color: 'var(--text-faint)' }}>已撤销</span>}
                        </div>
                      </div>
                      <div style={{ fontSize: '11px', color: 'var(--text-dim)' }}>{AUTH_LEVELS.find(l => l.value === auth.level)?.desc}</div>
                      <div style={{ fontSize: '10px', color: 'var(--text-faint)', marginTop: '6px' }}>风险阈值: {auth.riskThreshold}</div>
                      <div className="auth-ops">{auth.operationTypes.map(op => <span key={op} className="auth-op-tag">{op}</span>)}</div>
                    </div>
                  )
                })}
              </div>
            </>
          )}

          {/* ===== Knowledge Base ===== */}
          {activeTab === 'knowledge' && (
            <>
              <div className="content-header">
                <span className="content-title">知识库</span>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <select className="auth-level-select" value={kbFilter} onChange={e => setKbFilter(e.target.value as KBType | 'all')}>
                    <option value="all">全部</option><option value="enterprise">企业知识库</option><option value="project">项目知识库</option><option value="personal">个人知识库</option>
                  </select>
                  <button className="btn btn-primary btn-sm" onClick={async () => {
                    const vals = await dialogForm('新增知识条目', [
                    { key: 'title', label: '知识标题', placeholder: '输入标题...' },
                    { key: 'content', label: '知识内容', type: 'textarea', placeholder: '输入内容...' },
                  ])
                    if (!vals || !vals.title) return
                    addKBEntry({ kbType: 'project', projectId: 'p1', title: vals.title, content: vals.content || '', tags: ['手动'], createdBy: currentUserId, autoGenerated: false })
                  }}>+ 新增</button>
                </div>
              </div>
              <div style={{ padding: '16px 20px', overflowY: 'auto', flex: 1 }}>
                <div style={{ fontSize: '12px', color: 'var(--text-dim)', marginBottom: '12px', padding: '10px', background: 'var(--bg-card)', borderRadius: 'var(--radius)' }}>
                  📚 知识库分为企业级、项目级、个人级。AI 会在每次任务交付后自动沉淀经验和最佳实践。带 🤖 标记的为 AI 自动生成。
                </div>
                {kbEntries.filter(e => kbFilter === 'all' || e.kbType === kbFilter).map(entry => {
                  const author = getMember(entry.createdBy)
                  return (
                    <div key={entry.id} className="auth-card">
                      <div className="auth-header">
                        <div>
                          <div style={{ fontSize: '13px', fontWeight: 600 }}>
                            {entry.autoGenerated && <span style={{ marginRight: '4px' }}>🤖</span>}
                            {entry.title}
                          </div>
                          <div style={{ fontSize: '10px', color: 'var(--text-faint)', marginTop: '2px' }}>
                            {entry.kbType === 'enterprise' ? '🏢 企业知识库' : entry.kbType === 'project' ? '📁 项目知识库' : '👤 个人知识库'}
                            {' · '}{author?.name} · {formatTime(entry.updatedAt)}
                          </div>
                        </div>
                        <div style={{ display: 'flex', gap: '4px' }}>
                          <button className="btn btn-ghost btn-sm" onClick={async () => { const c = await dialogPrompt('编辑知识内容', { defaultValue: entry.content, multiline: true, confirmText: '保存' }); if (c !== null) updateKBEntry(entry.id, c) }}>编辑</button>
                          <button className="btn btn-danger btn-sm" onClick={() => deleteKBEntry(entry.id)}>删除</button>
                        </div>
                      </div>
                      <div style={{ fontSize: '12px', color: 'var(--text-dim)', whiteSpace: 'pre-wrap', lineHeight: '1.6', marginTop: '6px' }}>{entry.content}</div>
                      <div className="auth-ops">{entry.tags.map(t => <span key={t} className="auth-op-tag">{t}</span>)}</div>
                    </div>
                  )
                })}
              </div>
            </>
          )}

          {/* ===== Flow Templates ===== */}
          {activeTab === 'flow' && (
            <>
              <div className="content-header"><span className="content-title">流程模板管理</span></div>
              <div style={{ padding: '16px 20px', overflowY: 'auto', flex: 1 }}>
                <div style={{ fontSize: '12px', color: 'var(--text-dim)', marginBottom: '12px', padding: '10px', background: 'var(--bg-card)', borderRadius: 'var(--radius)' }}>
                  🔀 支持 SOP 流程模板，类似 Meego 的节点流。人和 Agent 都可以基于任务智能选择流程模板，也可临时增删节点。
                </div>
                {flowTemplates.map(tpl => (
                  <div key={tpl.id} className="auth-card">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                      <div><span style={{ fontSize: '14px', fontWeight: 600 }}>{tpl.name}</span><span style={{ fontSize: '10px', color: 'var(--text-faint)', marginLeft: '8px' }}>{tpl.category}</span></div>
                      <span style={{ fontSize: '10px', color: 'var(--text-faint)' }}>{tpl.isBuiltIn ? '内置' : '自定义'}</span>
                    </div>
                    <div style={{ fontSize: '11px', color: 'var(--text-dim)', marginBottom: '10px' }}>{tpl.description}</div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '2px', flexWrap: 'wrap' }}>
                      {tpl.nodes.map((n, i) => (
                        <div key={n.id} style={{ display: 'flex', alignItems: 'center', gap: '2px' }}>
                          <div style={{ padding: '4px 10px', background: 'var(--bg)', borderRadius: 'var(--radius-sm)', fontSize: '11px', border: '1px solid var(--border)' }}>
                            <span style={{ marginRight: '4px' }}>{NODE_ICONS[n.type]}</span>{n.label}
                            <span style={{ marginLeft: '4px', fontSize: '9px', color: n.assigneeType === 'agent' ? 'var(--purple)' : n.assigneeType === 'human' ? 'var(--blue)' : 'var(--text-faint)' }}>
                              {n.assigneeType === 'agent' ? 'AI' : n.assigneeType === 'human' ? '人' : '任意'}
                            </span>
                          </div>
                          {i < tpl.nodes.length - 1 && <span style={{ color: 'var(--text-faint)', fontSize: '10px' }}>→</span>}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>

      {/* ===== Task Detail Drawer ===== */}
      {selectedTask && (
        <div className="drawer-overlay" onClick={(e) => { if (e.target === e.currentTarget) setSelectedTask(null) }}>
          <div className="drawer" style={{ width: '640px' }}>
            <div className="drawer-header">
              <div className="drawer-title">{selectedTask.title}</div>
              <button className="drawer-close" onClick={() => setSelectedTask(null)}>✕</button>
            </div>
            <div className="drawer-tabs" style={{ flexWrap: 'wrap' }}>
              <button className={`drawer-tab ${drawerTab === 'detail' ? 'active' : ''}`} onClick={() => setDrawerTab('detail')}>详情</button>
              <button className={`drawer-tab ${drawerTab === 'stream' ? 'active' : ''}`} onClick={() => setDrawerTab('stream')}>🌊 实时流</button>
              <button className={`drawer-tab ${drawerTab === 'timeline' ? 'active' : ''}`} onClick={() => setDrawerTab('timeline')}>📋 时间线</button>
              <button className={`drawer-tab ${drawerTab === 'chat' ? 'active' : ''}`} onClick={() => setDrawerTab('chat')}>💬 对话</button>
              <button className={`drawer-tab ${drawerTab === 'flow' ? 'active' : ''}`} onClick={() => setDrawerTab('flow')}>🔀 流程</button>
              <button className={`drawer-tab ${drawerTab === 'history' ? 'active' : ''}`} onClick={() => setDrawerTab('history')}>↩ 历史</button>
              <button className={`drawer-tab ${drawerTab === 'proposals' ? 'active' : ''}`} onClick={() => setDrawerTab('proposals')}>提案</button>
              <button className={`drawer-tab ${drawerTab === 'switch' ? 'active' : ''}`} onClick={() => setDrawerTab('switch')}>切换</button>
            </div>
            <div className="drawer-body">
              {/* ===== Detail Tab ===== */}
              {drawerTab === 'detail' && (
                <>
                  {/* ===== Flow Block (horizontal, Meego-style) ===== */}
                    <div className="drawer-section">
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                              <div className="drawer-section-title" style={{ margin: 0 }}>🔀 流程</div>
                              <div style={{ display: 'flex', gap: '4px' }}>
                                {taskFlow ? (
                                  <>
                                    <button className="btn btn-ghost btn-sm" onClick={async () => {
                                      const suggestion = suggestFlowTemplate(selectedTask.id)
                                      if (suggestion) { const apply = await dialogConfirm('智能推荐', `推荐流程模板: "${suggestion.name}"
                                    ${suggestion.description}

                                      是否应用？`, { confirmText: '应用' }); if (apply) applyFlowTemplate(selectedTask.id, suggestion.id) }
                                      }}>🤖 智能推荐</button>
                                      <button className="btn btn-ghost btn-sm" onClick={async () => {
                                    const tid = await dialogSelect('切换模板', flowTemplates.map(t => ({ value: t.id, label: t.name })), { message: '选择一个流程模板' })
                                      if (tid) applyFlowTemplate(selectedTask.id, tid)
                                    }}>切换模板</button>
                                  </>
                                ) : null}
                                <button className="btn btn-ghost btn-sm" onClick={() => setDrawerTab('flow')}>管理节点 →</button>
                              </div>
                            </div>
                            {taskFlow ? (
                              <div style={{ background: 'var(--bg)', borderRadius: 'var(--radius)', padding: '14px 12px', overflowX: 'auto' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '0', minWidth: 'fit-content' }}>
                                  {taskFlow.nodes.map((n, i) => {
                                    const isDone = n.status === 'done'
                                    const isActive = n.status === 'active'
                                    const isStart = n.type === 'start'
                                    const isEnd = n.type === 'end'
                                    const dotColor = isDone ? 'var(--green)' : isActive ? 'var(--orange)' : isStart ? 'var(--accent)' : isEnd ? 'var(--green)' : 'var(--text-faint)'
                                    return (
                                      <div key={n.id} style={{ display: 'flex', alignItems: 'center', flexShrink: 0 }}>
                                        {/* Node */}
                                        <div
                                          style={{
                                            display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '4px',
                                            cursor: 'pointer', padding: '2px 4px', position: 'relative',
                                          }}
                                          onClick={async () => {
                                            if (isActive) {
                                              const action = await dialogConfirm('完成节点', `确定完成节点"${n.label}"?`, { confirmText: '完成' })
                                              if (action) completeFlowNode(selectedTask.id, n.id, currentUserId)
                                            }
                                          }}
                                        >
                                          {/* Node circle */}
                                          <div style={{
                                            width: '36px', height: '36px', borderRadius: '50%',
                                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                                            fontSize: '14px', fontWeight: 600,
                                            background: isDone ? 'var(--green)' : isActive ? 'var(--bg-elevated)' : 'var(--bg-elevated)',
                                            border: isActive ? '2px solid var(--accent)' : isDone ? '2px solid var(--green)' : '2px solid var(--border)',
                                            position: 'relative', transition: 'all 0.2s',
                                          }}>
                                            {isDone ? '✓' : isActive ? NODE_ICONS[n.type] : isStart ? '▶' : isEnd ? '✓' : NODE_ICONS[n.type]}
                                            {/* AI badge for agent nodes */}
                                            {n.assigneeType === 'agent' && (
                                              <div style={{ position: 'absolute', top: '-4px', right: '-4px', width: '14px', height: '14px', borderRadius: '50%', background: 'var(--purple)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '8px', border: '2px solid var(--bg)' }}>🤖</div>
                                            )}
                                          </div>
                                          {/* Node label */}
                                          <div style={{
                                            fontSize: '11px', fontWeight: isActive ? 600 : 400, color: isActive ? 'var(--text)' : isDone ? 'var(--text-dim)' : 'var(--text-faint)',
                                            maxWidth: '70px', textAlign: 'center', lineHeight: '1.3', marginTop: '2px',
                                            textDecoration: isDone ? 'line-through' : 'none',
                                          }}>{n.label}</div>
                                          {/* Assignee type */}
                                          <div style={{ fontSize: '9px', color: n.assigneeType === 'agent' ? 'var(--purple)' : n.assigneeType === 'human' ? 'var(--blue)' : 'var(--text-faint)' }}>
                                            {n.assigneeType === 'agent' ? 'AI' : n.assigneeType === 'human' ? '人' : '任意'}
                                          </div>
                                        </div>
                                        {/* Connector line */}
                                        {i < taskFlow.nodes.length - 1 && (
                                          <div style={{
                                            width: '24px', height: '2px', borderRadius: '1px', flexShrink: 0,
                                            background: isDone ? 'var(--green)' : 'var(--border-light)',
                                          }} />
                                        )}
                                      </div>
                                    )
                                  })}
                                </div>
                                {/* Progress bar */}
                                {(() => {
                                  const done = taskFlow.nodes.filter(n => n.status === 'done').length
                                  const total = taskFlow.nodes.length
                                  const pct = Math.round(done / total * 100)
                                  return (
                                    <div style={{ marginTop: '12px' }}>
                                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '10px', color: 'var(--text-faint)', marginBottom: '3px' }}>
                                        <span>流程进度 {done}/{total}</span><span>{pct}%</span>
                                      </div>
                                      <div style={{ height: '4px', background: 'var(--bg-elevated)', borderRadius: '2px', overflow: 'hidden' }}>
                                        <div style={{ height: '100%', width: `${pct}%`, background: 'var(--accent)', borderRadius: '2px', transition: 'width 0.3s' }} />
                                      </div>
                                    </div>
                                  )
                                })()}
                              </div>
                            ) : (
                              <div style={{ background: 'var(--bg)', borderRadius: 'var(--radius)', padding: '14px', textAlign: 'center' }}>
                                <div style={{ fontSize: '12px', color: 'var(--text-dim)', marginBottom: '10px' }}>此任务暂无流程，选择一个模板开始：</div>
                                <div style={{ display: 'flex', gap: '6px', justifyContent: 'center', flexWrap: 'wrap' }}>
                                  {flowTemplates.map(tpl => (
                                    <button key={tpl.id} className="btn btn-ghost btn-sm" onClick={() => applyFlowTemplate(selectedTask.id, tpl.id)}>{tpl.name}</button>
                                  ))}
                                  <button className="btn btn-primary btn-sm" onClick={async () => {
                                    const suggestion = suggestFlowTemplate(selectedTask.id)
                                    if (suggestion) { await dialogAlert('智能推荐', `推荐: ${suggestion.name}`); applyFlowTemplate(selectedTask.id, suggestion.id) }
                                  }}>🤖 智能推荐</button>
                                </div>
                              </div>
                            )}
                          </div>

                          <div className="drawer-section">
                            <div className="drawer-section-title">基本信息</div>
                    <div className="drawer-field"><div className="drawer-field-label">描述</div><div className="drawer-field-value">{selectedTask.description || '—'}</div></div>
                    <div className="drawer-field">
                      <div className="drawer-field-label">状态</div>
                      <div className="drawer-field-value">
                        <select className="status-select" value={selectedTask.status} onChange={e => updateTaskStatus(selectedTask.id, e.target.value as TaskStatus)}>
                          {STATUS_COLUMNS.map(c => <option key={c.status} value={c.status}>{c.label}</option>)}
                        </select>
                      </div>
                    </div>
                    <div className="drawer-field"><div className="drawer-field-label">负责方</div><div className="drawer-field-value"><span className={`owner-badge ${selectedTask.ownerType}`}>{selectedTask.ownerType === 'human' ? '👤 人类' : selectedTask.ownerType === 'agent' ? '🤖 Agent' : '🤝 混合'}</span></div></div>
                    <div className="drawer-field"><div className="drawer-field-label">验收标准</div><div className="drawer-field-value">{selectedTask.acceptanceCriteria || '—'}</div></div>
                    <div className="drawer-field"><div className="drawer-field-label">需提案</div><div className="drawer-field-value"><label className="checkbox-row"><input type="checkbox" checked={selectedTask.proposalRequired} onChange={e => updateTaskField(selectedTask.id, 'proposalRequired', e.target.checked)} />Agent 操作需人类审批</label></div></div>
                  </div>
                  <div className="drawer-section">
                    <div className="drawer-section-title">分配成员</div>
                    <div className="assignee-list">
                      {selectedTask.assigneeIds.map(id => { const m = getMember(id); if (!m) return null; return (
                        <div key={id} className="assignee-chip"><Avatar member={m} size={20} />{m.name}<span className={`member-type-badge ${m.type}`}>{m.type === 'agent' ? 'AI' : '人'}</span><span className="remove" onClick={() => removeMember(selectedTask.id, id)}>×</span></div>
                      )})}
                    </div>
                    <div style={{ marginTop: '8px' }}>
                      <select className="status-select" value="" onChange={e => { if (e.target.value) assignMember(selectedTask.id, e.target.value); e.target.value = '' }}>
                        <option value="">+ 添加成员...</option>
                        {members.filter(m => !selectedTask.assigneeIds.includes(m.id)).map(m => <option key={m.id} value={m.id}>{m.avatar} {m.name} ({m.type === 'agent' ? 'AI' : '人类'})</option>)}
                      </select>
                    </div>
                  </div>
                  <div className="drawer-section">
                    <div className="drawer-section-title">产出物</div>
                    {selectedTask.artifacts.length === 0 ? <div style={{ fontSize: '12px', color: 'var(--text-faint)' }}>暂无产出物</div> : selectedTask.artifacts.map(a => (
                      <div key={a.id} className="artifact-item"><span className="artifact-icon">📄</span><div style={{ flex: 1 }}><div style={{ fontWeight: 500 }}>{a.name}</div><div style={{ fontSize: '10px', color: 'var(--text-faint)' }}>{a.type} · {formatTime(a.createdAt)}</div></div></div>
                    ))}
                    <button className="btn btn-ghost btn-sm" style={{ marginTop: '6px' }} onClick={async () => { const name = await dialogPrompt('添加产出物', { placeholder: '产出物名称...', confirmText: '添加' }); if (name) addArtifact(selectedTask.id, { name, type: 'document', content: '', createdBy: currentUserId }) }}>+ 添加产出物</button>
                  </div>
                </>
              )}

              {/* ===== Stream Tab ===== */}
              {drawerTab === 'stream' && (
                <div className="drawer-section">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                    <div className="drawer-section-title" style={{ margin: 0 }}>🌊 Agent 工作过程流式输出</div>
                    <div style={{ display: 'flex', gap: '6px' }}>
                      {selectedTask.currentAgentId && (
                        <button className="btn btn-primary btn-sm" onClick={() => simulateAgentWork(selectedTask.id, selectedTask.currentAgentId!)} disabled={streamRunning}>
                          {streamRunning ? '⏳ 执行中...' : '▶ 启动 Agent'}
                        </button>
                      )}
                      {taskStreamEvents.length > 0 && <button className="btn btn-ghost btn-sm" onClick={() => clearStreamEvents(selectedTask.id)}>清空</button>}
                    </div>
                  </div>
                  <div style={{ fontSize: '11px', color: 'var(--text-dim)', marginBottom: '10px', padding: '8px', background: 'var(--bg)', borderRadius: 'var(--radius-sm)' }}>
                    💡 点击「启动 Agent」模拟 Agent 流式工作过程，实时查看 thinking / action / output 事件。
                  </div>
                  {taskStreamEvents.length === 0 ? (
                    <div className="empty-state">暂无流式输出。点击「启动 Agent」开始。</div>
                  ) : (
                    <>
                      {taskStreamEvents[taskStreamEvents.length - 1]?.progress !== undefined && (
                        <div style={{ marginBottom: '10px' }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11px', color: 'var(--text-dim)', marginBottom: '4px' }}>
                            <span>进度</span><span>{taskStreamEvents[taskStreamEvents.length - 1].progress}%</span>
                          </div>
                          <div style={{ height: '4px', background: 'var(--bg)', borderRadius: '2px', overflow: 'hidden' }}>
                            <div style={{ height: '100%', width: `${taskStreamEvents[taskStreamEvents.length - 1].progress}%`, background: STREAM_COLORS[taskStreamEvents[taskStreamEvents.length - 1].type] || 'var(--accent)', borderRadius: '2px', transition: 'width 0.3s' }} />
                          </div>
                        </div>
                      )}
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                        {taskStreamEvents.map(ev => {
                          const agent = getMember(ev.agentId)
                          return (
                            <div key={ev.id} style={{ display: 'flex', gap: '8px', padding: '8px 10px', background: 'var(--bg)', borderRadius: 'var(--radius-sm)', borderLeft: `3px solid ${STREAM_COLORS[ev.type]}` }}>
                              {agent && <div className="op-actor" style={{ background: agent.color, flexShrink: 0 }}>{agent.avatar}</div>}
                              <div style={{ flex: 1 }}>
                                <div style={{ fontSize: '10px', color: STREAM_COLORS[ev.type], fontWeight: 600, marginBottom: '2px', textTransform: 'uppercase' }}>{ev.type}</div>
                                <div style={{ fontSize: '12px', whiteSpace: 'pre-wrap', lineHeight: '1.5' }}>{ev.content}</div>
                              </div>
                              <span className="op-time">{formatTime(ev.timestamp)}</span>
                            </div>
                          )
                        })}
                        <div ref={streamEndRef} />
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* ===== Timeline Tab ===== */}
              {drawerTab === 'timeline' && (
                <div className="drawer-section">
                  <div className="drawer-section-title">📋 完整过程记录</div>
                  <div style={{ fontSize: '11px', color: 'var(--text-dim)', marginBottom: '10px', padding: '8px', background: 'var(--bg)', borderRadius: 'var(--radius-sm)' }}>
                    📝 时间线记录任务全生命周期，包括创建、状态变更、Agent 操作、对话、知识库沉淀等。人类和 Agent 均可查看。
                  </div>
                  {taskTimeline.length === 0 ? (
                    <div className="empty-state">暂无时间线记录</div>
                  ) : (
                    <div className="op-history">
                      {taskTimeline.slice().reverse().map(tl => {
                        const m = getMember(tl.memberId)
                        return (
                          <div key={tl.id} className="op-item">
                            <div className="op-actor" style={{ background: m?.color || 'var(--text-faint)' }}>{tl.icon}</div>
                            <div className="op-desc">
                              <div>{tl.title}</div>
                              {tl.detail && <div style={{ fontSize: '11px', color: 'var(--text-dim)' }}>{tl.detail}</div>}
                              <div style={{ fontSize: '10px', color: 'var(--text-faint)' }}>{m?.name} · {tl.memberType === 'agent' ? 'AI' : '人类'}</div>
                            </div>
                            <span className="op-time">{formatTime(tl.timestamp)}</span>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* ===== Chat Tab ===== */}
              {drawerTab === 'chat' && (
                <div className="drawer-section" style={{ display: 'flex', flexDirection: 'column', height: 'calc(100vh - 180px)' }}>
                  <div className="drawer-section-title">💬 任务对话</div>
                  <div style={{ fontSize: '11px', color: 'var(--text-dim)', marginBottom: '10px', padding: '8px', background: 'var(--bg)', borderRadius: 'var(--radius-sm)' }}>
                    💬 人-Agent、人-人、Agent-Agent 均可就任务环节直接对话，控制交付走向。
                  </div>
                  <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '6px', marginBottom: '8px' }}>
                    {taskChatMsgs.length === 0 ? <div className="empty-state">暂无对话，发送第一条消息吧</div> : taskChatMsgs.map(msg => {
                      const sender = getMember(msg.senderId)
                      const isMe = msg.senderId === currentUserId
                      return (
                        <div key={msg.id} style={{ display: 'flex', gap: '8px', flexDirection: isMe ? 'row-reverse' : 'row' }}>
                          {sender && <div className="member-avatar" style={{ width: 28, height: 28, fontSize: 12, background: sender.color, flexShrink: 0 }}>{sender.avatar}</div>}
                          <div style={{ maxWidth: '75%' }}>
                            <div style={{ fontSize: '10px', color: 'var(--text-faint)', marginBottom: '2px', textAlign: isMe ? 'right' : 'left' }}>
                              {sender?.name} · {msg.senderType === 'agent' ? 'AI' : '人'} · {formatTime(msg.timestamp)}
                            </div>
                            <div style={{ padding: '8px 12px', background: isMe ? 'var(--accent)' : 'var(--bg)', color: isMe ? '#fff' : 'var(--text)', borderRadius: 'var(--radius)', fontSize: '13px', lineHeight: '1.5', whiteSpace: 'pre-wrap' }}>
                              {msg.content}
                            </div>
                          </div>
                        </div>
                      )
                    })}
                    <div ref={chatEndRef} />
                  </div>
                  <div style={{ display: 'flex', gap: '6px', alignItems: 'flex-end' }}>
                    <select className="auth-level-select" style={{ width: 'auto' }} defaultValue={currentUserId} id="chat-sender">
                      {members.filter(m => selectedTask.assigneeIds.includes(m.id)).map(m => <option key={m.id} value={m.id}>{m.avatar} {m.name} ({m.type === 'agent' ? 'AI' : '人'})</option>)}
                    </select>
                    <textarea
                      className="agent-select" style={{ flex: 1, resize: 'none' }} rows={1}
                      placeholder="输入消息..." value={chatInput}
                      onChange={e => setChatInput(e.target.value)}
                      onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (chatInput.trim()) { const senderId = (document.getElementById('chat-sender') as HTMLSelectElement).value; sendMessage('task', selectedTask.id, senderId, chatInput.trim()); setChatInput('') } } }}
                    />
                    <button className="btn btn-primary btn-sm" onClick={() => { if (chatInput.trim()) { const senderId = (document.getElementById('chat-sender') as HTMLSelectElement).value; sendMessage('task', selectedTask.id, senderId, chatInput.trim()); setChatInput('') } }}>发送</button>
                  </div>
                </div>
              )}

              {/* ===== Flow Tab ===== */}
              {drawerTab === 'flow' && (
                <div className="drawer-section">
                  <div className="drawer-section-title">🔀 自定义流程</div>
                  <div style={{ fontSize: '11px', color: 'var(--text-dim)', marginBottom: '10px', padding: '8px', background: 'var(--bg)', borderRadius: 'var(--radius-sm)' }}>
                    🔀 支持 SOP 模板（类似 Meego 节点流），可临时增删节点。人和 Agent 均可智能选择流程模板。
                  </div>
                  {taskFlow ? (
                    <>
                      <div style={{ display: 'flex', gap: '6px', marginBottom: '12px' }}>
                        <button className="btn btn-ghost btn-sm" onClick={async () => {
                          const suggestion = suggestFlowTemplate(selectedTask.id)
                          if (suggestion) {
                            const apply = await dialogConfirm('智能推荐', `推荐流程模板: "${suggestion.name}"\n${suggestion.description}\n\n是否应用？`, { confirmText: '应用' })
                            if (apply) applyFlowTemplate(selectedTask.id, suggestion.id)
                          }
                        }}>🤖 智能推荐模板</button>
                        <button className="btn btn-ghost btn-sm" onClick={async () => {
                          const tid = await dialogSelect('切换模板', flowTemplates.map(t => ({ value: t.id, label: t.name })), { message: '选择一个流程模板' })
                          if (tid) applyFlowTemplate(selectedTask.id, tid)
                          }}>切换模板</button>
                        <button className="btn btn-ghost btn-sm" onClick={async () => {
                        const vals = await dialogForm('添加流程节点', [
                          { key: 'label', label: '节点名称', placeholder: '输入节点名称...' },
                          { key: 'type', label: '节点类型', type: 'select', options: [
                          { value: 'task', label: '📋 task' }, { value: 'review', label: '👁 review' }, { value: 'approval', label: '✋ approval' }, { value: 'agent_work', label: '🤖 agent_work' }, { value: 'decision', label: '🔀 decision' },
                          ] },
                        { key: 'assigneeType', label: '负责方', type: 'select', options: [
                              { value: 'any', label: '👥 任意' }, { value: 'human', label: '👤 人类' }, { value: 'agent', label: '🤖 AI' },
                            ] },
                          ])
                          if (!vals || !vals.label) return
                          addFlowNode(selectedTask.id, { type: (vals.type || 'task') as FlowNode['type'], label: vals.label, assigneeType: (vals.assigneeType || 'any') as FlowNode['assigneeType'], status: 'pending' })
                        }}>+ 添加节点</button>
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                        {taskFlow.nodes.map((n, i) => (
                          <div key={n.id} style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            {i > 0 && <span style={{ color: 'var(--text-faint)', fontSize: '12px' }}>↑</span>}
                            <div style={{
                              flex: 1, display: 'flex', alignItems: 'center', gap: '8px', padding: '10px 12px',
                              background: 'var(--bg)', borderRadius: 'var(--radius-sm)',
                              border: `1px solid ${n.status === 'done' ? 'var(--green)' : n.status === 'active' ? 'var(--accent)' : 'var(--border)'}`,
                              opacity: n.status === 'pending' ? 0.6 : 1,
                            }}>
                              <span style={{ fontSize: '16px' }}>{NODE_ICONS[n.type]}</span>
                              <div style={{ flex: 1 }}>
                                <div style={{ fontSize: '13px', fontWeight: 500, textDecoration: n.status === 'done' ? 'line-through' : 'none' }}>{n.label}</div>
                                {n.description && <div style={{ fontSize: '10px', color: 'var(--text-faint)' }}>{n.description}</div>}
                                <div style={{ fontSize: '9px', color: n.assigneeType === 'agent' ? 'var(--purple)' : n.assigneeType === 'human' ? 'var(--blue)' : 'var(--text-faint)' }}>
                                  {n.assigneeType === 'agent' ? '🤖 AI 负责' : n.assigneeType === 'human' ? '👤 人类负责' : '👥 任意'} · {n.status === 'done' ? `✅ ${getMember(n.completedById || '')?.name || ''}` : n.status === 'active' ? '🔄 进行中' : '⏳ 待处理'}
                                </div>
                              </div>
                              {n.status === 'active' && (
                                <button className="btn btn-success btn-sm" onClick={() => completeFlowNode(selectedTask.id, n.id, currentUserId)}>完成节点</button>
                              )}
                              {n.type !== 'start' && n.type !== 'end' && (
                                <button className="btn btn-danger btn-sm" onClick={() => removeFlowNode(selectedTask.id, n.id)}>删除</button>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </>
                  ) : (
                    <div className="empty-state">
                      <div style={{ marginBottom: '12px' }}>此任务暂无流程。选择一个模板开始：</div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                        {flowTemplates.map(tpl => (
                          <button key={tpl.id} className="btn btn-ghost" style={{ textAlign: 'left', padding: '10px' }} onClick={() => applyFlowTemplate(selectedTask.id, tpl.id)}>
                            <div style={{ fontWeight: 600 }}>{tpl.name}</div>
                            <div style={{ fontSize: '11px', color: 'var(--text-dim)' }}>{tpl.description}</div>
                          </button>
                        ))}
                        <button className="btn btn-primary" onClick={async () => {
                          const suggestion = suggestFlowTemplate(selectedTask.id)
                          if (suggestion) { await dialogAlert('智能推荐', `推荐: ${suggestion.name}\n${suggestion.description}`); applyFlowTemplate(selectedTask.id, suggestion.id) }
                        }}>🤖 智能推荐并应用</button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* ===== History Tab ===== */}
              {drawerTab === 'history' && (
                <div className="drawer-section">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                    <div className="drawer-section-title" style={{ margin: 0 }}>↩ 操作历史链</div>
                    {taskOps.filter(o => o.status === 'active').length > 0 && (
                      <button className="btn btn-danger btn-sm" onClick={async () => {
                        const nStr = await dialogPrompt('批量撤回', { message: '撤回最近几步操作?', defaultValue: '1', confirmText: '撤回', danger: true })
                        const n = parseInt(nStr || '0')
                        if (n > 0) undoLastN(selectedTask.id, n)
                      }}>批量撤回</button>
                    )}
                  </div>
                  <div style={{ fontSize: '11px', color: 'var(--text-dim)', marginBottom: '10px', padding: '8px', background: 'var(--bg)', borderRadius: 'var(--radius-sm)' }}>
                    ↩️ 每步操作可 Undo/Redo。人类可撤销任何操作（含 Agent 的）。不可逆操作无法撤销。
                  </div>
                  {taskOps.length === 0 ? <div className="empty-state">暂无操作记录</div> : (
                    <div className="op-history">
                      {taskOps.slice().reverse().map(op => {
                        const actor = getMember(op.actorId)
                        return (
                          <div key={op.id} className={`op-item ${op.status === 'undone' ? 'undone' : ''}`}>
                            {actor && <div className="op-actor" style={{ background: actor.color }}>{actor.avatar}</div>}
                            <div className="op-desc">
                              <div>{op.description}</div>
                              <div style={{ fontSize: '10px', color: 'var(--text-faint)' }}>{actor?.name} · {op.actorType === 'agent' ? 'AI' : '人类'}</div>
                            </div>
                            <span className="op-time">{formatTime(op.timestamp)}</span>
                            <div className="op-actions">
                              {op.irreversible ? <span className="op-irreversible">不可逆</span> : op.status === 'active' ? <button className="op-btn undo" onClick={() => undo(op.id)}>↩ Undo</button> : op.status === 'undone' ? <button className="op-btn redo" onClick={() => redo(op.id)}>↪ Redo</button> : null}
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* ===== Proposals Tab ===== */}
              {drawerTab === 'proposals' && (
                <div className="drawer-section">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                    <div className="drawer-section-title" style={{ margin: 0 }}>任务提案</div>
                    <button className="btn btn-primary btn-sm" onClick={async () => {
                      const agentMembers = members.filter(m => m.type === 'agent')
                      const agentId = await dialogSelect('模拟 Agent 提案', agentMembers.map(a => ({ value: a.id, label: `${a.avatar} ${a.name}` })), { message: '选择提交提案的 Agent', defaultValue: agentMembers[0]?.id, confirmText: '提交提案' })
                      if (!agentId) return
                      createProposal({ taskId: selectedTask.id, proposerId: agentId, type: 'update_status', payload: { status: 'in_review' }, description: `${getMember(agentId)?.name} 请求将任务状态改为 In Review` })
                    }}>+ 模拟 Agent 提案</button>
                  </div>
                  <div style={{ fontSize: '11px', color: 'var(--text-dim)', marginBottom: '10px', padding: '8px', background: 'var(--bg)', borderRadius: 'var(--radius-sm)' }}>
                    📋 Agent 在 Proposal 授权级别下不直接修改数据，而是提交提案等待人类审批。
                  </div>
                  {taskProposals.length === 0 ? <div className="empty-state">暂无提案</div> : taskProposals.map(p => {
                    const proposer = getMember(p.proposerId)
                    return (
                      <div key={p.id} className="proposal-card">
                        <div className="proposal-header"><span className="proposal-type">{p.type}</span><span className={`proposal-status ${p.status}`}>{p.status}</span></div>
                        <div className="proposal-desc">{p.description}</div>
                        <div style={{ fontSize: '11px', color: 'var(--text-dim)', marginBottom: '8px' }}>{proposer?.avatar} {proposer?.name} · {formatTime(p.createdAt)}</div>
                        {p.reviewComment && <div style={{ fontSize: '11px', color: 'var(--text-dim)', marginBottom: '8px', fontStyle: 'italic' }}>审批意见: {p.reviewComment}</div>}
                        {p.status === 'pending' && (
                          <div className="proposal-actions">
                            <button className="btn btn-success btn-sm" onClick={() => approveProposal(p.id)}>批准</button>
                            <button className="btn btn-danger btn-sm" onClick={async () => { const c = await dialogPrompt('拒绝提案', { message: '拒绝理由（可选）:', placeholder: '输入拒绝理由...', multiline: true, confirmText: '拒绝' }); rejectProposal(p.id, c || undefined) }}>拒绝</button>
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}

              {/* ===== Switch Tab ===== */}
              {drawerTab === 'switch' && (
                <>
                  <div className="drawer-section">
                    <div className="drawer-section-title">当前执行 Agent</div>
                    {selectedTask.currentAgentId ? (
                      <div className="assignee-chip" style={{ fontSize: '13px', padding: '6px 12px' }}>
                        {(() => { const m = getMember(selectedTask.currentAgentId); return m ? <><Avatar member={m} size={24} /> {m.name}</> : null })()}
                      </div>
                    ) : <div style={{ fontSize: '12px', color: 'var(--text-faint)' }}>当前无 Agent 执行此任务</div>}
                    <div style={{ marginTop: '12px' }}>
                      <button className="btn btn-primary btn-sm" onClick={() => setShowSwitchPanel(!showSwitchPanel)} disabled={!selectedTask.currentAgentId}>🔄 切换 Agent（继承上下文）</button>
                    </div>
                    {showSwitchPanel && selectedTask.currentAgentId && (
                      <div className="switch-panel">
                        <div className="drawer-section-title" style={{ margin: '0 0 8px' }}>选择新 Agent</div>
                        <select className="agent-select" id="switch-target" defaultValue="">
                          <option value="" disabled>选择 Agent...</option>
                          {members.filter(m => m.type === 'agent' && m.id !== selectedTask.currentAgentId).map(m => <option key={m.id} value={m.id}>{m.avatar} {m.name} — {m.capabilities?.join(', ')}</option>)}
                        </select>
                        <div style={{ marginTop: '8px' }}>
                          <select className="agent-select" id="switch-trigger" defaultValue="manual">
                            <option value="manual">手动切换</option><option value="auto_blocked">Agent 遇到障碍</option><option value="auto_timeout">Agent 超时</option><option value="capability_gap">能力不足</option>
                          </select>
                        </div>
                        <div style={{ marginTop: '8px' }}><textarea className="agent-select" id="switch-note" placeholder="交接说明（可选）..." rows={2} style={{ resize: 'vertical' }} /></div>
                        <button className="btn btn-primary btn-sm" style={{ marginTop: '8px', width: '100%' }} onClick={() => {
                          const target = (document.getElementById('switch-target') as HTMLSelectElement).value
                          const trigger = (document.getElementById('switch-trigger') as HTMLSelectElement).value as 'manual' | 'auto_blocked' | 'auto_timeout' | 'capability_gap'
                          const note = (document.getElementById('switch-note') as HTMLTextAreaElement).value
                          if (target) { switchAgent(selectedTask.id, target, trigger, note || undefined); setShowSwitchPanel(false) }
                        }}>确认切换</button>
                      </div>
                    )}
                  </div>
                  {taskSwitches.length > 0 && (
                    <div className="drawer-section">
                      <div className="drawer-section-title">切换历史 & 上下文继承</div>
                      {taskSwitches.slice().reverse().map(sw => {
                        const fromAgent = getMember(sw.fromAgentId); const toAgent = getMember(sw.toAgentId)
                        return (
                          <div key={sw.id} className="switch-panel" style={{ marginBottom: '8px' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
                              {fromAgent && <Avatar member={fromAgent} size={24} />}<span style={{ color: 'var(--text-dim)' }}>→</span>{toAgent && <Avatar member={toAgent} size={24} />}
                              <span style={{ fontSize: '12px', fontWeight: 600 }}>{fromAgent?.name} → {toAgent?.name}</span>
                              <span style={{ fontSize: '10px', color: 'var(--text-faint)' }}>{sw.trigger} · {formatTime(sw.switchedAt)}</span>
                            </div>
                            <div className="switch-handover">
                              <div className="switch-handover-section"><div className="switch-handover-label">推理摘要</div><div>{sw.contextHandover.reasoningSummary}</div></div>
                              <div className="switch-handover-section"><div className="switch-handover-label">进度评估</div><div>{sw.contextHandover.progressAssessment}</div></div>
                              {sw.contextHandover.blockers.length > 0 && <div className="switch-handover-section"><div className="switch-handover-label">障碍</div><div>{sw.contextHandover.blockers.join('、')}</div></div>}
                              <div className="switch-handover-section"><div className="switch-handover-label">后续建议</div><div>{sw.contextHandover.nextStepsHint.join('；')}</div></div>
                              <div className="switch-handover-section"><div className="switch-handover-label">传递的上下文</div><div>操作历史 {sw.contextHandover.operationHistory.length} 条 · 产出物 {sw.contextHandover.artifactsProduced.length} 个</div></div>
                              {sw.humanNote && <div className="switch-handover-section"><div className="switch-handover-label">人类备注</div><div style={{ fontStyle: 'italic' }}>{sw.humanNote}</div></div>}
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ===== Create Task Modal ===== */}
      {showCreateModal && (
        <CreateTaskModal members={members} currentUserId={currentUserId} onClose={() => setShowCreateModal(false)} onCreate={(data) => { createTask(data); setShowCreateModal(false) }} />
      )}

      {/* ===== Custom Dialog ===== */}
      {dialog && <Dialog config={dialog} onClose={() => { setDialog(null) }} />}
    </div>
  )
}

function CreateTaskModal({ members, currentUserId, onClose, onCreate }: { members: Member[]; currentUserId: string; onClose: () => void; onCreate: (data: Record<string, unknown>) => void }) {
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [ownerType, setOwnerType] = useState<'human' | 'agent' | 'hybrid'>('human')
  const [assigneeIds, setAssigneeIds] = useState<string[]>([currentUserId])
  const [proposalRequired, setProposalRequired] = useState(false)
  const [criteria, setCriteria] = useState('')

  return (
    <div className="modal-overlay" onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal">
        <div className="modal-title">新建任务</div>
        <div className="modal-field"><label>标题</label><input value={title} onChange={e => setTitle(e.target.value)} placeholder="任务标题" autoFocus /></div>
        <div className="modal-field"><label>描述</label><textarea value={description} onChange={e => setDescription(e.target.value)} placeholder="任务描述" rows={3} /></div>
        <div className="modal-field"><label>负责方</label><select value={ownerType} onChange={e => setOwnerType(e.target.value as 'human' | 'agent' | 'hybrid')}><option value="human">👤 人类</option><option value="agent">🤖 Agent</option><option value="hybrid">🤝 人机混合</option></select></div>
        <div className="modal-field">
          <label>分配成员</label>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
            {members.map(m => (
              <label key={m.id} className="assignee-chip" style={{ cursor: 'pointer' }}>
                <input type="checkbox" checked={assigneeIds.includes(m.id)} onChange={() => setAssigneeIds(prev => prev.includes(m.id) ? prev.filter(x => x !== m.id) : [...prev, m.id])} style={{ accentColor: 'var(--accent)' }} />
                <Avatar member={m} size={20} />{m.name}<span className={`member-type-badge ${m.type}`}>{m.type === 'agent' ? 'AI' : '人'}</span>
              </label>
            ))}
          </div>
        </div>
        <div className="modal-field"><label>验收标准</label><input value={criteria} onChange={e => setCriteria(e.target.value)} placeholder="完成标准" /></div>
        <div className="modal-field"><label className="checkbox-row"><input type="checkbox" checked={proposalRequired} onChange={e => setProposalRequired(e.target.checked)} />Agent 操作需人类审批（Proposal 模式）</label></div>
        <div className="modal-actions">
          <button className="btn btn-ghost" onClick={onClose}>取消</button>
          <button className="btn btn-primary" onClick={() => {
            if (!title.trim()) return
            const agentAssignee = assigneeIds.find(id => members.find(m => m.id === id)?.type === 'agent')
            onCreate({ title, description, ownerType, assigneeIds, acceptanceCriteria: criteria, proposalRequired, status: 'backlog', currentAgentId: agentAssignee })
          }}>创建</button>
        </div>
      </div>
    </div>
  )
}
