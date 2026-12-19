/**
 * dsh-bulk-session-delete v1.8.0 — 宿主端隔离测试（改自外部测评报告 run-tests.mjs）
 * 差异：① PLUGIN_URL 相对本文件；② 覆写 process.platform 避开真实回收站，强制走
 * 内部 trash+meta 回退分支（回收站通道已由真实环境审计验证）；③ 1.8.0 状态码
 * 预期（413/400/409）；④ 新增 J 组工作区字段与 C7/B7/B8 用例。
 * 运行：node tests/run-tests.mjs   （不触碰 ~/.dsh）
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { Readable } from 'node:stream'

// 避开 win32 系统回收站通道，让 trash 模式确定性地走内部 trash+delete-meta 分支
Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })

const PLUGIN_URL = new URL('../index.js', import.meta.url).href
const PREFIX = '/api/session-delete'
const HOST = '127.0.0.1:59999'

let pass = 0, fail = 0
const lines = []
function check(name, ok, detail = '') {
  if (ok) pass++; else fail++
  lines.push(`${ok ? 'PASS' : 'FAIL'} | ${name}${detail ? ' | ' + detail : ''}`)
}

/* ------------------------------ fixtures ------------------------------ */

const home = await fsp.mkdtemp(path.join(os.tmpdir(), 'sd-home-'))
const sessRoot = path.join(home, 'sessions')
const slugDir = path.join(sessRoot, 'proj-a')
const otherDir = path.join(home, 'outside')
const ids = {
  p1: 'session-p1-parent', c1: 'session-c1-child', c2: 'session-c2-child',
  o1: 'session-o1-orphan', r1: 'session-r1-running', s1: 'session-s1-resident',
  a1: 'session-a1-activesocket', a2: 'session-a2-wsactive', g1: 'session-g1-ghost',
}
const dirOf = id => path.join(slugDir, id)
const fileOf = id => path.join(dirOf(id), 'session.v4.jsonl')
for (const id of Object.values(ids)) {
  if (id === ids.g1) continue
  await fsp.mkdir(dirOf(id), { recursive: true })
  await fsp.writeFile(fileOf(id), '{"header":1}\n', 'utf8')
}
await fsp.mkdir(path.join(otherDir, ids.o1), { recursive: true })
await fsp.writeFile(path.join(otherDir, ids.o1, 'session.v4.jsonl'), 'x', 'utf8')

const parent = { [ids.c1]: ids.p1, [ids.c2]: ids.p1, [ids.o1]: 'session-vanished-dad' }
const t0 = Date.now()
const mkSnap = id => ({
  header: { id, cwd: 'C:\\proj\\a', createdAt: new Date(t0).toISOString(), parentSession: parent[id] || null },
  location: { path: fileOf(id) }, sizeBytes: 100,
})
const keep = new Set(Object.values(ids).filter(x => x !== ids.g1))

/* ------------------------------- mocks ------------------------------- */

class WorkspaceActiveSessionError extends Error {}

function makeCtx(opts = {}) {
  const persisted = new Set([...keep])
  const registry = {
    archivedSessionIds: [], pinnedSessionIds: [],
    archiveSession: async id => {
      if (id === ids.a2) throw new WorkspaceActiveSessionError('active session')
      if (!registry.archivedSessionIds.includes(id)) registry.archivedSessionIds.push(id)
    },
    unarchiveSession: async id => {
      registry.archivedSessionIds = registry.archivedSessionIds.filter(x => x !== id)
    },
  }
  const agentsStore = new Map([[ids.r1, { status: 'running' }], [ids.s1, { status: 'idle' }]])
  const sessionsStore = new Map([[ids.s1, { detach() { sessionsStore.delete(ids.s1); agentsStore.delete(ids.s1) } }]])
  const emits = []
  const ctx = {
    _emits: emits,
    logger: { warn: () => {} },
    effect: fn => fn(),
    emit: (e, p) => emits.push([e, p]),
    get: () => undefined,
    waterfall: async (name, payload, def) => {
      if (name === 'workspace/session-activity' && payload.sessionId === ids.a1) return ['some-tab']
      return def()
    },
    webServer: {
      _handler: null,
      register(spec) { ctx.webServer._handler = spec.handler; ctx.webServer._spec = spec; return () => { ctx.webServer._handler = null } },
      getOrigin: () => 'http://' + HOST,
    },
    sessionPersistence: {
      config: opts.noConfigRoot ? null : { root: home },
      list: async () => [...persisted].filter(id => keep.has(id)).map(mkSnap),
    },
    workspaceRegistry: registry,
    storageDomain: { get: () => undefined },
    sessions: { get: id => sessionsStore.get(id), store: sessionsStore },
    agents: { get: id => agentsStore.get(id), store: agentsStore },
    _persisted: persisted,
  }
  return ctx
}

