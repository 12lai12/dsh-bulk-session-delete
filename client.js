/**
 * session-delete — Client half.
 * A static client module (window.__ModuleLoader__) with no build step.
 * Registers: per-session menu items (direct delete + bulk panel), and an overlay
 * panel that lists all persisted sessions, filters them (search / older-than-N
 * days / archived-only / blank-only / workspace / include-children), lets you
 * select many at once, and calls the Host half to move them to trash or erase
 * them via the OS. Deleted items land in the Windows Recycle Bin (Electron
 * shell.trashItem; internal trash dir only as non-Electron fallback).
 */
window.__ModuleLoader__.load({
  id: 'dsh-bulk-session-delete',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const API = '/api/session-delete';

    /* ------------------------------ i18n ------------------------------ */

    const DICT = {
      zh: {
        'menu.entry': '批量删除对话',
        'menu.delete': '删除此对话',
        'menu.delete.confirm': '删除后，该对话将移入系统回收站，可随时还原。确认删除？',
        'menu.delete.fail': '未能删除：{m}',
        'menu.delete.resident': '该对话仍被界面占用，未能释放；关闭其窗口或重启 DSH 后可删',
        'menu.delete.running': '该对话正在运行中，请先停止',
        'panel.title': '批量删除对话',
        'panel.sub': '删除的对话移入系统回收站，可随时还原；运行中或被置顶的对话会自动跳过。',
        'filter.search': '搜索标题',
        'filter.older.a': '仅显示',
        'filter.older.b': '天前未活跃',
        'filter.onlyArchived': '仅归档',
        'filter.allWs': '全部项目',
        'sort.asc': '最早活跃优先',
        'sort.desc': '最近活跃优先',
        'sel.all': '全选可删项',
        'sel.none': '清空选择',
        'sel.count': '已选 {n} 个 · 约 {size}',
        'sel.cascade': '级联 {m} 个子会话/侧聊',
        'confirm.cascade': '另有 {m} 个子会话将一并处理。',
        'tag.kids': '含子 {n}',
        'stat.total': '磁盘上共 {n} 个会话 · 约 {size}',
        'action.delete': '删除选中的 {n} 个对话',
        'action.cancel': '取消',
        'action.close': '关闭',
        'confirm.title': '确认删除',
        'confirm.trash': '删除后，{n} 个对话将移入系统回收站，可随时还原；运行中或被置顶的对话会自动跳过。',
        'confirm.go': '确认删除',
        'busy.deleting': '正在删除…',
        'result.title': '执行结果',
        'result.ok': '成功 {n} 个',
        'result.skip': '跳过 {n} 个',
        'result.note': '被跳过的对话可能正在运行或仍被占用，可稍后重试或重启 DSH 后再删。',
        'tag.archived': '已归档',
        'tag.pinned': '置顶',
        'tag.blank': '空',
        'tag.running': '运行中',
        'tag.resident': '已打开',
        'tag.child': '子会话',
        'tag.side': '侧聊',
        'tag.migrated': '待迁移',
        'err.load': '读取会话列表失败：宿主端未就绪或插件刚更新。尝试重启 DSH。',
        'err.action': '操作失败：{m}',
        'note.root': '存储目录：',
        'days.unit': '天',
        'ws.default': '默认工作区',
        'ws.unknown': '(无路径)',
        'confirm.runkids': '注意：其中 {n} 个子会话（运行中或置顶）会被跳过并保留，可稍后单独删除。',
        'reason.running': '运行中',
        'reason.active': '界面占用',
        'reason.resident': '未能卸载',
        'reason.not-found': '不存在',
        'reason.invalid-id': '非法 id',
        'reason.io-error': '磁盘错误',
        'reason.partial': '部分完成',
        'reason.pinned': '置顶',
      },
      en: {
        'menu.entry': 'Bulk delete',
        'menu.delete': 'Delete this session',
        'menu.delete.confirm': 'The session will be moved to the system Recycle Bin and can be restored later. Delete it?', 
        'menu.delete.fail': 'Not deleted: {m}',
        'menu.delete.resident': 'This session is still held by the UI; close its window or restart DSH to delete it',
        'menu.delete.running': 'This session is still running',
        'panel.title': 'Bulk delete sessions',
        'panel.sub': 'Deleted sessions go to the system Recycle Bin and can be restored at any time; running or pinned sessions are skipped.',
        'filter.search': 'Search title',
        'filter.older.a': 'Idle over',
        'filter.older.b': 'days',
        'filter.onlyArchived': 'Archived only',
        'filter.allWs': 'All projects',
        'sort.asc': 'Oldest first',
        'sort.desc': 'Newest first',
        'sel.all': 'Select all deletable',
        'sel.none': 'Clear',
        'sel.count': '{n} selected · ~{size}',
        'sel.cascade': '+{m} cascaded children',
        'confirm.cascade': ' A further {m} child sessions are included.',
        'tag.kids': '{n} children',
        'stat.total': '{n} sessions on disk · ~{size}',
        'action.delete': 'Delete {n} selected',
        'action.cancel': 'Cancel',
        'action.close': 'Close',
        'confirm.title': 'Confirm delete',
        'confirm.trash': 'The {n} sessions will be moved to the system Recycle Bin and can be restored later; running or pinned sessions are skipped.',
        'confirm.go': 'Delete',
        'busy.deleting': 'Deleting…',
        'result.title': 'Result',
        'result.ok': '{n} removed',
        'result.skip': '{n} skipped',
        'result.note': 'Skipped sessions may be running or still held; retry later or after restarting DSH.',
        'tag.archived': 'archived',
        'tag.pinned': 'pinned',
        'tag.blank': 'blank',
        'tag.running': 'running',
        'tag.resident': 'open',
        'tag.child': 'child',
        'tag.side': 'side',
        'tag.migrated': 'legacy',
        'err.load': 'Failed to load sessions: host half not ready. Try restarting DSH.',
        'err.action': 'Action failed: {m}',
        'note.root': 'Storage root: ',
        'days.unit': 'd',
        'ws.default': 'Default workspace',
        'ws.unknown': '(no path)',
        'confirm.runkids': ' Note: {n} child sessions (running or pinned) will be skipped and remain — delete them one by one later.',
        'reason.running': 'running',
        'reason.active': 'held by UI',
        'reason.resident': 'not unloaded',
        'reason.not-found': 'not found',
        'reason.invalid-id': 'invalid id',
        'reason.io-error': 'disk error',
        'reason.partial': 'partial',
        'reason.pinned': 'pinned',
      },
    };

    function makeT(ctx) {
      let lang = 'zh';
      try {
        const locale = ctx.get && ctx.get('locale');
        const snap = locale && locale.getLocale && locale.getLocale();
        const id = (snap && (snap.language || snap.locale || snap.id)) || (typeof navigator !== 'undefined' && navigator.language) || 'zh';
        if (!String(id).toLowerCase().startsWith('zh')) lang = 'en';
      } catch {}
      const dict = DICT[lang];
      return (key, vars) => {
        let s = dict[key] != null ? dict[key] : (DICT.en[key] != null ? DICT.en[key] : key);
        if (vars) for (const k of Object.keys(vars)) s = s.split('{' + k + '}').join(String(vars[k]));
        return s;
      };
    }

    /* ------------------------------ utils ------------------------------ */

    function fmtBytes(n) {
      if (!n) return '0 B';
      const u = ['B', 'KB', 'MB', 'GB'];
      let i = 0, v = n;
      while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
      return (i === 0 ? String(Math.round(v)) : v.toFixed(1)) + ' ' + u[i];
    }
    function daysAgo(ts) { return Math.max(0, Math.floor((Date.now() - ts) / 86400000)); }
    function relLabel(ts, t) {
      const d = daysAgo(ts);
      if (d === 0) return t('days.unit') === 'd' ? 'today' : '今天';
      return d + ' ' + t('days.unit');
    }
    function baseName(p) {
      if (!p) return '';
      const s = String(p).replace(/[\\/]+$/, '');
      const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
      return i >= 0 ? s.slice(i + 1) : s;
    }
    // v1.8.0 分组改用宿主工作区实体（workspaceId/title），无归属才回退 cwd 末段；
    // 分组键与显示标签分离，未知目录一项也能真正命中无 cwd 的行
    function groupKey(r) { return r.workspaceId ? 'ws:' + r.workspaceId : (r.cwd ? 'cwd:' + baseName(r.cwd) : '(?)'); }
    function groupLabel(r, t) {
      if (r.workspaceId) return r.workspaceDefault ? t('ws.default') : (r.workspaceTitle || r.workspaceId);
      if (r.cwd) return baseName(r.cwd);
      return t('ws.unknown');
    }
    function apiGet(path) {
      return fetch(API + path, { method: 'GET', credentials: 'same-origin' })
        .then(r => r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status)));
    }
    function apiPost(path, body) {
      return fetch(API + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(body || {}),
      }).then(r => r.ok ? r.json() : r.json().catch(() => ({})).then(e => Promise.reject(new Error((e && e.error) || 'HTTP ' + r.status))));
    }

    /* ------------------------- panel open state ------------------------ */

    const listeners = new Set();
    let panel = { open: false, preselect: null, seq: 0 };
    function setPanel(open, preselect) {
      panel = { open, preselect: preselect === undefined ? null : preselect, seq: panel.seq + 1 };
      for (const l of Array.from(listeners)) l();
    }
    function usePanel() {
      return React.useSyncExternalStore(
        cb => { listeners.add(cb); return () => listeners.delete(cb); },
        () => panel,
      );
    }


    /* ------------------------------- panel ------------------------------ */

    function Panel({ t }) {
      const st = usePanel();
      const [rows, setRows] = React.useState([]);
      const [loading, setLoading] = React.useState(false);
      const [error, setError] = React.useState('');
      const [q, setQ] = React.useState('');
      const [useDays, setUseDays] = React.useState(true);
      const [days, setDays] = React.useState(30);
      const [onlyArchived, setOnlyArchived] = React.useState(false);
      const [ws, setWs] = React.useState('');
      const [sortDesc, setSortDesc] = React.useState(false);
      const [selected, setSelected] = React.useState(() => new Set());
      const [busy, setBusy] = React.useState(false);
      const [confirmOpen, setConfirmOpen] = React.useState(false);
      const [result, setResult] = React.useState(null);
      const [storageRoot, setStorageRoot] = React.useState('');
      const dialogRef = React.useRef(null);

      const reload = React.useCallback(() => {
        setLoading(true);
        setError('');
        return apiGet('/sessions')
          .then(s => {
            setRows(s.items || []);
            setStorageRoot(s.storageRoot || '');
            setSelected(prev => { const keep = new Set(); for (const x of prev) keep.add(x); return keep; });
          })
          .catch(() => setError(t('err.load')))
          .finally(() => setLoading(false));
      }, [t]);

      React.useEffect(() => { if (st.open) reload(); }, [st.open, reload]);

      React.useEffect(() => {
        if (!st.open) return;
        if (dialogRef.current) dialogRef.current.focus();
        const onKey = e => {
          if (e.key === 'Escape') { if (confirmOpen) setConfirmOpen(false); else setPanel(false); }
        };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
      }, [st.open, confirmOpen]);

      // preselect from a session menu click
      React.useEffect(() => {
        if (!st.open || !st.preselect) return;
        const hit = rows.find(r => r.sessionId === st.preselect);
        if (hit) setSelected(prev => new Set(prev).add(hit.sessionId));
        setPanel(true, null);
      }, [st.open, st.preselect, rows]);

      const workspaces = React.useMemo(() => {
        const m = new Map();
        for (const r of rows) {
          const k = groupKey(r);
          if (!m.has(k)) m.set(k, { label: groupLabel(r, t), n: 0 });
          m.get(k).n++;
        }
        return Array.from(m.entries()).map(([k, v]) => [k, v.label, v.n]).sort((a, b) => b[2] - a[2]);
      }, [rows, t]);

      // 父子关系与可删集合：级联计数、孤儿判定、字节统计共用
      const rowTree = React.useMemo(() => {
        const ids = new Set();
        for (const r of rows) ids.add(r.sessionId);
        const kids = new Map();
        const del = new Set();
        for (const r of rows) {
          if (r.deletable && !r.pinned) del.add(r.sessionId);
          const p = r.parentSessionId;
          if (p && p !== r.sessionId && ids.has(p)) {
            const a = kids.get(p) || []; a.push(r.sessionId); kids.set(p, a);
          }
        }
        return { ids, kids, del, bytes: new Map(rows.map(r => [r.sessionId, r.sizeBytes || 0])) };
      }, [rows]);
      const descendantsOf = id => {
        const out = []; const stack = [id]; const seen = new Set([id]);
        while (stack.length) {
          for (const c of rowTree.kids.get(stack.pop()) || []) if (!seen.has(c)) { seen.add(c); out.push(c); stack.push(c); }
        }
        return out;
      };

      const filtered = React.useMemo(() => {
        const now = Date.now();
        const out = rows.filter(r => {
          const child = r.origin === 'subagent' || r.origin === 'side' || !!r.parentSessionId;
          // 子会话/侧聊一律不单列（随父级联删除）；仅父已不在的孤儿子会话保留单独可见、可删
          if (child && r.parentSessionId && rowTree.ids.has(r.parentSessionId) && r.parentSessionId !== r.sessionId) return false;
          if (onlyArchived && !r.archived) return false;
          if (ws && groupKey(r) !== ws) return false;
          if (useDays && now - r.updatedAt < days * 86400000) return false;
          if (q) {
            const hay = ((r.title || '') + ' ' + (r.sessionId || '')).toLowerCase();
            if (!hay.includes(q.toLowerCase())) return false;
          }
          return true;
        });
        out.sort((a, b) => sortDesc ? b.updatedAt - a.updatedAt : a.updatedAt - b.updatedAt);
        return out;
       }, [rows, rowTree, q, useDays, days, onlyArchived, ws, sortDesc]);

      const selectableIds = React.useMemo(() => filtered.filter(r => r.deletable && !r.pinned).map(r => r.id || r.sessionId), [filtered]);
      const selInView = React.useMemo(() => selectableIds.filter(id => selected.has(id)), [selectableIds, selected]);
      // 实际删除集合 = 勾选项 + 其名下可删的子孙（与宿主端 expandCascade 同规则）
      const effIds = React.useMemo(() => {
        const s = new Set();
        for (const id of selInView) { s.add(id); for (const c of descendantsOf(id)) if (rowTree.del.has(c)) s.add(c); }
        return Array.from(s);
      }, [selInView, rowTree]);
      const cascadeN = effIds.length - selInView.length;
      // 勾选项的可级联子孙里，不可删（运行中/占用）者宿主会跳过并留下——确认框如实预告
      const runKidsN = React.useMemo(() => {
        let n = 0;
        for (const id of selInView) for (const c of descendantsOf(id)) if (!rowTree.del.has(c)) n++;
        return n;
      }, [selInView, rowTree]);
      const selBytes = React.useMemo(() => {
        let sum = 0;
        for (const id of effIds) sum += rowTree.bytes.get(id) || 0;
        return sum;
      }, [effIds, rowTree]);
      const totalBytes = React.useMemo(() => rows.reduce((a, r) => a + (r.sizeBytes || 0), 0), [rows]);

      const toggle = id => setSelected(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });

      const runDelete = () => {
        const ids = effIds.slice();
        if (!ids.length) return;
        setBusy(true);
        apiPost('/delete', { ids, mode: 'trash', respectPinned: true }).then(res => {
          const results = (res && res.results) || [];
          const ok = results.filter(x => x.ok);
          const skipped = results.filter(x => !x.ok);
          const reasons = {};
          for (const x of skipped) reasons[x.reason || 'io-error'] = (reasons[x.reason || 'io-error'] || 0) + 1;
          // 全部成功就不弹结果框（列表刷新即反馈）；有跳过/失败才提示
          if (skipped.length) setResult({ ok: ok.length, skip: skipped.length, reasons });
          setSelected(prev => { const n = new Set(prev); for (const x of ok) n.delete(x.sessionId); return n; });
          setConfirmOpen(false);
          reload();
        }).catch(e => {
          setResult({ error: String(e && e.message || e) });
          setConfirmOpen(false);
        }).finally(() => setBusy(false));
      };


      // 样式必须常驻：菜单项（删除此对话等）渲染在侧边栏，不依赖面板是否打开
      if (!st.open) return h('style', {}, CSS);

      const head = h('div', { className: 'sd-head' },
        h('div', {},
          h('div', { className: 'sd-title' }, t('panel.title')),
          h('div', { className: 'sd-sub' }, t('panel.sub'))),
        h('button', { className: 'sd-x', onClick: () => setPanel(false), 'aria-label': t('action.close') }, '×'));

      let body;
      {
        const filters = h('div', { className: 'sd-filters' },
          h('input', { className: 'sd-inp sd-q', type: 'search', placeholder: t('filter.search'), value: q, onChange: e => setQ(e.target.value) }),
          h('label', { className: 'sd-ck' },
            h('input', { type: 'checkbox', checked: useDays, onChange: e => setUseDays(e.target.checked) }),
            ' ' + t('filter.older.a') + ' ',
            h('input', { className: 'sd-inp sd-num', type: 'number', min: 0, max: 3650, value: days, onChange: e => setDays(Math.max(0, Number(e.target.value) || 0)) }),
            ' ' + t('filter.older.b')),
          h('label', { className: 'sd-ck' }, h('input', { type: 'checkbox', checked: onlyArchived, onChange: e => setOnlyArchived(e.target.checked) }), t('filter.onlyArchived')),
          h('select', { className: 'sd-inp sd-ws', value: ws, onChange: e => setWs(e.target.value) },
            h('option', { value: '' }, t('filter.allWs')),
            workspaces.map(([k, label, n]) => h('option', { key: k, value: k }, label + ' (' + n + ')'))),
          h('button', { className: 'sd-btn', onClick: () => setSelected(new Set(selectableIds)) }, t('sel.all')),
          h('button', { className: 'sd-btn', onClick: () => setSelected(new Set()) }, t('sel.none')),
          h('select', { className: 'sd-inp', value: sortDesc ? 'desc' : 'asc', onChange: e => setSortDesc(e.target.value === 'desc') },
            h('option', { value: 'desc' }, t('sort.desc')),
            h('option', { value: 'asc' }, t('sort.asc'))));

        const list = h('div', { className: 'sd-list' },
          loading && !rows.length ? h('div', { className: 'sd-empty' }, '…') : null,
          error ? h('div', { className: 'sd-err' }, error) : null,
          !loading && filtered.length === 0 && !error ? h('div', { className: 'sd-empty' }, '—') : null,
          filtered.map(r => {
            const child = r.origin === 'subagent' || r.origin === 'side' || !!r.parentSessionId;
            const id = r.sessionId;
            return h('label', { key: id, className: 'sd-row' + (r.deletable ? '' : ' off') + (selected.has(id) ? ' sel' : '') },
              h('input', { type: 'checkbox', disabled: !r.deletable || r.pinned, checked: selected.has(id), onChange: () => toggle(id) }),
              h('span', { className: 'sd-row-title', title: id }, r.blank ? t('tag.blank') : (r.title || id)),
              h('span', { className: 'sd-row-tags' },
                r.archived && h('i', { className: 'sd-tag' }, t('tag.archived')),
                r.pinned && h('i', { className: 'sd-tag' }, t('tag.pinned')),
                child && h('i', { className: 'sd-tag' }, r.origin === 'side' ? t('tag.side') : t('tag.child')),
                rowTree.kids.has(id) && h('i', { className: 'sd-tag' }, t('tag.kids', { n: rowTree.kids.get(id).length })),
                r.running && h('i', { className: 'sd-tag warn' }, t('tag.running')),
                r.resident && !r.running && h('i', { className: 'sd-tag warn' }, t('tag.resident'))),
              h('span', { className: 'sd-row-meta' }, relLabel(r.updatedAt, t), ' · ', fmtBytes(r.sizeBytes)));
          }));

        const actions = h('div', { className: 'sd-actions' },
          h('div', { className: 'sd-counts' },
            t('stat.total', { n: rows.length, size: fmtBytes(totalBytes) }), h('br'),
            t('sel.count', { n: selInView.length, size: fmtBytes(selBytes) }) + (cascadeN ? ' · ' + t('sel.cascade', { m: cascadeN }) : '')),
          h('button', {
            className: 'sd-btn danger', disabled: !selInView.length || busy,
            onClick: () => setConfirmOpen(true),
          }, busy ? t('busy.deleting') : t('action.delete', { n: effIds.length })));

        body = h(React.Fragment, {}, filters, list, actions,
          storageRoot ? h('div', { className: 'sd-note' }, t('note.root'), storageRoot) : null);
      }

      const confirmModal = confirmOpen ? h('div', { className: 'sd-modal' },
        h('div', { className: 'sd-modal-box', role: 'alertdialog', 'aria-modal': true, 'aria-label': t('confirm.title') },
          h('div', { className: 'sd-modal-title' }, t('confirm.title')),
          h('div', { className: 'sd-modal-desc' },
            t('confirm.trash', { n: effIds.length }),
            cascadeN ? ' ' + t('confirm.cascade', { m: cascadeN }) : null,
            runKidsN ? h('div', { className: 'sd-warn-line' }, t('confirm.runkids', { n: runKidsN })) : null),
          h('div', { className: 'sd-modal-foot' },
            h('button', { className: 'sd-btn', onClick: () => setConfirmOpen(false) }, t('action.cancel')),
            h('button', {
              className: 'sd-btn danger', disabled: busy, onClick: runDelete,
            }, busy ? t('busy.deleting') : t('confirm.go'))))) : null;

      const resultModal = result && !confirmOpen ? h('div', { className: 'sd-modal' },
        h('div', { className: 'sd-modal-box', role: 'dialog', 'aria-label': t('result.title') },
          h('div', { className: 'sd-modal-title' }, t('result.title')),
          result.error
            ? h('div', { className: 'sd-err' }, result.error)
            : h('div', { className: 'sd-modal-desc' },
                t('result.ok', { n: result.ok }), ' · ', t('result.skip', { n: result.skip }),
                Object.keys(result.reasons || {}).length ? ' — ' + Object.entries(result.reasons).map(([k, v]) => t('reason.' + k) + '×' + v).join(', ') : '',
                h('br'), t('result.note')),
          h('div', { className: 'sd-modal-foot' },
            h('button', { className: 'sd-btn primary', onClick: () => setResult(null) }, t('action.close'))))) : null;

      return h('div', { className: 'sd-mask' }, h('style', {}, CSS),
        h('div', {
          ref: dialogRef, tabIndex: -1, role: 'dialog', 'aria-modal': true, 'aria-label': t('panel.title'),
          className: 'sd-panel',
          onMouseDown: e => { if (e.target === e.currentTarget) setPanel(false); },
        }, head, body, confirmModal, resultModal));
    }

    /* ----------------------------- entries ------------------------------ */

    // 点菜单项后宿主弹层不会自己关（注入项不走宿主 item 的关闭逻辑），
    // 这里同步补发一组“点到外面”的事件让宿主菜单收起；此刻面板的
    // keydown 监听尚未挂载（React 效果在渲染后才跑），Escape 不会误伤面板自身。
    function closeHostMenus() {
      try {
        const o = { bubbles: true, cancelable: true, composed: true };
        document.body.dispatchEvent(new PointerEvent('pointerdown', o));
        document.body.dispatchEvent(new MouseEvent('mousedown', o));
        document.body.dispatchEvent(new MouseEvent('click', o));
        document.body.dispatchEvent(new KeyboardEvent('keydown', Object.assign({}, o, { key: 'Escape', code: 'Escape', keyCode: 27 })));
      } catch {}
    }

    function TrashIcon() {
      return h('svg', { viewBox: '0 0 16 16', width: 15, height: 15, 'aria-hidden': true, fill: 'none', stroke: 'currentColor', strokeWidth: 1.4 },
        h('path', { d: 'M2.5 4h11M6.5 4V2.5h3V4M4 4l.7 9h6.6L12 4M6.5 6.5v4M9.5 6.5v4' }));
    }
    function LayersIcon() {
      return h('svg', { viewBox: '0 0 16 16', width: 15, height: 15, 'aria-hidden': true, fill: 'none', stroke: 'currentColor', strokeWidth: 1.4 },
        h('path', { d: 'M8 1.8 14.5 5 8 8.2 1.5 5 8 1.8ZM2.2 8 8 10.9l5.8-2.9M2.2 11 8 13.9l5.8-2.9' }));
    }


    function MenuEntry({ t, sessionId }) {
      return h('div', {
        className: 'sd-menu-item', role: 'menuitem', tabIndex: 0,
        onClick: () => { closeHostMenus(); setPanel(true, sessionId); },
        onKeyDown: e => { if (e.key === 'Enter') { closeHostMenus(); setPanel(true, sessionId); } },
      }, h(LayersIcon), h('span', {}, t('menu.entry')));
    }

    // 菜单内直接删除：确认 → 移入回收站（宿主端自动级联子会话/侧聊）
    function MenuDelete({ t, sessionId }) {
      const del = () => {
        if (!sessionId) return;
        closeHostMenus();
        if (!window.confirm(t('menu.delete.confirm'))) return;
        apiPost('/delete', { ids: [sessionId], mode: 'trash' }).then(res => {
          const bad = ((res && res.results) || []).filter(x => !x.ok);
          if (bad.length) {
            const r = bad[0].reason || 'io-error';
            const m = (r === 'resident' || r === 'running') ? t('menu.delete.' + r) : r;
            window.alert(t('menu.delete.fail', { m }));
          }
        }).catch(e => window.alert(t('menu.delete.fail', { m: String(e && e.message || e) })));
      };
      return h('div', {
        className: 'sd-menu-item danger', role: 'menuitem', tabIndex: 0,
        onClick: del,
        onKeyDown: e => { if (e.key === 'Enter') del(); },
      }, h(TrashIcon), h('span', {}, t('menu.delete')));
    }

    /* ------------------------------- styles ------------------------------ */

    const CSS = `
.sd-mask{position:fixed;inset:0;z-index:95;background:rgba(0,0,0,.35);display:flex;align-items:center;justify-content:center}
.sd-panel{width:min(640px,94vw);height:min(560px,84vh);position:relative;display:flex;flex-direction:column;font-family:var(--dsw-font-family,-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Hiragino Sans GB','Microsoft YaHei','Helvetica Neue',Helvetica,Arial,sans-serif);font-size:14px;line-height:1.5;color:light-dark(#222,#eee);background:light-dark(#fff,#232324);border:.5px solid color-mix(in srgb,currentColor 16%,transparent);border-radius:12px;box-shadow:0 8px 28px rgba(0,0,0,.18);outline:none}
.sd-head{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;padding:16px 20px 12px}
.sd-title{font-size:16px;line-height:1.3;font-weight:500}
.sd-sub{font-size:13px;color:color-mix(in srgb,currentColor 72%,transparent);margin-top:4px}
.sd-x{border:0;background:none;color:color-mix(in srgb,currentColor 72%,transparent);font-size:18px;cursor:pointer;line-height:1;padding:4px 8px;border-radius:8px}
.sd-x:hover{background:color-mix(in srgb,currentColor 8%,transparent);color:light-dark(#222,#eee)}
.sd-filters{display:flex;flex-wrap:wrap;gap:10px;align-items:center;padding:4px 20px 12px}
.sd-inp{background:light-dark(#fafafa,#1b1b1c);color:inherit;border:.5px solid color-mix(in srgb,currentColor 16%,transparent);border-radius:8px;padding:6px 12px;font:inherit;font-size:14px;min-height:34px;box-sizing:border-box}
.sd-inp:focus{outline:none;border-color:var(--dsw-alias-state-business-primary,light-dark(#4176e6,#7aaaff))}
.sd-inp::placeholder{color:var(--dsw-alias-label-caption,light-dark(#adb2b8,#81858c))}
.sd-q{flex:1 1 180px}
.sd-num{width:52px;min-height:28px;padding:2px 6px;font-size:13px}
.sd-ck{display:inline-flex;align-items:center;gap:6px;color:inherit;cursor:pointer;user-select:none}
.sd-ck input{accent-color:var(--dsw-alias-state-business-primary,light-dark(#4176e6,#7aaaff))}
.sd-list{flex:1;overflow:auto;border-top:.5px solid color-mix(in srgb,currentColor 12%,transparent);border-bottom:.5px solid color-mix(in srgb,currentColor 12%,transparent)}
.sd-row{display:flex;align-items:center;gap:10px;padding:7px 20px;cursor:pointer;border-bottom:1px solid transparent}
.sd-row:hover{background:color-mix(in srgb,currentColor 5%,transparent)}
.sd-row.sel{background:color-mix(in srgb,currentColor 9%,transparent)}
.sd-row.off{opacity:.5;cursor:not-allowed}
.sd-row-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sd-row-meta{color:color-mix(in srgb,currentColor 60%,transparent);white-space:nowrap;font-size:13px;font-variant-numeric:tabular-nums}
.sd-row-tags{display:flex;gap:4px;flex-wrap:wrap}
.sd-tag{font-style:normal;font-size:12px;color:color-mix(in srgb,currentColor 60%,transparent);border:.5px solid color-mix(in srgb,currentColor 16%,transparent);border-radius:6px;padding:0 5px;white-space:nowrap}
.sd-tag.warn{color:light-dark(#b58900,#e0b34d);border-color:color-mix(in srgb,currentColor 40%,transparent)}
.sd-warn-line{margin-top:6px;color:light-dark(#b58900,#e0b34d)}
.sd-actions{display:flex;align-items:center;gap:14px;padding:12px 20px;flex-wrap:wrap}
.sd-counts{color:color-mix(in srgb,currentColor 72%,transparent);flex:1;min-width:0}
.sd-btn{font:inherit;font-size:14px;font-weight:500;background:light-dark(#fafafa,#1b1b1c);color:light-dark(#222,#eee);border:.5px solid color-mix(in srgb,currentColor 16%,transparent);border-radius:8px;padding:6px 14px;cursor:pointer;box-sizing:border-box}
.sd-btn:hover:not(:disabled){background:color-mix(in srgb,currentColor 8%,transparent)}
.sd-btn:disabled{opacity:.45;cursor:not-allowed}
.sd-btn.primary{background:light-dark(#222,#eee);color:light-dark(#fff,#222);border-color:transparent}
.sd-btn.primary:hover:not(:disabled){background:light-dark(#3c3c3d,#d4d4d4)}
.sd-btn.danger{background:light-dark(#ec1313,#f25a5a);color:#fff;border-color:transparent}
.sd-btn.danger:hover:not(:disabled){background:light-dark(#c91010,#ff7575)}
.sd-btn.danger:disabled{background:color-mix(in srgb,currentColor 20%,transparent);color:color-mix(in srgb,currentColor 60%,transparent)}
.sd-empty,.sd-err{padding:16px;text-align:center;color:color-mix(in srgb,currentColor 60%,transparent)}
.sd-err{color:light-dark(#ec1313,#f25a5a)}
.sd-note{padding:8px 20px 14px;color:color-mix(in srgb,currentColor 55%,transparent);font-size:12px;word-break:break-all}
.sd-modal{position:absolute;inset:0;background:rgba(0,0,0,.28);display:flex;align-items:center;justify-content:center;border-radius:12px}
.sd-modal-box{width:min(460px,90%);background:light-dark(#fff,#232324);border:.5px solid color-mix(in srgb,currentColor 16%,transparent);border-radius:12px;padding:16px 18px;color:light-dark(#222,#eee);box-shadow:0 8px 28px rgba(0,0,0,.2)}
.sd-modal-title{font-size:15px;font-weight:500;margin-bottom:6px}
.sd-modal-desc{font-size:13px;color:color-mix(in srgb,currentColor 72%,transparent);word-break:break-all}
.sd-modal-foot{display:flex;justify-content:flex-end;gap:10px;margin-top:14px}
.sd-menu-item{display:flex;align-items:center;gap:10px;padding:8px 12px;font-size:14px;line-height:20px;cursor:pointer;color:light-dark(#222,#eee);white-space:nowrap}
.sd-menu-item svg{flex:none;opacity:.8}
.sd-menu-item:hover,.sd-menu-item:focus{background:color-mix(in srgb,currentColor 8%,transparent);outline:none}
.sd-menu-item.danger{color:light-dark(#ec1313,#f25a5a)}
`;

    /* -------------------------------- wire ------------------------------- */

    return {
      inject: ['slots'],
      apply(ctx) {
        const t = makeT(ctx);
        ctx.slots.inject('sidebar.workspaces.session.menu.item', () => ctx.slots.register(
          { name: 'sidebar.workspaces.session.menu.item', id: 'session-delete-direct', order: 550 },
          props => h(MenuDelete, { t, sessionId: props && props.sessionId })));
        ctx.slots.inject('sidebar.workspaces.session.menu.item', () => ctx.slots.register(
          { name: 'sidebar.workspaces.session.menu.item', id: 'session-delete', order: 560 },
          props => h(MenuEntry, { t, sessionId: props && props.sessionId })));
        ctx.slots.inject('shell.overlay', () => ctx.slots.register(
          { name: 'shell.overlay', id: 'session-delete', order: 900 },
          () => h(Panel, { t })));
      },
    };
  },
});
