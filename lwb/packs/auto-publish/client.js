window.__ModuleLoader__.load({
  id: '@scitiger-ai/lwb-auto-publish',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    const React = require('react');
    const { ui } = require('@scitiger-ai/lwb-dsh-bundle');
    const h = React.createElement;

    const api = ui.api('autoPublish', '多平台自动发布服务请求失败。');

    const ORDER = ['youtube', 'douyin', 'bilibili', 'wechat', 'xiaohongshu', 'kuaishou'];
    const NAME = { youtube: 'YouTube', douyin: '抖音', bilibili: 'B站', wechat: '视频号', xiaohongshu: '小红书', kuaishou: '快手' };
    const MARK = { youtube: 'Y', douyin: '抖', bilibili: '哔', wechat: '视', xiaohongshu: '红', kuaishou: '快' };
    const REHEARSAL = new Set(['bilibili', 'wechat', 'xiaohongshu', 'kuaishou']);
    const TITLE_MAX = { youtube: 100, douyin: 30, bilibili: 80, xiaohongshu: 20 };
    const DESC_MAX = { youtube: 5000, douyin: 1000, bilibili: 2000, wechat: 1000, xiaohongshu: 1000 };
    const ACTIVE = new Set(['queued', 'running', 'checkpoint']);
    const STATUS = {
      queued: { label: '排队中', tone: 'muted' },
      running: { label: '进行中', tone: 'live' },
      checkpoint: { label: '续轮中', tone: 'live' },
      succeeded: { label: '已发出', tone: 'ok' },
      failed: { label: '卡住了', tone: 'bad' },
      cancelled: { label: '已取消', tone: 'muted' },
    };

    /** The work opened from another page (发布 → 作品). One at a time. */
    const shared = { openWorkId: null };

    const css = `
      /* Full width, like every other capability pack: the host's .lwb-page-capability already
         supplies the horizontal padding, so a max-width here would only add dead margins. */
      /* The shell prints a pack header (CAPABILITY PACK + name + description) above every
         capability page. Each pack draws its own page intro instead, so hide the shell's —
         same rule as spoken-video, yuchi and model-review. */
      .lwb-page-capability:has(.ap-root) > .lwb-page-intro { display:none; }
      .ap-root { display:grid; gap:26px; width:100%; max-width:none; margin:0; padding:0 0 40px; color:var(--lwb-ink); font-size:var(--lwb-text-base,14px); }
      .ap-root * { box-sizing:border-box; }

      /* intro: the host's own capability-page rhythm — eyebrow, 24px title, one line of purpose */
      .ap-intro { display:flex; flex-wrap:wrap; align-items:flex-start; justify-content:space-between; gap:20px; padding-bottom:16px; border-bottom:1px solid var(--lwb-line); }
      .ap-eyebrow { margin:0 0 6px; color:var(--lwb-faint); font-size:var(--lwb-text-xs,12px); font-weight:700; letter-spacing:.14em; text-transform:uppercase; }
      .ap-intro h1 { margin:0; font-size:var(--lwb-text-title,24px); font-weight:650; letter-spacing:-.01em; line-height:1.25; }
      .ap-intro p { max-width:62ch; margin:6px 0 0; color:var(--lwb-muted); font-size:var(--lwb-text-base,14px); line-height:1.6; }
      .ap-intro-actions { display:flex; flex:none; flex-wrap:wrap; gap:8px; }

      /* a row of numbers is the fastest way to say where the day stands */
      .ap-stats { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:10px; }
      .ap-stat { display:grid; gap:3px; padding:12px 14px; border:1px solid var(--lwb-line); border-radius:var(--lwb-radius-md); background:var(--lwb-surface); }
      .ap-stat span { color:var(--lwb-muted); font-size:var(--lwb-text-xs,12px); letter-spacing:.02em; }
      .ap-stat b { color:var(--lwb-ink); font-size:var(--lwb-text-heading,22px); font-weight:650; font-variant-numeric:tabular-nums; line-height:1.15; }
      .ap-stat[data-tone="bad"] b { color:var(--lwb-red); }
      .ap-stat[data-tone="live"] b { color:var(--lwb-blue); }
      .ap-stat[data-tone="ok"] b { color:var(--lwb-green); }
      .ap-stat small { color:var(--lwb-faint); font-size:var(--lwb-text-xs,12px); }

      .ap-section { display:grid; gap:12px; }
      .ap-section-head { display:flex; flex-wrap:wrap; align-items:baseline; justify-content:space-between; gap:8px 14px; }
      .ap-section-head h2 { margin:0; font-size:var(--lwb-text-md,15px); font-weight:650; }
      .ap-section-head em { color:var(--lwb-faint); font-size:var(--lwb-text-xs,12px); font-style:normal; letter-spacing:.06em; }
      .ap-list { display:grid; gap:8px; }

      /* platform identity: a mark with its own hue, so a row is scannable before it is read */
      .ap-plat { display:inline-grid; width:26px; height:26px; flex:none; place-items:center; border-radius:var(--lwb-radius-sm); font-size:12px; font-weight:700; line-height:1; }
      .ap-plat[data-p="youtube"] { color:var(--lwb-red); background:var(--lwb-red-soft); }
      .ap-plat[data-p="douyin"] { color:var(--lwb-ink); background:var(--lwb-sunken); }
      .ap-plat[data-p="bilibili"] { color:var(--lwb-blue); background:var(--lwb-blue-soft); }
      .ap-plat[data-p="wechat"] { color:var(--lwb-green); background:var(--lwb-green-soft); }
      .ap-plat[data-p="xiaohongshu"] { color:var(--lwb-vermilion); background:var(--lwb-vermilion-soft); }
      .ap-plat[data-p="kuaishou"] { color:var(--lwb-warm); background:var(--lwb-warm-soft); }

      /* one row = one platform's state; the left edge carries the urgency */
      .ap-row-card { display:flex; flex-wrap:wrap; align-items:center; gap:12px; padding:13px 15px; border:1px solid var(--lwb-line); border-left:3px solid var(--lwb-line-strong); border-radius:var(--lwb-radius-md); background:var(--lwb-surface); box-shadow:var(--lwb-shadow-flat); transition:border-color var(--lwb-duration, .15s) var(--lwb-ease, ease), box-shadow var(--lwb-duration, .15s) var(--lwb-ease, ease); }
      .ap-row-card[data-tone="bad"] { border-left-color:var(--lwb-red); }
      .ap-row-card[data-tone="warm"] { border-left-color:var(--lwb-warm); }
      .ap-row-card[data-tone="live"] { border-left-color:var(--lwb-blue); }
      .ap-row-card[data-tone="ok"] { border-left-color:var(--lwb-green); }
      .ap-row-card:hover { border-color:var(--lwb-line-strong); box-shadow:var(--lwb-shadow-raised); }
      .ap-row-main { display:grid; min-width:0; flex:1 1 240px; gap:3px; }
      .ap-row-title { display:flex; min-width:0; align-items:center; gap:8px; }
      .ap-row-title strong { overflow:hidden; color:var(--lwb-ink); font-size:var(--lwb-text-base,14px); font-weight:600; text-overflow:ellipsis; white-space:nowrap; }
      .ap-row-sub { color:var(--lwb-muted); font-size:var(--lwb-text-sm,13px); line-height:1.5; }
      .ap-row-side { display:flex; flex:none; align-items:center; gap:8px; }

      .ap-badge { display:inline-flex; min-height:22px; align-items:center; gap:5px; padding:0 9px; border-radius:999px; font-size:var(--lwb-text-xs,12px); font-weight:600; white-space:nowrap; }
      .ap-badge[data-tone="ok"] { color:var(--lwb-green); background:var(--lwb-green-soft); }
      .ap-badge[data-tone="bad"] { color:var(--lwb-red); background:var(--lwb-red-soft); }
      .ap-badge[data-tone="warm"] { color:var(--lwb-warm); background:var(--lwb-warm-soft); }
      .ap-badge[data-tone="live"] { color:var(--lwb-blue); background:var(--lwb-blue-soft); }
      .ap-badge[data-tone="muted"] { color:var(--lwb-muted); background:var(--lwb-sunken); }

      /* progress strip: six dots, one per platform — reads at a glance on a work row */
      .ap-dots { display:inline-flex; flex:none; align-items:center; gap:5px; }
      .ap-dot { width:8px; height:8px; border-radius:3px; background:var(--lwb-line-strong); }
      .ap-dot[data-s="ok"] { background:var(--lwb-green); }
      .ap-dot[data-s="bad"] { background:var(--lwb-red); }
      .ap-dot[data-s="live"] { background:var(--lwb-blue); }
      .ap-dot[data-s="warn"] { background:var(--lwb-warm); }

      .ap-empty { display:grid; gap:8px; place-items:center; padding:34px 24px; border:1px dashed var(--lwb-line-strong); border-radius:var(--lwb-radius-md); color:var(--lwb-muted); background:var(--lwb-surface); text-align:center; }
      .ap-empty-glyph { display:grid; width:40px; height:40px; place-items:center; border-radius:var(--lwb-radius-sm); color:var(--lwb-blue); background:var(--lwb-blue-soft); font-size:18px; }
      .ap-empty b { color:var(--lwb-ink); font-size:var(--lwb-text-base,14px); font-weight:600; }
      .ap-empty p { max-width:44ch; margin:0; font-size:var(--lwb-text-sm,13px); line-height:1.6; }

      .ap-error { margin:0; padding:10px 12px; border:1px solid var(--lwb-red-line); border-radius:var(--lwb-radius-sm); color:var(--lwb-red); background:var(--lwb-red-soft); font-size:var(--lwb-text-sm,13px); line-height:1.55; }
      .ap-note { margin:0; padding:10px 12px; border:1px solid var(--lwb-blue-line); border-radius:var(--lwb-radius-sm); color:var(--lwb-blue); background:var(--lwb-blue-soft); font-size:var(--lwb-text-sm,13px); line-height:1.55; }

      /* fields: label above, control below, counter right — no label/field drift */
      .ap-fields { display:grid; grid-template-columns:repeat(auto-fit,minmax(260px,1fr)); gap:14px 18px; }
      .ap-field { display:grid; min-width:0; gap:5px; }
      .ap-field > label { display:flex; align-items:baseline; justify-content:space-between; gap:8px; color:var(--lwb-muted); font-size:var(--lwb-text-xs,12px); font-weight:600; letter-spacing:.02em; }
      .ap-field .ap-count { color:var(--lwb-faint); font-variant-numeric:tabular-nums; font-weight:500; letter-spacing:0; }
      .ap-field .ap-count[data-over="true"] { color:var(--lwb-red); }
      .ap-field.wide { grid-column:1 / -1; }
      .ap-input, .ap-select, .ap-textarea { width:100%; border:1px solid var(--lwb-line-strong); border-radius:var(--lwb-radius-sm); outline:0; color:var(--lwb-ink); background:var(--lwb-surface); font:inherit; font-size:var(--lwb-text-base,14px); transition:border-color .15s ease, box-shadow .15s ease; }
      .ap-input, .ap-select { height:36px; padding:0 11px; }
      .ap-textarea { min-height:132px; padding:9px 11px; resize:vertical; line-height:1.6; }
      .ap-input:focus, .ap-select:focus, .ap-textarea:focus { border-color:var(--lwb-blue); box-shadow:0 0 0 3px var(--lwb-blue-soft); }

      .ap-tabs { display:flex; flex-wrap:wrap; gap:4px; padding-bottom:2px; border-bottom:1px solid var(--lwb-line); }
      .ap-tab { display:inline-flex; min-height:34px; align-items:center; gap:7px; padding:0 11px; border:0; border-bottom:2px solid transparent; color:var(--lwb-muted); background:transparent; font:inherit; font-size:var(--lwb-text-sm,13px); cursor:pointer; }
      .ap-tab:hover { color:var(--lwb-ink); }
      .ap-tab[data-active="true"] { border-bottom-color:var(--lwb-blue); color:var(--lwb-blue); font-weight:600; }

      .ap-issues { display:grid; gap:6px; margin:0; padding:0; list-style:none; }
      .ap-issue { display:flex; gap:9px; align-items:flex-start; padding:9px 11px; border:1px solid var(--lwb-line); border-left:3px solid var(--lwb-line-strong); border-radius:var(--lwb-radius-sm); background:var(--lwb-surface); font-size:var(--lwb-text-sm,13px); line-height:1.55; }
      .ap-issue[data-sev="blocker"] { border-left-color:var(--lwb-red); background:var(--lwb-red-soft); }
      .ap-issue[data-sev="warn"] { border-left-color:var(--lwb-warm); background:var(--lwb-warm-soft); }
      .ap-issue b { flex:none; font-size:var(--lwb-text-xs,12px); letter-spacing:.04em; }
      .ap-issue div { display:grid; gap:2px; min-width:0; }
      .ap-issue small { color:var(--lwb-muted); font-size:var(--lwb-text-xs,12px); }
      .ap-ok-line { margin:0; color:var(--lwb-green); font-size:var(--lwb-text-sm,13px); }

      .ap-kv { display:grid; grid-template-columns:96px minmax(0,1fr); gap:6px 14px; margin:0; font-size:var(--lwb-text-sm,13px); }
      .ap-kv dt { color:var(--lwb-muted); }
      .ap-kv dd { margin:0; min-width:0; word-break:break-word; }

      .ap-log { margin:0; padding:11px 13px; max-height:300px; overflow:auto; border:1px solid var(--lwb-line); border-radius:var(--lwb-radius-sm); background:var(--lwb-sunken); color:var(--lwb-muted); font-size:var(--lwb-text-xs,12px); line-height:1.75; white-space:pre-wrap; }

      /* overlay: scrim + panel. The panel carries its own stacking order, otherwise the
         absolutely positioned scrim paints over it and every button inside stops taking clicks. */
      .ap-scrim { position:fixed; z-index:60; inset:0; display:grid; place-items:center; padding:24px; background:rgba(20,34,49,.34); }
      .ap-panel { position:relative; z-index:1; display:grid; width:min(880px,100%); max-height:min(86vh,880px); grid-template-rows:auto minmax(0,1fr) auto; border:1px solid var(--lwb-line-strong); border-radius:var(--lwb-radius-lg); background:var(--lwb-surface); box-shadow:var(--lwb-shadow-float); }
      .ap-panel-head { display:flex; align-items:flex-start; justify-content:space-between; gap:16px; padding:18px 22px 14px; border-bottom:1px solid var(--lwb-line); }
      .ap-panel-head h2 { margin:0; font-size:var(--lwb-text-section,18px); font-weight:650; }
      .ap-panel-head p { margin:5px 0 0; color:var(--lwb-muted); font-size:var(--lwb-text-sm,13px); line-height:1.5; }
      .ap-panel-body { overflow:auto; padding:16px 22px; }
      .ap-panel-foot { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:12px; padding:14px 22px; border-top:1px solid var(--lwb-line); background:var(--lwb-page); }
      .ap-panel-foot small { color:var(--lwb-muted); font-size:var(--lwb-text-xs,12px); }

      /* confirm sheet: one line per platform, numbers right-aligned so limits line up */
      .ap-pick { display:grid; gap:8px; }
      .ap-pick-row { display:grid; grid-template-columns:26px minmax(0,1fr) auto; align-items:center; gap:12px; padding:11px 13px; border:1px solid var(--lwb-line); border-radius:var(--lwb-radius-sm); background:var(--lwb-surface); cursor:pointer; }
      .ap-pick-row[data-checked="true"] { border-color:var(--lwb-blue-line); background:var(--lwb-blue-soft); }
      .ap-pick-row[data-blocked="true"] { cursor:not-allowed; opacity:.75; }
      .ap-pick-main { display:grid; min-width:0; gap:3px; }
      .ap-pick-main strong { display:flex; align-items:center; gap:8px; font-size:var(--lwb-text-base,14px); font-weight:600; }
      .ap-pick-metrics { display:flex; flex-wrap:wrap; gap:4px 12px; color:var(--lwb-muted); font-size:var(--lwb-text-xs,12px); font-variant-numeric:tabular-nums; }
      .ap-pick-metrics i { font-style:normal; color:var(--lwb-faint); }
      .ap-pick-why { color:var(--lwb-red); font-size:var(--lwb-text-xs,12px); line-height:1.45; }
      .ap-cb { width:16px; height:16px; accent-color:var(--lwb-blue); }

      .ap-row { display:flex; flex-wrap:wrap; align-items:center; gap:8px; }
      .ap-between { justify-content:space-between; }
      .ap-grow { flex:1 1 auto; min-width:0; }
      .ap-muted { color:var(--lwb-muted); font-size:var(--lwb-text-sm,13px); line-height:1.55; }
      .ap-faint { color:var(--lwb-faint); font-size:var(--lwb-text-xs,12px); }
      .ap-link { color:var(--lwb-blue); text-decoration:none; }
      .ap-link:hover { text-decoration:underline; }

      @media (max-width: 780px) {
        .ap-stats { grid-template-columns:repeat(2,minmax(0,1fr)); }
        .ap-root { gap:20px; }
      }
    `;

    /* ---------------------------------------------------------------- utils */

    function charCount(value) { return [...String(value == null ? '' : value)].length; }
    function errorText(cause) { return (cause && cause.message) ? cause.message : String(cause); }
    function fmt(iso) {
      if (!iso) return '';
      try { return new Date(iso).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch { return String(iso); }
    }
    function listToText(list) { return (list || []).join(', '); }
    function textToTags(value) {
      return String(value || '').split(/[,，、\n]+/u).map((item) => item.trim()).filter(Boolean);
    }
    function textToHashtags(value) {
      return String(value || '').split(/[\s,，]+/u).map((item) => item.trim()).filter(Boolean).map((item) => (item.startsWith('#') ? item : `#${item}`));
    }

    /** The budget 快手 actually shows: title + body + tags in one 500. */
    function kuaishouChars(work) {
      const title = work.platforms?.kuaishou?.title || work.title || '';
      const raw = String(work.platforms?.kuaishou?.description || work.description || '');
      const body = raw.replace(/(?:^|\n)\s*(?:#[^\s#]+\s*)+$/u, '').trim();
      const tags = (work.platforms?.kuaishou?.hashtags || work.hashtags || []).join(' ');
      return charCount(title) + charCount(body) + charCount(tags) + 4;
    }

    /** One request at a time, keyed by `key`; an older answer never replaces a newer one. */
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

    /* ------------------------------------------------------------ primitives */

    function PlatformMark({ platform, className }) {
      return h('span', { className: `ap-plat${className ? ` ${className}` : ''}`, 'data-p': platform, 'aria-hidden': true }, MARK[platform] || '·');
    }

    function Badge({ tone, children }) {
      return h('span', { className: 'ap-badge', 'data-tone': tone || 'muted' }, children);
    }

    function Intro({ eyebrow, title, hint, actions }) {
      return h('header', { className: 'ap-intro' },
        h('div', { className: 'ap-grow' },
          h('p', { className: 'ap-eyebrow' }, eyebrow),
          h('h1', null, title),
          hint ? h('p', null, hint) : null),
        actions ? h('div', { className: 'ap-intro-actions' }, actions) : null);
    }

    function Section({ title, count, action, children }) {
      return h('section', { className: 'ap-section' },
        h('div', { className: 'ap-section-head' },
          h('h2', null, title, count ? h('em', null, ` ${count}`) : null),
          action || null),
        children);
    }

    function Empty({ glyph, title, hint, action }) {
      return h('div', { className: 'ap-empty' },
        h('span', { className: 'ap-empty-glyph' }, glyph || '◇'),
        h('b', null, title),
        hint ? h('p', null, hint) : null,
        action || null);
    }

    function Stat({ label, value, tone, note }) {
      return h('div', { className: 'ap-stat', 'data-tone': tone },
        h('span', null, label),
        h('b', null, value),
        note ? h('small', null, note) : null);
    }

    function Panel({ title, hint, onClose, footer, children }) {
      const panel = ui.useOverlay({ onClose });
      return h('div', { className: 'ap-scrim', onClick: onClose },
        h('div', { className: 'ap-panel', role: 'dialog', 'aria-modal': true, onClick: (event) => event.stopPropagation(), ...panel },
          h('div', { className: 'ap-panel-head' },
            h('div', { className: 'ap-grow' }, h('h2', null, title), hint ? h('p', null, hint) : null),
            h('button', { type: 'button', className: 'lwb-plain-button', onClick: onClose }, '关闭')),
          h('div', { className: 'ap-panel-body' }, children),
          footer ? h('div', { className: 'ap-panel-foot' }, footer) : null));
    }

    /** Per-platform state for one work: which platforms have a run, and how it went. */
    function platformStates(workId, runs) {
      const out = {};
      for (const platform of ORDER) {
        const run = runs.find((item) => item.workId === workId && item.platform === platform);
        if (!run) out[platform] = 'none';
        else if (run.status === 'succeeded') out[platform] = 'ok';
        else if (run.status === 'failed') out[platform] = 'bad';
        else if (ACTIVE.has(run.status)) out[platform] = 'live';
        else out[platform] = 'none';
      }
      return out;
    }

    function issueCounts(issues, platform) {
      const own = (issues || []).filter((issue) => !issue.platform || issue.platform === platform);
      return {
        blockers: own.filter((item) => item.severity === 'blocker').length,
        warns: own.filter((item) => item.severity === 'warn').length,
      };
    }

    function IssueList({ issues, platform }) {
      const list = (issues || []).filter((issue) => !platform || !issue.platform || issue.platform === platform);
      if (!list.length) return h('p', { className: 'ap-ok-line' }, '体检通过，没有阻塞项。');
      return h('ul', { className: 'ap-issues' }, list.map((issue, index) => h('li', { key: `${issue.code}-${index}`, className: 'ap-issue', 'data-sev': issue.severity },
        h('b', null, issue.severity === 'blocker' ? '阻塞' : '提醒'),
        h('div', null,
          h('span', null, issue.message),
          h('small', null, `${issue.platform ? NAME[issue.platform] : '通用'}${issue.action ? ` · ${issue.action}` : ''}`)))));
    }

    function runStage(run) { return run.stage ? run.stage.replace(/_/g, ' ') : ''; }

    function runLine(run) {
      if (run.status === 'running' || run.status === 'checkpoint') {
        return `${run.status === 'checkpoint' ? '一轮到点，正在续上' : '正在发'}${run.stage ? ` · ${runStage(run)}` : ''} · 第 ${run.round?.n || 1} 轮`;
      }
      if (run.status === 'failed') return run.failure?.message || `卡在 ${runStage(run) || '发布'} 这步`;
      if (run.status === 'succeeded') return run.result?.url || run.result?.scheduledFor || '已完成';
      return STATUS[run.status]?.label || run.status;
    }

    function runTone(run) {
      if (run.status === 'failed') return 'bad';
      if (ACTIVE.has(run.status)) return 'live';
      if (run.status === 'succeeded') return 'ok';
      return 'muted';
    }

    /* ---------------------------------------------------------------- Publish */

    function PublishPage({ openPackMenu }) {
      const runsQuery = useQuery('runs', undefined, '');
      const worksQuery = useQuery('works', undefined, '');
      const [confirmWork, setConfirmWork] = React.useState(null);
      const [viewRun, setViewRun] = React.useState(null);
      const [busy, setBusy] = React.useState('');
      const [error, setError] = React.useState('');

      React.useEffect(() => {
        const timer = setInterval(() => { void runsQuery.reload(); void worksQuery.reload(); }, 5000);
        return () => clearInterval(timer);
      }, [runsQuery.reload, worksQuery.reload]);

      const runs = runsQuery.value || [];
      const works = worksQuery.value || [];
      const active = runs.filter((run) => ACTIVE.has(run.status));
      const blocked = runs.filter((run) => run.status === 'failed' && run.failure?.resumable);
      const pending = works.filter((work) => ORDER.some((platform) => !runs.some((run) => run.workId === work.id && run.platform === platform)));
      const done = runs.filter((run) => run.status === 'succeeded');

      const resume = async (run) => {
        setBusy(run.id); setError('');
        try { await api('resumeRun', { id: run.id }); await runsQuery.reload(); }
        catch (cause) { setError(errorText(cause)); }
        setBusy('');
      };

      const newest = blocked[0];

      return h('div', { className: 'ap-root' },
        h(Intro, {
          eyebrow: '多平台自动发布',
          title: '发布',
          hint: '现在有什么要你处理、哪些正在发、最近发成了什么。',
          actions: [
            h('button', { key: 'refresh', type: 'button', className: 'lwb-plain-button', onClick: () => { void runsQuery.reload(); void worksQuery.reload(); } }, '刷新'),
            h('button', { key: 'works', type: 'button', className: 'lwb-primary-button', onClick: () => openPackMenu?.('works') }, '导入作品'),
          ],
        }),
        h('div', { className: 'ap-stats' },
          h(Stat, { label: '待你处理', value: String(blocked.length), tone: blocked.length ? 'bad' : undefined, note: blocked.length ? '卡住了，可以续跑' : '没有卡住的事' }),
          h(Stat, { label: '进行中', value: String(active.length), tone: active.length ? 'live' : undefined, note: active.length ? '浏览器正在操作' : '队列空着' }),
          h(Stat, { label: '待发', value: String(pending.length), tone: pending.length ? undefined : 'ok', note: pending.length ? '还有平台没发' : '都发过了' }),
          h(Stat, { label: '已发出', value: String(done.length), tone: done.length ? 'ok' : undefined, note: done.length ? '有记录的发布' : '还没有记录' })),
        h('div', { className: 'ap-error', style: { display: error ? undefined : 'none' } }, error),
        h('div', { className: 'ap-error', style: { display: (runsQuery.error || worksQuery.error) ? undefined : 'none' } }, runsQuery.error || worksQuery.error),

        h(Section, { title: '待你处理' },
          newest
            ? h('div', { className: 'ap-list' },
              blocked.slice(0, 3).map((run) => h('div', { key: run.id, className: 'ap-row-card', 'data-tone': run.failure?.code === 'NEED_LOGIN' ? 'warm' : 'bad' },
                h(PlatformMark, { platform: run.platform }),
                h('div', { className: 'ap-row-main' },
                  h('div', { className: 'ap-row-title' },
                    h('strong', null, NAME[run.platform]),
                    h(Badge, { tone: run.failure?.code === 'NEED_LOGIN' ? 'warm' : 'bad' }, run.status === 'cancelled' ? '已取消' : '卡住了')),
                  h('div', { className: 'ap-row-sub' }, runLine(run))),
                h('div', { className: 'ap-row-side' },
                  h('button', { type: 'button', className: 'lwb-plain-button', onClick: () => setViewRun(run) }, '看现场'),
                  h('button', { type: 'button', className: 'lwb-primary-button', disabled: busy === run.id, onClick: () => void resume(run) }, busy === run.id ? '正在续…' : '续跑')))))
            : h(Empty, { glyph: '✓', title: '没有卡住的事', hint: '失败的发布会出现在这里，带一句原因和一个续跑按钮。' })),

        h(Section, { title: '进行中', count: active.length ? `· ${active.length}` : '' },
          active.length
            ? h('div', { className: 'ap-list' }, active.map((run) => h('div', { key: run.id, className: 'ap-row-card', 'data-tone': 'live' },
              h(PlatformMark, { platform: run.platform }),
              h('div', { className: 'ap-row-main' },
                h('div', { className: 'ap-row-title' }, h('strong', null, NAME[run.platform]), h(Badge, { tone: 'live' }, STATUS[run.status]?.label || run.status)),
                h('div', { className: 'ap-row-sub' }, runLine(run), ` · ${works.find((work) => work.id === run.workId)?.title || ''}`)),
              h('div', { className: 'ap-row-side' },
                h('button', { type: 'button', className: 'lwb-plain-button', onClick: () => setViewRun(run) }, '看现场'),
                h('button', { type: 'button', className: 'lwb-plain-button', onClick: async () => { await api('cancelRun', { id: run.id }).catch(() => {}); await runsQuery.reload(); } }, '取消')))))
            : h(Empty, { glyph: '◌', title: '没有正在跑的发布', hint: '一条发布会按平台串行执行，同一时间只会有一个在动。' })),

        h(Section, { title: '待发', count: pending.length ? `· ${pending.length}` : '' },
          pending.length
            ? h('div', { className: 'ap-list' }, pending.slice(0, 6).map((work) => {
              const states = platformStates(work.id, runs);
              return h('div', { key: work.id, className: 'ap-row-card' },
                h('div', { className: 'ap-row-main' },
                  h('div', { className: 'ap-row-title' }, h('strong', null, work.title || work.episode || '未命名作品')),
                  h('div', { className: 'ap-row-sub' },
                    `${work.episode || '—'} · `,
                    ORDER.filter((platform) => states[platform] === 'none').map((platform) => NAME[platform]).join(' / '))),
                h('span', { className: 'ap-dots' }, ORDER.map((platform) => h('span', { key: platform, className: 'ap-dot', 'data-s': states[platform] === 'none' ? undefined : states[platform], title: `${NAME[platform]}：${states[platform]}` }))),
                h('div', { className: 'ap-row-side' },
                  h('button', { type: 'button', className: 'lwb-primary-button', onClick: () => setConfirmWork(work.id) }, '选择平台')));
            }))
            : h(Empty, { glyph: '▤', title: '所有作品都发过了', hint: '去「作品」导入新的一期，或从口播项目把成片带过来。', action: h('button', { type: 'button', className: 'lwb-plain-button', onClick: () => openPackMenu?.('works') }, '去导入') })),

        h(Section, { title: '最近发出', count: done.length ? `· ${done.length}` : '' },
          done.length
            ? h('div', { className: 'ap-list' }, done.slice(0, 5).map((run) => h('div', { key: run.id, className: 'ap-row-card', 'data-tone': 'ok' },
              h(PlatformMark, { platform: run.platform }),
              h('div', { className: 'ap-row-main' },
                h('div', { className: 'ap-row-title' }, h('strong', null, NAME[run.platform])),
                h('div', { className: 'ap-row-sub' }, `${fmt(run.finishedAt)}${run.result?.scheduledFor ? ` · 排定 ${run.result.scheduledFor}` : ''}`)),
              h('div', { className: 'ap-row-side' },
                run.result?.url ? h('a', { className: 'lwb-plain-button', href: run.result.url, target: '_blank', rel: 'noreferrer' }, '打开') : null,
                h('button', { type: 'button', className: 'lwb-plain-button', onClick: () => setViewRun(run) }, '详情')))))
            : h(Empty, { glyph: '↗', title: '还没有发布成功的记录', hint: '第一次发布建议先「预演」：跑完全流程，停在提交前。' })),

        confirmWork ? h(ConfirmSheet, { workId: confirmWork, onClose: () => setConfirmWork(null), onStarted: () => { void runsQuery.reload(); } }) : null,
        viewRun ? h(RunDetail, { runId: viewRun.id, onClose: () => setViewRun(null), onChanged: () => { void runsQuery.reload(); } }) : null);
    }

    /* ----------------------------------------------------------- Confirm */

    function ConfirmSheet({ workId, onClose, onStarted }) {
      const query = useQuery('work', { id: workId }, workId);
      const [deselected, setDeselected] = React.useState(() => new Set());
      const [busy, setBusy] = React.useState(false);
      const [errors, setErrors] = React.useState([]);

      const view = query.value;
      const work = view?.work;
      const issues = view?.issues || [];
      if (query.error) return h(Panel, { title: '确认发布', onClose }, h('p', { className: 'ap-error' }, query.error));
      if (!work) return h(Panel, { title: '确认发布', onClose }, h('p', { className: 'ap-muted' }, '读取作品…'));

      const rows = ORDER.map((platform) => {
        const cfg = work.platforms?.[platform] || {};
        const { blockers } = issueCounts(issues, platform);
        const why = (issues.find((issue) => issue.platform === platform && issue.severity === 'blocker') || {}).message;
        const title = (cfg.title && cfg.title.trim()) ? cfg.title : work.title;
        const desc = (cfg.description && cfg.description.trim()) ? cfg.description : work.description;
        const tags = platform === 'bilibili' ? (cfg.tags || work.tags || []) : (cfg.hashtags || work.hashtags || []);
        const checked = blockers === 0 && !deselected.has(platform);
        return { platform, cfg, blockers, why, title, desc, tags, checked };
      });
      const chosen = rows.filter((row) => row.checked).map((row) => row.platform);
      const rehearsalable = chosen.filter((platform) => REHEARSAL.has(platform));

      const toggle = (platform) => {
        const next = new Set(deselected);
        if (next.has(platform)) next.delete(platform); else next.add(platform);
        setDeselected(next);
      };

      const submit = async (rehearsal) => {
        const list = rehearsal ? rehearsalable : chosen;
        if (!list.length) { setErrors(['没有选平台。']); return; }
        setBusy(true); setErrors([]);
        const failed = [];
        for (const platform of list) {
          try { await api('startRun', { workId: work.id, platform, mode: rehearsal ? 'rehearsal' : 'now' }); }
          catch (cause) { failed.push(`${NAME[platform]}：${errorText(cause)}`); }
        }
        setBusy(false);
        if (failed.length) setErrors(failed);
        else { onStarted?.(); onClose?.(); }
      };

      const body = [
        h('p', { key: 'lead', className: 'ap-muted', style: { marginTop: 0 } }, '发布是不可逆动作。默认私享，发出去之后你在平台里随时能改公开；定了时的平台会按你选的时间自己发。'),
        errors.length ? h('div', { key: 'errs', className: 'ap-error' }, errors.join(' ')) : null,
        h('div', { key: 'rows', className: 'ap-pick', style: { marginTop: 12 } }, rows.map((row) => h('label', {
          key: row.platform, className: 'ap-pick-row',
          'data-checked': row.checked ? 'true' : 'false',
          'data-blocked': row.blockers > 0 ? 'true' : 'false',
        },
        h('input', { className: 'ap-cb', type: 'checkbox', checked: row.checked, disabled: row.blockers > 0, onChange: () => toggle(row.platform) }),
        h('div', { className: 'ap-pick-main' },
          h('strong', null, h(PlatformMark, { platform: row.platform }), NAME[row.platform],
            row.blockers > 0 ? h(Badge, { tone: 'bad' }, `${row.blockers} 项阻塞`) : h(Badge, { tone: row.cfg.schedule ? 'live' : 'muted' }, row.cfg.schedule ? `定时 ${row.cfg.schedule.date} ${row.cfg.schedule.time}` : '立即')),
          row.blockers > 0
            ? h('span', { className: 'ap-pick-why' }, row.why)
            : h('span', { className: 'ap-pick-metrics' },
              row.platform === 'kuaishou'
                ? h('span', null, `描述合计 ${kuaishouChars(work)}/500`)
                : row.platform === 'wechat'
                  ? h('span', null, `短标题 ${charCount(row.cfg.shortTitle || '')}/10`)
                  : h('span', null, `标题 ${charCount(row.title)}/${TITLE_MAX[row.platform] || '—'}`),
              row.platform === 'kuaishou' ? null : h('span', null, `正文 ${charCount(row.desc)}/${DESC_MAX[row.platform]}`),
              h('span', null, `话题 ${row.tags.length}`),
              h('span', { className: 'ap-faint' }, row.cfg.collection || row.cfg.season || row.cfg.album ? `合集 ${row.cfg.collection || row.cfg.season || row.cfg.album}` : '不进合集'))),
        h('span', { className: 'ap-faint' }, REHEARSAL.has(row.platform) ? '可预演' : '')))),
      ];

      const footer = [
        h('small', { key: 'hint' }, `默认私享 · 已选 ${chosen.length} 个平台${rehearsalable.length && rehearsalable.length !== chosen.length ? `（其中 ${rehearsalable.length} 个支持预演）` : ''}`),
        h('div', { key: 'actions', className: 'ap-row' },
          h('button', { type: 'button', className: 'lwb-plain-button', disabled: busy, onClick: onClose }, '取消'),
          h('button', { type: 'button', className: 'lwb-plain-button', disabled: busy || rehearsalable.length === 0, onClick: () => void submit(true) }, '预演（不提交）'),
          h('button', { type: 'button', className: 'lwb-primary-button', disabled: busy || chosen.length === 0, onClick: () => void submit(false) }, busy ? '正在开始…' : `确认发布 ${chosen.length} 个平台`)),
      ];

      return h(Panel, { title: '确认发布', hint: work.title || work.episode || '未命名作品', onClose, footer }, body);
    }

    /* ------------------------------------------------------------ Run detail */

    function RunDetail({ runId, onClose, onChanged }) {
      const query = useQuery('run', { id: runId }, runId);
      const [busy, setBusy] = React.useState(false);
      const [error, setError] = React.useState('');
      const view = query.value;
      const run = view?.run;

      const act = async (method) => {
        setBusy(true); setError('');
        try { await api(method, { id: runId }); await query.reload(); onChanged?.(); }
        catch (cause) { setError(errorText(cause)); }
        setBusy(false);
      };

      if (query.error) return h(Panel, { title: '发布记录', onClose }, h('p', { className: 'ap-error' }, query.error));
      if (!run) return h(Panel, { title: '发布记录', onClose }, h('p', { className: 'ap-muted' }, '读取中…'));

      const log = view.log || [];
      const lines = log.map((event) => {
        if (event.type === 'stage') return `STAGE ${event.name}`;
        if (event.type === 'failed') return `FAILED_AT ${event.message}`;
        if (event.type === 'done') return `DONE ${JSON.stringify(event.data)}`;
        if (event.type === 'space') return `SPACE ${event.spaceId}`;
        return event.text || event.message || JSON.stringify(event);
      });

      const footer = [
        h('small', { key: 's' }, `${NAME[run.platform]} · 第 ${run.round?.n || 0} 轮${run.round?.spaceId ? ` · 空间 ${run.round.spaceId}` : ''}`),
        h('div', { key: 'a', className: 'ap-row' },
          (run.status === 'failed' || run.status === 'cancelled') ? h('button', { type: 'button', className: 'lwb-primary-button', disabled: busy, onClick: () => void act('resumeRun') }, busy ? '正在续…' : '续跑') : null,
          ACTIVE.has(run.status) ? h('button', { type: 'button', className: 'lwb-plain-button', disabled: busy, onClick: () => void act('cancelRun') }, '取消这条') : null,
          h('button', { type: 'button', className: 'lwb-plain-button', onClick: onClose }, '关闭')),
      ];

      return h(Panel, { title: `${NAME[run.platform]} · ${STATUS[run.status]?.label || run.status}`, hint: runLine(run), onClose, footer },
        error ? h('p', { className: 'ap-error' }, error) : null,
        h('dl', { className: 'ap-kv', style: { marginBottom: 16 } },
          h('dt', null, '阶段'), h('dd', null, runStage(run) || '—'),
          h('dt', null, '开始'), h('dd', null, fmt(run.startedAt || run.createdAt)),
          h('dt', null, '结束'), h('dd', null, fmt(run.finishedAt) || '—'),
          run.failure ? h('dt', null, '原因') : null, run.failure ? h('dd', null, run.failure.message) : null,
          run.result?.url ? h('dt', null, '链接') : null,
          run.result?.url ? h('dd', null, h('a', { className: 'ap-link', href: run.result.url, target: '_blank', rel: 'noreferrer' }, run.result.url)) : null),
        h('h3', { style: { margin: '0 0 8px', fontSize: 13, letterSpacing: '.04em', color: 'var(--lwb-muted)' } }, '现场日志'),
        lines.length ? h('pre', { className: 'ap-log' }, lines.join('\n')) : h('p', { className: 'ap-muted' }, '还没有日志。'));
    }

    /* ----------------------------------------------------------------- Works */

    function WorksPage({ openPackMenu }) {
      const [path, setPath] = React.useState('');
      const [importing, setImporting] = React.useState('');
      const [error, setError] = React.useState('');
      const [note, setNote] = React.useState('');
      const [selectedId, setSelectedId] = React.useState(() => { const id = shared.openWorkId; shared.openWorkId = null; return id; });
      const runsQuery = useQuery('runs', undefined, '');
      const list = useQuery('works', undefined, '');
      const runs = runsQuery.value || [];

      const importInto = async (kind) => {
        if (!path.trim()) { setError('先填一个 EP 目录或 publish.json 的绝对路径。'); return; }
        setImporting(kind); setError(''); setNote('');
        try {
          const result = kind === 'json'
            ? await api('importPublishJson', { path: path.trim() })
            : await api('importEpisode', { path: path.trim() });
          await list.reload();
          setSelectedId(result.work.id);
          setNote(result.notes?.length ? `已导入。注意：${result.notes.join(' ')}` : (result.updated ? '这一期已经在作品里，已按磁盘上的最新素材更新。' : '已导入。'));
          setPath('');
        } catch (cause) { setError(errorText(cause)); }
        setImporting('');
      };

      const create = async () => {
        setImporting('manual'); setError('');
        try { const { work } = await api('createWork', { title: '未命名作品' }); await list.reload(); setSelectedId(work.id); }
        catch (cause) { setError(errorText(cause)); }
        setImporting('');
      };

      const works = list.value || [];

      return h('div', { className: 'ap-root' },
        h(Intro, {
          eyebrow: '多平台自动发布',
          title: '作品',
          hint: '一期作品 = 一条成片 + 各平台的封面与文案。导入后先看「体检」，红色阻塞改完再发。',
          actions: h('button', { type: 'button', className: 'lwb-plain-button', onClick: () => void list.reload() }, '刷新'),
        }),
        error ? h('p', { className: 'ap-error' }, error) : null,
        note ? h('p', { className: 'ap-note' }, note) : null,

        h('div', { className: 'lwb-card', style: { padding: '16px 18px', display: 'grid', gap: 12 } },
          h('div', { className: 'ap-field wide' },
            h('label', null, h('span', null, 'EP 目录（含成片、封面、发布资料.md）或 publish.json 路径')),
            h('input', { className: 'ap-input', value: path, placeholder: '/Users/…/06-AI 知识点/EP01', onChange: (event) => setPath(event.target.value) })),
          h('div', { className: 'ap-row' },
            h('button', { type: 'button', className: 'lwb-primary-button', disabled: Boolean(importing), onClick: () => void importInto('dir') }, importing === 'dir' ? '正在导入…' : '导入 EP 目录'),
            h('button', { type: 'button', className: 'lwb-plain-button', disabled: Boolean(importing), onClick: () => void importInto('json') }, '导入 publish.json'),
            h('button', { type: 'button', className: 'lwb-plain-button', disabled: Boolean(importing), onClick: () => void create() }, '手工新建'))),

        works.length
          ? h('div', { className: 'ap-list' }, works.map((work) => {
            const states = platformStates(work.id, runs);
            const ok = ORDER.filter((platform) => states[platform] === 'ok').length;
            return h('button', { key: work.id, type: 'button', className: 'ap-row-card', style: { cursor: 'pointer', textAlign: 'left', font: 'inherit', color: 'inherit', width: '100%' }, onClick: () => setSelectedId(work.id) },
              h('div', { className: 'ap-row-main' },
                h('div', { className: 'ap-row-title' },
                  h('strong', null, work.title || '未命名作品'),
                  work.episode ? h('span', { className: 'ap-faint' }, work.episode) : null),
                h('div', { className: 'ap-row-sub' }, `版本 ${work.revision} · 更新 ${fmt(work.updatedAt)}`)),
              h('span', { className: 'ap-dots' }, ORDER.map((platform) => h('span', { key: platform, className: 'ap-dot', 'data-s': states[platform] === 'none' ? undefined : states[platform] }))),
              h('span', { className: 'ap-badge', 'data-tone': ok ? 'ok' : 'muted' }, `${ok}/6 已发`));
          }))
          : h(Empty, { glyph: '▤', title: '还没有作品', hint: '导入一个 EP 目录开始：成片、封面（16:9 / 4:3 / 3:4）、发布资料.md 放在同一个目录里。' }),

        selectedId ? h(WorkDetail, { key: selectedId, workId: selectedId, onBack: () => setSelectedId(null), onSaved: () => { void list.reload(); } }) : null);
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

      if (query.error) return h('div', { className: 'lwb-card', style: { padding: 18 } }, h('p', { className: 'ap-error' }, query.error));
      if (!draft) return h('div', { className: 'lwb-card', style: { padding: 18 } }, h('p', { className: 'ap-muted' }, '读取作品…'));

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
      // Two clicks, not window.confirm: a native dialog stops the page until something
      // outside this component answers it.
      const remove = async () => {
        if (!confirmDelete) { setConfirmDelete(true); return; }
        try { await api('deleteWork', { id: draft.id }); onBack(); onSaved?.(); } catch (cause) { setError(errorText(cause)); }
      };

      const cfg = draft.platforms?.[tab] || {};
      const platformIssues = issues.filter((issue) => tab === 'base' || !issue.platform || issue.platform === tab);

      /**
       * One field. On a platform tab an empty title/description means "use the base
       * copy", so the counter must count what the platform will actually receive —
       * otherwise the tab says 0/20 while the 体检 says 25 字 over the limit.
       */
      const input = (label, key, options = {}) => {
        const raw = options.value !== undefined ? options.value : (options.base ? draft[key] : cfg[key]);
        const inherited = options.inherit !== undefined ? String(options.inherit || '') : '';
        const effective = (raw === undefined || raw === null || String(raw).trim() === '') ? inherited : String(raw);
        const setValue = options.set || ((next) => (options.base ? update({ [key]: next }) : updatePlatform(tab, { [key]: next })));
        const max = options.max;
        const count = charCount(options.base ? raw : effective);
        return h('div', { key: `${tab}-${key}`, className: `ap-field${options.wide ? ' wide' : ''}` },
          h('label', null,
            h('span', null, label),
            max ? h('span', { className: 'ap-count', 'data-over': count > max ? 'true' : 'false' }, `${count}/${max}`) : null),
          options.choices
            ? h('select', { className: 'ap-select', value: raw || '', onChange: (event) => setValue(event.target.value) },
              h('option', { value: '' }, '—'), (options.choices || []).map((choice) => h('option', { key: choice, value: choice }, choice)))
            : options.textarea
              // A 300-character placeholder is unreadable; one line says the same thing.
              ? h('textarea', { className: 'ap-textarea', value: raw || '', placeholder: inherited ? '留空 = 用基础正文' : '', onChange: (event) => setValue(event.target.value) })
              : h('input', { className: 'ap-input', value: raw || '', placeholder: inherited, onChange: (event) => setValue(event.target.value) }));
      };

      const scheduleField = (platform) => {
        const schedule = cfg.schedule || null;
        const date = schedule?.date || '';
        const time = schedule?.time || '';
        const set = (nextDate, nextTime) => {
          if (!nextDate && !nextTime) { updatePlatform(platform, { schedule: null }); return; }
          updatePlatform(platform, { schedule: { at: `${nextDate}T${nextTime}`, date: nextDate, time: nextTime, timezone: 'Asia/Shanghai', utcOffset: '+08:00' } });
        };
        return h('div', { key: `${platform}-schedule`, className: 'ap-field wide' },
          h('label', null, h('span', null, '定时发布（平台侧，留空 = 立即发）'), schedule ? h('span', { className: 'ap-count' }, `${date} ${time}`) : null),
          h('div', { className: 'ap-row' },
            h('input', { className: 'ap-input', style: { width: 160 }, type: 'date', value: date, onChange: (event) => set(date, time) }),
            h('input', { className: 'ap-input', style: { width: 120 }, type: 'time', value: time, onChange: (event) => set(date, event.target.value) }),
            schedule ? h('button', { type: 'button', className: 'lwb-plain-button', onClick: () => set('', '') }, '清除') : null));
      };

      const baseFields = [
        input('标题', 'title', { base: true, max: 100, wide: true }),
        input('简介 / 正文', 'description', { base: true, textarea: true, wide: true }),
        input('标签（逗号分隔）', 'tags', { base: true, value: listToText(draft.tags), set: (value) => update({ tags: textToTags(value) }) }),
        input('话题（空格分隔）', 'hashtags', { base: true, value: listToText(draft.hashtags), set: (value) => update({ hashtags: textToHashtags(value) }) }),
        input('成片路径', 'video', { base: true, value: draft.video || '', wide: true }),
        h('div', { key: 'covers', className: 'ap-field wide' },
          h('label', null, h('span', null, '封面（按比例；平台只认自己要的那几张）')),
          h('div', { className: 'ap-fields' }, ['16:9', '4:3', '3:4'].map((ratio) => h('div', { key: ratio, className: 'ap-field' },
            h('label', null, h('span', null, ratio)),
            h('input', { className: 'ap-input', value: draft.covers?.[ratio] || '', onChange: (event) => update({ covers: { ...draft.covers, [ratio]: event.target.value } }) }))))),
      ];

      const platformFields = [
        input('标题', 'title', { max: TITLE_MAX[tab], wide: true, inherit: draft.title }),
        input('简介 / 正文', 'description', { textarea: true, max: DESC_MAX[tab], wide: true, inherit: draft.description }),
        tab === 'wechat' ? input('短标题（6–10 字）', 'shortTitle', { max: 10 }) : null,
        ['douyin', 'bilibili', 'wechat', 'xiaohongshu', 'kuaishou'].includes(tab)
          ? input('话题', tab === 'bilibili' ? 'tags' : 'hashtags', {
            value: listToText(tab === 'bilibili' ? cfg.tags : cfg.hashtags),
            set: (value) => updatePlatform(tab, tab === 'bilibili' ? { tags: textToTags(value) } : { hashtags: textToHashtags(value) }),
            wide: true,
          })
          : null,
        tab === 'youtube' ? input('播放列表', 'playlist') : null,
        tab === 'youtube' ? input('频道地址', 'channelUrl') : null,
        (tab === 'youtube' || tab === 'douyin') ? input('可见性', 'visibility', { choices: tab === 'youtube' ? ['private', 'unlisted', 'public'] : ['public'] }) : null,
        tab === 'douyin' ? input('合集', 'collection') : null,
        tab === 'bilibili' ? input('分区', 'zone', { choices: ['人工智能', '科技数码', '知识', '资讯', '生活经验', '影视', '游戏', '动画'] }) : null,
        tab === 'bilibili' ? input('合集', 'season') : null,
        tab === 'bilibili' ? input('带货商品', 'goods', { value: cfg.goods?.name || '', set: (value) => updatePlatform(tab, { goods: value ? { name: value, required: true } : null }) }) : null,
        tab === 'wechat' ? input('合集', 'album') : null,
        tab === 'wechat' ? input('课程', 'link', { value: cfg.link?.course || '', set: (value) => updatePlatform(tab, { link: value ? { type: '付费合集·课程', course: value, required: true } : null }) }) : null,
        (tab === 'xiaohongshu' || tab === 'kuaishou') ? input('合集', 'collection') : null,
        tab === 'kuaishou' ? input('作者声明', 'declaration') : null,
        scheduleField(tab),
      ].filter(Boolean);

      const tabs = [{ id: 'base', label: '基础' }].concat(ORDER.map((platform) => ({ id: platform, label: NAME[platform] })));

      return h('div', { className: 'lwb-card', style: { padding: '18px 20px', display: 'grid', gap: 16 } },
        h('div', { className: 'ap-row ap-between' },
          h('div', { className: 'ap-grow' },
            h('h2', { style: { margin: 0, fontSize: 17, fontWeight: 650 } }, draft.title || '未命名作品'),
            h('p', { className: 'ap-faint', style: { margin: '4px 0 0' } }, `版本 ${draft.revision} · ${draft.episode || '未命名'}`)),
          h('div', { className: 'ap-row' },
            saved ? h('span', { className: 'ap-badge', 'data-tone': 'ok' }, saved) : null,
            h('button', { type: 'button', className: 'lwb-plain-button', onClick: onBack }, '收起'),
            h('button', { type: 'button', className: 'lwb-danger-button', onClick: () => void remove() }, confirmDelete ? '真的删除？' : '删除'))),
        error ? h('p', { className: 'ap-error' }, error) : null,

        h('div', { className: 'ap-tabs' }, tabs.map((item) => h('button', {
          key: item.id, type: 'button', className: 'ap-tab',
          'data-active': tab === item.id ? 'true' : 'false',
          onClick: () => setTab(item.id),
        }, item.id === 'base'
          ? item.label
          : [h(PlatformMark, { key: 'm', platform: item.id }), item.label]))),

        h('div', null,
          h('div', { className: 'ap-section-head', style: { marginBottom: 10 } }, h('h2', null, '体检')),
          h(IssueList, { issues: platformIssues })),

        h('div', { className: 'ap-fields' }, tab === 'base' ? baseFields : platformFields),

        h('div', { className: 'ap-row', style: { paddingTop: 4, borderTop: '1px solid var(--lwb-line)' } },
          h('button', { type: 'button', className: 'lwb-primary-button', disabled: saving, onClick: () => void save() }, saving ? '正在保存…' : '保存'),
          h('span', { className: 'ap-faint' }, `保存后版本 +1；当前 ${draft.revision}`)));
    }

    /* -------------------------------------------------------------- Schedule */

    function SchedulePage({ openPackMenu }) {
      const list = useQuery('works', undefined, '');
      const [picked, setPicked] = React.useState('');
      const [platform, setPlatform] = React.useState('douyin');
      const [date, setDate] = React.useState('');
      const [time, setTime] = React.useState('19:30');
      const [error, setError] = React.useState('');
      const [busy, setBusy] = React.useState(false);

      const works = list.value || [];
      const work = works.find((item) => item.id === picked) || null;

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
          // The constraint message already names the platform.
          if (blockers.length) setError(blockers.map((issue) => issue.message).join(' '));
          await list.reload();
        } catch (cause) { setError(errorText(cause)); }
        setBusy(false);
      };

      const items = [];
      for (const item of works) {
        for (const p of ORDER) {
          const schedule = item.platforms?.[p]?.schedule;
          if (schedule) items.push({ work: item, platform: p, schedule });
        }
      }
      items.sort((left, right) => String(left.schedule.at).localeCompare(String(right.schedule.at)));

      return h('div', { className: 'ap-root' },
        h(Intro, {
          eyebrow: '多平台自动发布',
          title: '日历',
          hint: '平台侧定时：到点平台自己发。这里列出已经写进各平台排期表的作品。',
        }),
        error ? h('p', { className: 'ap-error' }, error) : null,
        h('div', { className: 'lwb-card', style: { padding: '16px 18px', display: 'grid', gap: 14 } },
          h('div', { className: 'ap-fields' },
            h('div', { className: 'ap-field' },
              h('label', null, h('span', null, '作品')),
              h('select', { className: 'ap-select', value: picked, onChange: (event) => setPicked(event.target.value) },
                h('option', { value: '' }, '选一条作品'),
                works.map((item) => h('option', { key: item.id, value: item.id }, item.title || item.episode || item.id.slice(0, 8))))),
            h('div', { className: 'ap-field' },
              h('label', null, h('span', null, '平台')),
              h('select', { className: 'ap-select', value: platform, onChange: (event) => setPlatform(event.target.value) },
                ORDER.map((p) => h('option', { key: p, value: p }, NAME[p])))),
            h('div', { className: 'ap-field' },
              h('label', null, h('span', null, '日期')),
              h('input', { className: 'ap-input', type: 'date', value: date, onChange: (event) => setDate(event.target.value) })),
            h('div', { className: 'ap-field' },
              h('label', null, h('span', null, '时间')),
              h('input', { className: 'ap-input', type: 'time', value: time, onChange: (event) => setTime(event.target.value) }))),
          h('div', { className: 'ap-row ap-between' },
            h('p', { className: 'ap-faint', style: { margin: 0, maxWidth: '62ch' } },
              '窗口各不同：抖音提前 2 小时、最多 14 天；B站 5 分钟一跳、15 天；视频号 30 天；小红书 10 分钟起、14 天；快手 30 天；YouTube 3 个月。越界会被「体检」拦下。'),
            h('button', { type: 'button', className: 'lwb-primary-button', disabled: busy, onClick: () => void add() }, busy ? '正在写…' : '排上'))),

        items.length
          ? h('div', { className: 'ap-list' }, items.map((item) => h('button', {
            key: `${item.work.id}:${item.platform}`, type: 'button', className: 'ap-row-card',
            style: { cursor: 'pointer', textAlign: 'left', font: 'inherit', color: 'inherit', width: '100%' },
            onClick: () => { shared.openWorkId = item.work.id; openPackMenu?.('works'); },
          },
          h(PlatformMark, { platform: item.platform }),
          h('div', { className: 'ap-row-main' },
            h('div', { className: 'ap-row-title' }, h('strong', null, `${item.schedule.date} ${item.schedule.time}`), h('span', { className: 'ap-faint' }, NAME[item.platform])),
            h('div', { className: 'ap-row-sub' }, item.work.title || item.work.episode)),
          h('div', { className: 'ap-row-side' }, h(Badge, { tone: 'live' }, '已排定')))))
          : h(Empty, { glyph: '◷', title: '还没有定时', hint: '选一条作品和平台，把时间写进它的排期表。' }));
    }

    /* -------------------------------------------------------------- Accounts */

    function AccountsPage() {
      const accountsQuery = useQuery('accounts', undefined, '');
      const status = useQuery('browserStatus', undefined, '');
      const [draft, setDraft] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const [error, setError] = React.useState('');
      const [saved, setSaved] = React.useState('');

      React.useEffect(() => { if (accountsQuery.value?.accounts) setDraft(accountsQuery.value.accounts); }, [accountsQuery.value]);

      if (accountsQuery.error) return h('div', { className: 'ap-root' }, h('p', { className: 'ap-error' }, accountsQuery.error));
      if (!draft) return h('div', { className: 'ap-root' }, h('p', { className: 'ap-muted' }, '读取中…'));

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

      const field = (label, value, onChange, options = {}) => h('div', { key: label, className: 'ap-field' },
        h('label', null, h('span', null, label)),
        h('input', { className: 'ap-input', value: value || '', maxLength: options.max, onChange: (event) => onChange(event.target.value) }));

      const perPlatform = (platform) => {
        const rows = [];
        rows.push(h('div', { key: 'profile', className: 'ap-field' },
          h('label', null, h('span', null, 'ego 身份')),
          h('select', { className: 'ap-select', value: draft.profiles?.[platform] || '', onChange: (event) => setProfile(platform, event.target.value) },
            h('option', { value: '' }, '默认身份'),
            profiles.map((profile) => h('option', { key: profile.id, value: profile.id }, profile.name || profile.id)))));
        if (platform === 'youtube') {
          rows.push(field('默认播放列表', draft.defaults?.youtube?.playlist, (value) => setDefault('youtube', 'playlist', value)));
          rows.push(field('频道地址', draft.defaults?.youtube?.channelUrl, (value) => setDefault('youtube', 'channelUrl', value)));
        }
        if (platform === 'douyin') rows.push(field('默认合集', draft.defaults?.douyin?.collection, (value) => setDefault('douyin', 'collection', value)));
        if (platform === 'bilibili') {
          rows.push(field('默认分区', draft.defaults?.bilibili?.zone, (value) => setDefault('bilibili', 'zone', value)));
          rows.push(field('默认合集', draft.defaults?.bilibili?.season, (value) => setDefault('bilibili', 'season', value)));
          rows.push(field('默认带货商品', draft.defaults?.bilibili?.goods, (value) => setDefault('bilibili', 'goods', value)));
        }
        if (platform === 'wechat') {
          rows.push(field('默认合集', draft.defaults?.wechat?.album, (value) => setDefault('wechat', 'album', value)));
          rows.push(field('默认短标题', draft.defaults?.wechat?.shortTitle, (value) => setDefault('wechat', 'shortTitle', value), { max: 10 }));
        }
        if (platform === 'xiaohongshu') rows.push(field('默认合集', draft.defaults?.xiaohongshu?.collection, (value) => setDefault('xiaohongshu', 'collection', value)));
        if (platform === 'kuaishou') {
          rows.push(field('默认合集', draft.defaults?.kuaishou?.collection, (value) => setDefault('kuaishou', 'collection', value)));
          rows.push(field('作者声明', draft.defaults?.kuaishou?.declaration, (value) => setDefault('kuaishou', 'declaration', value)));
        }
        return h('div', { key: platform, className: 'lwb-card', style: { padding: '14px 16px', display: 'grid', gap: 12 } },
          h('div', { className: 'ap-row' },
            h(PlatformMark, { platform }),
            h('strong', { style: { fontSize: 14 } }, NAME[platform]),
            h('span', { className: 'ap-faint' }, '登录在这个平台的创作者后台完成一次即可；这里不保存密码，也不碰 cookie。')),
          h('div', { className: 'ap-fields' }, rows));
      };

      return h('div', { className: 'ap-root' },
        h(Intro, {
          eyebrow: '多平台自动发布',
          title: '账号',
          hint: '每个平台用哪个 ego lite 身份、发布时默认进哪个合集 / 分区 / 课程。',
          actions: h('button', { type: 'button', className: 'lwb-plain-button', onClick: () => { void status.reload(); void accountsQuery.reload(); } }, '重新检测'),
        }),
        error ? h('p', { className: 'ap-error' }, error) : null,
        status.error ? h('p', { className: 'ap-error' }, status.error) : null,

        h('div', { className: 'lwb-card', style: { padding: '16px 18px', display: 'grid', gap: 8 } },
          h('div', { className: 'ap-row' },
            h('h2', { style: { margin: 0, fontSize: 15, fontWeight: 650 } }, '浏览器'),
            ego?.available
              ? h(Badge, { tone: 'ok' }, '已找到 ego lite')
              : h(Badge, { tone: 'bad' }, status.value ? '没找到 ego lite' : '检测中')),
          !status.value
            ? h('p', { className: 'ap-muted', style: { margin: 0 } }, '正在检测本机的 ego lite…')
            : ego?.available
              ? h('p', { className: 'ap-muted', style: { margin: 0 } }, `发布走的就是你在 ego lite 里登录的浏览器（${ego.command || 'ego-browser'}）。这台电脑上的身份：${profiles.map((profile) => profile.name || profile.id).join(' / ') || '默认'}。`)
              : h('div', null,
                h('p', { className: 'ap-muted', style: { margin: '0 0 8px' } }, `还没有找到 ego lite${status.value?.ego?.error ? `：${status.value.ego.error}` : ''}。装好并完成首次引导（可以从 Chrome 导入登录数据）后才能发布。`),
                h('a', { className: 'lwb-primary-button', href: 'https://lite.ego.app/', target: '_blank', rel: 'noreferrer' }, '去下载 ego lite'))),

        h('div', { className: 'ap-section-head' }, h('h2', null, '平台')),
        h('div', { className: 'ap-list' }, ORDER.map((platform) => perPlatform(platform))),

        h('div', { className: 'lwb-card', style: { padding: '16px 18px', display: 'grid', gap: 12 } },
          h('div', null,
            h('h2', { style: { margin: 0, fontSize: 15, fontWeight: 650 } }, '下拉里能选什么'),
            h('p', { className: 'ap-faint', style: { margin: '4px 0 0' } }, '这些名字必须和平台下拉一字不差，所以只填你自己账号里存在的，逗号分隔。')),
          h('div', { className: 'ap-fields' },
            field('YouTube 播放列表', listToText(draft.lists?.playlists), (value) => setList('playlists', value)),
            field('抖音合集', listToText(draft.lists?.douyinCollections), (value) => setList('douyinCollections', value)),
            field('B站 合集', listToText(draft.lists?.bilibiliSeasons), (value) => setList('bilibiliSeasons', value)),
            field('视频号合集', listToText(draft.lists?.wechatAlbums), (value) => setList('wechatAlbums', value)),
            field('小红书合集', listToText(draft.lists?.xhsCollections), (value) => setList('xhsCollections', value)),
            field('快手合集', listToText(draft.lists?.ksCollections), (value) => setList('ksCollections', value)),
            field('视频号课程', listToText(draft.lists?.wechatCourses), (value) => setList('wechatCourses', value)))),

        h('div', { className: 'ap-row' },
          h('button', { type: 'button', className: 'lwb-primary-button', disabled: busy, onClick: () => void save() }, busy ? '正在保存…' : '保存账号设置'),
          saved ? h('span', { className: 'ap-badge', 'data-tone': 'ok' }, saved) : null));
    }

    /* --------------------------------------------------------------- Records */

    function RecordsPage() {
      const query = useQuery('runs', undefined, '');
      const [selected, setSelected] = React.useState(null);
      const runs = query.value || [];

      return h('div', { className: 'ap-root' },
        h(Intro, {
          eyebrow: '多平台自动发布',
          title: '记录',
          hint: '每次发布的阶段、日志、结果与证据。失败的记录点开有「续跑」。',
          actions: h('button', { type: 'button', className: 'lwb-plain-button', onClick: () => void query.reload() }, '刷新'),
        }),
        query.error ? h('p', { className: 'ap-error' }, query.error) : null,
        runs.length
          ? h('div', { className: 'ap-list' }, runs.map((run) => h('button', {
            key: run.id, type: 'button', className: 'ap-row-card',
            'data-tone': runTone(run),
            style: { cursor: 'pointer', textAlign: 'left', font: 'inherit', color: 'inherit', width: '100%' },
            onClick: () => setSelected(run.id),
          },
          h(PlatformMark, { platform: run.platform }),
          h('div', { className: 'ap-row-main' },
            h('div', { className: 'ap-row-title' },
              h('strong', null, NAME[run.platform]),
              h(Badge, { tone: runTone(run) }, STATUS[run.status]?.label || run.status)),
            h('div', { className: 'ap-row-sub' }, `${fmt(run.createdAt)} · ${runLine(run)}`)),
          h('span', { className: 'ap-faint' }, '详情 ›'))))
          : h(Empty, { glyph: '◷', title: '还没有发布记录', hint: '第一次发布会在这里留下阶段、截图和结果链接。' }),
        selected ? h(RunDetail, { runId: selected, onClose: () => setSelected(null), onChanged: () => { void query.reload(); } }) : null);
    }

    /* ----------------------------------------------------------------- apply */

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