/* --------------------------- request helpers --------------------------- */

function req(method, sub, { headers = {}, body = null } = {}) {
  const h = { host: HOST, ...headers }
  const r = Readable.from(body == null ? [] : [Buffer.from(body)])
  r.method = method
  r.url = PREFIX + sub
  r.headers = h
  return r
}

async function call(handler, request) {
  const res = {
    statusCode: 0, body: '', headersSent: false,
    writeHead(code) { this.statusCode = code; this.headersSent = true },
    end(b) { if (b != null) this.body += b },
  }
  await handler(request, res)
  let json = null
  try { json = JSON.parse(res.body) } catch {}
  return { code: res.statusCode, json, raw: res.body }
}

/* ------------------------------- run -------------------------------- */

const mod = await import(PLUGIN_URL)

// === A. 列表与标志位 ===
{
  const ctx = makeCtx()
  mod.apply(ctx, {})
  const r = await call(ctx.webServer._handler, req('GET', '/sessions'))
  check('A1 GET /sessions 200', r.code === 200)
  check('A2 存储根来自 sessionPersistence.config', r.json?.storageRoot === home)
  const rows = r.json?.items || []
  check('A3 列出 8 个持久化会话', rows.length === 8, '实际 ' + rows.length)
  const row = id => rows.find(x => x.sessionId === id)
  check('A4 running 会话 deletable=false reason=running', row(ids.r1)?.deletable === false && row(ids.r1)?.reason === 'running')
  check('A5 常驻空闲 deletable=true reason=resident', row(ids.s1)?.deletable === true && row(ids.s1)?.reason === 'resident')
  check('A6 parentSessionId 传递', row(ids.c1)?.parentSessionId === ids.p1)
  check('A7 按 updatedAt 升序', rows.every((x, i) => i === 0 || rows[i - 1].updatedAt <= x.updatedAt))
  check('A8 ghost id 不在列表', !row(ids.g1))
}

// === B. 准入控制与 4xx 映射 ===
{
  const ctx = makeCtx()
  mod.apply(ctx, {})
  const h = ctx.webServer._handler
  check('B1 Host 不符 → 403', (await call(h, req('GET', '/sessions', { headers: { host: 'evil:1' } }))).code === 403)
  check('B2 Origin 不符 → 403', (await call(h, req('GET', '/sessions', { headers: { origin: 'http://evil.test' } }))).code === 403)
  check('B3 Origin 合法 → 200', (await call(h, req('GET', '/sessions', { headers: { origin: 'http://' + HOST } }))).code === 200)
  check('B4 POST 非 JSON → 403', (await call(h, req('POST', '/delete', { headers: { 'content-type': 'text/plain' }, body: '{}' }))).code === 403)
  check('B5 未知路径 → 404', (await call(h, req('GET', '/zzz'))).code === 404)
  const big = JSON.stringify({ ids: ['session-a'], pad: 'x'.repeat(1024 * 1024) })
  check('B6 body>1MB → 413', (await call(h, req('POST', '/delete', { headers: { 'content-type': 'application/json' }, body: big }))).code === 413)
  const r7 = await call(h, req('POST', '/restore', { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ entry: '../../x' }) }))
  check('B7 restore 非法 entry → 400 invalid-id', r7.code === 400 && r7.json?.error === 'invalid-id')
  const r8 = await call(h, req('POST', '/purge-trash', { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ entry: 'bad entry!' }) }))
  check('B8 purge-trash 非法 entry → 400 invalid-id', r8.code === 400 && r8.json?.error === 'invalid-id')
  const r9 = await call(h, req('POST', '/delete', { headers: { 'content-type': 'application/json' }, body: '{oops' }))
  check('B9 非法 JSON → 400 bad-json', r9.code === 400 && r9.json?.error === 'bad-json')
}

