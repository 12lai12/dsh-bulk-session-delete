/**
 * session-delete — Host half (local-only plugin for DSH >= 0.3.0-rc.2).
 *
 * DSH ships no session-deletion API: `dsh-session-persistence` is append-only
 * and `dsh-workspace` can only archive. This plugin deletes out-of-band:
 * archive (hide the row) -> move the persisted session directory into a
 * recoverable trash root or rm -rf it -> drop the `session_projcache` rows via
 * the storage-domain table API -> unarchive so no stale ids linger -> emit
 * `api-session/removed` so the sidebar drops the row without a refresh.
 *
 * Safety rails (all enforced Host-side, the Client is convenience only):
 * - ids are restricted to [A-Za-z0-9_-]{1,128};
 * - sessions with a running Agent or live `workspace/session-activity` are
 *   refused, never killed; idle-but-resident sessions are unloaded through the
 *   host's own detach channels (session/disposed, agent/disposed) first;
 * - trash mode goes to the Windows Recycle Bin (Electron shell.trashItem, else
 *   PowerShell VisualBasic SendToRecycleBin), internal dir only as fallback;
 * - target directories must realpath inside <root>/sessions;
 * - the storage root comes from sessionPersistence itself, never guessed.
 *
 * Attachments, spill files and workspace membership records are intentionally
 * left alone (see README).
 */

import fsp from 'node:fs/promises'
import path from 'node:path'
import { execFile } from 'node:child_process'

const API_PREFIX = '/api/session-delete'
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/
const MAX_BODY = 1024 * 1024
// client-input errors map to 4xx instead of a blanket 500 (v1.8.0)
const REASON_STATUS = {
  'invalid-id': 400, 'no-meta': 400, 'bad-json': 400,
  'body-too-large': 413, 'origin-exists': 409, 'storage-root-unknown': 503,
}

export const inject = [
  'webServer',
  'sessionPersistence',
  'workspaceRegistry',
  'storageDomain',
  'sessions',
  'agents',
]

export function apply(ctx, config) {
  ctx.effect(() => registerRoutes(ctx, config), 'session-delete/routes')
}

function registerRoutes(ctx, config) {
  const expected = originHosts(ctx)
  const disposer = ctx.webServer.register({
    kind: 'prefix',
    path: API_PREFIX,
    // v1.9.2：接入宿主路由准入（与官方 /api 通道同款 auth:'required'，见 dsh-client-connection
    // 的 register：宿主 authorize 链验凭据、无凭证 401/503）。下方 admit() 的同源围栏
    // 保留为纵深防御。
    auth: 'required',
    handler: async (req, res) => {
      try {
        if (!admit(req, expected)) return json(res, 403, { error: 'cross-origin' })
        const url = new URL(req.url, 'http://local')
        const sub = url.pathname.slice(API_PREFIX.length).replace(/^\//, '')
        if (req.method === 'GET' && sub === 'sessions') return json(res, 200, await listSessions(ctx))
        if (req.method === 'GET' && sub === 'trash') return json(res, 200, await listTrash(ctx))
        if (req.method === 'POST') {
          const body = await readJson(req)
          if (sub === 'delete') {
            const mode = body && body.mode === 'purge' ? 'purge' : 'trash'
            const ids = Array.isArray(body && body.ids) ? body.ids.filter(x => typeof x === 'string') : []
            if (ids.length === 0 || ids.length > 500) return json(res, 400, { error: 'bad-ids' })
            const respectPinned = !!(body && body.respectPinned)
            return json(res, 200, { results: await batchDelete(ctx, config, ids, mode, respectPinned) })
          }
          if (sub === 'restore') return json(res, 200, await restoreEntry(ctx, String(body && body.entry || '')))
          if (sub === 'purge-trash') return json(res, 200, await purgeTrash(ctx, body && body.entry ? String(body.entry) : null))
        }
        return json(res, 404, { error: 'not-found' })
      } catch (error) {
        const code = REASON_STATUS[error && error.reason] || 500
        if (code >= 500) ctx.logger?.warn?.(`session-delete: ${String(error && error.stack || error)}`)
        try { json(res, code, { error: code < 500 ? String(error.reason) : 'internal', message: String(error && error.message || error) }) } catch {}
      }
    },
  })
  return () => { disposer() }
}

/* ------------------------------- admission ------------------------------- */

function originHosts(ctx) {
  const hosts = new Set()
  try {
    const u = new URL(ctx.webServer.getOrigin())
    hosts.add(u.host)
    const port = u.port
    for (const h of ['127.0.0.1', 'localhost', '[::1]']) hosts.add(port ? `${h}:${port}` : h)
  } catch {}
  return hosts
}

/** defense in depth: same-origin fence on top of the host admission (v1.9.2) */
function admit(req, expected) {
  const host = req.headers.host
  if (!host || !expected.has(host)) return false
  const origin = req.headers.origin
  if (typeof origin === 'string' && origin) {
    try {
      if (new URL(origin).host !== host) return false
    } catch { return false }
  }
  if (req.method === 'POST') {
    const ct = req.headers['content-type']
    if (typeof ct !== 'string' || !ct.includes('application/json')) return false
  }
  return true
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', c => {
      size += c.length
      if (size > MAX_BODY) { reject(mkError('body-too-large')); req.destroy(); return }
      chunks.push(c)
    })
    req.on('end', () => {
      let parsed
      try { parsed = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {} }
      catch { return reject(mkError('bad-json')) }
      resolve(parsed)
    })
    req.on('error', reject)
  })
}

