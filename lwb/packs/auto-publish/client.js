window.__ModuleLoader__.load({
  id: '@scitiger-ai/lwb-auto-publish',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    const React = require('react');
    const { ui } = require('@scitiger-ai/lwb-dsh-bundle');
    const h = React.createElement;

    const api = ui.api('autoPublish', '多平台自动发布服务请求失败。');

    const PLATFORM_ORDER = ['youtube', 'douyin', 'bilibili', 'wechat', 'xiaohongshu', 'kuaishou'];
    const PLATFORM_NAME = { youtube: 'YouTube', douyin: '抖音', bilibili: 'B站', wechat: '视频号', xiaohongshu: '小红书', kuaishou: '快手' };
    const PLATFORM_GLYPH = { youtube: 'Y', douyin: '抖', bilibili: 'B', wechat: '视', xiaohongshu: '红', kuaishou: '快' };
    const REHEARSAL = new Set(['bilibili', 'wechat', 'xiaohongshu', 'kuaishou']);
    const STATUS_TEXT = { queued: '排队中', running: '进行中', checkpoint: '正在续上', succeeded: '成功', failed: '失败', cancelled: '已取消' };
    const ACTIVE = new Set(['queued', 'running', 'checkpoint']);
    const OVERLAY_STYLE = { position: 'fixed', inset: 0, zIndex: 60, display: 'grid', placeItems: 'center', padding: 24 };

    /** The work opened from another page (Publish → 作品). One at a time. */
    const shared = { openWorkId: null };

    const css = `
      .ap-page { display:grid; gap:18px; max-width:1120px; margin:0 auto; color:var(--lwb-ink); font-size:var(--lwb-text-base,14px); }
      .ap-page * { box-sizing:border-box; }
      .ap-head { display:flex; flex-wrap:wrap; justify-content:space-between; gap:12px; align-items:flex-end; padding-bottom:12px; border-bottom:1px solid var(--lwb-line); }
      .ap-head h1 { margin:0; font-size:var(--lwb-text-heading,22px); }
      .ap-head p { margin:5px 0 0; color:var(--lwb-muted); line-height:1.6; }
      .ap-section { display:grid; gap:10px; }
      .ap-section h2 { margin:0; font-size:var(--lwb-text-section,18px); }
      .ap-section-sub { color:var(--lwb-muted); font-size:var(--lwb-text-sm,13px); }
      .ap-card { display:grid; gap:8px; padding:14px 16px; border:1px solid var(--lwb-line); border-radius:9px; background:var(--lwb-surface); }
      .ap-card.clickable { cursor:pointer; text-align:left; font:inherit; color:inherit; width:100%; }
      .ap-card.clickable:hover { border-color:var(--lwb-blue); }
      .ap-row { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
      .ap-row.between { justify-content:space-between; }
      .ap-grow { flex:1 1 200px; min-width:0; }
      .ap-muted { color:var(--lwb-muted); font-size:var(--lwb-text-sm,13px); line-height:1.55; }
      .ap-empty { padding:28px 14px; border:1px dashed var(--lwb-line); border-radius:9px; color:var(--lwb-muted); text-align:center; }
      .ap-error { margin:0; padding:10px 12px; border:1px solid var(--lwb-red-line); border-radius:7px; color:var(--lwb-red); background:var(--lwb-red-soft); line-height:1.5; }
      .ap-note { margin:0; padding:10px 12px; border:1px solid var(--lwb-blue-line); border-radius:7px; color:var(--lwb-blue); background:var(--lwb-blue-soft); line-height:1.5; }
      .ap-warn { color:var(--lwb-warm); }
      .ap-good { color:var(--lwb-green); }
      .ap-bad { color:var(--lwb-red); }
      .ap-pill { display:inline-flex; align-items:center; gap:4px; height:22px; padding:0 8px; border-radius:999px; border:1px solid var(--lwb-line); color:var(--lwb-muted); font-size:var(--lwb-text-xs,12px); white-space:nowrap; }
      .ap-pill.ok { border-color:var(--lwb-green); color:var(--lwb-green); background:var(--lwb-green-soft); }
      .ap-pill.warn { border-color:var(--lwb-warm); color:var(--lwb-warm); background:var(--lwb-warm-soft); }
      .ap-pill.bad { border-color:var(--lwb-red); color:var(--lwb-red); background:var(--lwb-red-soft); }
      .ap-btn { display:inline-flex; align-items:center; justify-content:center; gap:6px; min-height:32px; padding:0 12px; border:1px solid var(--lwb-line); border-radius:6px; background:var(--lwb-surface); color:var(--lwb-ink); font:inherit; cursor:pointer; }
      .ap-btn:hover { border-color:var(--lwb-blue); }
      .ap-btn.primary { border-color:var(--lwb-blue); background:var(--lwb-blue); color:#fff; }
      .ap-btn.primary:hover { background:var(--lwb-blue-hover, var(--lwb-blue)); }
      .ap-btn.danger { border-color:var(--lwb-red-line); color:var(--lwb-red); }
      .ap-btn:disabled { opacity:.5; cursor:not-allowed; }
      .ap-btn.small { min-height:26px; padding:0 8px; font-size:var(--lwb-text-sm,13px); }
      .ap-input, .ap-select, .ap-textarea { width:100%; border:1px solid var(--lwb-line); border-radius:6px; background:var(--lwb-surface); color:var(--lwb-ink); font:inherit; }
      .ap-input, .ap-select { height:34px; padding:0 9px; }
      .ap-textarea { min-height:110px; padding:8px 9px; resize:vertical; line-height:1.55; }
      .ap-input:focus, .ap-select:focus, .ap-textarea:focus { outline:0; border-color:var(--lwb-blue); }
      .ap-field { display:grid; gap:4px; }
      .ap-field > span { color:var(--lwb-muted); font-size:var(--lwb-text-sm,13px); }
      .ap-field .ap-counter { color:var(--lwb-muted); font-size:var(--lwb-text-xs,12px); }
      .ap-field .ap-counter.over { color:var(--lwb-red); }
      .ap-tabs { display:flex; flex-wrap:wrap; gap:6px; }
      .ap-tab { height:30px; padding:0 12px; border:1px solid var(--lwb-line); border-radius:999px; background:var(--lwb-surface); color:var(--lwb-muted); font:inherit; cursor:pointer; }
      .ap-tab[data-active="true"] { border-color:var(--lwb-blue); color:var(--lwb-blue); background:var(--lwb-blue-soft); }
      .ap-list { display:grid; gap:8px; }
      .ap-issues { display:grid; gap:6px; margin:0; padding:0; list-style:none; }
      .ap-issue { display:flex; gap:8px; align-items:flex-start; padding:8px 10px; border-radius:7px; border:1px solid var(--lwb-line); line-height:1.5; }
      .ap-issue.blocker { border-color:var(--lwb-red-line); background:var(--lwb-red-soft); }
      .ap-issue.warn { border-color:var(--lwb-warm); background:var(--lwb-warm-soft); }
      .ap-issue strong { flex:none; }
      .ap-paths { display:grid; gap:5px; }
      .ap-path { display:grid; grid-template-columns:56px minmax(0,1fr); gap:8px; align-items:center; }
      .ap-path code { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--lwb-muted); font-size:var(--lwb-text-xs,12px); }
      .ap-picker { display:flex; flex-wrap:wrap; gap:6px; }
      .ap-option { display:flex; gap:6px; align-items:center; padding:6px 10px; border:1px solid var(--lwb-line); border-radius:7px; cursor:pointer; background:var(--lwb-surface); }
      .ap-option[data-checked="true"] { border-color:var(--lwb-blue); background:var(--lwb-blue-soft); }
      .ap-option input { margin:0; }
      /* The backdrop is absolutely positioned and the panel is not: without an explicit
         stacking order the backdrop paints OVER the panel and every button in it becomes
         unclickable (found by clicking 关闭 in a real workbench). */
      .ap-modal { position:relative; z-index:1; width:min(860px, 100%); max-height:88vh; overflow:auto; padding:20px 22px; border:1px solid var(--lwb-line-strong, var(--lwb-line)); border-radius:12px; background:var(--lwb-surface); box-shadow:var(--lwb-shadow-float, 0 12px 40px rgba(0,0,0,.18)); }
      .ap-modal h2 { margin:0 0 4px; font-size:var(--lwb-text-section,18px); }
      .ap-backdrop { position:absolute; inset:0; z-index:0; background:rgba(0,0,0,.35); }
      .ap-log { margin:0; padding:10px 12px; max-height:260px; overflow:auto; border-radius:7px; background:var(--lwb-sunken); color:var(--lwb-muted); font-size:var(--lwb-text-xs,12px); line-height:1.6; white-space:pre-wrap; }
      .ap-kv { display:grid; grid-template-columns:110px minmax(0,1fr); gap:4px 10px; font-size:var(--lwb-text-sm,13px); }
      .ap-kv dt { color:var(--lwb-muted); }
      .ap-kv dd { margin:0; word-break:break-all; }
      .ap-split { display:grid; grid-template-columns:minmax(0,280px) minmax(0,1fr); gap:18px; align-items:start; }
      .ap-split > * { min-width:0; }
      @media (max-width: 820px) { .ap-split { grid-template-columns:1fr; } }
      .ap-count { font-variant-numeric:tabular-nums; }
    `;

    function charCount(value) { return [...String(value == null ? '' : value)].length; }
    function fmt(iso) { if (!iso) return ''; try { return new Date(iso).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch { return String(iso); } }

    function errorText(cause) { return (cause && cause.message) ? cause.message : String(cause); }

    /**
     * One request at a time, keyed by `key`; older answers never replace newer ones.
     * `request` is read from a ref so callers can build an object inline.
     */
    function useQuery(method, request, key = '') {
      const [state, setState] = React.useState({ value: null, error: '', loading: true });
      const seq = React.useRef(0);
      const requestRef = React.useRef(request);
      requestRef.current = request;
      const run = React.useCallback(async () => {
        const ticket = ++seq.current;
        setState((current) => ({ ...current, loading: true, error: '' }));
        try {
          const value = await api(method, requestRef.current);
          if (ticket === seq.current) setState({ value, error: '', loading: false });
          return value;
        } catch (cause) {
          if (ticket === seq.current) setState((current) => ({ ...current, error: errorText(cause), loading: false }));
          return null;
        }
      }, [method, key]);
      React.useEffect(() => { void run(); }, [run]);
      return { value: state.value, error: state.error, loading: state.loading, reload: run };
    }

    function ErrorLine({ text }) { return text ? h('p', { className: 'ap-error', role: 'alert' }, text) : null; }
    function Empty({ children }) { return h('p', { className: 'ap-empty' }, children); }

    function Pill({ tone, children }) { return h('span', { className: `ap-pill${tone ? ` ${tone}` : ''}` }, children); }

    function PageHead({ title, hint, children }) {
      return h('div', { className: 'ap-head' },
        h('div', { className: 'ap-grow' }, h('h1', null, title), hint ? h('p', null, hint) : null),
        children ? h('div', { className: 'ap-row' }, children) : null);
    }

    function Overlay({ title, onClose, children }) {
      const panel = ui.useOverlay({ onClose });
      return h('div', { style: OVERLAY_STYLE },
        h('div', { className: 'ap-backdrop', style: { position: 'absolute', inset: 0 }, onClick: onClose, 'aria-hidden': true }),
        h('div', { className: 'ap-modal', role: 'dialog', 'aria-modal': true, ...panel },
          h('div', { className: 'ap-row between' },
            h('h2', null, title),
            h('button', { type: 'button', className: 'ap-btn small', onClick: onClose }, '关闭')),
          children));
    }

    /* -------------------------------------------------------- shared pieces */

    function PlatformTab({ platform, active, onClick }) {
      return h('button', { type: 'button', className: 'ap-tab', 'data-active': active ? 'true' : 'false', onClick }, PLATFORM_NAME[platform] || platform);
    }

    /** Per-platform blocker & warning count from a list of check issues. */
    function issueCounts(issues, platform) {
      const own = (issues || []).filter((issue) => !issue.platform || issue.platform === platform);
      return { blockers: own.filter((i) => i.severity === 'blocker').length, warns: own.filter((i) => i.severity === 'warn').length };
    }

    function IssueList({ issues, onlyPlatform }) {
      const list = (issues || []).filter((issue) => !onlyPlatform || !issue.platform || issue.platform === onlyPlatform);
      if (!list.length) return h('p', { className: 'ap-good' }, '体检通过：没有阻塞项。');
      return h('ul', { className: 'ap-issues' }, list.map((issue, index) => h('li', { key: `${issue.code}-${issue.platform || 'all'}-${index}`, className: `ap-issue ${issue.severity}` },
        h('strong', null, issue.severity === 'blocker' ? '阻塞' : '提醒'),
        h('div', { className: 'ap-grow' },
          h('div', null, issue.message),
          h('div', { className: 'ap-muted' }, `${issue.platform ? PLATFORM_NAME[issue.platform] || issue.platform : '通用'}${issue.action ? ` · ${issue.action}` : ''}`)))));
    }

    /** The budget 快手 actually shows on screen: title + body + tags in one 500. */
    function kuaishouChars(work) {
      const title = (work.platforms?.kuaishou?.title || work.title || '');
      const raw = String(work.platforms?.kuaishou?.description || work.description || '');
      const body = raw.replace(/(?:^|\n)\s*(?:#[^\s#]+\s*)+$/u, '').trim();
      const tags = (work.platforms?.kuaishou?.hashtags || work.hashtags || []).join(' ');
      return charCount(title) + charCount(body) + charCount(tags) + 4;
    }

    function runStage(run) { return run.stage ? run.stage.replace(/_/g, ' ') : ''; }

    function runSummary(run) {
      if (run.status === 'running' || run.status === 'checkpoint') {
        return `${run.status === 'checkpoint' ? '正在续上' : '进行中'}${run.stage ? ` · ${runStage(run)}` : ''} · 第 ${run.round?.n || 1} 轮`;
      }
      if (run.status === 'failed') return run.failure?.code === 'NEED_LOGIN' ? '需要登录' : `卡在 ${runStage(run) || '发布'} 这步`;
      if (run.status === 'succeeded') return run.result?.url ? '已发出' : '已完成';
      return STATUS_TEXT[run.status] || run.status;
    }

    function runTone(run) {
      if (run.status === 'succeeded') return 'ok';
      if (run.status === 'failed') return 'bad';
      if (ACTIVE.has(run.status)) return 'warn';
      return '';
    }

    /* ------------------------------------------------------------- Confirm */

    /**
     * The one screen where a person can still stop a wrong publish.
     * Shows the exact values as they will be entered, with a fraction against
     * each limit so nobody has to look up a platform's rules.
     */
    function ConfirmSheet({ workId, onClose, onStarted }) {
      const query = useQuery('work', { id: workId }, workId);
      const [selected, setSelected] = React.useState(null);
      const [mode, setMode] = React.useState('now');
      const [busy, setBusy] = React.useState(false);
      const [errors, setErrors] = React.useState([]);

      const view = query.value;
      const work = view?.work;
      const issues = view?.issues || [];

      React.useEffect(() => {
        if (!work || selected) return;
        const ready = PLATFORM_ORDER.filter((platform) => issueCounts(issues, platform).blockers === 0);
        setSelected(new Set(ready));
      }, [work, issues, selected]);

      if (query.error) return h(Overlay, { title: '确认发布', onClose }, h(ErrorLine, { text: query.error }));
      if (!work) return h(Overlay, { title: '确认发布', onClose }, h('p', null, '读取作品…'));

      const chosen = selected ? PLATFORM_ORDER.filter((p) => selected.has(p)) : [];
      const toggle = (platform) => {
        const next = new Set(selected || []);
        if (next.has(platform)) next.delete(platform); else next.add(platform);
        setSelected(next);
      };

      const submit = async (rehearsal) => {
        setBusy(true);
        setErrors([]);
        const list = rehearsal ? chosen.filter((p) => REHEARSAL.has(p)) : chosen;
        if (!list.length) { setErrors(['没有选平台。']); setBusy(false); return; }
        const failed = [];
        for (const platform of list) {
          try { await api('startRun', { workId: work.id, platform, mode: rehearsal ? 'rehearsal' : 'now' }); }
          catch (cause) { failed.push(`${PLATFORM_NAME[platform]}：${errorText(cause)}`); }
        }
        setBusy(false);
        if (failed.length) setErrors(failed);
        else { onStarted?.(); onClose?.(); }
      };

      const rows = PLATFORM_ORDER.map((platform) => {
        const cfg = work.platforms?.[platform] || {};
        const blocked = issueCounts(issues, platform).blockers;
        const title = cfg.title && cfg.title.trim() ? cfg.title : work.title;
        const desc = cfg.description && cfg.description.trim() ? cfg.description : work.description;
        const tags = platform === 'bilibili' ? (cfg.tags || work.tags || []) : (cfg.hashtags || work.hashtags || []);
        return h('label', { key: platform, className: 'ap-option', 'data-checked': selected?.has(platform) ? 'true' : 'false', style: { display: 'grid', gap: 4, alignItems: 'start' } },
          h('div', { className: 'ap-row' },
            h('input', { type: 'checkbox', checked: Boolean(selected?.has(platform)), disabled: blocked > 0, onChange: () => toggle(platform) }),
            h('strong', null, PLATFORM_NAME[platform]),
            blocked ? h('span', { className: 'ap-bad' }, `${blocked} 项阻塞，不能发`) : h('span', { className: 'ap-muted' }, cfg.schedule ? `定时 ${cfg.schedule.date} ${cfg.schedule.time}` : '立即')),
          !blocked ? h('div', { className: 'ap-muted' },
            `${platform === 'wechat' ? '短标题' : platform === 'kuaishou' ? '描述合计' : '标题'} `,
            platform === 'kuaishou' ? h('span', { className: 'ap-count' }, `${kuaishouChars(work)} / 500`)
              : platform === 'wechat' ? h('span', { className: 'ap-count' }, `${charCount(cfg.shortTitle || '')} / 10`)
                : h('span', { className: 'ap-count' }, `${charCount(title)} / ${({ youtube: 100, douyin: 30, bilibili: 80, xiaohongshu: 20 })[platform] || '—'}`),
            // 快手的 500 字是标题 + 正文 + 话题合计，再列一个「正文 / 500」会让人以为还有第二份额度。
            platform === 'kuaishou' ? ` · 话题 ${tags.length} 个`
              : ` · 正文 ${charCount(desc)} / ${({ youtube: 5000, douyin: 1000, bilibili: 2000, wechat: 1000, xiaohongshu: 1000 })[platform]} · 话题 ${tags.length} 个`) : null,
          blocked ? h('div', { className: 'ap-muted' }, (issues.find((i) => i.platform === platform && i.severity === 'blocker') || {}).message) : null);
      });

      return h(Overlay, { title: '确认发布', onClose },
        h('p', { className: 'ap-muted' }, work.title || work.episode || '未命名作品'),
        h('p', { className: 'ap-muted' }, '发布是不可逆动作：默认私享，发出去以后你在平台里随时能改公开。定时的平台会按你选的时间自己发。'),
        h('div', { className: 'ap-list', style: { marginTop: 12 } }, rows),
        errors.length ? h('div', { style: { marginTop: 10 } }, errors.map((line, i) => h(ErrorLine, { key: i, text: line }))) : null,
        h('div', { className: 'ap-row', style: { marginTop: 14, justifyContent: 'flex-end' } },
          h('button', { type: 'button', className: 'ap-btn', disabled: busy, onClick: onClose }, '取消'),
          h('button', { type: 'button', className: 'ap-btn', disabled: busy || chosen.filter((p) => REHEARSAL.has(p)).length === 0, onClick: () => void submit(true) }, '预演（跑完不提交）'),
          h('button', { type: 'button', className: 'ap-btn primary', disabled: busy || chosen.length === 0, onClick: () => void submit(false) }, busy ? '正在开始…' : `确认发布 ${chosen.length} 个平台`)));
    }

    /* ------------------------------------------------------------- Publish */

    function PublishPage({ openPackMenu }) {
      const runsQuery = useQuery('runs', undefined, '');
      const worksQuery = useQuery('works', undefined, '');
      const [confirmWork, setConfirmWork] = React.useState(null);
      const [viewRun, setViewRun] = React.useState(null);
      const [busy, setBusy] = React.useState('');

      React.useEffect(() => {
        const timer = setInterval(() => { void runsQuery.reload() }, 5000);
        return () => clearInterval(timer);
      }, [runsQuery.reload]);

      const runs = runsQuery.value || [];
      const works = worksQuery.value || [];
      const active = runs.filter((run) => ACTIVE.has(run.status));
      const failed = runs.filter((run) => run.status === 'failed' && run.failure?.resumable);
      const succeeded = runs.filter((run) => run.status === 'succeeded');
      const latest = new Map();
      for (const run of runs) {
        const key = `${run.workId}:${run.platform}`;
        if (!latest.has(key)) latest.set(key, run);
      }
      const pendingWorks = works.filter((work) => PLATFORM_ORDER.some((platform) => !latest.has(`${work.id}:${platform}`)));

      const resume = async (run) => {
        setBusy(run.id);
        try { await api('resumeRun', { id: run.id }); await runsQuery.reload(); }
        catch (cause) { setBusy(`${run.id}:err`); alert(errorText(cause)); }
        setBusy('');
      };

      const first = failed[0];
      return h('section', { className: 'ap-page' },
        h(PageHead, { title: '发布', hint: '现在有什么要你处理，哪些正在发，最近发成了什么。' },
          h('button', { type: 'button', className: 'ap-btn', onClick: () => void runsQuery.reload() }, '刷新'),
          h('button', { type: 'button', className: 'ap-btn primary', onClick: () => openPackMenu?.('works') }, '导入作品')),
        h(ErrorLine, { text: runsQuery.error || worksQuery.error }),

        h('section', { className: 'ap-section' },
          h('h2', null, '待你处理'),
          first ? h('div', { className: 'ap-card', style: first.failure?.code === 'NEED_LOGIN' ? { borderColor: 'var(--lwb-warm)' } : { borderColor: 'var(--lwb-red-line)' } },
            h('div', { className: 'ap-row between' },
              h('div', { className: 'ap-grow' },
                h('strong', null, `${PLATFORM_NAME[first.platform]} · ${runSummary(first)}`),
                h('div', { className: 'ap-muted' }, first.failure?.message || '')),
              h('div', { className: 'ap-row' },
                h('button', { type: 'button', className: 'ap-btn', onClick: () => setViewRun(first) }, '看现场'),
                h('button', { type: 'button', className: 'ap-btn primary', disabled: busy === first.id, onClick: () => void resume(first) }, busy === first.id ? '正在续…' : '续跑'))),
            failed.length > 1 ? h('div', { className: 'ap-muted' }, `还有 ${failed.length - 1} 条在「记录」里。`) : null)
            : h(Empty, null, '没有卡住的事。')),

        h('section', { className: 'ap-section' },
          h('h2', null, '进行中', active.length ? h('span', { className: 'ap-muted' }, ` ${active.length}`) : ''),
          active.length === 0 ? h(Empty, null, '没有正在跑的发布。')
            : h('div', { className: 'ap-list' }, active.map((run) => h('div', { key: run.id, className: 'ap-card' },
              h('div', { className: 'ap-row between' },
                h('div', { className: 'ap-grow' },
                  h('strong', null, `${PLATFORM_NAME[run.platform]} · ${runSummary(run)}`),
                  h('div', { className: 'ap-muted' }, `${works.find((w) => w.id === run.workId)?.title || run.workId.slice(0, 8)} · ${fmt(run.startedAt || run.createdAt)}`)),
                h('div', { className: 'ap-row' },
                  h('button', { type: 'button', className: 'ap-btn small', onClick: () => setViewRun(run) }, '看现场'),
                  h('button', { type: 'button', className: 'ap-btn small', onClick: async () => { await api('cancelRun', { id: run.id }); await runsQuery.reload(); } }, '取消'))))))),

        h('section', { className: 'ap-section' },
          h('h2', null, '待发'),
          pendingWorks.length === 0 ? h(Empty, null, '所有作品都发过了。去「作品」导入新的一期。')
            : h('div', { className: 'ap-list' }, pendingWorks.slice(0, 6).map((work) => h('div', { key: work.id, className: 'ap-card' },
              h('div', { className: 'ap-row between' },
                h('div', { className: 'ap-grow' },
                  h('strong', null, work.title || work.episode || '未命名作品'),
                  h('div', { className: 'ap-muted' }, `${work.episode || ''} · ${PLATFORM_ORDER.filter((p) => !latest.has(`${work.id}:${p}`)).map((p) => PLATFORM_NAME[p]).join(' / ')}`)),
                h('button', { type: 'button', className: 'ap-btn', onClick: () => setConfirmWork(work.id) }, '选择平台')))))),

        h('section', { className: 'ap-section' },
          h('h2', null, '最近发出'),
          succeeded.length === 0 ? h(Empty, null, '还没有发布成功的记录。')
            : h('div', { className: 'ap-list' }, succeeded.slice(0, 5).map((run) => h('div', { key: run.id, className: 'ap-card' },
              h('div', { className: 'ap-row between' },
                h('div', { className: 'ap-grow' },
                  h('strong', null, `${PLATFORM_NAME[run.platform]} · ${run.result?.title || works.find((w) => w.id === run.workId)?.title || ''}`),
                  h('div', { className: 'ap-muted' }, `${fmt(run.finishedAt)}${run.result?.scheduledFor ? ` · 排定 ${run.result.scheduledFor}` : ''}`)),
                run.result?.url ? h('a', { className: 'ap-btn small', href: run.result.url, target: '_blank', rel: 'noreferrer' }, '打开') : null))))),

        confirmWork ? h(ConfirmSheet, { workId: confirmWork, onClose: () => setConfirmWork(null), onStarted: () => { void runsQuery.reload() } }) : null,
        viewRun ? h(RunDetail, { runId: viewRun.id, onClose: () => setViewRun(null), onChanged: () => { void runsQuery.reload() } }) : null);
    }

    /* ----------------------------------------------------------- Run detail */

    function RunDetail({ runId, onClose, onChanged }) {
      const query = useQuery('run', { id: runId }, runId);
      const view = query.value;
      const [busy, setBusy] = React.useState(false);
      const [error, setError] = React.useState('');

      const act = async (method) => {
        setBusy(true); setError('');
        try { await api(method, { id: runId }); await query.reload(); onChanged?.(); }
        catch (cause) { setError(errorText(cause)); }
        setBusy(false);
      };

      if (query.error) return h(Overlay, { title: '发布记录', onClose }, h(ErrorLine, { text: query.error }));
      if (!view) return h(Overlay, { title: '发布记录', onClose }, h('p', null, '读取中…'));
      const run = view.run;
      const log = view.log || [];
      const resumable = run.status === 'failed' || run.status === 'cancelled';
      return h(Overlay, { title: `${PLATFORM_NAME[run.platform]} · ${STATUS_TEXT[run.status] || run.status}`, onClose },
        h(ErrorLine, { text: error }),
        h('dl', { className: 'ap-kv' },
          h('dt', null, '阶段'), h('dd', null, runStage(run) || '—'),
          h('dt', null, '轮次'), h('dd', null, `第 ${run.round?.n || 0} 轮${run.round?.spaceId ? ` · 浏览器空间 ${run.round.spaceId}` : ''}`),
          h('dt', null, '开始'), h('dd', null, fmt(run.startedAt || run.createdAt)),
          h('dt', null, '结束'), h('dd', null, fmt(run.finishedAt) || '—'),
          run.failure ? h('dt', null, '原因') : null, run.failure ? h('dd', null, run.failure.message) : null,
          run.result?.url ? h('dt', null, '链接') : null, run.result?.url ? h('dd', null, h('a', { href: run.result.url, target: '_blank', rel: 'noreferrer' }, run.result.url)) : null),
        h('div', { className: 'ap-row', style: { marginTop: 12 } },
          resumable ? h('button', { type: 'button', className: 'ap-btn primary', disabled: busy, onClick: () => void act('resumeRun') }, busy ? '正在续…' : '续跑') : null,
          ACTIVE.has(run.status) ? h('button', { type: 'button', className: 'ap-btn', disabled: busy, onClick: () => void act('cancelRun') }, '取消这条') : null),
        h('h3', { style: { margin: '16px 0 4px' } }, '现场日志'),
        log.length === 0 ? h(Empty, null, '还没有日志。') : h('pre', { className: 'ap-log' }, log.map((event) => event.type === 'stage' ? `STAGE ${event.name}` : event.type === 'failed' ? `FAILED_AT ${event.message}` : event.type === 'done' ? `DONE ${JSON.stringify(event.data)}` : event.type === 'space' ? `SPACE ${event.spaceId}` : event.text || event.message || JSON.stringify(event)).join('\n')));
    }

    /* ---------------------------------------------------------------- Works */

    function listToText(list, sep) { return (list || []).join(sep || ', '); }
    function textToTags(value) {
      return String(value || '').split(/[,，、\n]+/u).map((item) => item.trim()).filter(Boolean);
    }
    function textToHashtags(value) {
      return String(value || '').split(/[\s,，]+/u).map((item) => item.trim()).filter(Boolean).map((item) => (item.startsWith('#') ? item : `#${item}`));
    }

    function WorksPage({ openPackMenu }) {
      const [path, setPath] = React.useState('');
      const [importing, setImporting] = React.useState('');
      const [importError, setImportError] = React.useState('');
      const [importNote, setImportNote] = React.useState('');
      const [selectedId, setSelectedId] = React.useState(() => { const id = shared.openWorkId; shared.openWorkId = null; return id; });
      const list = useQuery('works', undefined, '');

      const importDir = async (kind) => {
        if (!path.trim()) { setImportError('先填一个 EP 目录或 publish.json 的绝对路径。'); return; }
        setImporting(kind); setImportError(''); setImportNote('');
        try {
          const result = kind === 'json'
            ? await api('importPublishJson', { path: path.trim() })
            : await api('importEpisode', { path: path.trim() });
          await list.reload();
          setSelectedId(result.work.id);
          setImportNote(result.notes?.length ? `已导入。注意：${result.notes.join(' ')}` : (result.updated ? '这一期已经在作品里，已按磁盘上的最新素材更新。' : '已导入。'));
          setPath('');
        } catch (cause) { setImportError(errorText(cause)); }
        setImporting('');
      };

      const works = list.value || [];
      return h('section', { className: 'ap-page' },
        h(PageHead, { title: '作品', hint: '一期作品 = 一条成片 + 各平台的封面与文案。导入后先看「体检」。' },
          h('button', { type: 'button', className: 'ap-btn', onClick: () => void list.reload() }, '刷新')),
        h(ErrorLine, { text: list.error || importError }),
        importNote ? h('p', { className: 'ap-note' }, importNote) : null,
        h('div', { className: 'ap-card' },
          h('div', { className: 'ap-field' }, h('span', null, 'EP 目录（含成片、封面、发布资料.md）或 publish.json 路径'),
            h('input', { className: 'ap-input', value: path, placeholder: '/Users/…/EP01', onChange: (event) => setPath(event.target.value) })),
          h('div', { className: 'ap-row' },
            h('button', { type: 'button', className: 'ap-btn primary', disabled: Boolean(importing), onClick: () => void importDir('dir') }, importing === 'dir' ? '正在导入…' : '导入 EP 目录'),
            h('button', { type: 'button', className: 'ap-btn', disabled: Boolean(importing), onClick: () => void importDir('json') }, '导入 publish.json'),
            h('button', { type: 'button', className: 'ap-btn', onClick: async () => {
              setImporting('manual'); setImportError('');
              try { const { work } = await api('createWork', { title: '未命名作品' }); await list.reload(); setSelectedId(work.id); }
              catch (cause) { setImportError(errorText(cause)); }
              setImporting('');
            } }, '手工新建'))),
        works.length === 0 ? h(Empty, null, '还没有作品。导入一个 EP 目录开始。')
          : h('div', { className: 'ap-list' }, works.map((work) => h('button', { key: work.id, type: 'button', className: 'ap-card clickable', onClick: () => setSelectedId(work.id) },
            h('div', { className: 'ap-row between' },
              h('div', { className: 'ap-grow' },
                h('strong', null, work.title || '未命名作品'),
                h('div', { className: 'ap-muted' }, `${work.episode || '—'} · 版本 ${work.revision} · 更新 ${fmt(work.updatedAt)}`)),
              h('div', { className: 'ap-row' }, PLATFORM_ORDER.map((platform) => h('span', { key: platform, className: 'ap-pill' }, PLATFORM_NAME[platform]))))))),
        selectedId ? h(WorkDetail, { key: selectedId, workId: selectedId, onBack: () => setSelectedId(null), onSaved: () => { void list.reload() } }) : null);
    }

    function WorkDetail({ workId, onBack, onSaved }) {
      const query = useQuery('work', { id: workId }, workId);
      const [draft, setDraft] = React.useState(null);
      const [issues, setIssues] = React.useState([]);
      const [tab, setTab] = React.useState('base');
      const [saving, setSaving] = React.useState(false);
      const [error, setError] = React.useState('');
      const [saved, setSaved] = React.useState('');
      const [confirmDelete, setConfirmDelete] = React.useState(false);

      React.useEffect(() => {
        if (query.value?.work) { setDraft(query.value.work); setIssues(query.value.issues || []); }
      }, [query.value]);

      if (query.error) return h('div', { className: 'ap-card' }, h(ErrorLine, { text: query.error }));
      if (!draft) return h('div', { className: 'ap-card' }, '读取作品…');

      const update = (patch) => { setDraft({ ...draft, ...patch }); setSaved(''); };
      const updatePlatform = (platform, patch) => update({ platforms: { ...draft.platforms, [platform]: { ...(draft.platforms?.[platform] || {}), ...patch } } });
      const save = async () => {
        setSaving(true); setError('');
        try {
          const result = await api('saveWork', { id: draft.id, work: draft, expectedRevision: draft.revision });
          setDraft(result.work); setIssues(result.issues); setSaved('已保存'); onSaved?.();
        } catch (cause) { setError(errorText(cause)); }
        setSaving(false);
      };
      // Two clicks, not window.confirm: a native dialog blocks the page and has to be
      // answered outside this component, which the host's dialog rules avoid.
      const remove = async () => {
        if (!confirmDelete) { setConfirmDelete(true); return; }
        try { await api('deleteWork', { id: draft.id }); onBack(); onSaved?.(); } catch (cause) { setError(errorText(cause)); }
      };

      const cfg = draft.platforms?.[tab] || {};
      const field = (label, key, options = {}) => {
        const value = options.value !== undefined ? options.value : (options.base ? draft[key] : cfg[key]);
        if (options.textarea) return h('label', { key: key, className: 'ap-field' }, h('span', null, label),
          h('textarea', { className: 'ap-textarea', value: value || '', onChange: (e) => options.set ? options.set(e.target.value) : updatePlatform(tab, { [key]: e.target.value }) }),
          options.max ? h('div', { className: `ap-counter${charCount(value || '') > options.max ? ' over' : ''}` }, `${charCount(value || '')} / ${options.max}`) : null);
        if (options.choices) return h('label', { key: key, className: 'ap-field' }, h('span', null, label),
          h('select', { className: 'ap-select', value: value || '', onChange: (e) => options.set ? options.set(e.target.value) : updatePlatform(tab, { [key]: e.target.value }) },
            h('option', { value: '' }, '—'), (options.choices || []).map((choice) => h('option', { key: choice, value: choice }, choice))));
        return h('label', { key: key, className: 'ap-field' }, h('span', null, label),
          h('input', { className: 'ap-input', value: value || '', onChange: (e) => options.set ? options.set(e.target.value) : updatePlatform(tab, { [key]: e.target.value }) }),
          options.max ? h('div', { className: `ap-counter${charCount(value || '') > options.max ? ' over' : ''}` }, `${charCount(value || '')} / ${options.max}`) : null);
      };

      const scheduleFields = (platform) => {
        const schedule = cfg.schedule || null;
        const date = schedule?.date || '';
        const time = schedule?.time || '';
        const set = (d, t) => {
          if (!d && !t) return updatePlatform(platform, { schedule: null });
          updatePlatform(platform, { schedule: { at: `${d}T${t}`, date: d, time: t, timezone: 'Asia/Shanghai', utcOffset: '+08:00' } });
        };
        return h('div', { className: 'ap-field' }, h('span', null, '定时发布（平台侧；留空 = 立即发）'),
          h('div', { className: 'ap-row' },
            h('input', { className: 'ap-input', type: 'date', value: date, onChange: (e) => set(e.target.value, time) }),
            h('input', { className: 'ap-input', type: 'time', value: time, onChange: (e) => set(date, e.target.value) }),
            schedule ? h('button', { type: 'button', className: 'ap-btn small', onClick: () => set('', '') }, '清除') : null));
      };

      const platformIssues = issues.filter((issue) => !issue.platform || issue.platform === tab || tab === 'base');

      return h('div', { className: 'ap-card' },
        h('div', { className: 'ap-row between' },
          h('div', { className: 'ap-grow' }, h('h2', { style: { margin: 0 } }, draft.title || '未命名作品'), h('div', { className: 'ap-muted' }, `版本 ${draft.revision} · ${draft.episode || ''}`)),
          h('div', { className: 'ap-row' },
            h('button', { type: 'button', className: 'ap-btn', onClick: onBack }, '收起'),
            h('button', { type: 'button', className: 'ap-btn danger', onClick: () => void remove() }, confirmDelete ? '真的删除？' : '删除'))),
        saved ? h('p', { className: 'ap-good' }, saved) : null,
        h(ErrorLine, { text: error || query.error }),
        h('div', { className: 'ap-tabs' },
          h('button', { type: 'button', className: 'ap-tab', 'data-active': tab === 'base' ? 'true' : 'false', onClick: () => setTab('base') }, '基础'),
          PLATFORM_ORDER.map((platform) => h(PlatformTab, { key: platform, platform, active: tab === platform, onClick: () => setTab(platform) }))),

        h('div', { className: 'ap-section' }, h('h3', { style: { margin: 0 } }, '体检'), h(IssueList, { issues: platformIssues })),

        tab === 'base' ? h(React.Fragment, null,
          field('标题', 'title', { base: true, max: 100, set: (value) => update({ title: value }) }),
          field('简介 / 正文', 'description', { base: true, textarea: true, set: (value) => update({ description: value }) }),
          field('标签（逗号分隔）', 'tags', { base: true, value: listToText(draft.tags, ', '), set: (value) => update({ tags: textToTags(value) }) }),
          field('话题（空格分隔）', 'hashtags', { base: true, value: listToText(draft.hashtags, ' '), set: (value) => update({ hashtags: textToHashtags(value) }) }),
          field('成片路径', 'video', { base: true, value: draft.video || '', set: (value) => update({ video: value }) }),
          h('div', { className: 'ap-field' }, h('span', null, '封面（按比例）'),
            h('div', { className: 'ap-paths' }, ['16:9', '4:3', '3:4'].map((ratio) => h('div', { key: ratio, className: 'ap-path' },
              h('strong', null, ratio),
              h('input', { className: 'ap-input', value: draft.covers?.[ratio] || '', onChange: (e) => update({ covers: { ...draft.covers, [ratio]: e.target.value } }) }))))))
        : h(React.Fragment, null,
          h('p', { className: 'ap-muted' }, `${PLATFORM_NAME[tab]} 的文案默认用基础字段；在这里填的会覆盖这一平台的对应字段。`),
          field(tab === 'wechat' || tab === 'kuaishou' ? '标题（无标题框，会写进正文第一行）' : '标题', 'title', { max: ({ youtube: 100, douyin: 30, bilibili: 80, xiaohongshu: 20 })[tab] }),
          field('简介 / 正文', 'description', { textarea: true, max: ({ youtube: 5000, douyin: 1000, bilibili: 2000, wechat: 1000, xiaohongshu: 1000 })[tab] }),
          tab === 'wechat' ? field('短标题（≤10 字）', 'shortTitle', { max: 10 }) : null,
          ['douyin', 'bilibili', 'wechat', 'xiaohongshu', 'kuaishou'].includes(tab)
            ? field('话题', tab === 'bilibili' ? 'tags' : 'hashtags', { value: listToText(tab === 'bilibili' ? cfg.tags : cfg.hashtags, ' '), set: (value) => updatePlatform(tab, tab === 'bilibili' ? { tags: textToTags(value) } : { hashtags: textToHashtags(value) }) }) : null,
          tab === 'youtube' ? field('播放列表', 'playlist') : null,
          tab === 'youtube' ? field('频道地址', 'channelUrl') : null,
          tab === 'youtube' || tab === 'douyin' ? field('可见性', 'visibility', { choices: tab === 'youtube' ? ['private', 'unlisted', 'public'] : ['public'] }) : null,
          tab === 'douyin' ? field('合集', 'collection') : null,
          tab === 'bilibili' ? field('分区', 'zone', { choices: ['人工智能', '科技数码', '知识', '资讯', '生活经验', '影视', '游戏', '动画'] }) : null,
          tab === 'bilibili' ? field('合集', 'season') : null,
          tab === 'bilibili' ? field('带货商品', 'goods', { value: cfg.goods?.name || '', set: (value) => updatePlatform(tab, { goods: value ? { name: value, required: true } : null }) }) : null,
          tab === 'wechat' ? field('合集', 'album') : null,
          tab === 'wechat' ? field('课程', 'link', { value: cfg.link?.course || '', set: (value) => updatePlatform(tab, { link: value ? { type: '付费合集·课程', course: value, required: true } : null }) }) : null,
          tab === 'xiaohongshu' || tab === 'kuaishou' ? field('合集', 'collection') : null,
          tab === 'kuaishou' ? field('作者声明', 'declaration') : null,
          scheduleFields(tab)),

        h('div', { className: 'ap-row', style: { marginTop: 12 } },
          h('button', { type: 'button', className: 'ap-btn primary', disabled: saving, onClick: () => void save() }, saving ? '正在保存…' : '保存'),
          h('span', { className: 'ap-muted' }, `保存后版本 +1；当前 ${draft.revision}`)));
    }

    /* ------------------------------------------------------------- Schedule */

    function SchedulePage({ openPackMenu }) {
      const list = useQuery('works', undefined, '');
      const [picked, setPicked] = React.useState('');
      const [platform, setPlatform] = React.useState('douyin');
      const [date, setDate] = React.useState('');
      const [time, setTime] = React.useState('19:30');
      const [error, setError] = React.useState('');
      const [busy, setBusy] = React.useState(false);

      const works = list.value || [];
      const work = works.find((w) => w.id === picked) || null;

      const add = async () => {
        if (!work) { setError('先选一条作品。'); return; }
        if (!date || !time) { setError('选日期和时间。'); return; }
        setBusy(true); setError('');
        const cfg = work.platforms?.[platform] || {};
        const next = {
          ...work,
          platforms: { ...work.platforms, [platform]: { ...cfg, schedule: { at: `${date}T${time}`, date, time, timezone: 'Asia/Shanghai', utcOffset: '+08:00' } } },
        };
        try {
          const result = await api('saveWork', { id: work.id, work: next, expectedRevision: work.revision });
          const blockers = result.issues.filter((issue) => issue.platform === platform && issue.severity === 'blocker');
          // The constraint message already names the platform; prefixing it again reads like a stutter.
          if (blockers.length) setError(blockers.map((i) => i.message).join(' '));
          await list.reload();
        } catch (cause) { setError(errorText(cause)); }
        setBusy(false);
      };

      const items = [];
      for (const item of works) {
        for (const p of PLATFORM_ORDER) {
          const schedule = item.platforms?.[p]?.schedule;
          if (schedule) items.push({ work: item, platform: p, schedule });
        }
      }
      items.sort((a, b) => String(a.schedule.at).localeCompare(String(b.schedule.at)));

      return h('section', { className: 'ap-page' },
        h(PageHead, { title: '日历', hint: '平台侧定时：到点平台自己发。这里显示的是已经写进各平台排期表的作品。' }),
        h(ErrorLine, { text: list.error || error }),
        h('div', { className: 'ap-card' },
          h('h2', { style: { margin: 0 } }, '加一个定时'),
          h('div', { className: 'ap-row' },
            h('label', { className: 'ap-field ap-grow' }, h('span', null, '作品'),
              h('select', { className: 'ap-select', value: picked, onChange: (e) => setPicked(e.target.value) },
                h('option', { value: '' }, '选一条作品'), works.map((w) => h('option', { key: w.id, value: w.id }, w.title || w.episode || w.id.slice(0, 8))))),
            h('label', { className: 'ap-field' }, h('span', null, '平台'),
              h('select', { className: 'ap-select', value: platform, onChange: (e) => setPlatform(e.target.value) }, PLATFORM_ORDER.map((p) => h('option', { key: p, value: p }, PLATFORM_NAME[p])))),
            h('label', { className: 'ap-field' }, h('span', null, '日期'), h('input', { className: 'ap-input', type: 'date', value: date, onChange: (e) => setDate(e.target.value) })),
            h('label', { className: 'ap-field' }, h('span', null, '时间'), h('input', { className: 'ap-input', type: 'time', value: time, onChange: (e) => setTime(e.target.value) })),
            h('button', { type: 'button', className: 'ap-btn primary', disabled: busy, onClick: () => void add() }, busy ? '正在写…' : '排上')),
          h('p', { className: 'ap-muted' }, '各平台窗口不同：抖音要提前 2 小时、最多 14 天；B站 5 分钟一跳、最多 15 天；视频号最多 30 天；小红书 10 分钟起、14 天；快手 10 分钟起、30 天；YouTube 最多 3 个月。写进去之后「体检」会报越界。')),
        items.length === 0 ? h(Empty, null, '还没有定时。选一条作品和平台排一个。')
          : h('div', { className: 'ap-list' }, items.map((item) => h('button', { key: `${item.work.id}:${item.platform}`, type: 'button', className: 'ap-card clickable', onClick: () => { shared.openWorkId = item.work.id; openPackMenu?.('works'); } },
            h('div', { className: 'ap-row between' },
              h('div', { className: 'ap-grow' }, h('strong', null, `${item.schedule.date} ${item.schedule.time} · ${PLATFORM_NAME[item.platform]}`), h('div', { className: 'ap-muted' }, item.work.title || item.work.episode)),
              h('span', { className: 'ap-pill' }, '已排定'))))));
    }

    /* ------------------------------------------------------------- Accounts */

    function AccountsPage() {
      const accountsQuery = useQuery('accounts', undefined, '');
      const status = useQuery('browserStatus', undefined, '');
      const [draft, setDraft] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const [error, setError] = React.useState('');
      const [saved, setSaved] = React.useState('');
      const [confirmDelete, setConfirmDelete] = React.useState(false);

      React.useEffect(() => { if (accountsQuery.value?.accounts) setDraft(accountsQuery.value.accounts); }, [accountsQuery.value]);

      if (accountsQuery.error) return h('section', { className: 'ap-page' }, h(ErrorLine, { text: accountsQuery.error }));
      if (!draft) return h('section', { className: 'ap-page' }, h(PageHead, { title: '账号' }), h('p', null, '读取中…'));

      const ego = status.value?.ego || null;
      const profiles = ego?.profiles || [];
      const setProfile = (platform, value) => setDraft({ ...draft, profiles: { ...draft.profiles, [platform]: value } });
      const setDefault = (platform, key, value) => setDraft({ ...draft, defaults: { ...draft.defaults, [platform]: { ...(draft.defaults?.[platform] || {}), [key]: value } } });
      const setList = (key, value) => setDraft({ ...draft, lists: { ...draft.lists, [key]: textToTags(value) } });
      const save = async () => {
        setBusy(true); setError('');
        try { await api('saveAccounts', { accounts: draft }); await accountsQuery.reload(); setSaved('已保存'); }
        catch (cause) { setError(errorText(cause)); }
        setBusy(false);
      };

      return h('section', { className: 'ap-page' },
        h(PageHead, { title: '账号', hint: '每个平台用哪个 ego lite 身份、发布时默认进哪个合集 / 分区 / 课程。' },
          h('button', { type: 'button', className: 'ap-btn', onClick: () => { void status.reload(); void accountsQuery.reload(); } }, '重新检测')),
        h(ErrorLine, { text: status.error || accountsQuery.error || error }),
        saved ? h('p', { className: 'ap-good' }, saved) : null,
        h('div', { className: 'ap-card' },
          h('h2', { style: { margin: 0 } }, '浏览器'),
          !status.value ? h('p', null, '正在检测本机的 ego lite…')
            : ego?.available
              ? h('p', { className: 'ap-good' }, `已找到 ego lite（${ego.command || 'ego-browser'}）。发布走的就是你在 ego lite 里登录的浏览器。`)
              : h('div', null,
                h('p', { className: 'ap-error' }, `还没有找到 ego lite${status.value?.ego?.error ? `：${status.value.ego.error}` : ''}。装好并完成首次引导（可以从 Chrome 导入登录数据）后才能发布。`),
                h('p', { className: 'ap-muted' }, '安装地址：https://lite.ego.app/ 。装好之后回到这里点「重新检测」。')),
          profiles.length ? h('p', { className: 'ap-muted' }, `这台电脑的 ego lite 身份：${profiles.map((p) => p.name || p.id).join(' / ')}`) : null),
        h('div', { className: 'ap-list' }, PLATFORM_ORDER.map((platform) => h('div', { key: platform, className: 'ap-card' },
          h('div', { className: 'ap-row between' },
            h('strong', null, PLATFORM_NAME[platform]),
            h('label', { className: 'ap-field' }, h('span', null, 'ego 身份'),
              h('select', { className: 'ap-select', value: draft.profiles?.[platform] || '', onChange: (e) => setProfile(platform, e.target.value) },
                h('option', { value: '' }, '默认身份'), profiles.map((p) => h('option', { key: p.id, value: p.id }, p.name || p.id))))),
          platform === 'youtube' ? h('div', { className: 'ap-row' },
            h('label', { className: 'ap-field ap-grow' }, h('span', null, '默认播放列表'), h('input', { className: 'ap-input', value: draft.defaults?.youtube?.playlist || '', onChange: (e) => setDefault('youtube', 'playlist', e.target.value) })),
            h('label', { className: 'ap-field ap-grow' }, h('span', null, '频道地址'), h('input', { className: 'ap-input', value: draft.defaults?.youtube?.channelUrl || '', onChange: (e) => setDefault('youtube', 'channelUrl', e.target.value) }))) : null,
          platform === 'douyin' ? h('label', { className: 'ap-field' }, h('span', null, '默认合集'), h('input', { className: 'ap-input', value: draft.defaults?.douyin?.collection || '', onChange: (e) => setDefault('douyin', 'collection', e.target.value) })) : null,
          platform === 'bilibili' ? h('div', { className: 'ap-row' },
            h('label', { className: 'ap-field ap-grow' }, h('span', null, '默认分区'), h('input', { className: 'ap-input', value: draft.defaults?.bilibili?.zone || '', onChange: (e) => setDefault('bilibili', 'zone', e.target.value) })),
            h('label', { className: 'ap-field ap-grow' }, h('span', null, '默认合集'), h('input', { className: 'ap-input', value: draft.defaults?.bilibili?.season || '', onChange: (e) => setDefault('bilibili', 'season', e.target.value) })),
            h('label', { className: 'ap-field ap-grow' }, h('span', null, '默认带货商品'), h('input', { className: 'ap-input', value: draft.defaults?.bilibili?.goods || '', onChange: (e) => setDefault('bilibili', 'goods', e.target.value) }))) : null,
          platform === 'wechat' ? h('div', { className: 'ap-row' },
            h('label', { className: 'ap-field ap-grow' }, h('span', null, '默认合集'), h('input', { className: 'ap-input', value: draft.defaults?.wechat?.album || '', onChange: (e) => setDefault('wechat', 'album', e.target.value) })),
            h('label', { className: 'ap-field ap-grow' }, h('span', null, '默认短标题'), h('input', { className: 'ap-input', maxLength: 10, value: draft.defaults?.wechat?.shortTitle || '', onChange: (e) => setDefault('wechat', 'shortTitle', e.target.value) }))) : null,
          platform === 'xiaohongshu' ? h('label', { className: 'ap-field' }, h('span', null, '默认合集'), h('input', { className: 'ap-input', value: draft.defaults?.xiaohongshu?.collection || '', onChange: (e) => setDefault('xiaohongshu', 'collection', e.target.value) })) : null,
          platform === 'kuaishou' ? h('div', { className: 'ap-row' },
            h('label', { className: 'ap-field ap-grow' }, h('span', null, '默认合集'), h('input', { className: 'ap-input', value: draft.defaults?.kuaishou?.collection || '', onChange: (e) => setDefault('kuaishou', 'collection', e.target.value) })),
            h('label', { className: 'ap-field ap-grow' }, h('span', null, '作者声明'), h('input', { className: 'ap-input', value: draft.defaults?.kuaishou?.declaration || '', onChange: (e) => setDefault('kuaishou', 'declaration', e.target.value) }))) : null,
          h('p', { className: 'ap-muted' }, '登录在这个平台的创作者后台完成一次即可；这里不保存密码，也不碰 cookie。')))),
        h('div', { className: 'ap-card' },
          h('h2', { style: { margin: 0 } }, '下拉里能选什么'),
          h('p', { className: 'ap-muted' }, '这些名字必须和平台下拉里一字不差，所以只填你自己账号里存在的。逗号分隔。'),
          h('label', { className: 'ap-field' }, h('span', null, 'YouTube 播放列表'), h('input', { className: 'ap-input', value: listToText(draft.lists?.playlists, ', '), onChange: (e) => setList('playlists', e.target.value) })),
          h('label', { className: 'ap-field' }, h('span', null, '抖音合集'), h('input', { className: 'ap-input', value: listToText(draft.lists?.douyinCollections, ', '), onChange: (e) => setList('douyinCollections', e.target.value) })),
          h('label', { className: 'ap-field' }, h('span', null, 'B站 合集'), h('input', { className: 'ap-input', value: listToText(draft.lists?.bilibiliSeasons, ', '), onChange: (e) => setList('bilibiliSeasons', e.target.value) })),
          h('label', { className: 'ap-field' }, h('span', null, '视频号合集'), h('input', { className: 'ap-input', value: listToText(draft.lists?.wechatAlbums, ', '), onChange: (e) => setList('wechatAlbums', e.target.value) })),
          h('label', { className: 'ap-field' }, h('span', null, '小红书合集'), h('input', { className: 'ap-input', value: listToText(draft.lists?.xhsCollections, ', '), onChange: (e) => setList('xhsCollections', e.target.value) })),
          h('label', { className: 'ap-field' }, h('span', null, '快手合集'), h('input', { className: 'ap-input', value: listToText(draft.lists?.ksCollections, ', '), onChange: (e) => setList('ksCollections', e.target.value) })),
          h('label', { className: 'ap-field' }, h('span', null, '视频号课程'), h('input', { className: 'ap-input', value: listToText(draft.lists?.wechatCourses, ', '), onChange: (e) => setList('wechatCourses', e.target.value) }))),
        h('div', { className: 'ap-row' },
          h('button', { type: 'button', className: 'ap-btn primary', disabled: busy, onClick: () => void save() }, busy ? '正在保存…' : '保存账号设置')));
    }

    /* -------------------------------------------------------------- Records */

    function RecordsPage() {
      const query = useQuery('runs', undefined, '');
      const [selected, setSelected] = React.useState(null);
      const runs = query.value || [];
      return h('section', { className: 'ap-page' },
        h(PageHead, { title: '记录', hint: '每次发布的阶段、日志、结果与证据。失败的记录点开有「续跑」。' },
          h('button', { type: 'button', className: 'ap-btn', onClick: () => void query.reload() }, '刷新')),
        h(ErrorLine, { text: query.error }),
        runs.length === 0 ? h(Empty, null, '还没有发布记录。') : h('div', { className: 'ap-list' },
          runs.map((run) => h('button', { key: run.id, type: 'button', className: 'ap-card clickable', onClick: () => setSelected(run.id) },
            h('div', { className: 'ap-row between' },
              h('div', { className: 'ap-grow' },
                h('strong', null, `${PLATFORM_NAME[run.platform]} · ${runSummary(run)}`),
                h('div', { className: 'ap-muted' }, `${fmt(run.createdAt)}${run.failure?.message ? ` · ${run.failure.message}` : ''}`)),
              h('span', { className: `ap-pill ${runTone(run)}` }, STATUS_TEXT[run.status] || run.status))))),
        selected ? h(RunDetail, { runId: selected, onClose: () => setSelected(null), onChanged: () => { void query.reload() } }) : null);
    }

    /* ---------------------------------------------------------------- apply */

    function apply(ctx) {
      ctx.effect(() => {
        const style = document.createElement('style');
        style.dataset.plugin = '@scitiger-ai/lwb-auto-publish';
        style.textContent = css;
        document.head.append(style);
        return () => style.remove();
      }, 'auto-publish: styles');
      ctx.effect(() => ctx.lwbPackClient.register({
        packId: 'auto-publish',
        pages: { publish: PublishPage, works: WorksPage, schedule: SchedulePage, accounts: AccountsPage, records: RecordsPage },
      }), 'auto-publish: register capability pages');
    }

    exports.inject = ['lwbPackClient'];
    exports.apply = apply;
    return module.exports;
  },
});