// === C. 参数与围栏 ===
{
  const ctx = makeCtx()
  mod.apply(ctx, {})
  const h = ctx.webServer._handler
  const post = body => call(h, req('POST', '/delete', { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }))
  check('C1 ids 空 → 400', (await post({ ids: [] })).code === 400)
  check('C2 ids 超 500 → 400', (await post({ ids: Array.from({ length: 501 }, (_, i) => 'session-f' + i) })).code === 400)
  const bad = await post({ ids: ['../../evil', 'session ok;rm', 'session-valid_id_1'] })
  const byId = Object.fromEntries((bad.json?.results || []).map(x => [x.sessionId, x]))
  check('C3 路径穿越 id → invalid-id', byId['../../evil']?.ok === false && byId['../../evil']?.reason === 'invalid-id')
  check('C4 含空格分号 id → invalid-id', byId['session ok;rm']?.ok === false)
  check('C5 合法但不存在 id → not-found（1.8.0 不再虚报成功）', byId['session-valid_id_1']?.ok === false && byId['session-valid_id_1']?.reason === 'not-found')
  check('C6 越界目录未被触碰', await fsp.stat(path.join(otherDir, ids.o1, 'session.v4.jsonl')).then(() => true, () => false))
  check('C7 not-found 不写归档标记（archive 前移拦截）', ctx.workspaceRegistry.archivedSessionIds.length === 0)
}

// === D. trash 模式 + 级联（内部 trash+meta 通道） ===
{
  const ctx = makeCtx()
  mod.apply(ctx, {})
  const h = ctx.webServer._handler
  const trash = path.join(home, 'session-trash', 'session-delete')
  const auditBefore = (await fsp.readFile(path.join(trash, 'deleted.jsonl'), 'utf8').catch(() => '')).split('\n').filter(l => l.includes('"ok":true')).length
  const r = await call(h, req('POST', '/delete', { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: [ids.p1], mode: 'trash' }) }))
  const res = Object.fromEntries((r.json?.results || []).map(x => [x.sessionId, x]))
  check('D1 删除父返回 3 条结果（级联 c1、c2）', (r.json?.results || []).length === 3 && res[ids.c1] && res[ids.c2])
  check('D2 三条均 ok', [ids.p1, ids.c1, ids.c2].every(id => res[id]?.ok === true))
  check('D3 数据离开 sessions 树', await Promise.all([ids.p1, ids.c1, ids.c2].map(id => fsp.stat(dirOf(id)).then(() => false, () => true))).then(a => a.every(Boolean)))
  const entries = await fsp.readdir(trash).catch(() => [])
  const dirs = entries.filter(e => e.startsWith('session-'))
  const metaOk = await Promise.all(dirs.map(async e => {
    try { JSON.parse(await fsp.readFile(path.join(trash, e, 'delete-meta.json'), 'utf8')); return true } catch { return false }
  })).then(a => a.length === 3 && a.every(Boolean))
  check('D4 trash 数据落内部目录且 delete-meta 完整', metaOk, 'dirs=' + dirs.length)
  const audit = await fsp.readFile(path.join(trash, 'deleted.jsonl'), 'utf8').catch(() => '')
  const auditDelta = audit.split('\n').filter(l => l.includes('"ok":true')).length - auditBefore
  check('D5 本次删除新增 3 条 ok:true 审计', auditDelta === 3, 'delta=' + auditDelta)
  check('D6 发出 api-session/removed 事件 ×3', ctx._emits.filter(e => e[0] === 'api-session/removed').length === 3)
  check('D7 归档标记已复原（零残留）', ctx.workspaceRegistry.archivedSessionIds.length === 0)
  check('D8 未删除无关节点 o1', await fsp.stat(dirOf(ids.o1)).then(() => true, () => false))
}