function json(res, code, obj) {
  if (res.headersSent) return
  const body = JSON.stringify(obj)
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(body)
}

/* ------------------------------- storage roots ---------------------------- */

/** Resolve <home> and <sessionsRoot> from the persistence layer, never guessed. */
async function resolveRoots(ctx) {
  const p = ctx.sessionPersistence
  const cfgRoot = p && (p.config && p.config.root || p.root)
  if (typeof cfgRoot === 'string' && cfgRoot) {
    const sr = path.join(cfgRoot, 'sessions')
    try { if ((await fsp.stat(sr)).isDirectory()) return { home: cfgRoot, sessionsRoot: sr } } catch {}
    try {
      await fsp.access(path.join(cfgRoot, 'storages'))
      return { home: cfgRoot, sessionsRoot: sr }
    } catch {}
  }
  const snaps = await p.list()
  for (const s of snaps) {
    const loc = s.location && s.location.path
    if (typeof loc !== 'string' || !loc) continue
    // <root>/sessions/<slug>/<id>/session.v4.jsonl[.zstd]
    const dir = path.dirname(path.dirname(path.dirname(loc)))
    if (path.basename(dir) === 'sessions') return { home: path.dirname(dir), sessionsRoot: dir }
  }
  throw mkError('storage-root-unknown')
}

function trashRoot(home) {
  return path.join(home, 'session-trash', 'session-delete')
}

/* --------------------------------- listing -------------------------------- */

async function listSessions(ctx) {
  const roots = await resolveRoots(ctx)
  const ws = workspaceHints(ctx)
  const controller = ctx.get && ctx.get('sessionController')
  let items = []
  if (controller && typeof controller.list === 'function') {
    const value = await controller.list({}, AbortSignal.timeout(120000))
    items = (value && value.items) || (Array.isArray(value) ? value : [])
  } else {
    const records = await ctx.sessionPersistence.list()
    items = records.map(s => ({
      sessionId: s.header.id,
      updatedAt: s.header.createdAt,
      running: false,
      blank: true,
      cwd: s.header.cwd,
      origin: s.header.origin,
    }))
  }
  const disk = new Map()
  for (const s of await ctx.sessionPersistence.list()) {
    disk.set(s.header.id, s)
  }
  const registry = ctx.workspaceRegistry
  const archived = new Set(safeArr(registry && registry.archivedSessionIds))
  const pinned = new Set(safeArr(registry && registry.pinnedSessionIds))
  const rows = items.map(it => {
    const id = it.sessionId
    const snap = disk.get(id)
    const resident = !!ctx.sessions.get(id) || !!ctx.agents.get(id)
    const running = it.running === true || (ctx.agents.get(id) && ctx.agents.get(id).status === 'running')
    let title = ''
    const pv = it.projections && it.projections.values && it.projections.values.title
    if (typeof pv === 'string') title = pv
    else if (pv && typeof pv === 'object') title = pv.text || pv.title || ''
    let reason = ''
    if (running) reason = 'running'
    else if (resident) reason = 'resident'
    const w = ws.map.get(id) || (it.cwd ? ws.byPath.get(normWsPath(it.cwd)) : null)
    return {
      sessionId: id,
      title: it.blank ? '' : title,
      blank: !!it.blank,
      updatedAt: it.updatedAt || (snap && snap.header && snap.header.createdAt) || 0,
      sizeBytes: snap && snap.sizeBytes || 0,
      cwd: it.cwd,
      origin: it.origin || null,
      workspaceId: w ? w.id : null,
      workspaceTitle: w ? w.title : null,
      workspaceDefault: w ? !!w.default : false,
      parentSessionId: it.parentSessionId || (snap && snap.header && snap.header.parentSession) || null,
      running: !!running,
      resident,
      archived: archived.has(id),
      pinned: pinned.has(id),
      deletable: !running, // 常驻但空闲的会话删除时会自动卸载，不再禁止勾选
      reason,
    }
  })
  rows.sort((a, b) => a.updatedAt - b.updatedAt)
  return { items: rows, storageRoot: roots.home }
}