// === E. 保护护栏 ===
{
  const ctx = makeCtx()
  mod.apply(ctx, {})
  const h = ctx.webServer._handler
  const post = ids => call(h, req('POST', '/delete', { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids, mode: 'trash' }) }))
  const rr = Object.fromEntries(((await post([ids.r1])).json?.results || []).map(x => [x.sessionId, x]))
  check('E1 running → 拒绝且不删', rr[ids.r1]?.ok === false && rr[ids.r1]?.reason === 'running' && await fsp.stat(dirOf(ids.r1)).then(() => true, () => false))
  const ra = Object.fromEntries(((await post([ids.a1])).json?.results || []).map(x => [x.sessionId, x]))
  check('E2 session-activity 占用 → active 且不删', ra[ids.a1]?.ok === false && ra[ids.a1]?.reason === 'active')
  const rw = Object.fromEntries(((await post([ids.a2])).json?.results || []).map(x => [x.sessionId, x]))
  check('E3 WorkspaceActiveSessionError → active', rw[ids.a2]?.ok === false && rw[ids.a2]?.reason === 'active')
  const rs = Object.fromEntries(((await post([ids.s1])).json?.results || []).map(x => [x.sessionId, x]))
  check('E4 常驻空闲 → detach 后删除成功', rs[ids.s1]?.ok === true && !ctx.sessions.get(ids.s1) && await fsp.stat(dirOf(ids.s1)).then(() => false, () => true))
}

// === F. purge 模式 ===
{
  const ctx = makeCtx()
  mod.apply(ctx, {})
  const h = ctx.webServer._handler
  const r = await call(h, req('POST', '/delete', { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: [ids.o1], mode: 'purge' }) }))
  const res = r.json?.results?.[0]
  check('F1 purge 直接删除 ok', res?.ok === true && res?.deleted?.length >= 1)
  check('F2 purge 不留副本', await fsp.stat(dirOf(ids.o1)).then(() => false, () => true))
}

// === G. 内部回收站：列表 / 还原 / 清空 ===
{
  const ctx = makeCtx()
  mod.apply(ctx, {})
  const h = ctx.webServer._handler
  const trash = path.join(home, 'session-trash', 'session-delete')
  const entry = 'session-rt1--1700000000000'
  const origin = path.join(slugDir, 'session-rt1')
  const plant = async () => {
    await fsp.mkdir(path.join(trash, entry), { recursive: true })
    await fsp.writeFile(path.join(trash, entry, 'session.v4.jsonl'), 'x', 'utf8')
    await fsp.writeFile(path.join(trash, entry, 'delete-meta.json'), JSON.stringify({ id: 'session-rt1', mode: 'trash', ts: 1700000000000, origin }), 'utf8')
  }
  await plant()
  const lt = await call(h, req('GET', '/trash'))
  const item = (lt.json?.items || []).find(x => x.entry === entry)
  check('G1 GET /trash 列出条目并解析 meta', lt.code === 200 && item?.sessionId === 'session-rt1' && item?.bytes > 0)
  check('G2 originExists=false', item?.originExists === false)
  const rs = await call(h, req('POST', '/restore', { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ entry }) }))
  check('G3 restore 成功回原位', rs.json?.ok === true && await fsp.stat(path.join(origin, 'session.v4.jsonl')).then(() => true, () => false))
  await plant()
  const rs2 = await call(h, req('POST', '/restore', { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ entry }) }))
  check('G4 原位置已存在 → 409 origin-exists', rs2.code === 409 && rs2.json?.error === 'origin-exists')
  const badEntry = 'session-bad--1'
  await fsp.mkdir(path.join(trash, badEntry), { recursive: true })
  const rn = await call(h, req('POST', '/restore', { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ entry: badEntry }) }))
  check('G5 无 delete-meta.json → 400 no-meta', rn.code === 400 && rn.json?.error === 'no-meta')
  const pg = await call(h, req('POST', '/purge-trash', { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ entry: badEntry }) }))
  check('G6 purge-trash 定点清空', pg.json?.purged === 1 && await fsp.stat(path.join(trash, badEntry)).then(() => false, () => true))
}