function safeArr(v) { return Array.isArray(v) ? v : [] }

// 工作区归属（v1.8.0，v1.9.1 修「同一目录拆两组」）：先查 domain 的 sessionIds 账本，
// 未登记的会话再按 cwd 与工作区实体 path 归一化比对兜底（老会话可能不在账本里，
// 侧栏本来就按路径分组，这里对齐）。defaultWorkspaceId 取自 workspace domain global。
function normWsPath(p) { return String(p).replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase() }
function workspaceHints(ctx) {
  const map = new Map()
  const byPath = new Map()
  let defaultId = null
  try {
    const d = ctx.storageDomain && ctx.storageDomain.get && ctx.storageDomain.get('workspace')
    const g = d && d.global && (typeof d.global.get === 'function' ? d.global.get() : d.global)
    if (g && typeof g.defaultWorkspaceId === 'string') defaultId = g.defaultWorkspaceId
  } catch {}
  try {
    const reg = ctx.workspaceRegistry
    const list = reg && typeof reg.list === 'function' ? reg.list() : []
    for (const w of list || []) {
      const entry = { id: w.id, title: w.title || '', default: !!defaultId && w.id === defaultId }
      if (w.path && !byPath.has(normWsPath(w.path))) byPath.set(normWsPath(w.path), entry)
      for (const sid of (typeof w.sessionIds === 'function' ? w.sessionIds() : w.sessionIds) || []) {
        if (!map.has(sid)) map.set(sid, entry)
      }
    }
  } catch {}
  return { map, byPath }
}
/* --------------------------------- deleting ------------------------------- */

class DelError extends Error { constructor(reason) { super(reason); this.reason = reason } }
function mkError(reason) { return new DelError(reason) }
function sleep(ms) { return new Promise(r => setTimeout(r, ms)) }

// 卸载“打开过但没在跑”的常驻会话：走宿主自己的 detach 通道，
// 让 session/disposed / agent/disposed 监听者（含持久化句柄）正常收尾。
async function unloadIdleSession(ctx, id) {
  try {
    const aEntry = ctx.agents && ctx.agents.store && ctx.agents.store.get(id)
    if (aEntry && typeof ctx.agents.detachEntered === 'function') ctx.agents.detachEntered(aEntry)
    const sEntry = ctx.sessions && ctx.sessions.store && ctx.sessions.store.get(id)
    if (sEntry) {
      if (typeof sEntry.detach === 'function') sEntry.detach()
      else if (typeof ctx.sessions.detachEntered === 'function') ctx.sessions.detachEntered(sEntry)
    }
    return !ctx.sessions.get(id) && !ctx.agents.get(id)
  } catch {
    return false
  }
}

function psRun(script) {
  return new Promise(resolve => {
    const enc = Buffer.from(script, 'utf16le').toString('base64')
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', enc],
      { windowsHide: true, timeout: 60000 },
      (error, stdout) => resolve(String(stdout || '').trim()))
  })
}

// Windows 系统回收站（Shell API 等价路径）；对锁残留做短重试
async function winRecycleDir(dir) {
  const esc = String(dir).split("'").join("''")
  const script = "Add-Type -AssemblyName Microsoft.VisualBasic; for ($i = 0; $i -lt 4; $i++) { try { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory('" + esc + "', 'OnlyErrorDialogs', 'SendToRecycleBin'); 'OK'; break } catch { Start-Sleep -Milliseconds 350 } }"
  const out = await psRun(script)
  return out.includes('OK')
}

async function renameRetry(src, dest, tries = 5, waitMs = 350) {
  for (let i = 0; ; i++) {
    try { await fsp.rename(src, dest); return }
    catch (error) {
      const busy = error && (error.code === 'EPERM' || error.code === 'EBUSY' || error.code === 'EACCES' || error.code === 'ENOTEMPTY')
      if (i < tries - 1 && busy) { await sleep(waitMs); continue }
      throw error
    }
  }
}

// 级联：勾了父对话就把它名下的子会话/侧聊一并纳入删除集合（子→父不级联）
function expandCascade(rows, ids) {
  const byId = new Map(rows.map(r => [r.sessionId, r]))
  const kids = new Map()
  for (const r of rows) {
    const p = r.parentSessionId
    if (p && byId.has(p)) {
      const a = kids.get(p) || []
      a.push(r.sessionId)
      kids.set(p, a)
    }
  }
  const out = []
  const seen = new Set()
  const stack = Array.from(new Set(ids))
  while (stack.length) {
    const id = stack.shift() // 保持请求顺序（结果与勾选顺序一致，v1.9.0）
    if (seen.has(id)) continue
    seen.add(id)
    out.push(id)
    for (const c of kids.get(id) || []) if (!seen.has(c)) stack.push(c)
  }
  return out
}

async function batchDelete(ctx, config, rawIds, mode, respectPinned) {
  const roots = await resolveRoots(ctx)
  // 列表一次取齐：级联集合与“存在性”判定共用（v1.8.0 not-found）
  let rows = []
  try { rows = (await listSessions(ctx)).items || [] } catch {}
  const known = new Set(rows.map(r => r.sessionId))
  // 置顶保护（v1.9.0）：面板批量带 respectPinned 时拒绝置顶会话，单条删除不受限
  const pinned = new Set(rows.filter(r => r.pinned).map(r => r.sessionId))
  const ids = expandCascade(rows, rawIds)
  const trash = trashRoot(roots.home)
  if (mode === 'trash') await fsp.mkdir(trash, { recursive: true, mode: 0o700 })
  // 并发 5 路（v1.9.0 修卡死）：串行时整批挂在一个请求里——回收站通道每条一个
  // PowerShell 冷启动（最长 60s 超时），常驻会话还要等 detach 收尾。结果按下标写回。
  const results = new Array(ids.length)
  let next = 0
  const worker = async () => {
    while (next < ids.length) {
      const i = next++
      const id = ids[i]
      try { results[i] = await deleteOne(ctx, roots, trash, id, mode, known, respectPinned, pinned) }
      catch (error) { results[i] = { sessionId: id, ok: false, reason: error && error.reason || 'io-error', message: String(error && error.message || error) } }
    }
  }
  await Promise.all(Array.from({ length: Math.min(5, ids.length) }, worker))
  return results
}