// === H. 存储根回退 ===
{
  const ctx = makeCtx({ noConfigRoot: true })
  mod.apply(ctx, {})
  const r = await call(ctx.webServer._handler, req('GET', '/sessions'))
  check('H1 无 config.root 时由快照 location 反推存储根', r.code === 200 && r.json?.storageRoot === home)
}

// === I. 级联遇 running 子 ===
{
  const ctx = makeCtx()
  mod.apply(ctx, {})
  const h = ctx.webServer._handler
  for (const id of [ids.p1, ids.c1, ids.c2]) {
    await fsp.mkdir(dirOf(id), { recursive: true })
    await fsp.writeFile(fileOf(id), '{"header":1}\n', 'utf8')
  }
  ctx.agents.store.set(ids.c2, { status: 'running' })
  const r = await call(h, req('POST', '/delete', { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: [ids.p1], mode: 'purge' }) }))
  const res = Object.fromEntries((r.json?.results || []).map(x => [x.sessionId, x]))
  const parentGone = await fsp.stat(dirOf(ids.p1)).then(() => false, () => true)
  const c2Exists = await fsp.stat(dirOf(ids.c2)).then(() => true, () => false)
  check('I1 级联遇 running 子：父删成、子跳过、不崩溃', res[ids.p1]?.ok === true && res[ids.c2]?.ok === false && parentGone && c2Exists)
  check('I2 running 子以独立结果返回（客户端据此预告留驻）', !!res[ids.c2] && res[ids.c2]?.reason === 'running')
}

// === J. 工作区归属字段（1.8.0） ===
{
  const ctx = makeCtx()
  ctx.workspaceRegistry.list = () => [
    { id: 'ws-a', title: 'Project A', sessionIds: [ids.p1, ids.c1, ids.c2] },
    { id: 'ws-d', title: 'dsh', sessionIds: [ids.o1] },
  ]
  ctx.storageDomain.get = n => n === 'workspace' ? { global: { get: () => ({ defaultWorkspaceId: 'ws-d' }) } } : undefined
  mod.apply(ctx, {})
  const r = await call(ctx.webServer._handler, req('GET', '/sessions'))
  const rows = r.json?.items || []
  const row = id => rows.find(x => x.sessionId === id)
  check('J1 成员带 workspaceId/workspaceTitle', row(ids.p1)?.workspaceId === 'ws-a' && row(ids.p1)?.workspaceTitle === 'Project A')
  check('J2 默认工作区标记', row(ids.o1)?.workspaceId === 'ws-d' && row(ids.o1)?.workspaceDefault === true && row(ids.p1)?.workspaceDefault === false)
  check('J3 无归属回退 null（客户端按 cwd 末段兜底）', row(ids.r1)?.workspaceId === null && row(ids.r1)?.cwd === 'C:\\proj\\a')
}


// === J2. 路径回退（1.9.1：账本未登记的会话按 cwd 归组，修「同一目录拆两组」） ===
{
  const ctx = makeCtx()
  ctx.workspaceRegistry.list = () => [
    { id: 'ws-x', title: 'Project X', path: 'C:\\PROJ\\a\\', sessionIds: [ids.p1] },
    { id: 'ws-y', title: 'Other', path: 'D:\\elsewhere', sessionIds: [] },
  ]
  mod.apply(ctx, {})
  const r = await call(ctx.webServer._handler, req('GET', '/sessions'))
  const rows = r.json?.items || []
  const row = id => rows.find(x => x.sessionId === id)
  check('J4 账本未登记会话按 cwd 归一化命中工作区', row(ids.r1)?.workspaceId === 'ws-x' && row(ids.c1)?.workspaceId === 'ws-x')
  check('J5 已登记会话仍走账本优先', row(ids.p1)?.workspaceId === 'ws-x' && row(ids.p1)?.workspaceTitle === 'Project X')
}