async function deleteOne(ctx, roots, trash, id, mode, known, respectPinned, pinned) {
  if (!ID_RE.test(id)) throw mkError('invalid-id')
  if (respectPinned && pinned && pinned.has(id)) throw mkError('pinned')

  // live guards — refuse, never stop
  const agent = ctx.agents.get(id)
  if (agent && agent.status === 'running') throw mkError('running')
  if (ctx.sessions.get(id) || ctx.agents.get(id)) {
    // 打开过但空闲：走宿主 detach 通道卸载后再删；卸载失败才拒
    if (!(await unloadIdleSession(ctx, id))) throw mkError('resident')
    // 等 disposed 监听者关掉持久化句柄并释放独占锁
    await sleep(600)
  }
  let activity = []
  try {
    activity = await ctx.waterfall('workspace/session-activity', { sessionId: id }, () => Promise.resolve([]))
  } catch { activity = [] }
  if (Array.isArray(activity) && activity.length > 0) throw mkError('active')

  // locate every on-disk copy of this id (same id may exist under several slugs)
  const dirs = await findDirs(ctx, roots, id)
  // 既无磁盘目录、也不在任何列表里：诚实拒绝，不再先 archive 再清（v1.8.0，tester ISSUE-3）
  if (dirs.length === 0 && !(known && known.has(id))) throw mkError('not-found')

  // hide the row first (works while the session still exists)
  let archivedNow = false
  try {
    await ctx.workspaceRegistry.archiveSession(id)
    archivedNow = true
  } catch (error) {
    const name = error && error.constructor && error.constructor.name || ''
    if (name === 'WorkspaceActiveSessionError') throw mkError('active')
    // already-archived / unknown ids do not veto the delete
  }

  const moved = []
  const removed = []
  let lastError = null
  for (const dir of dirs) {
    try {
      if (mode === 'trash') {
        // 首选系统回收站（Electron shell.trashItem，可在 Windows 回收站还原）；
        // 非 Electron 环境或调用失败时退回插件内部 trash 目录
        let toOsBin = false
        try {
          const el = await import('electron')
          const sh = (el && (el.shell || (el.default && el.default.shell))) || null
          if (sh && typeof sh.trashItem === 'function') { await sh.trashItem(dir); toOsBin = true }
        } catch {}
        if (!toOsBin && process.platform === 'win32') toOsBin = await winRecycleDir(dir)
        if (toOsBin) { moved.push('recycle-bin'); continue }
        const dest = await uniqueDest(trash, `${id}--${Date.now()}-${Math.random().toString(36).slice(2, 6)}`)
        await fsp.mkdir(path.dirname(dest), { recursive: true, mode: 0o700 })
        await renameRetry(dir, dest)
        await fsp.writeFile(path.join(dest, 'delete-meta.json'), JSON.stringify({
          id, mode, ts: Date.now(), origin: dir,
        }), 'utf8')
        moved.push(dest)
      } else {
        await fsp.rm(dir, { recursive: true, force: true })
        removed.push(dir)
      }
    } catch (error) {
      lastError = error
      break
    }
  }
  if (lastError && moved.length === 0 && removed.length === 0) {
    if (dirs.length === 0) {
      // nothing materialized: still clear derived cache + unarchive, report ok
    } else {
      if (archivedNow) { try { await ctx.workspaceRegistry.unarchiveSession(id) } catch {} }
      throw mkError('io-error')
    }
  }

  // derived caches: projection cache rows via the storage-domain table
  let projcache = 0
  try {
    const domain = ctx.storageDomain.get && ctx.storageDomain.get('session_projcache')
    const table = domain && domain.table && domain.table('sessions')
    if (table && typeof table.deleteMany === 'function') projcache = await table.deleteMany([id])
  } catch { projcache = 0 }

  // remove the archive marker so no stale id lingers (0.3.0: no existence check)
  let unarchived = false
  try { await ctx.workspaceRegistry.unarchiveSession(id); unarchived = true } catch {}

  // make live pages drop the row without a refresh
  try { ctx.emit('api-session/removed', id) } catch {}

  await auditLine(trash, { ts: Date.now(), id, mode, ok: !lastError, moved, removed, projcache, unarchived, error: lastError ? String(lastError.message || lastError) : null })

  return {
    sessionId: id,
    ok: !lastError,
    reason: lastError ? 'partial' : undefined,
    mode,
    trashed: moved,
    deleted: removed,
    projcacheRemoved: projcache,
    unarchived,
  }
}

async function findDirs(ctx, roots, id) {
  const found = new Set()
  try {
    for (const s of await ctx.sessionPersistence.list()) {
      if (s.header && s.header.id === id && s.location && typeof s.location.path === 'string') {
        found.add(path.dirname(s.location.path))
      }
    }
  } catch {}
  // disk scan too: unindexed or duplicated copies
  let slugs = []
  try { slugs = await fsp.readdir(roots.sessionsRoot, { withFileTypes: true }) } catch {}
  for (const slug of slugs) {
    if (!slug.isDirectory()) continue
    const candidate = path.join(roots.sessionsRoot, slug.name, id)
    try {
      const st = await fsp.lstat(candidate)
      if (st.isDirectory()) found.add(candidate)
    } catch {}
  }
  const safe = []
  for (const dir of found) {
    let real
    try { real = await fsp.realpath(dir) } catch { continue }
    if (!real.startsWith(roots.sessionsRoot + path.sep)) continue
    safe.push(real)
  }
  return safe
}

async function uniqueDest(base, name) {
  let dest = path.join(base, name)
  for (let i = 1; ; i++) {
    try { await fsp.stat(dest); dest = path.join(base, `${name}-${i}`) } catch { return dest }
  }
}

// 审计写入串行化（v1.9.0）：并发删除时保每行完整；队列失败吞掉，不影响删除本身
let auditChain = Promise.resolve()
function auditLine(trash, line) {
  auditChain = auditChain.then(() => auditWrite(trash, line)).catch(() => {})
  return auditChain
}

async function auditWrite(trash, line) {
  try {
    await fsp.mkdir(trash, { recursive: true, mode: 0o700 })
    await fsp.appendFile(path.join(trash, 'deleted.jsonl'), JSON.stringify(line) + '\n', 'utf8')
  } catch {}
}

/* ---------------------------------- trash --------------------------------- */

async function listTrash(ctx) {
  const roots = await resolveRoots(ctx)
  const trash = trashRoot(roots.home)
  const items = []
  let entries = []
  try { entries = await fsp.readdir(trash) } catch { return { items } }
  for (const entry of entries) {
    if (!ID_RE.test(entry)) continue
    let meta = {}
    try { meta = JSON.parse(await fsp.readFile(path.join(trash, entry, 'delete-meta.json'), 'utf8')) } catch {}
    let bytes = 0
    try { bytes = await dirBytes(path.join(trash, entry)) } catch {}
    items.push({
      entry,
      sessionId: meta.id || entry.split('--')[0],
      title: meta.title || '',
      ts: meta.ts || 0,
      origin: meta.origin || '',
      bytes,
      originExists: meta.origin ? await exists(meta.origin).catch(() => false) : false,
    })
  }
  items.sort((a, b) => b.ts - a.ts)
  return { items, trashRoot: trash }
}

async function restoreEntry(ctx, entry) {
  if (!ID_RE.test(entry)) throw mkError('invalid-id')
  const roots = await resolveRoots(ctx)
  const src = path.join(trashRoot(roots.home), entry)
  const realSrc = await fsp.realpath(src)
  if (!realSrc.startsWith(trashRoot(roots.home) + path.sep)) throw mkError('invalid-id')
  let meta
  try { meta = JSON.parse(await fsp.readFile(path.join(realSrc, 'delete-meta.json'), 'utf8')) } catch { throw mkError('no-meta') }
  if (!meta.origin || !ID_RE.test(String(meta.id || ''))) throw mkError('no-meta')
  if (await exists(meta.origin)) throw mkError('origin-exists')
  await fsp.mkdir(path.dirname(meta.origin), { recursive: true })
  await fsp.rename(realSrc, meta.origin)
  return { ok: true, sessionId: meta.id, restored: meta.origin }
}

async function purgeTrash(ctx, entry) {
  const roots = await resolveRoots(ctx)
  const base = trashRoot(roots.home)
  const targets = []
  if (entry) {
    if (!ID_RE.test(entry)) throw mkError('invalid-id')
    targets.push(path.join(base, entry))
  } else {
    let names = []
    try { names = await fsp.readdir(base) } catch { return { ok: true, purged: 0 } }
    for (const n of names) if (ID_RE.test(n)) targets.push(path.join(base, n))
  }
  let purged = 0
  for (const t of targets) {
    try {
      const real = await fsp.realpath(t)
      if (!real.startsWith(base + path.sep)) continue
      await fsp.rm(real, { recursive: true, force: true })
      purged++
    } catch {}
  }
  return { ok: true, purged }
}

async function exists(p) { try { await fsp.stat(p); return true } catch { return false } }

async function dirBytes(dir) {
  let total = 0
  const stack = [dir]
  while (stack.length) {
    const d = stack.pop()
    let ents
    try { ents = await fsp.readdir(d, { withFileTypes: true }) } catch { continue }
    for (const e of ents) {
      const fp = path.join(d, e.name)
      if (e.isDirectory()) stack.push(fp)
      else { try { total += (await fsp.stat(fp)).size } catch {} }
    }
  }
  return total
}