// === M. 宿主路由准入（1.9.2 目录披露合规） ===
{
  const ctx = makeCtx()
  mod.apply(ctx, {})
  check('M1 路由声明 auth:required（接入宿主 webserver/authorize 准入）', ctx.webServer._spec?.auth === 'required')
  check('M2 前缀路由形态不变', ctx.webServer._spec?.kind === 'prefix' && ctx.webServer._spec?.path === '/api/session-delete')
}

// === K. 并发批量 purge：顺序保持与耗时（1.9.0 卡死修复回归） ===
{
  const ctx = makeCtx()
  mod.apply(ctx, {})
  const h = ctx.webServer._handler
  const targets = [ids.p1, ids.c1, ids.c2, ids.o1, ids.r1, ids.s1, ids.a1, ids.a2]
  for (const id of targets) { await fsp.mkdir(dirOf(id), { recursive: true }); await fsp.writeFile(fileOf(id), '{"h":1}\n', 'utf8') }
  const t = Date.now()
  const r = await call(h, req('POST', '/delete', { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: targets, mode: 'purge' }) }))
  const el = Date.now() - t
  const out = r.json?.results || []
  check('K1 8 条并发结果顺序与请求一致', out.length === 8 && out.every((x, i) => x.sessionId === targets[i]))
  check('K2 running/占用 并发下仍各自拒绝', out.find(x => x.sessionId === ids.r1)?.ok === false && out.find(x => x.sessionId === ids.a1)?.reason === 'active' && out.find(x => x.sessionId === ids.a2)?.reason === 'active')
  check('K3 正常 5 条全部删除成功', [ids.p1, ids.c1, ids.c2, ids.o1, ids.s1].every(id => out.find(x => x.sessionId === id)?.ok === true))
  check('K4 批量 8 条含 detach 等待在 3s 内完成（并发生效）', el < 3000, el + 'ms')
}

// === L. 置顶守卫（1.9.0）：批量拒绝、单条可删 ===
{
  const ctx = makeCtx()
  ctx.workspaceRegistry.pinnedSessionIds = [ids.o1]
  mod.apply(ctx, {})
  const h = ctx.webServer._handler
  await fsp.mkdir(dirOf(ids.o1), { recursive: true })
  await fsp.writeFile(fileOf(ids.o1), '{"h":1}\n', 'utf8')
  const lb = await call(h, req('GET', '/sessions'))
  const orow = (lb.json?.items || []).find(x => x.sessionId === ids.o1)
  check('L1 置顶行带 pinned=true（客户端据此禁勾选）', orow?.pinned === true)
  const r1 = await call(h, req('POST', '/delete', { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: [ids.o1], mode: 'trash', respectPinned: true }) }))
  check('L2 批量 respectPinned → 拒绝 pinned 且不触碰磁盘', r1.json?.results?.[0]?.ok === false && r1.json?.results?.[0]?.reason === 'pinned' && await fsp.stat(dirOf(ids.o1)).then(() => true, () => false))
  const r2 = await call(h, req('POST', '/delete', { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: [ids.o1], mode: 'trash' }) }))
  check('L3 单条（无标志）仍可删除置顶（回收站通道）', r2.json?.results?.[0]?.ok === true && await fsp.stat(dirOf(ids.o1)).then(() => false, () => true))
}

/* ------------------------------ teardown ------------------------------ */
await fsp.rm(home, { recursive: true, force: true }).catch(() => {})

console.log(lines.join('\n'))
console.log(`\n== ${pass} passed, ${fail} failed, total ${pass + fail} ==`)
