window.__ModuleLoader__.load({
  id: '@scitiger-ai/lwb-review-film',
  factory: (require) => {
    // DSH evaluates this factory in the browser without global CommonJS values.
    var module = { exports: {} };
    var exports = module.exports;
    const React = require('react');
    const { ui } = require('@scitiger-ai/lwb-dsh-bundle');
    const h = React.createElement;

    // Survives a menu switch without writing host state: the user opened this
    // episode, so the studio should come back to it. A reload falls back to the
    // most recently updated episode.
    let activeEpisodeId = null;
    let lastEpisodes = [];

    const STAGE_LABEL = { script: '稿件', evidence: '证据', storyboard: '分镜', voice: '声音', cut: '成片' };

    /** The last path segment, for showing a folder by name without a path form. */
    function baseName(path) {
      return String(path || '').split(/[\\/]/u).filter(Boolean).pop() || '';
    }

    /**
     * The desktop's directory chooser, or `null` in a plain web preview.
     * Both bridges only return a path the user picked; the pack never lists or
     * reads the directory until the user starts the import.
     */
    function nativeDirectoryPicker() {
      if (typeof window === 'undefined') return null;
      const bridge = window.lwbNativePicker;
      if (bridge && typeof bridge.pickDirectory === 'function') return () => bridge.pickDirectory();
      const legacy = window.__DSH_DIRECTORY_PICKER__;
      if (legacy && typeof legacy.pick === 'function') return () => legacy.pick();
      return null;
    }

    const css = `
      .rf-page { display:grid; gap:16px; width:100%; max-width:none; margin:0; color:var(--lwb-ink); font-size:var(--lwb-text-base,14px); }
      .rf-page * { box-sizing:border-box; }
      .rf-top { display:flex; flex-wrap:wrap; align-items:flex-start; justify-content:space-between; gap:12px; padding-bottom:14px; border-bottom:1px solid var(--lwb-line); }
      .rf-top h1 { margin:0; font-size:var(--lwb-text-section,18px); }
      .rf-top p { margin:5px 0 0; color:var(--lwb-muted); font-size:var(--lwb-text-sm,13px); line-height:1.6; }
      .rf-actions { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
      .rf-button { min-height:34px; padding:0 13px; border:1px solid var(--lwb-line); border-radius:7px; color:var(--lwb-ink); background:var(--lwb-surface); font:inherit; font-size:var(--lwb-text-base,14px); cursor:pointer; }
      .rf-button:hover { border-color:var(--lwb-blue); }
      .rf-button[data-primary="true"] { border-color:var(--lwb-blue); color:#fff; background:var(--lwb-blue); }
      .rf-button[data-primary="true"]:hover { filter:brightness(.96); }
      .rf-button:disabled { cursor:not-allowed; opacity:.55; }
      .rf-input, .rf-textarea, .rf-select { width:100%; border:1px solid var(--lwb-line); border-radius:6px; color:var(--lwb-ink); background:var(--lwb-surface); font:inherit; font-size:var(--lwb-text-base,14px); }
      .rf-input, .rf-select { height:36px; padding:0 10px; }
      .rf-textarea { padding:10px; resize:vertical; line-height:1.65; }
      .rf-textarea[data-code="true"] { min-height:320px; font-family:ui-monospace, SFMono-Regular, Menlo, monospace; font-size:12px; line-height:1.55; }
      .rf-input:focus, .rf-textarea:focus, .rf-select:focus { border-color:var(--lwb-blue); outline:0; box-shadow:0 0 0 2px var(--lwb-blue-soft); }
      .rf-card { display:grid; gap:10px; padding:15px; border:1px solid var(--lwb-line); border-radius:10px; background:var(--lwb-surface); }
      .rf-card h2, .rf-card h3 { margin:0; font-size:var(--lwb-text-md,15px); }
      .rf-picker { display:flex; flex-wrap:wrap; align-items:center; gap:12px; padding:12px; border:1px solid var(--lwb-line); border-radius:8px; background:var(--lwb-page); }
      .rf-picker-body { display:grid; min-width:0; flex:1 1 260px; gap:3px; }
      .rf-picker-body b { color:var(--lwb-ink); font-size:var(--lwb-text-sm,13px); font-weight:650; }
      .rf-picker-body span { color:var(--lwb-muted); font-size:var(--lwb-text-xs,12px); line-height:1.55; overflow-wrap:anywhere; }
      .rf-advanced { display:grid; gap:8px; padding:10px 12px; border:1px dashed var(--lwb-line-strong); border-radius:8px; background:var(--lwb-page); }
      .rf-advanced summary { cursor:pointer; color:var(--lwb-muted); font-size:var(--lwb-text-xs,12px); font-weight:600; }
      .rf-advanced[open] summary { margin-bottom:2px; }
      .rf-muted { margin:0; color:var(--lwb-muted); font-size:var(--lwb-text-sm,13px); line-height:1.65; }
      .rf-error { margin:0; padding:10px 12px; border:1px solid var(--lwb-red-line); border-radius:7px; color:var(--lwb-red); background:var(--lwb-red-soft); font-size:var(--lwb-text-sm,13px); line-height:1.55; }
      .rf-notice { margin:0; padding:10px 12px; border:1px solid var(--lwb-green-line, var(--lwb-line)); border-radius:7px; color:var(--lwb-green); background:var(--lwb-green-soft); font-size:var(--lwb-text-sm,13px); }
      .rf-empty { display:grid; gap:10px; justify-items:center; padding:40px 20px; border:1px dashed var(--lwb-line); border-radius:10px; color:var(--lwb-muted); text-align:center; }
      .rf-grid { display:grid; gap:10px; grid-template-columns:repeat(auto-fill, minmax(300px, 1fr)); }
      .rf-episode { display:grid; gap:8px; width:100%; padding:15px; border:1px solid var(--lwb-line); border-radius:10px; color:var(--lwb-ink); background:var(--lwb-surface); text-align:left; cursor:pointer; }
      .rf-episode:hover { border-color:var(--lwb-blue); }
      .rf-episode[data-continue="true"] { border-color:var(--lwb-blue); box-shadow:0 0 0 1px var(--lwb-blue) inset; }
      .rf-episode-head { display:flex; align-items:flex-start; justify-content:space-between; gap:10px; }
      .rf-episode strong { font-size:var(--lwb-text-md,15px); line-height:1.45; }
      .rf-episode-meta { display:flex; flex-wrap:wrap; gap:8px; color:var(--lwb-muted); font-size:var(--lwb-text-sm,13px); }
      .rf-chip { display:inline-flex; min-height:22px; align-items:center; gap:5px; padding:0 8px; border:1px solid var(--lwb-line); border-radius:99px; color:var(--lwb-muted); background:var(--lwb-surface); font-size:var(--lwb-text-xs,12px); white-space:nowrap; }
      .rf-chip[data-tone="blue"] { border-color:var(--lwb-blue); color:var(--lwb-blue); background:var(--lwb-blue-soft); }
      .rf-chip[data-tone="green"] { border-color:var(--lwb-green); color:var(--lwb-green); background:var(--lwb-green-soft); }
      .rf-chip[data-tone="orange"] { border-color:var(--lwb-orange); color:var(--lwb-orange); background:var(--lwb-orange-soft, var(--lwb-surface)); }
      .rf-chip[data-tone="red"] { border-color:var(--lwb-red); color:var(--lwb-red); background:var(--lwb-red-soft); }
      .rf-layout { display:grid; grid-template-columns:minmax(0,1fr) 300px; gap:18px; align-items:start; }
      .rf-rail { display:grid; gap:8px; }
      .rf-stages { display:flex; flex-wrap:wrap; gap:6px; padding:8px; border:1px solid var(--lwb-line); border-radius:9px; background:var(--lwb-surface); }
      .rf-stage { display:grid; gap:2px; min-width:104px; padding:7px 10px; border:1px solid transparent; border-radius:7px; color:var(--lwb-muted); background:transparent; font:inherit; font-size:var(--lwb-text-sm,13px); text-align:left; cursor:pointer; }
      .rf-stage:hover { background:var(--lwb-blue-soft); }
      .rf-stage[data-active="true"] { border-color:var(--lwb-blue); color:var(--lwb-blue); background:var(--lwb-blue-soft); }
      .rf-stage b { font-size:var(--lwb-text-base,14px); }
      .rf-stage small { font-size:var(--lwb-text-xs,12px); opacity:.9; }
      .rf-stage[data-state="issues"] small { color:var(--lwb-red); }
      .rf-stage[data-state="ready"] small { color:var(--lwb-green); }
      .rf-split { display:grid; grid-template-columns:minmax(0,1fr) minmax(280px,.85fr); gap:14px; align-items:start; }
      .rf-row { display:grid; grid-template-columns:88px minmax(0,1fr); gap:10px; padding:8px 0; border-bottom:1px dashed var(--lwb-line); }
      .rf-row:last-child { border-bottom:0; }
      .rf-row code { color:var(--lwb-muted); font-size:var(--lwb-text-xs,12px); }
      .rf-row p { margin:0; line-height:1.55; }
      .rf-row-sub { margin:3px 0 0; color:var(--lwb-muted); font-size:var(--lwb-text-xs,12px); }
      .rf-diagnostics { display:grid; gap:6px; margin:0; padding:0; list-style:none; }
      .rf-diagnostic { display:grid; grid-template-columns:8px minmax(0,1fr); gap:8px; padding:8px 9px; border:1px solid var(--lwb-line); border-radius:7px; background:var(--lwb-surface); font-size:var(--lwb-text-sm,13px); line-height:1.5; }
      .rf-diagnostic::before { content:''; width:8px; height:8px; margin-top:5px; border-radius:50%; background:var(--lwb-muted); }
      .rf-diagnostic[data-level="error"]::before { background:var(--lwb-red); }
      .rf-diagnostic[data-level="warning"]::before { background:var(--lwb-orange); }
      .rf-diagnostic[data-level="info"]::before { background:var(--lwb-blue); }
      .rf-table { width:100%; border-collapse:collapse; font-size:var(--lwb-text-sm,13px); }
      .rf-table th, .rf-table td { padding:6px 8px; border-bottom:1px solid var(--lwb-line); text-align:left; vertical-align:top; }
      .rf-table th { color:var(--lwb-muted); font-weight:600; white-space:nowrap; }
      .rf-table code { font-size:var(--lwb-text-xs,12px); }
      .rf-check-list { display:grid; gap:6px; margin:0; padding:0; list-style:none; }
      .rf-check { display:grid; grid-template-columns:10px minmax(0,1fr); gap:9px; padding:8px 0; border-bottom:1px dashed var(--lwb-line); }
      .rf-check:last-child { border-bottom:0; }
      .rf-dot { width:9px; height:9px; margin-top:5px; border-radius:50%; background:var(--lwb-muted); }
      .rf-check[data-status="ok"] .rf-dot { background:var(--lwb-green); }
      .rf-check[data-status="warn"] .rf-dot { background:var(--lwb-orange); }
      .rf-check[data-status="error"] .rf-dot { background:var(--lwb-red); }
      .rf-check b { display:block; font-size:var(--lwb-text-sm,13px); }
      .rf-check span { color:var(--lwb-muted); font-size:var(--lwb-text-xs,12px); line-height:1.5; word-break:break-word; }
      .rf-inline { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
      .rf-field { display:grid; gap:5px; }
      .rf-field label { color:var(--lwb-muted); font-size:var(--lwb-text-xs,12px); }
      .rf-rec-form { display:grid; gap:10px; grid-template-columns:minmax(220px,2fr) repeat(3,minmax(90px,1fr)); }
      .rf-lib { display:grid; gap:10px; grid-template-columns:repeat(auto-fill,minmax(220px,1fr)); }
      .rf-lib-item { display:grid; gap:6px; padding:12px; border:1px solid var(--lwb-line); border-radius:9px; background:var(--lwb-surface); }
      .rf-edit { display:grid; gap:12px; border-color:var(--lwb-blue); box-shadow:0 0 0 1px var(--lwb-blue-soft) inset; }
      .rf-edit-head { display:flex; flex-wrap:wrap; align-items:flex-start; justify-content:space-between; gap:10px; }
      .rf-edit-head h3 { margin:0; }
      .rf-edit-head p { margin:4px 0 0; }
      .rf-edit-grid { display:grid; grid-template-columns:minmax(0,1.05fr) minmax(300px,.95fr); gap:12px; align-items:start; }
      .rf-edit-col { display:grid; gap:10px; min-width:0; }
      .rf-edit-block { display:grid; gap:6px; padding:10px 12px; border:1px solid var(--lwb-line); border-radius:8px; background:var(--lwb-page); }
      .rf-edit-block > b { font-size:var(--lwb-text-sm,13px); }
      .rf-edit-inline { display:grid; gap:8px; grid-template-columns:repeat(auto-fit,minmax(150px,1fr)); align-items:end; }
      .rf-edit-picker { display:grid; gap:8px; }
      .rf-edit-actions { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
      .rf-edit-diff { display:grid; gap:6px; padding:10px 12px; border:1px solid var(--lwb-line); border-radius:8px; background:var(--lwb-surface); font-size:var(--lwb-text-sm,13px); line-height:1.65; }
      .rf-edit-diff p { margin:0; }
      .rf-edit-diff del { padding:0 1px; border-radius:3px; color:var(--lwb-red); background:var(--lwb-red-soft); text-decoration:line-through; }
      .rf-edit-diff ins { padding:0 1px; border-radius:3px; color:var(--lwb-green); background:var(--lwb-green-soft); text-decoration:none; }
      .rf-edit-list { display:grid; gap:5px; margin:0; padding:0; list-style:none; }
      .rf-edit-list li { display:flex; flex-wrap:wrap; align-items:baseline; gap:6px; font-size:var(--lwb-text-sm,13px); line-height:1.55; }
      .rf-edit-list b { min-width:64px; color:var(--lwb-muted); font-weight:600; }
      .rf-edit-audio { display:grid; gap:10px; }
      .rf-edit-audio audio { width:100%; }
      .rf-edit-audio video { width:100%; max-height:280px; border-radius:6px; background:#000; }
      .rf-edit-warn { margin:0; padding:9px 11px; border:1px solid var(--lwb-line-strong); border-radius:7px; color:var(--lwb-ink); background:var(--lwb-orange-soft, var(--lwb-page)); font-size:var(--lwb-text-sm,13px); line-height:1.55; }
      .rf-edit-confirm { display:grid; gap:8px; padding:10px 12px; border:1px solid var(--lwb-line-strong); border-radius:8px; background:var(--lwb-orange-soft, var(--lwb-page)); }
      .rf-edit-confirm p { margin:0; color:var(--lwb-ink); font-size:var(--lwb-text-sm,13px); line-height:1.55; }
      .rf-edit-summary { border-color:var(--lwb-blue); }
      .rf-edit-suggestion { border-color:var(--lwb-blue); background:var(--lwb-blue-soft); }
      .rf-edit-suggestion p { overflow-wrap:anywhere; }
      .rf-edit-suggestion-source { color:var(--lwb-muted); font-size:var(--lwb-text-xs,12px); }
      .rf-row[data-editing="true"] { background:var(--lwb-blue-soft); }
      .rf-button:focus-visible, .rf-input:focus-visible, .rf-textarea:focus-visible, .rf-select:focus-visible { outline:2px solid var(--lwb-blue); outline-offset:1px; }
      @media (max-width:1100px) { .rf-layout, .rf-split, .rf-edit-grid { grid-template-columns:1fr; } }
      @media (max-width:700px) { .rf-rec-form { grid-template-columns:1fr 1fr; } }
    `;

    function useApi() {
      return React.useMemo(() => ui.api('reviewFilm'), []);
    }

    function ago(value) {
      if (!value) return '';
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) return '';
      return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    }

    function stageSummary(summary) {
      if (!summary || !summary.lines) return '还没有句子';
      const name = STAGE_LABEL[summary.stage] || '稿件';
      if (summary.issues > 0) return `当前：${name} · ${summary.issues} 个问题`;
      return `当前：${name}`;
    }

    function Chip({ children, tone, ...rest }) {
      return h('span', { className: 'rf-chip', 'data-tone': tone, ...rest }, children);
    }

    const FACT_STATUS = {
      ok: { label: '事实一致', tone: 'green' },
      mismatch: { label: '与事实不符', tone: 'red' },
      'no-source': { label: '无事实来源', tone: 'orange' },
      'needs-review': { label: '需人工确认', tone: 'orange' },
      'no-number': { label: '无数字', tone: null },
    };

    function FactBadge({ status }) {
      const meta = FACT_STATUS[status] || FACT_STATUS['needs-review'];
      return h('span', { className: 'rf-chip', 'data-tone': meta.tone }, meta.label);
    }

    function factSummaryText(summary) {
      if (!summary || !summary.numbered) return '稿件里还没有需要回查的数字。';
      const parts = [`${summary.ok} 句一致`];
      if (summary.mismatch) parts.push(`${summary.mismatch} 句与事实不符`);
      if (summary.noSource) parts.push(`${summary.noSource} 句无事实来源`);
      if (summary.needsReview) parts.push(`${summary.needsReview} 句需人工确认`);
      return `逐句事实回查：${parts.join('，')}。`;
    }

    function factTone(summary) {
      if (!summary) return 'green';
      if (summary.mismatch) return 'red';
      if (summary.noSource || summary.needsReview) return 'orange';
      return 'green';
    }

    function FactIssueList({ rows, limit }) {
      const issues = (rows || []).filter((row) => row.status !== 'ok' && row.status !== 'no-number');
      if (!issues.length) return null;
      const shown = limit ? issues.slice(0, limit) : issues;
      return h('ul', { className: 'rf-check-list' }, shown.map((row) => h('li', {
        key: row.stableId || row.index,
        className: 'rf-check',
        'data-status': row.status === 'mismatch' ? 'error' : 'warn',
      },
      h('i', { className: 'rf-dot', 'aria-hidden': 'true' }),
      h('div', { style: { display: 'grid', gap: 4 } },
        h('div', { className: 'rf-inline' }, h(FactBadge, { status: row.status }), h('b', null, row.text)),
        h('span', null, row.explanation),
        row.provenance && row.provenance.source ? h('span', null, `手填来源：${row.provenance.source}`) : null,
        (row.references || []).length
          ? h('span', null, `引用：${row.references.map((ref) => `${ref.factKey} = ${ref.factValue}`).join('；')}`)
          : null))));
    }

    function Diagnostics({ items }) {
      if (!items || items.length === 0) return h('p', { className: 'rf-muted' }, '没有发现问题。');
      return h('ul', { className: 'rf-diagnostics' }, items.map((item, index) => h('li', {
        key: `${item.code}-${index}`,
        className: 'rf-diagnostic',
        'data-level': item.level,
      }, item.message)));
    }

    /* ------------------------------------------------------------------ 剧集 */

    function EpisodesPage(props) {
      const api = useApi();
      const [episodes, setEpisodes] = React.useState(null);
      const [error, setError] = React.useState('');
      const [creating, setCreating] = React.useState(false);
      const [title, setTitle] = React.useState('');
      const [busy, setBusy] = React.useState(false);

      const load = React.useCallback(() => {
        api('listEpisodes')
          .then((rows) => { lastEpisodes = rows; setEpisodes(rows); setError(''); })
          .catch((cause) => setError(cause.message));
      }, [api]);

      React.useEffect(() => { load(); }, [load]);

      const open = (id) => {
        activeEpisodeId = id;
        if (props.openPackMenu) props.openPackMenu('studio');
      };

      const create = async () => {
        setBusy(true);
        setError('');
        try {
          const response = await api('createEpisode', { title });
          setTitle('');
          setCreating(false);
          activeEpisodeId = response.episode.id;
          if (props.openPackMenu) props.openPackMenu('studio');
          else load();
        } catch (cause) {
          setError(cause.message);
        } finally {
          setBusy(false);
        }
      };

      const continueEpisode = episodes && episodes.length ? episodes[0] : null;

      return h('section', { className: 'rf-page' },
        h('header', { className: 'rf-top' },
          h('div', null,
            h('h1', null, '测评制片'),
            h('p', null, '用本期录屏和实测数字，按章做一条有证据、可验收、可归档的横版测评片。')),
          h('div', { className: 'rf-actions' },
            h('button', { className: 'rf-button', type: 'button', onClick: () => { setCreating((value) => !value); setError(''); } }, creating ? '取消' : '新建一期'))),
        error ? h('p', { className: 'rf-error', role: 'alert' }, error) : null,
        creating ? h('div', { className: 'rf-card' },
          h('h2', null, '新建一期'),
          h('p', { className: 'rf-muted' }, '建好后先写口播稿；素材、事实和分镜可以稍后再补。'),
          h('input', {
            className: 'rf-input',
            value: title,
            maxLength: 120,
            placeholder: '例如：DeepSeek 1214 竞速',
            onChange: (event) => setTitle(event.target.value),
            onKeyDown: (event) => { if (event.key === 'Enter' && !busy) void create(); },
          }),
          h('div', { className: 'rf-actions' },
            h('button', { className: 'rf-button', type: 'button', 'data-primary': 'true', disabled: busy || !title.trim(), onClick: () => void create() }, busy ? '正在创建…' : '创建并开始'))) : null,
        episodes === null
          ? h('p', { className: 'rf-muted' }, '正在读取剧集…')
          : episodes.length === 0
            ? h('div', { className: 'rf-empty' },
              h('strong', null, '还没有剧集'),
              h('p', { className: 'rf-muted' }, '新建一期只要一个标题。素材库导入和旧工程迁移会在后续版本提供。'),
              h('button', { className: 'rf-button', type: 'button', 'data-primary': 'true', onClick: () => setCreating(true) }, '新建第一期'))
            : h(React.Fragment, null,
              continueEpisode ? h('article', { className: 'rf-card' },
                h('div', { className: 'rf-actions', style: { justifyContent: 'space-between' } },
                  h('div', null,
                    h('h2', null, `继续：${continueEpisode.title}`),
                    h('p', { className: 'rf-muted' }, `${stageSummary(continueEpisode.summary)} · ${continueEpisode.summary?.lines ?? 0} 句 · ${continueEpisode.summary?.shots ?? 0} 个镜头`)),
                  h('button', { className: 'rf-button', type: 'button', 'data-primary': 'true', onClick: () => open(continueEpisode.id) }, '继续制作 →')),
                h('p', { className: 'rf-muted' }, `最近修改 ${ago(continueEpisode.updatedAt)}`)) : null,
              h('div', { className: 'rf-grid' }, episodes.map((episode) => h('button', {
                key: episode.id,
                className: 'rf-episode',
                type: 'button',
                'data-continue': continueEpisode && episode.id === continueEpisode.id ? 'true' : 'false',
                onClick: () => open(episode.id),
              },
              h('span', { className: 'rf-episode-head' },
                h('strong', null, `${episode.title}`),
                h(Chip, { tone: episode.summary?.issues > 0 ? 'red' : episode.summary?.ready ? 'green' : 'blue' },
                  episode.summary?.issues > 0 ? `${episode.summary.issues} 个问题` : episode.summary?.ready ? '可出片' : STAGE_LABEL[episode.summary?.stage] ?? '制作中')),
              h('span', { className: 'rf-episode-meta' },
                h('span', null, `${episode.summary?.chapters ?? 0} 章`),
                h('span', null, `${episode.summary?.lines ?? 0} 句`),
                h('span', null, `${episode.summary?.shots ?? 0} 镜`),
                h('span', null, ago(episode.updatedAt))),
              h('span', { className: 'rf-muted' }, stageSummary(episode.summary)))))),
      );
    }

    /* ---------------------------------------------------------------- 制片台 */

    function StageRail({ stages, active, onSelect }) {
      return h('nav', { className: 'rf-stages', 'aria-label': '制作阶段' },
        (stages || []).map((stage) => h('button', {
          key: stage.id,
          type: 'button',
          className: 'rf-stage',
          'data-active': active === stage.id ? 'true' : 'false',
          'data-state': stage.state,
          onClick: () => onSelect(stage.id),
        },
        h('b', null, stage.label),
        h('small', null, stage.detail))));
    }

    function ScriptTab({ detail, plan, busy, onSave, onEditLine, editingLineId }) {
      const [text, setText] = React.useState(detail.script);
      const dirty = text !== detail.script;
      const factCheck = plan.factCheck || { rows: [], summary: null };
      const factSummary = factCheck.summary;
      const factByLine = {};
      for (const check of factCheck.rows || []) if (check.stableId) factByLine[check.stableId] = check;
      return h('div', { className: 'rf-split' },
        h('div', { className: 'rf-card' },
          h('div', { className: 'rf-actions', style: { justifyContent: 'space-between' } },
            h('h3', null, '口播稿'),
            h('div', { className: 'rf-actions' },
              h('span', { className: 'rf-muted' }, dirty ? '有未保存改动' : '已保存'),
              h('button', { className: 'rf-button', type: 'button', 'data-primary': 'true', disabled: busy || !dirty, onClick: () => onSave('Script', text) }, busy ? '保存中…' : '保存并检查'))),
          h('p', { className: 'rf-muted' }, '每章用 ### 标题，一行一句。句子前的 [id] 可写死编号；不写会按章节和文字自动生成。'),
          h('textarea', {
            className: 'rf-textarea',
            'data-code': 'true',
            style: { minHeight: 460 },
            value: text,
            spellCheck: false,
            onChange: (event) => setText(event.target.value),
          })),
        h('div', { className: 'rf-card' },
          h('div', { className: 'rf-actions', style: { justifyContent: 'space-between' } },
            h('h3', null, '句子'),
            factSummary && factSummary.numbered
              ? h(Chip, { tone: factTone(factSummary) }, factSummary.pass ? '事实已对齐' : '有数字待确认')
              : null),
          factSummary && factSummary.numbered
            ? h('p', { className: 'rf-muted' }, factSummaryText(factSummary))
            : null,
          plan.rows.length === 0
            ? h('p', { className: 'rf-muted' }, '保存后会在这里看到句子、稳定 ID 和数字标记。')
            : h('div', null, plan.chapters.map((chapter) => h('div', { key: chapter.index, style: { marginBottom: 12 } },
              h('div', { className: 'rf-actions', style: { justifyContent: 'space-between' } },
                h('b', null, `${String(chapter.index + 1).padStart(2, '0')} ${chapter.name}`),
                h('span', { className: 'rf-muted' }, `${chapter.lines} 句 · ${chapter.chars} 字`)),
              plan.rows.filter((row) => row.chapterIndex === chapter.index).map((row) => {
                const fact = factByLine[row.stableId];
                return h('div', { className: 'rf-row', key: row.stableId, 'data-editing': editingLineId === row.stableId ? 'true' : 'false' },
                  h('code', null, row.stableId),
                  h('div', null,
                    h('p', null, row.sub),
                    row.text !== row.sub ? h('p', { className: 'rf-row-sub' }, `朗读：${row.text}`) : null,
                    fact
                      ? (fact.hasNumber
                        ? h('p', { className: 'rf-row-sub', style: { display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' } },
                          h(FactBadge, { status: fact.status }),
                          h('span', null, fact.explanation))
                        : null)
                      : row.hasNumber ? h('p', { className: 'rf-row-sub' }, '含数字，需核对来源') : null,
                    onEditLine
                      ? h('div', { className: 'rf-actions', style: { marginTop: 5 } },
                        h('button', {
                          className: 'rf-button', type: 'button', 'data-edit-line': row.stableId,
                          onClick: () => onEditLine(row.stableId, null),
                        }, '改稿与节奏'))
                      : null));
              }))))));
    }

    function safeJson(text, fallback) {
      try { return JSON.parse(text); } catch { return fallback; }
    }

    function toBase64(buffer) {
      const bytes = new Uint8Array(buffer);
      let binary = '';
      const chunk = 0x8000;
      for (let offset = 0; offset < bytes.length; offset += chunk) {
        binary += String.fromCharCode.apply(null, bytes.subarray(offset, offset + chunk));
      }
      return btoa(binary);
    }

    /* sentence edit helpers: pure, no React or DOM. */

    // Same number rule as the script parser: digits, or a Chinese quantity with
    // a unit. The edit panel uses it to decide whether number controls apply.
    // The editor is a local draft until the creator stages it. These helpers
    // keep every rule pure so the panel never has to write a candidate just to
    // know what "unchanged" means.
    const EDIT_NUMBER_EFFECTS = { roll: '滚动入数', pop: '直接弹出' };
    const EDIT_OFF_LIMIT = 30;
    const EDIT_NUMBER_DELAY_MAX = 30;
    const EDIT_NUMBER_DELAY_DEFAULT = 0.18;
    const EDIT_TEXT_LIMIT = 2000;

    /** Number timing belongs to a shot, not to whichever text is typed. */
    function editShotHasNumber(shot) {
      return Boolean(shot)
        && shot.number !== null
        && shot.number !== undefined
        && String(shot.number).trim() !== '';
    }

    function editPlanRows(plan) {
      return Array.isArray(plan && plan.rows) ? plan.rows : [];
    }

    function editPlanShots(plan) {
      return Array.isArray(plan && plan.shots) ? plan.shots : [];
    }

    function editFindRow(plan, lineId) {
      return editPlanRows(plan).find((row) => row.stableId === lineId) || null;
    }

    function editExcerpt(text, limit = 28) {
      const value = String(text ?? '').replace(/\s+/gu, ' ').trim();
      return value.length > limit ? `${value.slice(0, limit)}…` : value;
    }

    function editLineLabel(plan, lineId) {
      const rows = editPlanRows(plan);
      const row = rows.find((item) => item.stableId === lineId);
      if (!row) return '这一句已不在当前稿件';
      const chapterIndex = Number.isInteger(row.chapterIndex) ? row.chapterIndex : 0;
      const inChapter = rows.filter((item) => item.chapterIndex === chapterIndex);
      const position = inChapter.findIndex((item) => item.stableId === lineId) + 1;
      const chapter = Array.isArray(plan && plan.chapters)
        ? plan.chapters.find((item) => item.index === chapterIndex)
        : null;
      const name = chapter && chapter.name ? `「${chapter.name}」` : '';
      return `第 ${String(chapterIndex + 1).padStart(2, '0')} 章${name} · 第 ${position} 句`;
    }

    /** Shots that begin at this sentence; these are the ones an edit may nudge. */
    function editShotsForLine(plan, lineId) {
      return editPlanShots(plan).filter((shot) => shot.line === lineId);
    }

    function editShot(plan, shotIndex) {
      if (shotIndex === null || shotIndex === undefined) return null;
      return editPlanShots(plan).find((shot) => Number(shot.index) === Number(shotIndex)) || null;
    }

    /** The shot to open: an explicit entry wins, otherwise the line's first. */
    function editShotForLine(plan, lineId, shotIndex) {
      const shots = editShotsForLine(plan, lineId);
      if (!shots.length) return null;
      if (shotIndex === null || shotIndex === undefined) return shots[0];
      return shots.find((shot) => Number(shot.index) === Number(shotIndex)) || shots[0];
    }

    /** The first shot of a chapter keeps its in-point; only later shots move. */
    function editShotFixed(plan, shotIndex) {
      const shot = editShot(plan, shotIndex);
      if (!shot) return false;
      const row = editFindRow(plan, shot.line);
      if (!row) return false;
      const first = editPlanShots(plan).find((item) => {
        const owner = editFindRow(plan, item.line);
        return Boolean(owner) && owner.chapterIndex === row.chapterIndex;
      });
      return Boolean(first) && Number(first.index) === Number(shot.index);
    }

    function editShotValue(value) {
      if (value === '' || value === null || value === undefined) return null;
      const number = Number(value);
      return Number.isFinite(number) ? number : null;
    }

    function editNumber(value, fallback) {
      if (value === '' || value === null || value === undefined) return fallback;
      const number = Number(value);
      return Number.isFinite(number) ? number : fallback;
    }

    /** The stored timing of one shot, using the same defaults as the engine. */
    function editShotTiming(shot) {
      return {
        shotIndex: shot ? Number(shot.index) : null,
        off: editNumber(shot && shot.off, 0),
        numberDelay: editNumber(shot && shot.numberDelay, EDIT_NUMBER_DELAY_DEFAULT),
        numberEffect: shot && shot.numberEffect === 'pop' ? 'pop' : 'roll',
        hasNumber: editShotHasNumber(shot),
      };
    }

    /**
     * Timing to show for a shot. A staged candidate wins for the shot it
     * belongs to; every other shot reads its own stored values so switching
     * shots never resets a non-default in-point or effect.
     */
    function editTimingFor(plan, lineId, shotIndex, candidate = null) {
      const shot = editShotValue(shotIndex) === null ? null : editShotForLine(plan, lineId, shotIndex);
      const timing = editShotTiming(shot);
      if (!shot || !candidate || candidate.shotIndex === null || candidate.shotIndex === undefined) return timing;
      if (Number(candidate.shotIndex) !== Number(shot.index)) return timing;
      const after = candidate.after || {};
      return {
        ...timing,
        off: editNumber(after.off, timing.off),
        numberDelay: editNumber(after.numberDelay, timing.numberDelay),
        numberEffect: after.numberEffect === 'pop' ? 'pop' : 'roll',
      };
    }

    function editFormFromCandidate(candidate) {
      const after = (candidate && candidate.after) || {};
      return {
        text: typeof after.text === 'string' ? after.text : '',
        shotIndex: candidate && candidate.shotIndex !== undefined ? candidate.shotIndex : null,
        off: editNumber(after.off, 0),
        numberDelay: editNumber(after.numberDelay, EDIT_NUMBER_DELAY_DEFAULT),
        numberEffect: after.numberEffect === 'pop' ? 'pop' : 'roll',
        voiceData: '',
        voiceName: '',
      };
    }

    /** Switch the selected shot without touching the text or a chosen WAV. */
    function editFormForShot({ form, plan, lineId, shotIndex, candidate = null }) {
      const timing = editTimingFor(plan, lineId, shotIndex, candidate);
      return {
        ...form,
        shotIndex: timing.shotIndex,
        off: timing.off,
        numberDelay: timing.numberDelay,
        numberEffect: timing.numberEffect,
      };
    }

    /**
     * The comparison point for a local draft. `text` is what the panel opened
     * with; timing follows the selected shot and the staged candidate, if any.
     */
    function editBaselineFor({ plan, lineId, shotIndex, text, candidate = null }) {
      const timing = editTimingFor(plan, lineId, shotIndex, candidate);
      const baseText = typeof text === 'string'
        ? text
        : String((editFindRow(plan, lineId) || {}).raw ?? (editFindRow(plan, lineId) || {}).text ?? '');
      return { text: baseText, ...timing };
    }

    /**
     * Open the panel without writing anything. A stored candidate is shown as
     * a candidate; otherwise the script's own line becomes a local draft.
     */
    function editOpenState(data, plan, target) {
      const existing = (data && data.candidate) || null;
      const undo = (data && data.undo) || null;
      const row = editFindRow(plan, target.lineId);
      if (!row) {
        return { mode: 'error', error: '这一句已不在当前稿件，请刷新后再改。', candidate: null, undo, form: null, baseline: null };
      }
      if (existing && !editCandidateMatches(existing, target)) {
        return { mode: 'conflict', candidate: existing, undo, form: null, baseline: null };
      }
      if (existing) {
        // A stored candidate is authoritative: reopening it must not look
        // dirty just because the creator entered from another shot. A local
        // draft, by contrast, honours the shot entry below.
        const shotIndex = existing.shotIndex === null || existing.shotIndex === undefined ? null : existing.shotIndex;
        const timing = editTimingFor(plan, target.lineId, shotIndex, existing);
        const form = {
          ...editFormFromCandidate(existing),
          shotIndex: timing.shotIndex,
          off: timing.off,
          numberDelay: timing.numberDelay,
          numberEffect: timing.numberEffect,
        };
        return {
          mode: 'ready', candidate: existing, undo, form,
          baseline: editBaselineFor({ plan, lineId: target.lineId, shotIndex: timing.shotIndex, text: form.text, candidate: existing }),
        };
      }
      const shotIndex = target.shotIndex === null || target.shotIndex === undefined
        ? (editShotsForLine(plan, target.lineId)[0] || {}).index
        : target.shotIndex;
      const timing = editTimingFor(plan, target.lineId, shotIndex, null);
      const form = {
        text: String(row.raw ?? row.text ?? ''),
        shotIndex: timing.shotIndex,
        off: timing.off,
        numberDelay: timing.numberDelay,
        numberEffect: timing.numberEffect,
        voiceData: '',
        voiceName: '',
      };
      return {
        mode: 'ready', candidate: null, undo, form,
        baseline: editBaselineFor({ plan, lineId: target.lineId, shotIndex: timing.shotIndex, text: form.text }),
      };
    }

    /** The only gateway read on open; the panel deliberately stages nothing. */
    async function editLoadOpen(api, episodeId, plan, target) {
      const data = await api('editState', { id: episodeId });
      return editOpenState(data, plan, target);
    }

    /** True when the form differs from the values it was opened or staged with. */
    function editDraftDirty(form, baseline) {
      if (!form || !baseline) return false;
      if (String(form.text ?? '').trim() !== String(baseline.text ?? '').trim()) return true;
      if (editShotValue(form.shotIndex) === null || editShotValue(baseline.shotIndex) === null) return false;
      if (editNumber(form.off, 0) !== editNumber(baseline.off, 0)) return true;
      if (!baseline.hasNumber) return false;
      return editNumber(form.numberDelay, EDIT_NUMBER_DELAY_DEFAULT) !== editNumber(baseline.numberDelay, EDIT_NUMBER_DELAY_DEFAULT)
        || (form.numberEffect === 'pop' ? 'pop' : 'roll') !== (baseline.numberEffect === 'pop' ? 'pop' : 'roll');
    }

    /** A staged candidate is the comparison point while it is still current. */
    function editDirty(form, candidate) {
      if (!form || !candidate) return false;
      const after = candidate.after || {};
      return String(form.text ?? '').trim() !== String(after.text ?? '').trim()
        || editShotValue(form.shotIndex) !== editShotValue(candidate.shotIndex)
        || editNumber(form.off, 0) !== editNumber(after.off, 0)
        || editNumber(form.numberDelay, EDIT_NUMBER_DELAY_DEFAULT) !== editNumber(after.numberDelay, EDIT_NUMBER_DELAY_DEFAULT)
        || (form.numberEffect === 'pop' ? 'pop' : 'roll') !== (after.numberEffect === 'pop' ? 'pop' : 'roll');
    }

    /** Dirty means "not yet staged": compare to the candidate or the draft. */
    function editFormDirty(form, candidate, baseline) {
      return candidate ? editDirty(form, candidate) : editDraftDirty(form, baseline);
    }

    /**
     * Whether staging would actually change the episode. Picking another shot
     * without touching its text, in-point, number timing or WAV is only a
     * selection change; it must not replace the current candidate with a no-op.
     */
    function editFormChange(form, candidate, plan, lineId) {
      if (!form) return false;
      const row = editFindRow(plan, lineId) || {};
      if (!candidate) {
        return editDraftDirty(form, editBaselineFor({
          plan, lineId, shotIndex: form.shotIndex, text: String(row.raw ?? row.text ?? ''),
        }));
      }
      const sameShot = editShotValue(form.shotIndex) === editShotValue(candidate.shotIndex);
      return editDraftDirty(form, editBaselineFor({
        plan,
        lineId,
        shotIndex: form.shotIndex,
        text: String((candidate.after && candidate.after.text) ?? ''),
        candidate: sameShot ? candidate : null,
      }));
    }

    /**
     * The host's question when an in-app route would destroy this page.
     *
     * Only unstaged input counts: a changed sentence, timing, animation or a
     * chosen-but-unstaged WAV. Picking another shot is a selection and must
     * not stop the creator from leaving, and a staged candidate is already
     * persisted, so it is never described as lost.
     */
    function editLeaveGuardNotice({ editTarget = null, editUnsaved = false } = {}) {
      if (!editTarget || !editUnsaved) return null;
      return {
        title: '改稿面板里还有没暂存的输入',
        detail: '离开会丢掉刚改的字、时间、动画，或只挂上还没暂存的录音；已经暂存的候选和已采纳内容会保留。',
        hint: '想保存这些输入，请先选择「继续编辑」，在改稿面板点「只暂存」后再离开。',
        keepLabel: '继续编辑',
        leaveLabel: '放弃未暂存修改并离开',
      };
    }

    /**
     * Register the page's leave guard and return its release. The handler
     * reads the latest ref, so a render cannot leave an older closure in
     * charge; calling the release twice is harmless.
     */
    function editAttachLeaveGuard(leaveGuard, stateRef) {
      if (!leaveGuard || typeof leaveGuard.register !== 'function' || !stateRef) return () => {};
      return leaveGuard.register(() => editLeaveGuardNotice(stateRef.current || {}));
    }

    /**
     * One sentence, one line. Empty or multi-line input is a script change, not
     * a sentence edit, so it is rejected here instead of being sent silently.
     */
    function editTextError(text) {
      const value = String(text ?? '');
      if (!value.trim()) return '这一句不能为空；要删整句请回到稿件里调整章节。';
      if (/[\r\n]/u.test(value)) return '一次只改一句：这里不要换行，多句请到稿件编辑里拆。';
      if (/^\[[\p{L}\p{N}_-]+\]\s+/u.test(value.trim())) return '正文不要带 [编号]；稳定 ID 由系统维护。';
      if ([...value.trim()].length > EDIT_TEXT_LIMIT) return `单句超过 ${EDIT_TEXT_LIMIT} 字；请拆成多句后再改。`;
      return '';
    }

    function editValidate(form, { plan, lineId }) {
      const errors = {};
      const text = String((form && form.text) ?? '');
      const textError = editTextError(text);
      if (textError) errors.text = textError;

      const shotIndex = editShotValue(form && form.shotIndex);
      const shot = editShot(plan, shotIndex);
      if (shotIndex !== null && !shot) {
        errors.shot = '这个镜头已不在当前分镜里，请刷新后再选。';
      } else if (shot && shot.line !== lineId) {
        errors.shot = '只能调整从这一句开始的镜头。';
      }

      const fixed = editShotFixed(plan, shotIndex);
      const off = editNumber(form && form.off, 0);
      if (shotIndex === null && off !== 0) {
        errors.off = '没有绑定镜头时不能调入点；请先选一个从这句开始的镜头。';
      } else if (!fixed && (off < -EDIT_OFF_LIMIT || off > EDIT_OFF_LIMIT)) {
        errors.off = `入点偏移要在 -${EDIT_OFF_LIMIT} 到 ${EDIT_OFF_LIMIT} 秒之间。`;
      }

      const hasNumber = editShotHasNumber(shot);
      if (hasNumber) {
        const delay = editNumber(form && form.numberDelay, EDIT_NUMBER_DELAY_DEFAULT);
        if (delay < 0 || delay > EDIT_NUMBER_DELAY_MAX) {
          errors.numberDelay = `数字入场要在 0 到 ${EDIT_NUMBER_DELAY_MAX} 秒之间。`;
        }
        const effect = (form && form.numberEffect) === 'pop' ? 'pop' : 'roll';
        if (!(effect in EDIT_NUMBER_EFFECTS)) errors.numberEffect = '请选择滚动入数或直接弹出。';
      }
      return { ok: Object.keys(errors).length === 0, errors, hasNumber, fixed, shot };
    }

    /** Keep a staged in-point when restaging the same shot, even if untouched. */
    function editIncludeOff(form, candidate, offTouched) {
      if (offTouched) return true;
      if (!candidate) return false;
      const formShot = editShotValue(form && form.shotIndex);
      const candidateShot = editShotValue(candidate.shotIndex);
      return formShot !== null && candidateShot !== null && formShot === candidateShot;
    }

    /**
     * The exact `stageEdit` request; optional fields are omitted, never
     * zero-filled. `previousCandidateId` lets the gateway keep the candidate's
     * WAV when the text did not change; `reuseVoiceFrom` is only sent for that
     * safe case.
     */
    function editStagePayload({ id, expectedRevision, lineId, form, plan, includeOff = true, previousCandidate = null }) {
      const text = String((form && form.text) ?? '').trim();
      const payload = {
        id,
        expectedRevision,
        lineId,
        text,
        previousCandidateId: (previousCandidate && previousCandidate.id) || null,
      };
      const shotIndex = editShotValue(form && form.shotIndex);
      const shot = editShot(plan, shotIndex);
      if (shotIndex !== null) payload.shotIndex = shotIndex;
      if (includeOff && shot && !editShotFixed(plan, shotIndex)) {
        payload.off = editNumber(form && form.off, 0);
      }
      if (editShotHasNumber(shot)) {
        payload.numberDelay = editNumber(form && form.numberDelay, EDIT_NUMBER_DELAY_DEFAULT);
        payload.numberEffect = (form && form.numberEffect) === 'pop' ? 'pop' : 'roll';
      }
      if (form && form.voiceData) {
        payload.voiceData = form.voiceData;
      } else if (previousCandidate && previousCandidate.impact && previousCandidate.impact.voice === 'replaced'
        && String(previousCandidate.after && previousCandidate.after.text) === text) {
        payload.reuseVoiceFrom = previousCandidate.id;
      }
      return payload;
    }

    function editFresh(candidate, revision) {
      if (!candidate) return false;
      const base = Number(candidate.baseRevision);
      const current = Number(revision);
      return Number.isFinite(base) && Number.isFinite(current) && base === current;
    }

    /**
     * A candidate can be committed only when it is current, based on a real
     * change, previewed and not shadowed by unstaged input. The gateway also
     * requires a preview, so the button must not promise otherwise.
     */
    function editCanApply(candidate, revision, { dirty = false, busy = false, runningPreview = false } = {}) {
      return editFresh(candidate, revision)
        && Boolean(candidate.preview)
        && !editCandidateNoop(candidate)
        && !dirty
        && !busy
        && !runningPreview;
    }

    /** Preview is available once there is a change or a current candidate. */
    function editCanPreview(candidate, revision, { dirty = false, busy = false, runningPreview = false, valid = true } = {}) {
      if (!valid || busy || runningPreview) return false;
      if (candidate && !editFresh(candidate, revision)) return false;
      return Boolean(dirty || (candidate && !editCandidateNoop(candidate)));
    }

    /** Staging is a user action; opening the panel never creates a candidate. */
    function editCanStage(candidate, revision, { dirty = false, busy = false, runningPreview = false } = {}) {
      if (!dirty || busy || runningPreview) return false;
      return !(candidate && !editFresh(candidate, revision));
    }

    function editUndoAvailable(undo, candidate, revision) {
      if (!undo || candidate) return false;
      if (revision === undefined || revision === null) return true;
      return Number(undo.revision) === Number(revision);
    }

    /**
     * The revision this panel can trust. An apply/undo response names the
     * number the server actually wrote, so it must win while the page's
     * refreshed detail is still one render behind.
     */
    function editLiveRevision(propRevision, confirmedRevision) {
      const prop = propRevision === null || propRevision === undefined || propRevision === ''
        ? NaN : Number(propRevision);
      const confirmed = confirmedRevision === null || confirmedRevision === undefined || confirmedRevision === ''
        ? NaN : Number(confirmedRevision);
      if (Number.isFinite(confirmed) && (!Number.isFinite(prop) || confirmed > prop)) return confirmed;
      return Number.isFinite(prop) ? prop : null;
    }

    /**
     * Undo is expired only for a real revision mismatch. While the apply is
     * still refreshing, say "更新中" rather than publishing a stale undo as
     * expired; a staged candidate elsewhere also blocks undo explicitly.
     */
    function editUndoView({ undo, revision, candidate = null, updating = false }) {
      const current = editLiveRevision(revision, null);
      const matches = Boolean(undo) && Number.isFinite(Number(undo.revision))
        && Number(undo.revision) === current;
      if (updating) return { fresh: false, disabled: true, label: '更新中…', hint: '' };
      if (!matches) {
        return {
          fresh: false, disabled: true, label: '撤回已失效',
          hint: `撤回已失效：当前版本 r${current ?? '?'} 已和上一处采纳时不同。`,
        };
      }
      if (candidate) {
        return {
          fresh: false, disabled: true, label: '先处理当前候选',
          hint: '先处理当前候选，再撤回上一处改稿。',
        };
      }
      return { fresh: true, disabled: false, label: '撤回上一处改稿', hint: '' };
    }

    /** A candidate whose stored after-state equals its before-state adds no value. */
    function editCandidateNoop(candidate) {
      if (!candidate) return false;
      const before = candidate.before || {};
      const after = candidate.after || {};
      return String(before.text ?? '') === String(after.text ?? '')
        && Number(before.off ?? 0) === Number(after.off ?? 0)
        && Number(before.numberDelay ?? 0.18) === Number(after.numberDelay ?? 0.18)
        && (before.numberEffect === 'pop' ? 'pop' : 'roll') === (after.numberEffect === 'pop' ? 'pop' : 'roll')
        && (candidate.impact && candidate.impact.voice) !== 'replaced';
    }

    /**
     * Split text on user-perceived characters. Diffing UTF-16 code units would
     * cut surrogate pairs and report broken emoji; Intl.Segmenter also keeps
     * joined emoji and combining marks whole.
     */
    function editTextUnits(text) {
      const value = String(text ?? '');
      if (!value) return [];
      if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
        const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
        return Array.from(segmenter.segment(value), (part) => part.segment);
      }
      return Array.from(value);
    }

    /** Character-level prefix/suffix diff, enough for one sentence without noise. */
    function editTextDiff(before, after) {
      const leftText = String(before ?? '');
      const rightText = String(after ?? '');
      if (leftText === rightText) {
        return { same: true, prefix: leftText, removed: '', added: '', suffix: '' };
      }
      const left = editTextUnits(leftText);
      const right = editTextUnits(rightText);
      let prefix = 0;
      while (prefix < left.length && prefix < right.length && left[prefix] === right[prefix]) prefix += 1;
      let suffix = 0;
      while (
        suffix < left.length - prefix
        && suffix < right.length - prefix
        && left[left.length - 1 - suffix] === right[right.length - 1 - suffix]
      ) suffix += 1;
      return {
        same: false,
        prefix: left.slice(0, prefix).join(''),
        removed: left.slice(prefix, left.length - suffix).join(''),
        added: right.slice(prefix, right.length - suffix).join(''),
        suffix: left.slice(left.length - suffix).join(''),
      };
    }

    /**
     * Rendering segments for each side. The before side can only mark removed
     * text and the after side can only mark added text, so either line always
     * reassembles to its own stored sentence exactly.
     */
    function editDiffSides(before, after) {
      const beforeText = String(before ?? '');
      const afterText = String(after ?? '');
      const diff = editTextDiff(beforeText, afterText);
      if (diff.same) {
        return {
          diff,
          before: beforeText ? [{ text: beforeText, changed: false }] : [],
          after: afterText ? [{ text: afterText, changed: false }] : [],
        };
      }
      const keep = (text, changed) => (text ? [{ text, changed }] : []);
      return {
        diff,
        before: [
          ...keep(diff.prefix, false),
          ...keep(diff.removed, true),
          ...keep(diff.suffix, false),
        ],
        after: [
          ...keep(diff.prefix, false),
          ...keep(diff.added, true),
          ...keep(diff.suffix, false),
        ],
      };
    }

    /**
     * Creator-facing summary of what actually changed. An empty field list only
     * means timing fields did not change; it must never claim the text is the
     * same when the sentence was edited.
     */
    function editChangeSummary(candidate, diff, fieldChanges = []) {
      if (!candidate) return '';
      const textChanged = Boolean(diff && !diff.same);
      const fieldsChanged = Array.isArray(fieldChanges) && fieldChanges.length > 0;
      const voiceReplaced = Boolean(candidate.impact && candidate.impact.voice === 'replaced');
      let summary;
      if (!textChanged && !fieldsChanged) {
        summary = voiceReplaced
          ? '文字、镜头入点和数字设置未变；只换了配音 WAV。'
          : '文字、镜头入点和数字设置与改前相同。';
        return summary;
      }
      if (textChanged) summary = '文字已改；';
      else summary = '文字未变；';
      summary += fieldsChanged ? '镜头或数字设置见下。' : '镜头入点和数字设置不变。';
      if (voiceReplaced) summary += '配音会换新 WAV。';
      return summary;
    }

    /**
     * A candidate's base revision is its label, not an adoption record. When
     * base and current match there was no version bump, so never render the
     * misleading "r5 → r5".
     */
    function editRevisionStatus(candidate, revision) {
      if (!candidate) return { key: 'none', label: '' };
      const base = Number(candidate.baseRevision);
      const baseLabel = Number.isFinite(base) ? `r${base}` : '未知版本';
      const current = revision === null || revision === undefined || revision === ''
        ? NaN : Number(revision);
      if (!Number.isFinite(current) || !Number.isFinite(base)) {
        return { key: 'unknown', label: `基于 ${baseLabel} · 待采纳` };
      }
      if (base === current) return { key: 'pending', label: `基于 r${base} · 待采纳` };
      return { key: 'stale', label: `基于 r${base} · 当前 r${current} · 已过期` };
    }

    function editSeconds(value) {
      const number = Number(value ?? 0);
      return `${number > 0 ? '+' : ''}${number.toFixed(2)} 秒`;
    }

    function editFieldChanges(candidate, { hasNumber = false } = {}) {
      if (!candidate) return [];
      const before = candidate.before || {};
      const after = candidate.after || {};
      const rows = [];
      if (Number(before.off ?? 0) !== Number(after.off ?? 0)) {
        rows.push({ key: 'off', label: '镜头入点', before: editSeconds(before.off), after: editSeconds(after.off) });
      }
      if (hasNumber && Number(before.numberDelay ?? 0.18) !== Number(after.numberDelay ?? 0.18)) {
        rows.push({
          key: 'numberDelay',
          label: '数字入场',
          before: `${Number(before.numberDelay ?? 0.18).toFixed(2)} 秒`,
          after: `${Number(after.numberDelay ?? 0.18).toFixed(2)} 秒`,
        });
      }
      if (hasNumber && (before.numberEffect === 'pop' ? 'pop' : 'roll') !== (after.numberEffect === 'pop' ? 'pop' : 'roll')) {
        rows.push({
          key: 'numberEffect',
          label: '数字效果',
          before: EDIT_NUMBER_EFFECTS[before.numberEffect] || EDIT_NUMBER_EFFECTS.roll,
          after: EDIT_NUMBER_EFFECTS[after.numberEffect] || EDIT_NUMBER_EFFECTS.roll,
        });
      }
      return rows;
    }

    /**
     * Impact is shown as facts from the backend; missing estimates stay "未知".
     * `candidate` and `plan` let the copy tell a pure voice swap from a text
     * change and decide whether any chapter actually follows this one, so the
     * panel never claims new subtitles or a later-chapter shift it cannot see.
     */
    function editImpactRows(impact, candidate = null, plan = null) {
      if (!impact) return [];
      const rows = [];
      const voice = impact.voice;
      if (voice === 'missing') rows.push({ key: 'voice', label: '声音', value: '缺配音 · 本地预览用静音占位', tone: 'orange' });
      else if (voice === 'replaced') rows.push({ key: 'voice', label: '声音', value: '已换新 WAV · 预览使用新录音，采纳后替换原声（请核对）', tone: 'orange' });
      else rows.push({ key: 'voice', label: '声音', value: '沿用现有配音', tone: 'green' });

      const beforeText = candidate && candidate.before ? candidate.before.text : undefined;
      const afterText = candidate && candidate.after ? candidate.after.text : undefined;
      const textKnown = beforeText !== undefined && afterText !== undefined;
      const textChanged = textKnown && String(beforeText) !== String(afterText);
      // Without the candidate, fall back to the backend flag; with it, the
      // actual text wins so a timing-only edit never reads as a rewrite.
      const subtitleChanged = textKnown ? textChanged : Boolean(impact.subtitle);
      const rawDelta = impact.deltaSec;
      const deltaKnown = rawDelta !== null && rawDelta !== undefined && Number.isFinite(Number(rawDelta));
      const delta = deltaKnown ? Number(rawDelta) : null;
      let subtitleValue = '文字不变';
      if (subtitleChanged) subtitleValue = '会随新文字更新';
      else if (textKnown && !textChanged && voice === 'replaced') {
        subtitleValue = delta === 0 ? '文字不变；时间不变' : '文字不变；时间按新录音调整';
      }
      rows.push({ key: 'subtitle', label: '字幕', value: subtitleValue, tone: subtitleChanged ? 'blue' : null });
      const shots = Array.isArray(impact.shots) ? impact.shots.filter((item) => Number.isFinite(Number(item))) : [];
      rows.push({
        key: 'shots',
        label: '镜头',
        value: shots.length ? `${shots.length} 镜时间调整（#${shots.map((item) => Number(item)).join('、#')}）` : '时间不变',
        tone: shots.length ? 'blue' : null,
      });
      const reuse = Array.isArray(impact.reuseChapters)
        ? impact.reuseChapters.map((item) => String(item).trim()).filter(Boolean)
        : [];
      const chapters = Array.isArray(plan && plan.chapters) ? plan.chapters : [];
      const chapterIndex = candidate && Number.isFinite(Number(candidate.chapterIndex))
        ? Number(candidate.chapterIndex) : null;
      const laterKnown = chapterIndex !== null && chapters.length > 0;
      const hasLater = laterKnown && chapters.some((chapter) => Number(chapter.index) > chapterIndex);
      const isLast = laterKnown && !hasLater;
      let timing = '';
      if (delta === null) {
        // An unknown duration cannot promise an amount; say so and stop.
        if (!isLast) timing = '缺配音，后续章节时间暂无法估算';
      } else if (delta === 0) {
        timing = hasLater ? '后续章节时间不变' : '总时长不变';
      } else if (!isLast) {
        timing = `后续章节预计${delta < 0 ? '提前' : '推迟'} ${Math.abs(delta).toFixed(2)} 秒`;
      }
      const reuseText = reuse.length
        ? `预计可复用（${reuse.join('、')}），出片时核对缓存`
        : '没有可复用章节';
      rows.push({
        key: 'reuse',
        label: '未改章节',
        value: timing ? `${reuseText}；${timing}` : reuseText,
        tone: delta === 0 ? 'green' : 'orange',
      });
      if (!deltaKnown) {
        rows.push({ key: 'delta', label: '总时长', value: '未知（缺配音时无法估算）', tone: 'orange' });
      } else {
        rows.push({ key: 'delta', label: '总时长', value: editSeconds(delta), tone: delta === 0 ? null : 'blue' });
      }
      rows.push({
        key: 'number',
        label: '数字',
        value: impact.numberReview ? '这句涉及数字，请重新核对来源（不要假定数值已改）' : '无变化',
        tone: impact.numberReview ? 'orange' : null,
      });
      return rows;
    }

    function editPreviewNotice(impact) {
      if (!impact) return '本地预览只在本机生成，不产生费用。';
      if (impact.voice === 'missing') {
        return '这句没有可用新配音：预览会用与原句等长的静音占位并清楚标注，不会用旧配音顶替。'
          + '本地预览不产生费用；可自行补录，云端配音费用待确认。';
      }
      if (impact.voice === 'replaced') {
        return '预览使用你这次选的新 WAV。本地预览不产生费用；可自行补录或重新生成配音，云端配音费用待确认。';
      }
      return '预览沿用现有配音。只在本机生成，不产生费用；如需补录或重配，云端配音费用待确认。';
    }

    function editApplyNotice(candidate) {
      const impact = (candidate && candidate.impact) || {};
      const beforeText = String((candidate && candidate.before && candidate.before.text) ?? '');
      const afterText = String((candidate && candidate.after && candidate.after.text) ?? '');
      let message = '改稿已采纳。';
      if (impact.voice === 'missing') {
        message += ' 这句还没有新配音，尚未补配；预览里的静音只是占位，旧配音不会顶替新句子。'
          + '可自行补录，云端配音费用待确认。';
      } else if (impact.voice === 'replaced') {
        message += ' 已随候选换上新 WAV；请确认它和新文字匹配，必要时重新生成配音（云端配音费用待确认）。';
      } else if (beforeText !== afterText) {
        message += ' 注意：影响里标为沿用现有配音，但文字已经改了；旧声不能代表新句子，可自行补录，云端配音费用待确认。';
      }
      if (impact.numberReview) message += ' 这句涉及数字，出片前请重新核对来源，不要假定数值已改。';
      return message;
    }

    function editFileError(file) {
      if (!file) return '没有选择文件。';
      if (!/\.wav$/iu.test(String(file.name || ''))) return '请选择 .wav 文件；这句只接受 24kHz 单声道 16bit WAV。';
      const size = Number(file.size);
      if (!Number.isFinite(size) || size <= 0) return '文件是空的，换一个 WAV。';
      if (size > 20 * 1024 * 1024) return 'WAV 超过 20 MB，请先压缩到 20 MB 以内。';
      return '';
    }

    function editClipUrl(response) {
      if (!response || typeof response.data !== 'string' || !response.data) return '';
      const mediaType = typeof response.mediaType === 'string' && response.mediaType ? response.mediaType : 'audio/wav';
      return `data:${mediaType};base64,${response.data}`;
    }

    function editRunActive(run) {
      return Boolean(run) && ['queued', 'running', 'cancelling'].includes(run.status);
    }

    function editRunLabel(run) {
      if (!run) return '';
      if (run.status === 'failed') return '预览失败';
      if (run.status === 'succeeded') return '预览已生成';
      if (run.status === 'cancelled') return '预览已取消';
      return run.phase ? `预览中 · ${run.phase}` : '正在生成预览…';
    }

    function editCandidateMatches(candidate, target) {
      return Boolean(candidate && target && candidate.lineId === target.lineId);
    }

    /**
     * Reconnect after a host remount: the editor's local run handle is gone,
     * but the render keeps running in the pack. Choose the current episode's
     * own active edit-preview, and only when the staged candidate it belongs
     * to is still the one in editState at the same revision. Never starts one.
     */
    function editResumeFor({ runs, state, episodeId, revision }) {
      const candidate = state && state.candidate;
      if (!candidate || !candidate.lineId) return null;
      if (revision !== undefined && revision !== null
        && Number(candidate.baseRevision) !== Number(revision)) return null;
      const list = Array.isArray(runs) ? runs : [];
      const run = list
        .filter((item) => item && item.kind === 'edit-preview' && editRunActive(item)
          && (!episodeId || !item.episodeId || item.episodeId === episodeId))
        .sort((left, right) => String(right.createdAt || '').localeCompare(String(left.createdAt || '')))[0];
      return run ? { run: { ...run, candidateId: candidate.id }, candidate } : null;
    }

    function editUndoLabel(plan, undo) {
      if (!undo) return '';
      return `撤回上一处改稿（${editLineLabel(plan, undo.lineId)}）`;
    }

    /* short-lived reconnect intent for a preview the creator explicitly started */

    const EDIT_PREVIEW_REATTACH_KEY = 'lwb.review-film.edit-preview-reattach.v1';
    const EDIT_PREVIEW_REATTACH_TTL_MS = 30 * 60 * 1000;
    const EDIT_PREVIEW_REATTACH_ACK_MS = 3000;
    const EDIT_PREVIEW_REATTACH_ID_LIMIT = 160;

    /** The tab store, or null where a page has none (tests included). */
    function editPreviewReattachStorage() {
      try {
        return typeof globalThis === 'undefined' ? null : globalThis.sessionStorage;
      } catch {
        return null;
      }
    }

    function editPreviewReattachId(value) {
      const id = typeof value === 'string' ? value.trim() : '';
      return id && id.length <= EDIT_PREVIEW_REATTACH_ID_LIMIT && id !== '__proto__' ? id : '';
    }

    function editPreviewReattachShot(value) {
      if (value === null || value === undefined || value === '') return null;
      const shot = Number(value);
      return Number.isInteger(shot) && shot >= 0 ? shot : null;
    }

    /**
     * The only fields a remount needs to find the same preview again. The
     * sentence, draft, WAV and any file path stay out of browser storage; the
     * candidate id is enough to re-read them from the pack.
     */
    function editPreviewReattachRecord({ episodeId, revision, candidate, runId, at }) {
      const episode = editPreviewReattachId(episodeId);
      const candidateId = editPreviewReattachId(candidate && candidate.id);
      const lineId = editPreviewReattachId(candidate && candidate.lineId);
      const baseRevision = Number(revision);
      const run = editPreviewReattachId(runId);
      const started = Number(at);
      if (!episode || !candidateId || !lineId) return null;
      if (!Number.isInteger(baseRevision) || baseRevision < 0) return null;
      return {
        v: 1,
        episodeId: episode,
        candidateId,
        lineId,
        shotIndex: editPreviewReattachShot(candidate.shotIndex),
        baseRevision,
        runId: run || null,
        at: Number.isFinite(started) && started > 0 ? started : Date.now(),
      };
    }

    function editPreviewReattachWrite(storage, record) {
      if (!storage || typeof storage.setItem !== 'function' || !record) return false;
      try {
        storage.setItem(EDIT_PREVIEW_REATTACH_KEY, JSON.stringify(record));
        return true;
      } catch {
        return false;
      }
    }

    function editPreviewReattachRead(storage, now = Date.now()) {
      try {
        const raw = storage?.getItem?.(EDIT_PREVIEW_REATTACH_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        const episodeId = editPreviewReattachId(parsed && parsed.episodeId);
        const candidateId = editPreviewReattachId(parsed && parsed.candidateId);
        const lineId = editPreviewReattachId(parsed && parsed.lineId);
        const baseRevision = Number(parsed && parsed.baseRevision);
        const shotIndex = editPreviewReattachShot(parsed && parsed.shotIndex);
        const runId = editPreviewReattachId(parsed && parsed.runId);
        const at = Number(parsed && parsed.at);
        const valid = Boolean(parsed && parsed.v === 1 && episodeId && candidateId && lineId
          && Number.isInteger(baseRevision) && baseRevision >= 0
          && Number.isFinite(at) && at > 0 && at <= now + 5 * 60 * 1000
          && now - at <= EDIT_PREVIEW_REATTACH_TTL_MS);
        if (!valid) {
          if (typeof storage?.removeItem === 'function') storage.removeItem(EDIT_PREVIEW_REATTACH_KEY);
          return null;
        }
        return { v: 1, episodeId, candidateId, lineId, shotIndex, baseRevision, runId: runId || null, at };
      } catch {
        return null;
      }
    }

    function editPreviewReattachClear(storage) {
      if (!storage || typeof storage.removeItem !== 'function') return false;
      try {
        storage.removeItem(EDIT_PREVIEW_REATTACH_KEY);
        return true;
      } catch {
        return false;
      }
    }

    /**
     * A remount may land after the run has already succeeded. The marker is
     * written only by an explicit preview click, so an ordinary staged edit or
     * an old candidate in history never auto-expands here. The candidate and
     * revision must still be the current ones; an expired candidate is dropped.
     */
    function editPreviewReattachFor({ record, found, state, runs, episodeId, revision }) {
      if (!record || !episodeId) return null;
      if (record.episodeId !== episodeId) return null;
      const candidate = state && state.candidate;
      if (!candidate || candidate.id !== record.candidateId) return null;
      if (candidate.lineId !== record.lineId) return null;
      const current = Number(revision);
      if (!Number.isInteger(current) || current < 0) return null;
      if (Number(candidate.baseRevision) !== current || record.baseRevision !== current) return null;
      const list = Array.isArray(runs) ? runs : [];
      const recorded = record.runId
        ? list.find((item) => item && item.id === record.runId) || null
        : null;
      if (recorded && ['failed', 'cancelled'].includes(recorded.status)) return null;
      const run = recorded && editRunActive(recorded)
        ? recorded
        : found && found.run && (!record.runId || found.run.id === record.runId) ? found.run : null;
      if (candidate.preview) {
        return {
          candidate,
          run: null,
          lineId: candidate.lineId,
          shotIndex: editPreviewReattachShot(candidate.shotIndex),
        };
      }
      if (run) {
        return {
          candidate,
          run: { ...run, candidateId: candidate.id },
          lineId: candidate.lineId,
          shotIndex: editPreviewReattachShot(candidate.shotIndex),
        };
      }
      return null;
    }

    /* reviewable assistant suggestions and last-position memory: pure rules. */

    const EDIT_POSITION_STORAGE_KEY = 'lwb.review-film.edit-position.v1';
    const EDIT_POSITION_LIMIT = 64;

    /** The browser store, or null where a page has none (tests included). */
    function editPositionStorage() {
      try {
        return typeof globalThis === 'undefined' ? null : globalThis.localStorage;
      } catch {
        return null;
      }
    }

    /**
     * Only the episode, the revision it was saved at and the sentence/shot
     * position are kept. Draft text, WAVs, account ids and paths never are.
     */
    function editPositionRead(storage) {
      try {
        const raw = storage?.getItem?.(EDIT_POSITION_STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        const source = parsed && parsed.v === 1 && parsed.byEpisode
          && typeof parsed.byEpisode === 'object' && !Array.isArray(parsed.byEpisode)
          ? parsed.byEpisode : {};
        const byEpisode = Object.create(null);
        for (const [episodeId, row] of Object.entries(source)) {
          if (typeof episodeId !== 'string' || !episodeId || episodeId.length > 160 || episodeId === '__proto__') continue;
          if (!row || typeof row !== 'object') continue;
          const revision = Number(row.revision);
          const lineId = typeof row.lineId === 'string' ? row.lineId.trim() : '';
          const rawShot = row.shotIndex;
          const shotIndex = rawShot === null || rawShot === undefined || rawShot === ''
            ? null : Number(rawShot);
          if (!Number.isInteger(revision) || revision < 0) continue;
          if (!lineId || lineId.length > 160) continue;
          if (shotIndex !== null && (!Number.isInteger(shotIndex) || shotIndex < 0)) continue;
          byEpisode[episodeId] = { revision, lineId, shotIndex };
        }
        return { v: 1, byEpisode };
      } catch {
        return { v: 1, byEpisode: Object.create(null) };
      }
    }

    function editPositionFor(storage, episodeId) {
      if (typeof episodeId !== 'string' || !episodeId) return null;
      const row = editPositionRead(storage).byEpisode[episodeId];
      return row ? { episodeId, ...row } : null;
    }

    function editPositionRemember(storage, episodeId, position) {
      if (!storage || typeof storage.setItem !== 'function') return false;
      if (typeof episodeId !== 'string' || !episodeId || episodeId.length > 160 || episodeId === '__proto__') return false;
      const revision = Number(position && position.revision);
      const lineId = typeof position?.lineId === 'string' ? position.lineId.trim() : '';
      const rawShot = position?.shotIndex;
      const shotIndex = rawShot === null || rawShot === undefined || rawShot === ''
        ? null : Number(rawShot);
      if (!Number.isInteger(revision) || revision < 0) return false;
      if (!lineId || lineId.length > 160) return false;
      if (shotIndex !== null && (!Number.isInteger(shotIndex) || shotIndex < 0)) return false;
      const registry = editPositionRead(storage);
      const keys = Object.keys(registry.byEpisode);
      if (!Object.prototype.hasOwnProperty.call(registry.byEpisode, episodeId) && keys.length >= EDIT_POSITION_LIMIT) {
        delete registry.byEpisode[keys[0]];
      }
      registry.byEpisode[episodeId] = { revision, lineId, shotIndex };
      try {
        storage.setItem(EDIT_POSITION_STORAGE_KEY, JSON.stringify(registry));
        return true;
      } catch {
        return false;
      }
    }

    function editPositionForget(storage, episodeId) {
      if (!storage || typeof storage.setItem !== 'function' || typeof episodeId !== 'string') return false;
      const registry = editPositionRead(storage);
      if (!Object.prototype.hasOwnProperty.call(registry.byEpisode, episodeId)) return false;
      delete registry.byEpisode[episodeId];
      try {
        storage.setItem(EDIT_POSITION_STORAGE_KEY, JSON.stringify(registry));
        return true;
      } catch {
        return false;
      }
    }

    function editPositionLabel(plan, position) {
      if (!position || !editFindRow(plan, position.lineId)) return '';
      const line = editLineLabel(plan, position.lineId);
      if (position.shotIndex === null || position.shotIndex === undefined) return line;
      const shot = editShot(plan, position.shotIndex);
      return shot && shot.line === position.lineId ? `${line} · 镜头 #${shot.index}` : line;
    }

    /** Resume only the same episode at the same revision and a still-existing line/shot. */
    function editPositionCanResume(position, { episodeId, revision, plan }) {
      if (!position || position.episodeId !== episodeId) return false;
      if (!Number.isFinite(Number(revision)) || Number(position.revision) !== Number(revision)) return false;
      if (!editFindRow(plan, position.lineId)) return false;
      if (position.shotIndex === null || position.shotIndex === undefined) return true;
      const shot = editShot(plan, position.shotIndex);
      return Boolean(shot) && shot.line === position.lineId;
    }

    function editPositionView(position, context) {
      if (!position || !context || position.episodeId !== context.episodeId) return null;
      const lineId = position.lineId;
      const shotIndex = position.shotIndex === null || position.shotIndex === undefined ? null : position.shotIndex;
      const label = editPositionLabel(context.plan, position);
      if (!label) {
        return {
          canResume: false, label: '', lineId, shotIndex, stale: true,
          hint: '上次编辑的句子已不在当前稿件；不会自动跳转。',
        };
      }
      const currentRevision = Number(context.revision);
      if (!Number.isFinite(currentRevision) || Number(position.revision) !== currentRevision) {
        return {
          canResume: false, label, lineId, shotIndex, stale: true,
          hint: `上次停在 ${label}（r${position.revision}），当前是 r${Number.isFinite(currentRevision) ? currentRevision : '?'}；版本已变化，不自动跳转。`,
        };
      }
      if (!editPositionCanResume(position, context)) {
        return {
          canResume: false, label, lineId, shotIndex, stale: true,
          hint: `上次停在 ${label}，但镜头已不在当前分镜；不自动跳转。`,
        };
      }
      return { canResume: true, label, lineId, shotIndex, stale: false, hint: '' };
    }

    /**
     * One assistant answer is bound to the episode, revision, sentence, shot
     * and local form change it was selected for. Any later edit to those makes
     * the suggestion stale instead of letting it overwrite newer input.
     */
    function editSuggestionBinding({ episodeId, revision, lineId, shotIndex, localSeq }) {
      return {
        episodeId: String(episodeId ?? ''),
        revision: Number(revision),
        lineId: String(lineId ?? ''),
        shotIndex: editShotValue(shotIndex),
        localSeq: Math.max(0, Math.trunc(Number(localSeq) || 0)),
      };
    }

    function editSuggestionProblem(binding, current) {
      if (!binding || !current) return '这条建议没有可核对的版本信息；请重新从侧栏选取。';
      if (binding.episodeId !== current.episodeId) return '作品或剧集已切换，这条建议不能再用。';
      if (!Number.isFinite(binding.revision) || !Number.isFinite(current.revision)
        || binding.revision !== current.revision) {
        return `稿件已从 r${Number.isFinite(binding.revision) ? binding.revision : '?'} 更新到 r${Number.isFinite(current.revision) ? current.revision : '?'}；旧建议不能填入。`;
      }
      if (binding.lineId !== current.lineId) return '当前改稿面板已换了句子，这条建议不能再用。';
      if (editShotValue(binding.shotIndex) !== editShotValue(current.shotIndex)) return '镜头选择已变化，这条建议不能再用。';
      if (binding.localSeq !== current.localSeq) return '你在收到建议后又改过这句；旧建议已失效。';
      return '';
    }

    const EDIT_FACT_VARIABLE = /\{\{\s*([\p{L}\p{N}_.-]+)\s*\}\}/gu;

    /** Fact-variable names in one sentence, without evaluating any value. */
    function editFactVariables(text) {
      const names = new Set();
      for (const match of String(text ?? '').matchAll(EDIT_FACT_VARIABLE)) names.add(match[1]);
      return [...names].sort();
    }

    /**
     * A rewrite may not silently drop or invent a template fact. The original
     * line owns the variable names; word order may change, placeholders may not.
     */
    function editSuggestionVariableProblem(original, text) {
      const before = editFactVariables(original);
      const after = editFactVariables(text);
      if (before.length === 0 && after.length === 0) return '';
      const missing = before.filter(name => !after.includes(name));
      if (missing.length > 0) {
        return `回答没有保留事实变量 ${missing.map(name => `{{${name}}}`).join('、')}；填入会丢失模板变量，已拒绝。`;
      }
      const added = after.filter(name => !before.includes(name));
      if (added.length > 0) {
        return `回答出现了原句没有的事实变量 ${added.map(name => `{{${name}}}`).join('、')}；请核对后再填，已拒绝。`;
      }
      return '';
    }

    /**
     * Filling is an explicit local form change. The answer must still be the
     * assistant's current final answer, as verified by the host at click time.
     */
    function editSuggestionFill(suggestion, current, { answerLive = false, voicePending = false, original = '' } = {}) {
      if (!suggestion) return { ok: false, error: '还没有收到侧栏建议。' };
      if (voicePending) return { ok: false, error: '这句已选了新 WAV；先暂存或取消这份配音，再填入回答建议。' };
      const textError = editTextError(suggestion.text);
      if (textError) return { ok: false, error: `这条建议不能直接用于单句：${textError}` };
      const problem = editSuggestionProblem(suggestion.binding, current);
      if (problem) return { ok: false, error: problem };
      const source = typeof original === 'string' && original.trim()
        ? original
        : (typeof suggestion.original === 'string' ? suggestion.original : '');
      const variableProblem = editSuggestionVariableProblem(source, suggestion.text);
      if (variableProblem) return { ok: false, error: variableProblem };
      if (!answerLive) return { ok: false, error: '侧栏里这条回答已不是当前最后一条完成回答；请重新选中后再交过来。' };
      return { ok: true, text: String(suggestion.text).trim() };
    }

    /**
     * The page-owned handoff beside the assistant: labels, the original
     * sentence and the one-line request template. The shell only renders it.
     */
    function editSelectionHandoff({ episodeId, revision, title, plan, lineId, shotIndex, localSeq }) {
      if (!episodeId) return null;
      const row = editFindRow(plan, lineId);
      if (!row) return null;
      const original = String(row.raw ?? row.text ?? '');
      if (!original.trim()) return null;
      const version = Number(revision);
      if (!Number.isFinite(version) || version < 0) return null;
      const wantedShot = shotIndex === null || shotIndex === undefined ? null : editShot(plan, shotIndex);
      if (shotIndex !== null && shotIndex !== undefined && (!wantedShot || wantedShot.line !== lineId)) return null;
      const shotLabel = wantedShot ? `镜头 #${wantedShot.index}` : '不调镜头';
      const position = editLineLabel(plan, lineId);
      const sequence = Math.max(0, Math.trunc(Number(localSeq) || 0));
      const fields = [
        { label: '剧集', value: String(title || '').trim() },
        { label: '位置', value: position },
        { label: '镜头', value: shotLabel },
        { label: '剧本版本', value: `r${version} · 基准` },
        { label: '原句', value: original },
      ].filter(rowValue => rowValue.value);
      return {
        key: `${String(episodeId)}:${version}:${lineId}:${wantedShot ? wantedShot.index : 'none'}`,
        workId: String(episodeId),
        title: '当前改稿选区',
        sequence,
        // The shell stores and returns this unchanged, so the suggestion is
        // bound to the request-time sentence, revision, shot and local change.
        binding: editSuggestionBinding({
          episodeId, revision: version, lineId, shotIndex: wantedShot ? wantedShot.index : null, localSeq: sequence,
        }),
        fields,
        request: {
          label: '请助理改这句',
          inputLabel: '一行改写要求',
          placeholder: '例如：更口语一点，保留数字',
          requirementLabel: '改写要求',
          promptPrefix: `【请助理改这句】\n${position} · ${shotLabel} · 稿件 r${version}\n原句：${original}`,
          promptSuffix: '只改这一句：保持一句、不换行，不要带 [编号]；只回复可直接替换这一句的新文字，不要修改工程或发送消息。',
        },
        answerAction: {
          label: '用选中回答改稿',
          hint: '只读取这条侧栏会话最后一条回答里你选中的一段。',
        },
      };
    }

    function EditStateCard({ plan, episode, candidate, undo, busy, onContinue, onDiscard, onUndo }) {
      const [confirming, setConfirming] = React.useState(false);
      if (!candidate && !undo) return null;
      const revision = episode && episode.revision;
      const stale = candidate ? !editFresh(candidate, revision) : false;
      const noop = candidate ? editCandidateNoop(candidate) : false;
      const canUndo = editUndoAvailable(undo, candidate, revision);
      return h('div', { className: 'rf-card rf-edit-summary', 'data-edit-summary': 'true' },
        h('div', { className: 'rf-actions', style: { justifyContent: 'space-between' } },
          h('div', null,
            h('h3', null, candidate
              ? (noop ? '上次打开过一句改稿，还没有改动' : '本期有一处未采纳的改稿')
              : '上一处改稿可撤回'),
            h('p', { className: 'rf-muted' }, `当前稿件版本 r${revision ?? '?'}。`)),
          candidate
            ? h(Chip, { tone: stale ? 'red' : noop ? null : 'blue' },
              stale ? `已过期 · 基于 r${candidate.baseRevision}` : noop ? '未改动' : '已暂存，未采纳')
            : h(Chip, { tone: 'green' }, '已采纳')),
        candidate
          ? h('div', { className: 'rf-edit-block' },
            h('b', null, editLineLabel(plan, candidate.lineId)),
            h('p', { className: 'rf-muted' }, editExcerpt(candidate.after && candidate.after.text, 90)),
            stale
              ? h('p', { className: 'rf-edit-warn' }, `这处改动基于旧版本 r${candidate.baseRevision}，当前是 r${revision}；不能直接采纳。请打开后刷新本期重新修改。`)
              : null,
            h('div', { className: 'rf-actions' },
              h('button', {
                className: 'rf-button', type: 'button', 'data-edit-continue': 'true', disabled: busy,
                onClick: () => onContinue(candidate),
              }, stale ? '打开并刷新' : '继续改稿'),
              confirming
                ? h(React.Fragment, null,
                  h('button', {
                    className: 'rf-button', type: 'button', 'data-edit-discard-confirm': 'true', disabled: busy,
                    onClick: () => { setConfirming(false); onDiscard(candidate); },
                  }, '确认放弃'),
                  h('button', { className: 'rf-button', type: 'button', disabled: busy, onClick: () => setConfirming(false) }, '保留候选'))
                : h('button', {
                  className: 'rf-button', type: 'button', 'data-edit-discard': 'true', disabled: busy,
                  onClick: () => setConfirming(true),
                }, '放弃候选')))
          : null,
        undo
          ? h('div', { className: 'rf-actions', style: { justifyContent: 'space-between' } },
            h('p', { className: 'rf-muted' }, `下一步：${canUndo
              ? editUndoLabel(plan, undo)
              : candidate ? '先处理上面的未采纳候选，再撤回上一处改稿' : `撤回已失效（当前 r${revision}）`}。`),
            h('button', {
              className: 'rf-button', type: 'button', 'data-edit-undo': 'true',
              disabled: busy || !canUndo, onClick: () => onUndo(undo),
            }, canUndo ? '撤回上一处改稿' : '先处理当前候选'))
          : null);
    }

    /* multi-evidence helpers: pure, no React or DOM. */
    function evidenceJson(text, fallback) {
      try { return JSON.parse(text); } catch { return fallback; }
    }

    function sameEvidenceId(left, right) {
      if (left === undefined || left === null || right === undefined || right === null) return false;
      return String(left) === String(right);
    }

    function evidenceText(value) {
      return typeof value === 'string' && value.trim() ? value.trim() : '';
    }

    function evidenceModel(run) {
      const value = run && run.model;
      if (typeof value === 'string' && value.trim()) return { label: value.trim(), known: true };
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        for (const key of ['model', 'id', 'name', 'label', 'displayName']) {
          const label = evidenceText(value[key]);
          if (label) return { label, known: true };
        }
      }
      return { label: '模型未提供', known: false };
    }

    function evidenceStatus(value) {
      const raw = evidenceText(value);
      if (!raw) return { label: '状态未提供', tone: null, kind: 'missing', known: false };
      const key = raw.toLowerCase();
      if (['succeeded', 'success', 'ok', 'completed', 'complete', 'done', 'finished'].includes(key)) {
        return { label: '成功', tone: 'green', kind: 'succeeded', known: true };
      }
      if (['failed', 'failure', 'error'].includes(key)) {
        return { label: '失败', tone: 'red', kind: 'failed', known: true };
      }
      if (['cancelled', 'canceled', 'aborted'].includes(key)) {
        return { label: '取消', tone: 'orange', kind: 'cancelled', known: true };
      }
      if (['running', 'queued', 'pending', 'cancelling'].includes(key)) {
        return { label: '未结束', tone: 'orange', kind: 'running', known: true };
      }
      return { label: raw, tone: null, kind: 'unknown', known: true };
    }

    /**
     * Render first/cumulative metrics without assuming missing fields are zero.
     * Returns null when nothing trustworthy can be shown.
     */
    function evidenceMetricText(value) {
      if (value === undefined || value === null) return null;
      if (typeof value === 'number') return Number.isFinite(value) ? String(value) : null;
      if (typeof value === 'string') return value.trim() || null;
      if (typeof value !== 'object' || Array.isArray(value)) return null;
      const parts = [];
      const tokens = value.tokens && typeof value.tokens === 'object' && !Array.isArray(value.tokens) ? value.tokens : null;
      if (tokens) {
        const labels = [['uncachedInput', '未缓存输入'], ['input', '输入'], ['output', '输出'], ['cacheRead', '缓存读'], ['cacheWrite', '缓存写']];
        const fields = [];
        let total = 0;
        let any = false;
        for (const [key, label] of labels) {
          const count = tokens[key];
          if (Number.isSafeInteger(count) && count >= 0) {
            fields.push(`${label} ${count}`);
            total += count;
            any = true;
          }
        }
        if (any) parts.push(`Token ${fields.join(' · ')} · 合计 ${total}`);
      }
      for (const [key, label, unit] of [['seconds', '耗时', 's'], ['durationSeconds', '耗时', 's'], ['durationMs', '耗时', 'ms'], ['cost', '成本', ''], ['total', '总量', '']]) {
        const item = value[key];
        if (item === undefined || item === null) continue;
        if (typeof item !== 'number' && typeof item !== 'string') continue;
        parts.push(`${label} ${item}${unit}`);
      }
      if (!parts.length) {
        for (const [key, item] of Object.entries(value)) {
          if (key === 'tokens') continue;
          if (!['string', 'number', 'boolean'].includes(typeof item)) continue;
          parts.push(`${key} ${item}`);
          if (parts.length >= 4) break;
        }
      }
      return parts.length ? parts.join('；') : null;
    }

    function evidenceAssetHash(asset) {
      const origin = asset && asset.origin && typeof asset.origin === 'object' && !Array.isArray(asset.origin) ? asset.origin : null;
      return (evidenceText(asset && asset.sha256) || evidenceText(origin && origin.sha256)).toLowerCase();
    }

    function evidenceIsVideo(asset, file) {
      const kind = evidenceText(asset && asset.kind).toLowerCase();
      if (kind) return kind === 'video';
      const origin = asset && asset.origin && typeof asset.origin === 'object' && !Array.isArray(asset.origin) ? asset.origin : null;
      const originKind = evidenceText(origin && origin.kind).toLowerCase();
      if (originKind) return originKind === 'page-recording' || originKind === 'experiment-video'
        || FOOTAGE_VIDEO_EXT.some((ext) => file.toLowerCase().endsWith(ext));
      return FOOTAGE_VIDEO_EXT.some((ext) => file.toLowerCase().endsWith(ext));
    }

    /**
     * One media record against this episode's asset table. `linked` is true only
     * when the alias resolves to an actual video asset whose recorded hash (when
     * one exists) matches the record. A missing hash is normal for older native
     * samples and is never reported as a swapped asset.
     */
    function evidenceMediaView(item, assets) {
      const alias = evidenceText(item && item.alias);
      const assetKnown = Boolean(assets);
      const asset = assetKnown && alias ? assets[alias] : null;
      const rawFile = evidenceText(asset && asset.file);
      const file = rawFile ? rawFile.split('/').pop() : '';
      const title = evidenceText(asset && asset.title);
      const itemHash = evidenceText(item && item.sha256).toLowerCase();
      const assetHash = evidenceAssetHash(asset);
      const validHash = /^[a-f0-9]{64}$/u;
      let status = 'ok';
      let problem = '';
      if (!assetKnown) {
        status = 'unknown';
        problem = '关联待核对';
      } else if (!asset) {
        status = 'missing';
        problem = '素材未找到';
      } else if (!rawFile) {
        status = 'unparsed';
        problem = '素材路径待核对';
      } else if (!evidenceIsVideo(asset, file)) {
        status = 'not-video';
        problem = '不是视频，待核对';
      } else if (itemHash && assetHash
        && (itemHash !== assetHash || !validHash.test(itemHash) || !validHash.test(assetHash))) {
        status = 'hash';
        problem = '摘要不一致，待核对';
      }
      return {
        alias,
        // A file name or title is what the creator recognises; the internal
        // alias is only kept for matching and for the detail line.
        label: (title && title !== alias ? title : file) || alias || '未命名素材',
        file,
        status,
        problem,
        linked: status === 'ok',
        assetKnown,
        manual: Boolean(item && item.manual === true),
        path: evidenceText(item && item.path),
      };
    }

    /**
     * Normalize an experiment-set handed to this episode. Only an explicit
     * `evidence.experiments` array triggers the multi-evidence view, so old
     * single-experiment projects and every other page keep their behaviour.
     * Videos come only from `evidence.media`; run artifacts are never counted.
     */
    function multiEvidenceView(detail) {
      const facts = evidenceJson(detail && detail.facts, null);
      const evidence = facts && typeof facts === 'object' && !Array.isArray(facts) ? facts.evidence : null;
      if (!evidence || typeof evidence !== 'object' || !Array.isArray(evidence.experiments) || evidence.experiments.length === 0) return null;
      const rawAssets = typeof (detail && detail.assets) === 'string'
        ? evidenceJson(detail.assets, null)
        : (detail && detail.assets);
      const assets = rawAssets && typeof rawAssets === 'object' && !Array.isArray(rawAssets) ? rawAssets : null;
      const assetsKnown = Boolean(assets);
      const mediaProvided = Array.isArray(evidence.media);
      const media = mediaProvided
        ? evidence.media.filter((item) => item && typeof item === 'object' && !Array.isArray(item))
        : [];
      const experiments = evidence.experiments.map((raw, index) => {
        const exp = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
        const question = exp.question && typeof exp.question === 'object' && !Array.isArray(exp.question) ? exp.question : null;
        const title = evidenceText(exp.title) || evidenceText(question && question.title) || `第 ${index + 1} 题`;
        const prompt = evidenceText(question && question.prompt);
        const runs = Array.isArray(exp.runs)
          ? exp.runs.filter((run) => run && typeof run === 'object' && !Array.isArray(run))
          : [];
        const taskMedia = media.filter((item) => sameEvidenceId(item.taskId, exp.id));
        const runsView = runs.map((run, runIndex) => {
          const model = evidenceModel(run);
          const status = evidenceStatus(run.status);
          const answerProvided = typeof run.answer === 'string';
          const answer = answerProvided ? run.answer : '';
          const firstProvided = run.first !== undefined && run.first !== null;
          const cumulativeProvided = run.cumulative !== undefined && run.cumulative !== null;
          const firstText = evidenceMetricText(run.first);
          const cumulativeText = evidenceMetricText(run.cumulative);
          const runMedia = taskMedia
            .filter((item) => sameEvidenceId(item.runId, run.id))
            .map((item) => evidenceMediaView(item, assets));
          const artifacts = Array.isArray(run.artifacts)
            ? run.artifacts.filter((item) => typeof item === 'string' && item.trim())
            : [];
          const missing = [];
          if (!model.known) missing.push('模型未提供');
          if (!status.known) missing.push('状态未提供');
          if (!answerProvided) missing.push('原始回答未提供');
          else if (!answer.trim()) missing.push('原始回答为空');
          if (!firstProvided) missing.push('首轮数据未提供');
          else if (!firstText) missing.push('首轮数据无法展示');
          if (!cumulativeProvided) missing.push('累计数据未提供');
          else if (!cumulativeText) missing.push('累计数据无法展示');
          if (!mediaProvided) missing.push('视频关联未提供');
          else if (runMedia.length === 0) missing.push('待补画面');
          else if (!assetsKnown) missing.push('画面关联待核对');
          else if (!runMedia.some((item) => item.linked)) {
            missing.push(runMedia.every((item) => item.status === 'missing') ? '素材未找到' : '画面关联待核对');
          } else if (runMedia.some((item) => item.status !== 'ok')) {
            missing.push('另有画面关联待核对');
          }
          if (runMedia.some((item) => !item.alias)) missing.push('视频文件名未提供');
          if (runMedia.some((item) => item.status === 'missing') && !missing.includes('素材未找到')) missing.push('素材未找到');
          return {
            key: `${index}-${runIndex}`,
            id: run.id === undefined || run.id === null ? '' : String(run.id),
            model,
            status,
            answer: answerProvided ? (answer.trim() ? answer : '（空回答）') : '未提供原始回答',
            answerProvided,
            firstText,
            cumulativeText,
            media: runMedia,
            artifacts,
            missing,
          };
        });
        const unmatchedMedia = taskMedia.filter((item) => !runs.some((run) => sameEvidenceId(item.runId, run.id)));
        const missing = [];
        if (!evidenceText(exp.id)) missing.push('题目标识未提供');
        if (!question) missing.push('题目未提供');
        if (runs.length === 0) missing.push('模型轮次未提供');
        if (unmatchedMedia.length) missing.push(`${unmatchedMedia.length} 条视频未标注有效轮次`);
        return { key: String(index), id: exp.id, title, prompt, question: Boolean(question), runs: runsView, missing };
      });
      const allRuns = experiments.flatMap((exp) => exp.runs);
      const models = new Set();
      let unlabeledModels = 0;
      let failed = 0;
      let cancelled = 0;
      for (const run of allRuns) {
        if (run.model.known) models.add(run.model.label);
        else unlabeledModels += 1;
        if (run.status.kind === 'failed') failed += 1;
        if (run.status.kind === 'cancelled') cancelled += 1;
      }
      const matchedMedia = media.filter((item) => experiments.some((exp) => (
        sameEvidenceId(exp.id, item.taskId) && exp.runs.some((run) => sameEvidenceId(run.id, item.runId))
      )));
      const orphanMedia = media.filter((item) => !experiments.some((exp) => (
        sameEvidenceId(exp.id, item.taskId) && exp.runs.some((run) => sameEvidenceId(run.id, item.runId))
      )));
      // Coverage is per run: one resolvable, current-episode video asset is
      // required, and a missing/mismatched/non-video asset does not count.
      const uncoveredRuns = allRuns.filter((run) => !run.media.some((item) => item.linked));
      const linkedVideos = mediaProvided && assets
        ? matchedMedia.filter((item) => evidenceMediaView(item, assets).linked).length
        : null;
      const brokenMedia = mediaProvided && assets ? matchedMedia.length - linkedVideos : null;
      // Unknown assets are null, not zero: the page must not claim coverage it
      // cannot verify. `brokenRuns` separates "needs checking" from "no video".
      const pending = mediaProvided && assets ? uncoveredRuns.length : null;
      const brokenRuns = pending === null ? null : uncoveredRuns.filter((run) => run.media.length > 0).length;
      return {
        experiments,
        runCount: allRuns.length,
        modelCount: models.size,
        unlabeledModels,
        failed,
        cancelled,
        mediaProvided,
        mediaCount: media.length,
        linkedVideos,
        brokenMedia,
        orphanMedia: orphanMedia.length,
        pending,
        brokenRuns,
        assetsKnown: Boolean(assets),
      };
    }

    /* The manual-link card only offers files already registered under media/. */
    const FOOTAGE_VIDEO_EXT = ['.mp4', '.mov', '.m4v', '.webm', '.mkv'];

    function footageFile(file) {
      const raw = evidenceText(file);
      if (!raw || raw.includes('\\') || raw.startsWith('/') || /^[A-Za-z]:/u.test(raw)) return '';
      const parts = raw.split('/');
      if (parts.length < 2 || parts[0] !== 'media') return '';
      if (parts.some((part) => !part || part === '.' || part === '..')) return '';
      const name = parts[parts.length - 1].toLowerCase();
      return FOOTAGE_VIDEO_EXT.some((ext) => name.endsWith(ext)) ? raw : '';
    }

    /**
     * Everything the manual-link card needs, derived from the same evidence
     * view: available episode videos, question/model choices and the existing
     * manual references. Never invents a video from an artifact or a path.
     */
    function footageLinkView(detail, existingView) {
      const view = existingView || multiEvidenceView(detail);
      if (!view) return null;
      const facts = evidenceJson(detail && detail.facts, null);
      const evidence = facts && typeof facts === 'object' && !Array.isArray(facts)
        && facts.evidence && typeof facts.evidence === 'object' && !Array.isArray(facts.evidence)
        ? facts.evidence
        : {};
      const rawAssets = evidenceJson(detail && detail.assets, {});
      const assets = rawAssets && typeof rawAssets === 'object' && !Array.isArray(rawAssets) ? rawAssets : {};
      const videos = Object.entries(assets).map(([alias, asset]) => {
        const file = footageFile(asset && asset.file);
        if (!file) return null;
        const name = file.split('/').pop() || alias;
        const title = evidenceText(asset && asset.title);
        return {
          alias,
          file,
          title: title && title !== alias ? title : name,
        };
      }).filter(Boolean);
      const questions = view.experiments.map((exp) => ({
        id: exp.id === undefined || exp.id === null ? '' : String(exp.id),
        title: exp.title,
        runs: exp.runs.filter((run) => run.id).map((run) => ({
          id: run.id,
          label: run.model.label,
          status: run.status.label,
          mediaCount: run.media.length,
        })),
      })).filter((exp) => exp.id);
      const rawMedia = Array.isArray(evidence.media) ? evidence.media : [];
      const manualLinks = rawMedia.filter((item) => item && typeof item === 'object' && item.manual === true).map((item) => {
        const question = view.experiments.find((exp) => sameEvidenceId(exp.id, item.taskId));
        const run = question ? question.runs.find((candidate) => sameEvidenceId(candidate.id, item.runId)) : null;
        const alias = evidenceText(item.alias);
        const asset = alias ? assets[alias] : null;
        const file = footageFile(asset && asset.file);
        const name = file ? file.split('/').pop() : '';
        const title = evidenceText(asset && asset.title);
        return {
          taskId: item.taskId === undefined || item.taskId === null ? '' : String(item.taskId),
          runId: item.runId === undefined || item.runId === null ? '' : String(item.runId),
          alias,
          file,
          videoLabel: (title && title !== alias ? title : name) || name || alias || '未命名素材',
          title: question ? question.title : '未知题目',
          model: run ? run.model.label : '未知模型',
        };
      });
      return {
        mediaProvided: view.mediaProvided,
        assetsKnown: view.assetsKnown,
        videos,
        questions,
        manualLinks,
      };
    }

    function MultiEvidencePanel({ view, onFillMissing, manualOpen, onToggleManual }) {
      const titles = view.experiments.map((exp) => exp.title).join('、');
      const modelText = view.modelCount === 0
        ? '模型未提供'
        : `${view.modelCount} 个模型${view.unlabeledModels ? `（另 ${view.unlabeledModels} 个未标注）` : ''}`;
      const videoText = !view.mediaProvided
        ? '已关联视频未提供'
        : !view.assetsKnown
          ? `已关联视频未确认（${view.mediaCount} 条记录）`
          : `${view.linkedVideos} 条已关联视频${view.brokenMedia ? ` · ${view.brokenMedia} 条待核对` : ''}`;
      const pendingText = !view.mediaProvided
        ? '待补画面未提供'
        : !view.assetsKnown
          ? `画面关联待核对（${view.runCount} 轮）`
          : view.pending === 0
            ? '画面已齐（仅关联状态）'
            : view.brokenRuns === view.pending
              ? `画面关联待核对 ${view.brokenRuns}`
              : `待补画面 ${view.pending - view.brokenRuns}${view.brokenRuns ? ` · 待核对 ${view.brokenRuns}` : ''}`;
      const notes = [];
      const manualCount = view.experiments.reduce((total, exp) => total
        + exp.runs.reduce((sum, run) => sum + run.media.filter((item) => item.manual).length, 0), 0);
      if (!view.mediaProvided) notes.push('本题组没有提供视频关联清单，页面不会把缺口当成 0。');
      if (view.mediaProvided && !view.assetsKnown) notes.push('素材表未提供或无法解析，画面关联只能待核对；这不代表没有画面，也不代表画面已齐。');
      if (manualCount) notes.push(`${manualCount} 条画面是手动选的参考画面；可在下方「补画面 · 选题目与视频」单独撤销。`);
      if (view.assetsKnown && view.brokenMedia) notes.push(`${view.brokenMedia} 条视频记录未对上有效视频素材（未登记、摘要不一致或不是视频），这只是关联状态，请先核对。`);
      if (view.orphanMedia) notes.push(`${view.orphanMedia} 条视频不属于本轮题目或轮次，未计入已关联视频。`);
      if (view.unlabeledModels) notes.push(`${view.unlabeledModels} 个模型轮次没有模型名，未计入模型数量。`);
      return h('section', { className: 'rf-card', 'data-multi-evidence': 'true' },
        h('div', { className: 'rf-actions', style: { justifyContent: 'space-between' } },
          h('div', { style: { minWidth: 0 } },
            h('h2', null, '本期证据 · 多题合并'),
            h('p', { className: 'rf-muted' }, `来自 ${view.experiments.length} 道题：${titles}`)),
          h('div', { className: 'rf-actions' },
            h('button', {
              className: 'rf-button',
              type: 'button',
              'data-primary': view.pending > 0 ? 'true' : 'false',
              onClick: onFillMissing,
            }, view.pending > 0 ? `补画面（${view.pending}）` : '补画面 / 录屏'),
            h('button', {
              className: 'rf-button',
              type: 'button',
              'data-footage-toggle': 'true',
              'aria-expanded': manualOpen ? 'true' : 'false',
              'aria-controls': 'rf-footage-link',
              onClick: onToggleManual,
            }, manualOpen ? '收起选择' : '手动选画面'))),
        h('div', { className: 'rf-episode-meta' },
          h(Chip, { tone: 'blue' }, `来源 ${view.experiments.length} 道题`),
          h(Chip, { tone: view.modelCount ? 'blue' : null }, modelText),
          h(Chip, { tone: view.linkedVideos ? 'green' : null }, videoText),
          h(Chip, { tone: view.pending ? 'orange' : view.pending === 0 ? 'green' : null }, pendingText),
          view.runCount
            ? h(Chip, null, `${view.runCount} 个模型轮次`)
            : h(Chip, { tone: 'orange' }, '模型轮次未提供'),
          view.failed ? h(Chip, { tone: 'red' }, `失败 ${view.failed}`) : null,
          view.cancelled ? h(Chip, { tone: 'orange' }, `取消 ${view.cancelled}`) : null),
        notes.length
          ? h('ul', { className: 'rf-check-list' }, notes.map((note, index) => h('li', { key: index, className: 'rf-check', 'data-status': 'warn' },
            h('i', { className: 'rf-dot', 'aria-hidden': 'true' }),
            h('div', null, h('span', null, note)))))
          : null,
        h('details', { className: 'rf-advanced', 'data-multi-evidence-details': 'true' },
          h('summary', null, '逐题核对：模型、失败/取消、原始回答、首轮与累计、视频文件、缺项'),
          h('div', { style: { display: 'grid', gap: 10 } }, view.experiments.map((exp, index) => h('article', {
            key: exp.key,
            className: 'rf-card',
            style: { background: 'var(--lwb-page)' },
          },
          h('div', { className: 'rf-actions', style: { justifyContent: 'space-between' } },
            h('div', { style: { minWidth: 0 } },
              h('b', null, `${index + 1}. ${exp.title}`),
              h('p', { className: 'rf-muted' }, exp.prompt || (exp.question ? '题目没有描述。' : '题目未提供。'))),
            h('div', { className: 'rf-actions' },
              h(Chip, { tone: exp.runs.length ? 'blue' : 'orange' }, `${exp.runs.length} 个模型轮次`),
              exp.missing.length
                ? h(Chip, { tone: 'orange' }, `缺 ${exp.missing.length} 项`)
                : h(Chip, { tone: 'green' }, '题面齐全'))),
          exp.missing.length ? h('p', { className: 'rf-muted' }, `本题缺项：${exp.missing.join('、')}`) : null,
          exp.runs.length === 0 ? h('p', { className: 'rf-error' }, '没有提供这一题的模型轮次。') : null,
          exp.runs.map((run) => h('div', {
            key: run.key,
            className: 'rf-check',
            'data-status': run.status.kind === 'failed' ? 'error' : run.status.kind === 'cancelled' || run.missing.length ? 'warn' : 'ok',
          },
          h('i', { className: 'rf-dot', 'aria-hidden': 'true' }),
          h('div', { style: { display: 'grid', gap: 7, minWidth: 0 } },
            h('div', { className: 'rf-actions' },
              h('b', null, run.model.label),
              h(Chip, { tone: run.status.tone }, run.status.label),
              run.id ? h('code', null, `轮次 ${run.id}`) : null),
            h('div', { className: 'rf-split' },
              h('div', null, h('b', null, '首轮'), h('p', { className: 'rf-muted' }, run.firstText || '未提供')),
              h('div', null, h('b', null, '累计'), h('p', { className: 'rf-muted' }, run.cumulativeText || '未提供'))),
            h('div', null,
              h('b', null, '原始回答'),
              h('div', { style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', lineHeight: 1.6 } }, run.answer)),
            h('div', null,
              h('b', null, '视频素材'),
              run.media.length
                ? h('div', { className: 'rf-actions', style: { marginTop: 4 } }, run.media.map((item, mediaIndex) => h(Chip, {
                  key: mediaIndex,
                  tone: item.linked ? (item.manual ? 'blue' : 'green') : 'orange',
                }, item.manual
                  ? (item.linked ? `手动参考 ${item.label}` : `${item.label} · 手动参考（${item.problem || '待核对'}）`)
                  : (item.assetKnown
                    ? (item.linked ? `已关联视频 ${item.label}` : `${item.label} · ${item.problem || '素材未找到'}`)
                    : `视频 ${item.label} · 关联待核对`))))
                : h('p', { className: 'rf-muted' }, view.mediaProvided ? '待补画面' : '视频关联未提供')),
            run.artifacts.length
              ? h('p', { className: 'rf-muted' }, `任务产物 ${run.artifacts.length} 个（不视为录屏）：${run.artifacts.join('、')}`)
              : null,
            h('div', { className: 'rf-actions' },
              h('span', { className: 'rf-muted' }, '缺项'),
              run.missing.length
                ? run.missing.map((item, missingIndex) => h('span', { key: missingIndex, className: 'rf-chip', 'data-tone': 'orange' }, item))
                : h('span', { className: 'rf-chip', 'data-tone': 'green' }, '无'))))))))),
        h('p', { className: 'rf-muted' }, '只有你勾选并登记的视频会作为本期素材；手动选的画面只作参考；任务产物不会自动当作录屏，未提供的统计也不会按 0 推断。'));
    }

    /**
     * "补画面" for a multi-question episode: pick a question, one of its model
     * runs and a video that already belongs to this episode. The browser sends
     * only the three ids; the gateway re-reads and verifies the asset on disk.
     */
    function FootageLinkPanel({ view, detail, busy, onLink, onUnlink }) {
      const [taskId, setTaskId] = React.useState('');
      const [runId, setRunId] = React.useState('');
      const [alias, setAlias] = React.useState('');
      const footage = footageLinkView(detail, view);
      if (!footage) return null;
      const question = footage.questions.find((item) => item.id === taskId) || null;
      const runs = question ? question.runs : [];
      const linkable = footage.mediaProvided && footage.assetsKnown
        && Boolean(question) && runs.some((run) => run.id === runId)
        && footage.videos.some((video) => video.alias === alias);
      const alreadyManual = footage.manualLinks.some((item) => (
        item.taskId === taskId && item.runId === runId && item.alias === alias
      ));
      const chooseQuestion = (value) => {
        setTaskId(value);
        const next = footage.questions.find((item) => item.id === value);
        setRunId(next && next.runs.length === 1 ? next.runs[0].id : '');
      };
      return h('section', { className: 'rf-card', id: 'rf-footage-link', 'data-footage-link': 'true' },
        h('div', { className: 'rf-actions', style: { justifyContent: 'space-between' } },
          h('div', { style: { minWidth: 0 } },
            h('h2', null, '补画面 · 选题目与视频'),
            h('p', { className: 'rf-muted' }, '选哪道题，哪个模型，用哪段视频。补一条参考画面；撤销只移除这条记录，不删除视频文件。')),
          h(Chip, { tone: footage.manualLinks.length ? 'blue' : null }, `已选画面 ${footage.manualLinks.length}`)),
        !footage.mediaProvided
          ? h('p', { className: 'rf-error' }, '这批题目还没有视频清单，暂时不能选画面。')
          : null,
        footage.mediaProvided && !footage.assetsKnown
          ? h('p', { className: 'rf-muted' }, '还没有可用的本期视频。')
          : null,
        footage.mediaProvided && footage.assetsKnown && footage.videos.length === 0
          ? h('p', { className: 'rf-muted' }, '本期还没有可用的视频。先在素材页上传或录屏，再来选画面。')
          : null,
        footage.mediaProvided && footage.questions.length === 0
          ? h('p', { className: 'rf-muted' }, '这批题目里没有可选的模型轮次。')
          : null,
        h('div', { className: 'rf-rec-form' },
          h('div', { className: 'rf-field' },
            h('label', null, '选哪道题'),
            h('select', {
              className: 'rf-select',
              'data-footage-task': 'true',
              value: taskId,
              disabled: busy || footage.questions.length === 0,
              onChange: (event) => chooseQuestion(event.target.value),
            },
            h('option', { value: '' }, '选择题目'),
            footage.questions.map((exp) => h('option', {
              key: exp.id,
              value: exp.id,
              disabled: exp.runs.length === 0,
            }, exp.runs.length === 0 ? `${exp.title}（没有模型轮次）` : exp.title)))),
          h('div', { className: 'rf-field' },
            h('label', null, '哪个模型'),
            h('select', {
              className: 'rf-select',
              'data-footage-run': 'true',
              value: runId,
              disabled: busy || !question || runs.length === 0,
              onChange: (event) => setRunId(event.target.value),
            },
            h('option', { value: '' }, '选择模型轮次'),
            runs.map((run) => h('option', { key: run.id, value: run.id },
              `${run.label} · ${run.status}${run.mediaCount ? ` · 已有 ${run.mediaCount} 条` : ''}`)))),
          h('div', { className: 'rf-field' },
            h('label', null, '用哪段视频'),
            h('select', {
              className: 'rf-select',
              'data-footage-alias': 'true',
              value: alias,
              disabled: busy || footage.videos.length === 0,
              onChange: (event) => setAlias(event.target.value),
            },
            h('option', { value: '' }, '选择本期视频'),
            footage.videos.map((video) => h('option', { key: video.alias, value: video.alias, title: `文件：${video.file} · 别名：${video.alias}` },
              `${video.title} · ${video.file}`))))),
        h('div', { className: 'rf-actions' },
          h('button', {
            className: 'rf-button',
            type: 'button',
            'data-primary': 'true',
            'data-footage-link-submit': 'true',
            disabled: busy || !linkable || alreadyManual,
            onClick: () => onLink(taskId, runId, alias),
          }, alreadyManual ? '已补上这段画面' : busy ? '保存中…' : '用这段视频补画面'),
          h('span', { className: 'rf-muted' }, '只新增一条记录，不改动视频文件。')),
        footage.manualLinks.length
          ? h('div', { 'data-footage-manual-list': 'true', style: { display: 'grid', gap: 8 } },
            h('h3', null, `已选画面 · ${footage.manualLinks.length}`),
            footage.manualLinks.map((item, index) => h('div', {
              key: `${item.taskId}-${item.runId}-${item.alias}-${index}`,
              className: 'rf-row',
              'data-footage-manual-item': `${item.taskId}/${item.runId}/${item.alias}`,
              style: { gridTemplateColumns: 'minmax(0,1fr) auto' },
            },
            h('div', { style: { minWidth: 0 } },
              h('p', null, `${item.title} · ${item.model} · ${item.videoLabel}`),
              h('p', { className: 'rf-row-sub' }, `手动参考${item.file ? ` · ${item.file}` : ''}${item.alias ? ` · 别名 ${item.alias}` : ''}`)),
            h('button', {
              className: 'rf-button',
              type: 'button',
              disabled: busy,
              onClick: () => onUnlink(item.taskId, item.runId, item.alias),
            }, '撤销关联'))))
          : null);
    }

    function RecordingPanel({ recordings, env, run, busy, onRecord, onCancel }) {
      const [url, setUrl] = React.useState('');
      const [seconds, setSeconds] = React.useState((env && env.defaultSeconds) || 8);
      const [fps, setFps] = React.useState((env && env.defaultFps) || 10);
      const [title, setTitle] = React.useState('');
      const active = Boolean(run && ['queued', 'running', 'cancelling'].includes(run.status));
      const available = Boolean(env && env.available);
      const canStart = available && !busy && !active && url.trim().length > 0;
      const rows = Array.isArray(recordings) ? recordings : [];
      const last = run && run.progress && run.progress.length ? run.progress[run.progress.length - 1] : null;
      let phaseText = '';
      if (active) {
        phaseText = run.phase || '录制中';
        if (last && last.captured) phaseText += ` · 已抓 ${last.captured} 帧`;
        else if (last && last.frame) phaseText += ` · ${last.frame}/${last.total} 帧`;
      }
      return h('div', { className: 'rf-card', 'data-recording-panel': 'true', id: 'rf-evidence-recording' },
        h('div', { className: 'rf-actions', style: { justifyContent: 'space-between' } },
          h('div', null,
            h('h3', null, '自动录屏（本机页面）'),
            h('p', { className: 'rf-muted' }, '用隔离的 Chrome 打开本机页面，把视口画面录成 mp4 并登记为素材；只接受 127.0.0.1 / localhost，不访问外部站点，不录桌面、系统声音或登录态。')),
          h(Chip, { tone: available ? 'green' : 'orange' }, env === null ? '检查中' : available ? `浏览器：${env.name || 'Chrome'}` : '浏览器不可用')),
        env === null ? h('p', { className: 'rf-muted' }, '正在检查可用于录屏的浏览器…') : null,
        env && !env.available ? h('p', { className: 'rf-error' }, env.reason || '没有找到可用于自动录屏的 Chrome/Chromium。') : null,
        h('div', { className: 'rf-rec-form' },
          h('div', { className: 'rf-field' },
            h('label', null, '本机页面地址'),
            h('input', { className: 'rf-input', value: url, placeholder: 'http://127.0.0.1:5173/demo', 'data-recording-url': 'true', disabled: active, onChange: (event) => setUrl(event.target.value) })),
          h('div', { className: 'rf-field' },
            h('label', null, '时长（秒）'),
            h('input', { className: 'rf-input', type: 'number', min: 2, max: 120, step: 1, value: seconds, 'data-recording-seconds': 'true', disabled: active, onChange: (event) => setSeconds(Number(event.target.value)) })),
          h('div', { className: 'rf-field' },
            h('label', null, '帧率'),
            h('input', { className: 'rf-input', type: 'number', min: 5, max: 30, step: 1, value: fps, 'data-recording-fps': 'true', disabled: active, onChange: (event) => setFps(Number(event.target.value)) })),
          h('div', { className: 'rf-field' },
            h('label', null, '素材名（可选）'),
            h('input', { className: 'rf-input', value: title, placeholder: '演示录屏', 'data-recording-title': 'true', disabled: active, onChange: (event) => setTitle(event.target.value) }))),
        h('div', { className: 'rf-actions' },
          h('button', { className: 'rf-button', type: 'button', 'data-primary': 'true', 'data-recording-start': 'true', disabled: !canStart, onClick: () => onRecord({ url: url.trim(), seconds, fps, title: title.trim() }) }, active ? '录制中…' : '开始自动录屏'),
          active ? h('button', { className: 'rf-button', type: 'button', 'data-recording-cancel': 'true', disabled: Boolean(run.cancelRequested), onClick: onCancel }, '取消录屏') : null,
          phaseText ? h('span', { className: 'rf-muted', 'data-recording-phase': 'true' }, phaseText) : null),
        h('p', { className: 'rf-muted' }, '录制完成后自动登记为素材、生成联系表与自动打点；取消或失败不会登记任何素材。'),
        rows.length
          ? h('div', { 'data-recording-list': 'true' },
            h('h3', { style: { margin: '6px 0' } }, `已登记录屏 · ${rows.length}`),
            rows.map((item) => h('div', { key: item.id, className: 'rf-row', 'data-recording-item': item.alias, style: { gridTemplateColumns: 'minmax(0,1fr) auto' } },
              h('div', null,
                h('p', null, `${item.title || item.file} · ${Number(item.duration || 0).toFixed(1)}s · ${item.width}×${item.height} · ${item.fps}fps`),
                h('p', { className: 'rf-row-sub' }, `来源：${item.url} · 录于 ${ago(item.endedAt)}`),
                h('p', { className: 'rf-row-sub' }, `素材 ${item.alias} · ${item.file} · 自动打点 ${Number(item.autoMarks || 0)} 个`),
                h('p', { className: 'rf-row-sub' }, `SHA-256 ${String(item.sha256 || '').slice(0, 16)}…`)),
              item.analyzeError ? h(Chip, { tone: 'red' }, '分析有误') : h(Chip, { tone: 'green' }, '已登记'))))
          : h('p', { className: 'rf-muted' }, '还没有自动录屏。先启动一个本机页面（例如 http://127.0.0.1:5173/demo），再把地址填在上面。'));
    }

    function EvidenceTab({ detail, plan, busy, media, mediaError, analyzing, uploading, onSave, onAnalyze, onUpload, onSaveNumbers, recordings, recordingEnv, recordRun, onRecord, onCancelRecord }) {
      const [text, setText] = React.useState(detail.facts);
      const [numberSource, setNumberSource] = React.useState('');
      const checks = plan.numberChecks || [];
      const numbers = plan.summary.numbers || { total: 0, statistical: 0, descriptive: 0, unresolved: 0 };
      const unresolved = checks.filter((check) => !check.resolved);
      const factCheck = plan.factCheck || { rows: [], summary: null };
      const factSummary = factCheck.summary;
      const factIssues = (factCheck.rows || []).filter((row) => row.status !== 'ok' && row.status !== 'no-number');
      const dirty = text !== detail.facts;
      let parseError = '';
      try { JSON.parse(text); } catch (error) { parseError = error.message; }
      const entries = Object.entries(plan.facts || {});
      const assets = safeJson(detail.assets, {});
      const rows = Object.entries(assets);
      return h('div', { style: { display: 'grid', gap: 14 } },
        h('div', { className: 'rf-card' },
          h('div', { className: 'rf-actions', style: { justifyContent: 'space-between' } },
            h('h3', null, `本期素材 · ${rows.length}`),
            h('div', { className: 'rf-actions' },
              uploading ? h('span', { className: 'rf-muted' }, `上传中 ${Math.round(uploading * 100)}%`) : null,
              analyzing ? h('span', { className: 'rf-muted' }, '分析中…') : null,
              h('label', { className: 'rf-button', style: { cursor: 'pointer' } },
                '上传素材',
                h('input', {
                  type: 'file',
                  accept: 'video/*,image/*',
                  style: { display: 'none' },
                  disabled: Boolean(uploading) || analyzing,
                  onChange: (event) => { const file = event.target.files && event.target.files[0]; event.target.value = ''; if (file) onUpload(file); },
                })),
              h('button', { className: 'rf-button', type: 'button', disabled: busy || analyzing, onClick: onAnalyze }, '重新分析'))),
          mediaError ? h('p', { className: 'rf-error' }, mediaError) : null,
          rows.length === 0
            ? h('p', { className: 'rf-muted' }, '还没有素材。上传本期录屏或图片，或用下方「自动录屏」录制本机页面后，这里会生成联系表和打点；分镜只能引用已登记的素材。')
            : h('div', { className: 'rf-lib' }, rows.map(([alias, item]) => {
              const info = (media && media[alias]) || {};
              return h('article', { className: 'rf-lib-item', key: alias },
                info.thumb ? h('img', { src: info.thumb, alt: `${alias} 联系表`, style: { width: '100%', borderRadius: 6, background: '#111' } }) : h('div', { className: 'rf-empty', style: { padding: 18 } }, info.error ? '无法读取' : '等待分析'),
                h('strong', null, `${alias} · ${item.title || item.file}`),
                h('span', { className: 'rf-episode-meta' },
                  info.kind ? h('span', null, info.kind === 'video' ? `${Number(info.duration || 0).toFixed(1)}s` : '图片') : null,
                  info.width ? h('span', null, `${info.width}×${info.height}`) : null,
                  info.fps ? h('span', null, `${info.fps}fps`) : null),
                info.error ? h('span', { className: 'rf-error' }, info.error) : null,
                item.origin && item.origin.kind === 'page-recording'
                  ? h('span', { className: 'rf-muted' }, `自动录屏 · ${item.origin.url} · ${Number(item.origin.duration || 0).toFixed(1)}s · SHA-256 ${String(item.origin.sha256 || '').slice(0, 12)}…`)
                  : null,
                Object.keys(item.marks || {}).length
                  ? h('span', { className: 'rf-muted' }, `标记：${Object.entries(item.marks).map(([name, at]) => `${name} ${at}s`).join(' · ')}`)
                  : h('span', { className: 'rf-muted' }, '还没有打点，分镜只能按秒找。'));
            }))),
        h(RecordingPanel, {
          recordings,
          env: recordingEnv,
          run: recordRun,
          busy,
          onRecord,
          onCancel: onCancelRecord,
        }),
        h('div', { className: 'rf-card' },
          h('div', { className: 'rf-actions', style: { justifyContent: 'space-between' } },
            h('h3', null, `数字来源 · ${numbers.unresolved} 条待补`),
            h(Chip, { tone: numbers.unresolved ? 'orange' : 'green' }, numbers.unresolved ? '出片前必须补齐' : '已齐')),
          h('p', { className: 'rf-muted' }, numbers.total
            ? `稿件里 ${numbers.total} 句含数字：${numbers.statistical} 条统计、${numbers.descriptive} 条描述。统计数字必须写来源；描述性数字（如“三只鹈鹕”）不需要。`
            : '稿件里没有数字。'),
          unresolved.length
            ? h('div', { className: 'rf-actions' },
              h('input', {
                className: 'rf-input',
                style: { flex: 1 },
                placeholder: '统一来源，例如：本期测试记录 / 2026-12-17',
                value: numberSource,
                onChange: (event) => setNumberSource(event.target.value),
              }),
              h('button', { className: 'rf-button', type: 'button', 'data-primary': 'true', disabled: busy || !numberSource.trim(), onClick: () => {
                const entries = {};
                for (const check of unresolved) entries[check.stableId] = { kind: 'stat', source: numberSource.trim() };
                onSaveNumbers(entries);
              } }, `应用到 ${unresolved.length} 条`),
              h('button', { className: 'rf-button', type: 'button', disabled: busy, onClick: () => {
                const entries = {};
                for (const check of unresolved) entries[check.stableId] = { kind: 'descriptive' };
                onSaveNumbers(entries);
              } }, '待核的都是描述性'))
            : null,
          unresolved.length
            ? h('ul', { className: 'rf-check-list' }, unresolved.slice(0, 12).map((check) => h('li', { key: check.stableId, className: 'rf-check', 'data-status': 'warn' },
              h('i', { className: 'rf-dot', 'aria-hidden': 'true' }),
              h('div', { style: { display: 'grid', gap: 4 } },
                h('b', null, check.text),
                h('span', null, `${check.chapter} · 统计数字`),
                h('button', { className: 'rf-button', type: 'button', style: { justifySelf: 'start' }, disabled: busy, onClick: () => onSaveNumbers({ [check.stableId]: { kind: 'descriptive' } }) }, '其实是描述性')))))
            : null,
          unresolved.length > 12 ? h('p', { className: 'rf-muted' }, `还有 ${unresolved.length - 12} 条，补齐后会继续减少。`) : null),
        h('div', { className: 'rf-card' },
          h('div', { className: 'rf-actions', style: { justifyContent: 'space-between' } },
            h('h3', null, '逐句事实回查'),
            factSummary && factSummary.numbered
              ? h(Chip, { tone: factTone(factSummary) }, factSummary.pass ? '全部对上事实' : `${factIssues.length} 句待确认`)
              : h(Chip, null, '暂无数字')),
          h('p', { className: 'rf-muted' }, factSummary && factSummary.numbered
            ? `${factSummaryText(factSummary)} 逐句把句内数值、单位与事实表比对；约数与区间只提示，无法解析时标“需人工确认”。`
            : '稿子里出现数字后，这里会逐句把句内数值、单位与事实表比对，并列出引用的 factKey。'),
          factIssues.length
            ? h(FactIssueList, { rows: factIssues, limit: 12 })
            : (factSummary && factSummary.numbered ? h('p', { className: 'rf-muted' }, '所有数字都能对上事实表；可以到「稿件」逐句查看引用。') : null),
          factIssues.length > 12 ? h('p', { className: 'rf-muted' }, `还有 ${factIssues.length - 12} 句，请到「稿件」逐句查看。`) : null),
        h('div', { className: 'rf-split' },
          h('div', { className: 'rf-card' },
            h('div', { className: 'rf-actions', style: { justifyContent: 'space-between' } },
              h('h3', null, '事实表'),
              h('div', { className: 'rf-actions' },
                h('span', { className: 'rf-muted' }, dirty ? '有未保存改动' : '已保存'),
                h('button', { className: 'rf-button', type: 'button', 'data-primary': 'true', disabled: busy || !dirty || Boolean(parseError), onClick: () => onSave('Facts', text) }, busy ? '保存中…' : '保存并核对'))),
            h('p', { className: 'rf-muted' }, '每条 run 必须有 source 和 scope；Token 总数必须等于 read + input + output；expect 与实际不一致会直接报错。'),
            parseError ? h('p', { className: 'rf-error' }, `JSON 格式错误：${parseError}`) : null,
            h('textarea', {
              className: 'rf-textarea',
              'data-code': 'true',
              value: text,
              spellCheck: false,
              onChange: (event) => setText(event.target.value),
            })),
          h('div', { className: 'rf-card' },
            h('h3', null, '计算结果'),
            entries.length === 0
              ? h('p', { className: 'rf-muted' }, '保存后会在这里看到 tokens、cost、diff、pct 等派生值。')
              : h('table', { className: 'rf-table' },
                h('thead', null, h('tr', null, h('th', null, '事实'), h('th', null, '值'))),
                h('tbody', null, entries.map(([key, value]) => h('tr', { key },
                  h('td', null, h('code', null, key)),
                  h('td', null, String(value)))))))));
    }

    function VoiceRow({ row, busy, uploading, onUpload, onDelete }) {
      return h('div', { className: 'rf-row', style: { gridTemplateColumns: '88px minmax(0,1fr) 150px' } },
        h('code', null, row.stableId),
        h('div', null,
          h('p', null, row.sub),
          h('p', { className: 'rf-row-sub' }, row.voice ? `${row.voice.duration.toFixed(2)}s · ${Math.round(row.voice.bytes / 1024)} KB` : '还没有配音')),
        h('div', { className: 'rf-actions', style: { justifyContent: 'flex-end' } },
          h('label', { className: 'rf-button', style: { cursor: 'pointer' } },
            uploading ? '上传中…' : (row.voice ? '替换' : '上传 WAV'),
            h('input', {
              type: 'file',
              accept: 'audio/wav,audio/x-wav,.wav',
              style: { display: 'none' },
              disabled: busy || uploading,
              onChange: (event) => { const file = event.target.files && event.target.files[0]; event.target.value = ''; if (file) onUpload(row.stableId, file); },
            })),
          row.voice ? h('button', { className: 'rf-button', type: 'button', disabled: busy || uploading, onClick: () => onDelete(row.stableId) }, '删除') : null));
    }

    /**
     * One explicit confirmation for a paid LWB voice call. It shows the same
     * range the gateway bound: work/version, exact sentences, characters,
     * provider/model, replaced recordings and the unknown cost basis.
     */
    function VoiceConsentCard({ quote, busy, error, onConfirm, onCancel }) {
      if (!quote) return null;
      const range = quote.range || {};
      const chapters = (range.chapters || []).map((chapter) => `${String(chapter.index + 1).padStart(2, '0')} ${chapter.name}`).join('、');
      const replaced = quote.replaces && quote.replaces.count
        ? `会替换 ${quote.replaces.count} 句已有声音：${(quote.replaces.rows || []).slice(0, 8).map((row) => `第 ${row.index} 句`).join('、')}${quote.replaces.count > 8 ? ' 等' : ''}`
        : '不会替换任何已有配音';
      const balance = (quote.cost && quote.cost.balance) || {};
      const costText = quote.cost && quote.cost.known
        ? `费用：${quote.cost.estimated} ${quote.cost.unit || ''}`
        : '费用：未知。没有可靠的 LWB 配音单价，不按 0 元或模拟账单展示，实际以 LWB 账号积分结算为准。';
      const balanceText = balance.known
        ? `当前余额 ${balance.available} ${balance.unit || 'LWB 积分'}${balance.minimumPoints ? `（服务最低 ${balance.minimumPoints}）` : ''}。`
        : '当前余额未知。';
      const expires = quote.expiresAt ? new Date(quote.expiresAt).toLocaleTimeString('zh-CN', { hour12: false }) : '';
      const textLimit = quote.limits && quote.limits.textChars ? `，单句上限 ${quote.limits.textChars} 字` : '';
      const accountBound = Boolean(quote.route && quote.route.accountBound);
      const label = quote.action === 'preview'
        ? '同意并试听'
        : quote.action === 'full'
          ? `同意并重配 ${range.sent} 句`
          : `同意并补配 ${range.sent} 句`;
      return h('div', { className: 'rf-card', 'data-voice-consent': quote.id },
        h('div', { className: 'rf-actions', style: { justifyContent: 'space-between' } },
          h('h3', null, `配音确认 · ${quote.actionLabel || ''}`),
          h(Chip, { tone: quote.blocked ? 'red' : 'orange' }, quote.blocked ? '只读 · 不能提交' : '一次有效')),
        h('p', { className: 'rf-muted' }, `作品：${quote.project ? `${quote.project.number} ${quote.project.title}` : '当前作品'} · 版本 r${quote.project ? quote.project.revision : '?'}。`),
        h('p', { className: 'rf-muted' }, `范围：${chapters || '—'}；第 ${range.firstIndex}–${range.lastIndex} 句，共 ${range.sent} 句 / 发送 ${range.chars} 字${textLimit}。`),
        range.preview
          ? h('p', null, `将朗读：「${range.preview.text}」`)
          : null,
        h('p', { className: 'rf-muted' }, `供应商与模型：${(quote.route && quote.route.providerLabel) || 'LWB 配音'} · ${(quote.route && quote.route.model) || '未知'}；音色：${(quote.voice && quote.voice.voiceId) || '系统音色'}，语速 ${quote.voice ? quote.voice.rate : '—'}、音量 ${quote.voice ? quote.voice.volume : '—'}、音调 ${quote.voice ? quote.voice.pitch : '—'}。`),
        h('p', { className: 'rf-muted' }, `${replaced}。${(quote.action === 'fill' || quote.action === 'preview') && quote.preserves && quote.preserves.count ? `保留 ${quote.preserves.count} 句现有配音和词时间表。` : ''}`),
        h('p', { className: 'rf-muted' }, accountBound
          ? '账号：已绑定当前 LWB 账号；提交前会再核对账号、路由和积分。'
          : '账号：没有可用的 LWB 账号身份，当前只能查看范围。需要云端配音时请先登录并重新确认，或逐句上传本地 WAV。'),
        h('p', { className: 'rf-muted' }, `${costText} ${balanceText}`),
        quote.blocked ? h('p', { className: 'rf-error' }, quote.blockReason) : null,
        quote.blocked || !accountBound
          ? h('p', { className: 'rf-muted' }, '不走云端也可以：取消本卡后，在声音页用每一句的「上传 WAV」补录本地录音；查看范围、取消或刷新都不会提交配音，也不产生费用。')
          : null,
        error ? h('p', { className: 'rf-error' }, error) : null,
        h('p', { className: 'rf-muted' }, `确认在 ${expires || '短时内'} 前有效，只使用一次；取消或刷新不会调用配音服务。`),
        h('div', { className: 'rf-actions' },
          h('button', { className: 'rf-button', type: 'button', disabled: busy, onClick: onCancel }, '取消'),
          h('button', {
            className: 'rf-button', type: 'button', 'data-primary': 'true',
            disabled: busy || quote.blocked, onClick: onConfirm,
          }, busy ? '提交中…' : label)));
    }

    function VoiceTab({ plan, voice, busy, uploadingId, onUpload, onDelete, onRefresh, account, onQuote, onGenerate, onSmoke, run, onCancel }) {
      const rows = (voice && voice.rows) || [];
      const complete = voice && voice.complete;
      const voiced = voice ? voice.voiced : 0;
      const missing = Math.max(0, plan.rows.length - voiced);
      // Viewing the range is local and free. Only submitting to LWB needs a
      // signed-in, configured account; local WAV upload stays available.
      const paidBlocked = !account || !account.authenticated || !account.configured;
      const rangeAction = missing > 0 ? 'fill' : 'full';
      const [smoke, setSmoke] = React.useState(null);
      const [testing, setTesting] = React.useState(false);
      const [smokeError, setSmokeError] = React.useState('');
      const [consent, setConsent] = React.useState(null);
      const [consentBusy, setConsentBusy] = React.useState(false);
      const [consentError, setConsentError] = React.useState('');
      const running = run && ['queued', 'running', 'cancelling'].includes(run.status)
        && (run.kind === 'voice' || run.kind === 'production');
      const latest = running ? [...(run.progress || [])].reverse().find((item) => item.done !== undefined) : null;
      const requestQuote = async (action) => {
        setTesting(true);
        setSmokeError('');
        setConsentError('');
        try {
          const result = await onQuote(action);
          if (!result || !result.needed || !result.quote) {
            setSmokeError('没有需要提交的句子。');
            return;
          }
          setConsent(result.quote);
        } catch (cause) {
          setSmokeError(cause.message);
        } finally {
          setTesting(false);
        }
      };
      const confirmConsent = async () => {
        setConsentBusy(true);
        setConsentError('');
        try {
          if (consent.action === 'preview') {
            setSmoke(await onSmoke(consent));
          } else {
            await onGenerate(consent);
          }
          setConsent(null);
        } catch (cause) {
          setConsentError(cause.message);
        } finally {
          setConsentBusy(false);
        }
      };
      return h('div', { className: 'rf-card' },
        h('div', { className: 'rf-actions', style: { justifyContent: 'space-between' } },
          h('h3', null, complete ? '声音 · 已就绪' : `声音 · ${voiced}/${plan.rows.length} 句`),
          h('div', { className: 'rf-actions' },
            running
              ? h(Chip, { tone: 'orange' }, latest ? `配音 ${latest.done}/${latest.total}` : `配音 ${run.phase}`)
              : h('span', { className: 'rf-chip', 'data-tone': complete ? 'green' : 'orange' }, complete ? '全部有配音' : '还差配音'),
            running
              ? h('button', { className: 'rf-button', type: 'button', onClick: onCancel }, '取消')
              : h('button', { className: 'rf-button', type: 'button', onClick: onRefresh }, '刷新'),
            running ? null : h('button', {
              className: 'rf-button', type: 'button', 'data-voice-range': rangeAction,
              disabled: busy || testing, onClick: () => void requestQuote(rangeAction),
            }, testing ? '准备中…' : (missing > 0 ? '查看补配范围' : '查看全部范围')),
            running ? null : h('button', { className: 'rf-button', type: 'button', disabled: testing || paidBlocked, onClick: () => void requestQuote('preview') }, testing ? '准备中…' : '试配一句'),
            running || missing === 0 ? null : h('button', {
              className: 'rf-button', type: 'button', 'data-primary': 'true',
              disabled: busy || paidBlocked || testing, onClick: () => void requestQuote('fill'),
            }, `用 LWB 补配 ${missing} 句`))),
        !account
          ? h('p', { className: 'rf-muted' }, '正在确认 LWB 配音账号；现在就可以查看范围，或用每一句的「上传 WAV」补录本地录音。')
          : null,
        account && !account.authenticated
          ? h('p', { className: 'rf-error' }, account.reason || '还没有登录 LWB 账号：可以查看范围、逐句上传本地 WAV；云端配音需登录后重新确认。')
          : null,
        account && account.authenticated && !account.configured
          ? h('p', { className: 'rf-error' }, account.reason || 'LWB 配音服务暂不可用。范围仍可查看，也可以逐句上传本地 WAV。')
          : null,
        smokeError ? h('p', { className: 'rf-error' }, smokeError) : null,
        consent
          ? h(VoiceConsentCard, {
            quote: consent,
            busy: consentBusy,
            error: consentError,
            onConfirm: () => void confirmConsent(),
            onCancel: () => { setConsent(null); setConsentError(''); },
          })
          : null,
        smoke
          ? h('div', { className: 'rf-card', style: { background: 'var(--lwb-blue-soft)' } },
            h('p', { className: 'rf-muted' }, `试配成功：第 1 句「${smoke.text}」· ${Number(smoke.duration).toFixed(2)} 秒`),
            h('audio', { controls: true, src: `data:${smoke.mediaType};base64,${smoke.data}`, style: { width: '100%' } }))
          : null,
        h('p', { className: 'rf-muted' }, '查看范围不会提交配音，也不产生费用。逐句合成、按文字缓存，改一句只重配一句；要用自己的录音时，用下面的「上传 WAV」补录本地文件。'),
        rows.length === 0
          ? h('p', { className: 'rf-muted' }, '还没有句子，先保存口播稿。')
          : plan.chapters.map((chapter) => h('div', { key: chapter.index, style: { marginBottom: 10 } },
            h('div', { className: 'rf-actions', style: { justifyContent: 'space-between' } },
              h('b', null, `${String(chapter.index + 1).padStart(2, '0')} ${chapter.name}`),
              h('span', { className: 'rf-muted' }, `${chapter.lines} 句`)),
            rows.filter((row) => row.chapterIndex === chapter.index).map((row) => h(VoiceRow, {
              key: row.stableId,
              row,
              busy,
              uploading: uploadingId === row.stableId,
              onUpload,
              onDelete,
            })))));
    }


    function CutTab({ detail, plan, voice, run, previewImage, video, chapter, setChapter, busy, onProduce, onCancel, onPreview, onLoadVideo, covers, archive, archiveCheck, onCovers, onArchive, onCheckArchive }) {
      const errors = plan.diagnostics.filter((item) => item.level === 'error');
      const numbers = (plan.summary && plan.summary.numbers) || { unresolved: 0 };
      const checks = [
        ['剧本', plan.rows.length > 0, plan.rows.length > 0 ? `${plan.rows.length} 句` : '还没有句子'],
        ['分镜', plan.shots.length > 0, plan.shots.length > 0 ? `${plan.shots.length} 个镜头` : '还没有镜头'],
        ['事实', !errors.some((item) => item.code === 'FACTS'), errors.some((item) => item.code === 'FACTS') ? '事实表有错误' : '通过'],
        ['数字来源', numbers.unresolved === 0, numbers.unresolved === 0 ? '通过' : `${numbers.unresolved} 条待补`],
        ['配音', Boolean(voice && voice.complete), voice && voice.complete ? `${voice.voiced} 句` : '配音未完成'],
      ];
      const canProduce = checks.every(([, ok]) => ok) && !busy;
      // Only a produce run belongs in this card; covers/archive runs replace the
      // same `run` state and must not look like a cut in progress.
      const produceRun = run && run.kind === 'produce' ? run : null;
      const running = produceRun && ['queued', 'running', 'cancelling'].includes(produceRun.status);
      const result = produceRun && produceRun.status === 'succeeded' ? produceRun.result : null;
      return h('div', { style: { display: 'grid', gap: 14 } },
        h('div', { className: 'rf-card' },
          h('div', { className: 'rf-actions', style: { justifyContent: 'space-between' } },
            h('h3', null, '出片'),
            h('div', { className: 'rf-actions' },
              running ? h('button', { className: 'rf-button', type: 'button', onClick: onCancel }, '取消')
                : h('button', { className: 'rf-button', type: 'button', 'data-primary': 'true', disabled: !canProduce, onClick: onProduce }, '开始出片'))),
          h('ul', { className: 'rf-check-list', style: { marginTop: 8 } }, checks.map(([label, ok, detail]) => h('li', { key: label, className: 'rf-check', 'data-status': ok ? 'ok' : 'warn' },
            h('i', { className: 'rf-dot', 'aria-hidden': 'true' }),
            h('div', null, h('b', null, `${label}：${ok ? '就绪' : '未就绪'}`), h('span', null, detail))))),
          h('p', { className: 'rf-muted' }, '逐章渲染并复用未变章节；完成后自动混音、验收。验收不通过不会标记为可交付。'),
          produceRun ? h('div', { style: { marginTop: 10 } },
            h('p', { className: 'rf-muted' }, `任务 ${produceRun.status} · ${produceRun.phase}`),
            h('ul', { className: 'rf-check-list' }, (produceRun.progress || []).slice(-6).map((item, index) => h('li', { key: index, className: 'rf-check', 'data-status': 'warn' },
              h('i', { className: 'rf-dot', 'aria-hidden': 'true' }),
              h('div', null, h('b', null, item.label || item.phase || item.chapter || '进行中'), h('span', null, item.chapter ? `${item.chapter}${item.reused ? ' · 复用' : ' · 渲染'}` : '')))))) : null,
          produceRun && produceRun.error ? h('p', { className: 'rf-error' }, produceRun.error) : null,
          result ? h('div', { className: 'rf-card', style: { marginTop: 10 } },
            h('div', { className: 'rf-actions', style: { justifyContent: 'space-between' } },
              h('h3', null, result.pass ? '验收通过' : '验收未通过'),
              h('span', { className: 'rf-chip', 'data-tone': result.pass ? 'green' : 'red' }, result.pass ? '可交付' : '需处理')),
            h('table', { className: 'rf-table' }, h('tbody', null,
              h('tr', null, h('td', null, '时长'), h('td', null, `${Number(result.duration || 0).toFixed(2)} 秒`)),
              h('tr', null, h('td', null, '响度'), h('td', null, `${result.lufs} LUFS / 峰值 ${result.peak} dBFS`)),
              h('tr', null, h('td', null, '黑帧'), h('td', null, result.black && result.black.length ? result.black.join(', ') : '无')),
              h('tr', null, h('td', null, '静止段'), h('td', null, result.still && result.still.length ? result.still.map((row) => `${row[0]}–${row[1]}s`).join('；') : '无')))),
            video ? h('video', { controls: true, src: video, style: { width: '100%', marginTop: 8, borderRadius: 8 } }) : h('button', { className: 'rf-button', type: 'button', style: { marginTop: 8 }, onClick: onLoadVideo }, '载入审片版')) : null,
          !result && detail.delivery && detail.delivery.pass
            ? h('div', { className: 'rf-card', style: { marginTop: 10 } },
              h('div', { className: 'rf-actions', style: { justifyContent: 'space-between' } },
                h('h3', null, '已交付'),
                h('span', { className: 'rf-chip', 'data-tone': 'green' }, '验收通过')),
              h('p', { className: 'rf-muted' }, `${Number(detail.delivery.duration || 0).toFixed(1)} 秒 · 上一版成片仍在，可直接播放审片版。`),
              video
                ? h('video', { controls: true, src: video, style: { width: '100%', marginTop: 8, borderRadius: 8 } })
                : h('button', { className: 'rf-button', type: 'button', style: { marginTop: 8 }, onClick: onLoadVideo }, '载入审片版'))
            : null),
        h('div', { className: 'rf-card' },
          h('div', { className: 'rf-actions', style: { justifyContent: 'space-between' } },
            h('h3', null, '交付'),
            h('div', { className: 'rf-actions' },
              h('button', { className: 'rf-button', type: 'button', disabled: busy, onClick: onCovers }, '生成封面'),
              h('button', { className: 'rf-button', type: 'button', disabled: busy, onClick: onArchive }, '生成归档'),
              h('button', { className: 'rf-button', type: 'button', disabled: busy, onClick: onCheckArchive }, '校验归档'))),
          h('p', { className: 'rf-muted' }, '封面按 16:9、4:3、3:4 各生成一张；归档记录配置、定稿配音、素材与成片摘要，校验会重读源文件。'),
          archiveCheck ? h('p', { className: archiveCheck.ok ? 'rf-notice' : 'rf-error' }, archiveCheck.ok ? `归档校验通过：${archiveCheck.checked} 项。` : `归档校验失败：${archiveCheck.problems.map((item) => `${item.file}（${item.reason}）`).join('；')}`) : null,
          archive ? h('p', { className: 'rf-muted' }, `归档已生成：${archive.files} 个文件、${archive.assets} 条素材。`) : null,
          Object.keys(covers).length
            ? h('div', { className: 'rf-lib', style: { marginTop: 8 } }, Object.entries(covers).map(([name, data]) => h('article', { className: 'rf-lib-item', key: name },
              h('img', { src: data, alt: name, style: { width: '100%', borderRadius: 6 } }),
              h('strong', null, name))))
            : null),
        h('div', { className: 'rf-card' },
          h('div', { className: 'rf-actions', style: { justifyContent: 'space-between' } },
            h('h3', null, '预览本章'),
            h('div', { className: 'rf-actions' },
              h('select', { className: 'rf-select', style: { width: 200 }, value: chapter, onChange: (event) => setChapter(event.target.value) },
                plan.chapters.map((item) => h('option', { key: item.index, value: `h${item.index + 1}` }, `${String(item.index + 1).padStart(2, '0')} ${item.name}`))),
              h('button', { className: 'rf-button', type: 'button', disabled: !voice || !voice.complete || running, onClick: () => onPreview(chapter) }, '生成联系表'))),
          h('p', { className: 'rf-muted' }, '预览会编译本章并截取关键帧；未配音时不能预览。'),
          previewImage ? h('img', { src: previewImage, alt: '本章预览', style: { width: '100%', borderRadius: 8, marginTop: 8 } }) : null));
    }

    function ProposalShot({ shot }) {
      const tone = shot.confidence === 'high' ? 'green' : shot.confidence === 'low' ? 'red' : 'orange';
      return h('div', { className: 'rf-row', style: { gridTemplateColumns: '48px minmax(0,1fr) 92px' } },
        h('code', null, `#${shot.order + 1}`),
        h('div', null,
          h('p', null, `${shot.layout} · ${shot.sources.map((source) => `${source.id}${source.in === undefined ? '' : `@${source.in}`}`).join(' / ')}`),
          h('p', { className: 'rf-row-sub' }, shot.rationale)),
        h(Chip, { tone }, shot.confidence === 'high' ? '有把握' : shot.confidence === 'low' ? '需确认' : '一般'));
    }

    function ProposalChapter({ chapter, shots, approved, busy, onApprove }) {
      return h('div', { className: 'rf-card', style: { gap: 6 } },
        h('div', { className: 'rf-actions', style: { justifyContent: 'space-between' } },
          h('div', null,
            h('b', null, `${String(chapter.index + 1).padStart(2, '0')} ${chapter.name}`),
            h('p', { className: 'rf-muted', style: { marginTop: 2 } }, `${chapter.lines} 句 · ${chapter.shotCount} 镜 · ${chapter.confidence === 'high' ? '证据充分' : chapter.confidence === 'low' ? '有低置信镜头' : '可用'}`)),
          approved
            ? h(Chip, { tone: 'green' }, '已通过')
            : h('button', { className: 'rf-button', type: 'button', disabled: busy, onClick: () => onApprove(chapter.index) }, '通过本章')),
        shots.map((shot) => h(ProposalShot, { key: `${shot.order}-${shot.line}`, shot })));
    }

    function SuggestionCard({ suggestion, stale, currentRevision, busy, onApply, onDiscard }) {
      const [showShots, setShowShots] = React.useState(false);
      const applied = suggestion.status === 'applied';
      const editedAfterApply = applied && suggestion.appliedRevision !== undefined
        && Number(suggestion.appliedRevision) !== Number(currentRevision);
      const stats = suggestion.stats || {};
      const shots = Array.isArray(suggestion.shots) ? suggestion.shots : [];
      const exceptions = Array.isArray(suggestion.exceptions) ? suggestion.exceptions : [];
      const tone = applied ? 'green' : stale ? 'red' : 'orange';
      return h('div', { className: 'rf-card', style: { gap: 8 }, 'data-suggestion-status': suggestion.status },
        h('div', { className: 'rf-actions', style: { justifyContent: 'space-between' } },
          h('div', null,
            h('h3', null, 'AI 语义选镜建议'),
            h('p', { className: 'rf-muted' }, suggestion.summary)),
          h('div', { className: 'rf-actions' },
            h(Chip, { tone: 'blue' }, '场景模型 · 建议'),
            h(Chip, { tone }, applied ? (editedAfterApply ? '已采用 · 之后有修改' : '已采用') : stale ? '已过期' : '未采用'))),
        h('p', { className: 'rf-muted' },
          `${suggestion.chapters ? suggestion.chapters.length : 0} 章 · ${shots.length} 镜 · ${Number(stats.high || 0)} 镜有把握 / ${Number(stats.medium || 0)} 镜一般 / ${Number(stats.low || 0)} 镜需确认 · ${ago(suggestion.createdAt)}`),
        stale ? h('p', { className: 'rf-error' }, '稿件或素材已更新，这份建议已过期，不能采用。请重新生成建议。') : null,
        editedAfterApply ? h('p', { className: 'rf-muted' }, '采用之后又手动修改过当前分镜；以「分镜」里的当前内容为准。') : null,
        exceptions.length
          ? h('div', null,
            h('p', { className: 'rf-muted' }, '模型标为需要核对：'),
            h('ul', { className: 'rf-check-list' }, exceptions.map((item, index) => h('li', { key: index, className: 'rf-check', 'data-status': 'warn' },
              h('i', { className: 'rf-dot', 'aria-hidden': 'true' }),
              h('div', null, h('b', null, item.chapterName || '全片'), h('span', null, item.reason))))))
          : null,
        h('div', { className: 'rf-actions' },
          h('button', { className: 'rf-button', type: 'button', onClick: () => setShowShots((value) => !value) }, showShots ? '收起建议镜头' : `查看 ${shots.length} 个建议镜头`)),
        showShots
          ? h('div', null,
            h('p', { className: 'rf-muted' }, '建议镜头按口播顺序排列；一个镜头从它绑定的句子起，覆盖到下一个建议镜头或本章结尾。'),
            shots.slice().sort((left, right) => left.order - right.order).map((shot) => h(ProposalShot, { key: `${shot.order}-${shot.line}`, shot })))
          : null,
        !applied
          ? h('div', null,
            h('div', { className: 'rf-actions' },
              h('button', { className: 'rf-button', type: 'button', 'data-primary': 'true', disabled: busy || stale, onClick: onApply }, busy ? '处理中…' : '采用建议并替换分镜'),
              h('button', { className: 'rf-button', type: 'button', disabled: busy, onClick: onDiscard }, '忽略建议')),
            h('p', { className: 'rf-muted' }, '只有点击「采用建议并替换分镜」才会替换当前分镜；采用后仍可在高级模式中手动修改。'))
          : h('p', { className: 'rf-muted' }, '已采用为当前分镜；之后仍可在高级模式中手动修改。'));
    }

    function StoryboardTab({
      detail, plan, busy, onSave, proposal, suggestion, semanticBusy, semanticMode, semanticError,
      onSuggest, onApplySuggestion, onDiscardSuggestion, onApproveChapter, onApproveAll, onRedraft,
      onEditLine, editingLineId,
    }) {
      const [showJson, setShowJson] = React.useState(false);
      const [text, setText] = React.useState(detail.storyboard);
      const dirty = text !== detail.storyboard;
      let parseError = '';
      try { JSON.parse(text); } catch (error) { parseError = error.message; }
      const pending = proposal && proposal.status !== 'approved';
      const approved = new Set((proposal && proposal.approvedChapters) || []);
      const suggestionStale = Boolean(suggestion && suggestion.status === 'suggested'
        && Number(suggestion.baseRevision) !== Number(detail.episode.revision));
      return h('div', { style: { display: 'grid', gap: 14 } },
        onEditLine && plan.rows.length
          ? h('div', { className: 'rf-card', 'data-edit-launcher': 'true' },
            h('div', { className: 'rf-actions', style: { justifyContent: 'space-between' } },
              h('div', null,
                h('h3', null, '改稿与节奏'),
                h('p', { className: 'rf-muted' }, '不用手写 JSON：选一句，改文字、换这句的 WAV、调镜头入点与数字动画，先看前后变化再采纳。')),
              h(Chip, { tone: 'blue' }, '逐句修改')),
            h(SentencePicker, { plan, onOpen: (lineId) => onEditLine(lineId, null) }),
            h('p', { className: 'rf-muted' }, '也可以直接在下方镜头表里点「改稿」，会同时选中这句和那个镜头。'))
          : null,
        h('div', { className: 'rf-card' },
          h('div', { className: 'rf-actions', style: { justifyContent: 'space-between' } },
            h('div', null,
              h('h3', null, 'AI 语义选镜'),
              h('p', { className: 'rf-muted' }, '把逐句口播、章节、素材的标题/时长/打点与当前草案摘要交给场景模型（不发送文件路径、日志或缩略图），生成只作参考的选镜建议；不会自动采用或确认分镜。')),
            h('button', { className: 'rf-button', type: 'button', disabled: busy || !plan.rows.length, onClick: onSuggest }, semanticMode === 'suggest' ? 'AI 正在选镜…' : 'AI 语义选镜')),
          semanticError ? h('p', { className: 'rf-error', role: 'alert' }, `AI 语义选镜未生成建议：${semanticError}`) : null,
          semanticMode === 'suggest' ? h('p', { className: 'rf-muted' }, '正在逐句阅读稿件并比对素材，可能需要一会儿；当前分镜不会改动。') : null,
          suggestion
            ? h(SuggestionCard, {
              suggestion,
              stale: suggestionStale,
              currentRevision: detail.episode.revision,
              busy,
              onApply: onApplySuggestion,
              onDiscard: onDiscardSuggestion,
            })
            : (!semanticBusy && !semanticError
              ? h('p', { className: 'rf-muted' }, '模型不可用或输出不合格时不会保存建议，也不会改动当前分镜。')
              : null)),
        pending
          ? h('div', { className: 'rf-card' },
            h('div', { className: 'rf-actions', style: { justifyContent: 'space-between' } },
              h('div', null,
                h('h3', null, '分镜提案'),
                h('p', { className: 'rf-muted' }, proposal.summary)),
              h('div', { className: 'rf-actions' },
                h('button', { className: 'rf-button', type: 'button', disabled: busy, onClick: onApproveAll }, '全部通过'),
                h('button', { className: 'rf-button', type: 'button', disabled: busy, onClick: onRedraft }, '重新提案'))),
            proposal.exceptions && proposal.exceptions.length
              ? h('div', null,
                h('p', { className: 'rf-muted' }, '需要你看一眼：'),
                h('ul', { className: 'rf-check-list' }, proposal.exceptions.map((item, index) => h('li', { key: index, className: 'rf-check', 'data-status': 'warn' },
                  h('i', { className: 'rf-dot', 'aria-hidden': 'true' }),
                  h('div', null, h('b', null, item.chapterName || '全片'), h('span', null, item.reason))))))
              : null,
            proposal.chapters.map((chapter) => h(ProposalChapter, {
              key: chapter.index,
              chapter,
              shots: proposal.shots.filter((shot) => shot.chapterIndex === chapter.index).sort((left, right) => left.order - right.order),
              approved: approved.has(chapter.index),
              busy,
              onApprove: onApproveChapter,
            })))
          : null,
        h('div', { className: 'rf-card' },
          h('div', { className: 'rf-actions', style: { justifyContent: 'space-between' } },
            h('h3', null, '分镜'),
            h('div', { className: 'rf-actions' },
              proposal && proposal.status === 'approved'
                ? h('button', { className: 'rf-button', type: 'button', disabled: busy, onClick: onRedraft }, '重新提案')
                : !proposal
                  ? h('button', { className: 'rf-button', type: 'button', disabled: busy, onClick: onRedraft }, '生成确定性草案')
                  : null,
              h('button', { className: 'rf-button', type: 'button', onClick: () => setShowJson((value) => !value) }, showJson ? '收起 JSON' : '高级：编辑 JSON'),
              h('span', { className: 'rf-muted' }, dirty ? '有未保存改动' : '已保存'))),
          proposal && proposal.status === 'approved' ? h('p', { className: 'rf-notice' }, '分镜已确认。改稿或改素材后可以重新提案。') : null,
          showJson
            ? h('div', null,
              h('p', { className: 'rf-muted' }, 'shots 按口播顺序排列；每章首镜必须绑定该章第一句。'),
              parseError ? h('p', { className: 'rf-error' }, `JSON 格式错误：${parseError}`) : null,
              h('textarea', {
                className: 'rf-textarea',
                'data-code': 'true',
                value: text,
                spellCheck: false,
                onChange: (event) => setText(event.target.value),
              }),
              h('div', { className: 'rf-actions' },
                h('button', { className: 'rf-button', type: 'button', 'data-primary': 'true', disabled: busy || !dirty || Boolean(parseError), onClick: () => onSave('Storyboard', text) }, busy ? '保存中…' : '保存并校验')))
            : h('p', { className: 'rf-muted' }, plan.shots.length ? `当前已确认 ${plan.shots.length} 个镜头。` : '还没有确认的镜头。')),
        h('div', { className: 'rf-card' },
          h('h3', null, '镜头'),
          plan.shots.length === 0
            ? h('p', { className: 'rf-muted' }, '还没有镜头。生成 AI 建议或草案并采用，或直接编辑 JSON 保存，这里会列出引擎实际会编译的镜头。')
            : h('div', { style: { overflowX: 'auto' } }, h('table', { className: 'rf-table' },
              h('thead', null, h('tr', null, h('th', null, '#'), h('th', null, '句'), h('th', null, '版式'), h('th', null, '素材'), onEditLine ? h('th', null, '改稿') : null)),
              h('tbody', null, plan.shots.map((shot) => h('tr', {
                key: shot.index,
                'data-editing': editingLineId === shot.line ? 'true' : 'false',
              },
              h('td', null, shot.index),
              h('td', null, h('code', null, shot.line)),
              h('td', null, shot.layout),
              h('td', null, Array.isArray(shot.sources)
                ? shot.sources.map((source) => (typeof source === 'string' ? source : source?.id)).filter(Boolean).join(' / ')
                : ''),
              onEditLine
                ? h('td', null, h('button', {
                  className: 'rf-button', type: 'button', 'data-edit-shot': shot.index,
                  onClick: () => onEditLine(shot.line, shot.index),
                }, '改稿'))
                : null)))))));
    }


    function PlannedStage({ title, summary, items }) {
      return h('div', { className: 'rf-card' },
        h('h3', null, title),
        h('p', { className: 'rf-muted' }, summary),
        h('ul', { className: 'rf-check-list' }, items.map((item) => h('li', { className: 'rf-check', 'data-status': 'warn', key: item },
          h('i', { className: 'rf-dot', 'aria-hidden': 'true' }),
          h('div', null, h('b', null, item), h('span', null, '下一阶段接入'))))));
    }

    function SentencePicker({ plan, onOpen }) {
      const rows = editPlanRows(plan);
      const first = rows[0] || null;
      const [chapterIndex, setChapterIndex] = React.useState(() => (first && Number.isInteger(first.chapterIndex) ? first.chapterIndex : 0));
      const [lineId, setLineId] = React.useState(() => (first ? first.stableId : ''));
      if (!rows.length) return null;
      const inChapter = rows.filter((row) => row.chapterIndex === chapterIndex);
      const selected = inChapter.some((row) => row.stableId === lineId)
        ? lineId
        : (inChapter[0] ? inChapter[0].stableId : '');
      const changeChapter = (value) => {
        const next = Number(value);
        setChapterIndex(next);
        const nextFirst = rows.find((row) => row.chapterIndex === next);
        setLineId(nextFirst ? nextFirst.stableId : '');
      };
      return h('div', { className: 'rf-edit-picker' },
        h('div', { className: 'rf-edit-inline' },
          h('div', { className: 'rf-field' },
            h('label', { htmlFor: 'rf-edit-chapter' }, '章节'),
            h('select', {
              id: 'rf-edit-chapter', className: 'rf-select', value: chapterIndex,
              onChange: (event) => changeChapter(event.target.value),
            }, (plan.chapters || []).map((chapter) => h('option', { key: chapter.index, value: chapter.index },
              `${String(chapter.index + 1).padStart(2, '0')} ${chapter.name}`)))),
          h('div', { className: 'rf-field' },
            h('label', { htmlFor: 'rf-edit-line' }, '句子'),
            h('select', {
              id: 'rf-edit-line', className: 'rf-select', value: selected,
              onChange: (event) => setLineId(event.target.value),
            }, inChapter.map((row, index) => h('option', { key: row.stableId, value: row.stableId },
              `第 ${index + 1} 句 · ${editExcerpt(row.sub, 26)}`)))),
          h('button', {
            className: 'rf-button', type: 'button', 'data-primary': 'true', 'data-edit-open': 'true',
            disabled: !selected, onClick: () => onOpen(selected),
          }, '改稿与节奏')));
    }

    function SentenceEditPanel({ api, episodeId, detail, plan, target, voice, resumeRun, sideChat, onClose, onSwitchLine, onChanged, onDirtyChange, onUnsavedChange }) {
      const revision = detail.episode.revision;
      const [state, setState] = React.useState({ mode: 'loading', candidate: null, undo: null });
      const [form, setForm] = React.useState(null);
      const [baseline, setBaseline] = React.useState(null);
      const [voiceDraft, setVoiceDraft] = React.useState(null);
      const [voicePending, setVoicePending] = React.useState(false);
      // A shot's stored in-point is visible in `plan`; `offTouched` only says
      // whether the creator explicitly changed the seconds field, so an
      // untouched field is omitted instead of resetting the shot to zero.
      const [offTouched, setOffTouched] = React.useState(false);
      const [busy, setBusy] = React.useState('');
      // The prop revision comes from the page's last load. An apply/undo
      // response carries the revision the server really wrote, so keep that
      // confirmed number and let it lead until the page catches up.
      const [confirmedRevision, setConfirmedRevision] = React.useState(null);
      const liveRevision = editLiveRevision(revision, confirmedRevision);
      const noteRevision = (value) => {
        const next = Number(value);
        if (Number.isFinite(next)) {
          setConfirmedRevision((current) => editLiveRevision(current, next));
        }
      };
      const [error, setError] = React.useState('');
      const [notice, setNotice] = React.useState('');
      const [confirm, setConfirm] = React.useState(null);
      const [editRun, setEditRun] = React.useState(null);
      const [clips, setClips] = React.useState({ before: '', after: '' });
      const [applied, setApplied] = React.useState('');
      const alive = React.useRef(true);
      const closeRef = React.useRef(() => {});
      const voiceInput = React.useRef(null);
      const beforeVideo = React.useRef(null);
      const afterVideo = React.useRef(null);
      const sequence = React.useRef(false);
      // The assistant bridge is generic: the page publishes the sentence
      // context, verifies a manually selected answer and receives it back.
      const publishSelection = sideChat?.publishSelection;
      const assistantAnswer = sideChat?.assistantAnswer;
      const consumeAssistantAnswer = sideChat?.consumeAssistantAnswer;
      const verifyAssistantAnswer = sideChat?.verifyAssistantAnswer;
      const [localSeq, setLocalSeq] = React.useState(0);
      const [suggestion, setSuggestion] = React.useState(null);
      const handledAnswer = React.useRef('');
      const positionShotRef = React.useRef(null);

      const handleError = (cause) => {
        setError(String((cause && cause.message) || cause || '操作失败。'));
      };

      const initialize = React.useCallback(async () => {
        setBusy('load');
        setError('');
        setNotice('');
        setSuggestion(null);
        try {
          // Opening is read-only: the script's own line and the shot's stored
          // timing become a local draft. No candidate is staged until the
          // creator asks to stage or preview.
          const opened = await editLoadOpen(api, episodeId, plan, target);
          if (!alive.current) return;
          if (opened.mode === 'error') {
            handleError(opened.error);
            setState({ mode: 'error', candidate: null, undo: opened.undo || null });
            setForm(null);
            setBaseline(null);
            return;
          }
          setState({ mode: opened.mode, candidate: opened.candidate, undo: opened.undo });
          setForm(opened.form);
          setBaseline(opened.baseline);
          setVoiceDraft(null);
          setVoicePending(false);
          setOffTouched(false);
          setClips({ before: '', after: '' });
          setEditRun(null);
          const restored = opened.candidate;
          if (restored && restored.preview) {
            // A finished preview is stored with the candidate: show its clips
            // instead of asking the creator to render the same thing again.
            for (const side of ['before', 'after']) {
              try {
                const clip = await api('editClip', { id: episodeId, candidateId: restored.id, side });
                if (!alive.current) return;
                setClips((current) => ({ ...current, [side]: editClipUrl(clip) }));
              } catch { /* loading stays explicit if a clip is unreadable */ }
            }
          } else if (restored && resumeRun && editRunActive(resumeRun)
            && editCandidateMatches(restored, target)) {
            // The host remounted while the pack kept rendering. Reattach the
            // run handle so the panel polls it; never start another preview.
            setEditRun({ ...resumeRun, candidateId: restored.id });
            setNotice('本地预览仍在生成，已接回任务状态；只在本机运行，不产生费用。');
          } else if (restored && !resumeRun) {
            // A panel-only remount loses its local run handle before the page
            // can hand one back. Look this episode up again and reattach the
            // same candidate's render; this read never starts anything.
            const runs = await api('listRuns', { id: episodeId }).catch(() => []);
            const found = alive.current
              ? editResumeFor({ runs, state: { candidate: restored }, episodeId, revision })
              : null;
            if (found && editCandidateMatches(found.candidate, target)) {
              setEditRun({ ...found.run, candidateId: restored.id });
              setNotice('本地预览仍在生成，已接回任务状态；只在本机运行，不产生费用。');
            }
          }
        } catch (cause) {
          if (!alive.current) return;
          handleError(cause);
          setState((current) => ({ ...current, mode: 'error' }));
        } finally {
          if (alive.current) setBusy('');
        }
      }, [api, episodeId, plan, target.lineId, target.shotIndex]);

      React.useEffect(() => {
        alive.current = true;
        void initialize();
        return () => { alive.current = false; };
      }, []);

      const update = (key, value) => {
        setLocalSeq(current => current + 1);
        setError('');
        setNotice('');
        setClips({ before: '', after: '' });
        setEditRun(null);
        if (key === 'shotIndex') {
          setOffTouched(false);
          setForm((current) => current ? editFormForShot({
            form: current, plan, lineId: target.lineId, shotIndex: value, candidate: state.candidate,
          }) : current);
          setBaseline((current) => current
            ? { ...current, ...editTimingFor(plan, target.lineId, value, state.candidate) }
            : current);
          return;
        }
        if (key === 'off') setOffTouched(true);
        setForm((current) => (current ? { ...current, [key]: value } : current));
      };

      const suggestionCurrent = () => editSuggestionBinding({
        episodeId,
        revision: liveRevision,
        lineId: target.lineId,
        shotIndex: form && form.shotIndex,
        localSeq,
      });

      const fillSuggestion = () => {
        if (!suggestion) return;
        const current = suggestionCurrent();
        let answerLive = false;
        try {
          answerLive = typeof verifyAssistantAnswer === 'function'
            ? verifyAssistantAnswer(suggestion.token) : false;
        } catch {
          answerLive = false;
        }
        const result = editSuggestionFill(suggestion, current, { answerLive, voicePending });
        if (!result.ok) {
          setError(result.error);
          return;
        }
        // This is still only the local draft: the existing stage/preview/apply
        // path is what can write a candidate.
        update('text', result.text);
        setSuggestion(null);
        setError('');
        setNotice('建议已填入编辑草稿，尚未暂存；请核对后用原有预览或暂存。');
      };

      const ignoreSuggestion = () => {
        setSuggestion(null);
        setNotice('已忽略这条建议；编辑草稿没有变化。');
      };

      // A manually selected assistant answer becomes a local suggestion only.
      // It never replaces the text until the creator clicks to fill it.
      React.useEffect(() => {
        if (!assistantAnswer || typeof assistantAnswer.key !== 'string' || !assistantAnswer.key) return;
        if (handledAnswer.current === assistantAnswer.key) return;
        if (!form || state.mode !== 'ready') return;
        handledAnswer.current = assistantAnswer.key;
        if (voicePending) {
          setError('这句已选了新 WAV；先暂存或取消这份配音，再使用侧栏回答建议。');
          if (typeof consumeAssistantAnswer === 'function') consumeAssistantAnswer(assistantAnswer.key);
          return;
        }
        const row = editFindRow(plan, target.lineId);
        const original = String(row ? (row.raw ?? row.text) : '').trim();
        const textError = editTextError(assistantAnswer.text);
        if (textError) {
          setError(`这条回答不能作为单句建议：${textError}`);
          if (typeof consumeAssistantAnswer === 'function') consumeAssistantAnswer(assistantAnswer.key);
          return;
        }
        if (original && assistantAnswer.text.trim() === original) {
          setError('选中的回答和原句相同，没有可填入的改动。');
          if (typeof consumeAssistantAnswer === 'function') consumeAssistantAnswer(assistantAnswer.key);
          return;
        }
        // The answer is usable only for the request that was inserted before
        // it. The shell returns the request's own binding, so the suggestion
        // cannot be re-bound to a sentence/version/draft that moved since.
        const liveSelection = editSelectionHandoff({
          episodeId, revision: liveRevision, title: detail.episode.title, plan,
          lineId: target.lineId, shotIndex: form.shotIndex, localSeq,
        });
        const request = assistantAnswer.request;
        if (!request) {
          setError('这条建议没有与“请助理改这句”的请求绑定；请重新从侧栏插入请求并选择新回答。');
          if (typeof consumeAssistantAnswer === 'function') consumeAssistantAnswer(assistantAnswer.key);
          return;
        }
        if (!liveSelection
          || request.selectionKey !== liveSelection.key
          || Number(request.sequence || 0) !== Number(liveSelection.sequence || 0)) {
          setError('工作页的句子、镜头、版本或草稿已变化；这条回答对应的不是当前这句，不能填入。');
          if (typeof consumeAssistantAnswer === 'function') consumeAssistantAnswer(assistantAnswer.key);
          return;
        }
        const requestBinding = request.binding
          ? editSuggestionBinding({
            episodeId: request.binding.episodeId,
            revision: request.binding.revision,
            lineId: request.binding.lineId,
            shotIndex: request.binding.shotIndex,
            localSeq: request.binding.localSeq,
          })
          : null;
        if (!requestBinding) {
          setError('这条回答没有记录请求时的句段、版本和草稿序号；请重新插入请求后再选。');
          if (typeof consumeAssistantAnswer === 'function') consumeAssistantAnswer(assistantAnswer.key);
          return;
        }
        const bindingProblem = editSuggestionProblem(requestBinding, liveSelection.binding);
        if (bindingProblem) {
          setError(`这条回答绑定的是另一处改稿：${bindingProblem}`);
          if (typeof consumeAssistantAnswer === 'function') consumeAssistantAnswer(assistantAnswer.key);
          return;
        }
        setSuggestion({
          key: assistantAnswer.key,
          text: assistantAnswer.text.trim(),
          original,
          token: assistantAnswer.token,
          binding: requestBinding,
        });
        setError('');
        setNotice('已收到侧栏回答里的选中片段；对照原句后，再决定是否填入编辑草稿。');
        if (typeof consumeAssistantAnswer === 'function') consumeAssistantAnswer(assistantAnswer.key);
      }, [assistantAnswer, form, state.mode, episodeId, liveRevision, target.lineId, localSeq, plan, voicePending, consumeAssistantAnswer]);

      // Publish the current sentence context beside the assistant. The shell
      // renders it and inserts the request; this page owns the words.
      React.useEffect(() => {
        if (typeof publishSelection !== 'function') return undefined;
        if (!form || state.mode !== 'ready') {
          publishSelection(null);
          return undefined;
        }
        publishSelection(editSelectionHandoff({
          episodeId,
          revision: liveRevision,
          title: detail.episode.title,
          plan,
          lineId: target.lineId,
          shotIndex: form.shotIndex,
          localSeq,
        }));
        return () => publishSelection(null);
      }, [publishSelection, episodeId, liveRevision, detail.episode.title, plan, target.lineId,
        form && form.shotIndex, localSeq, state.mode]);

      // Remember only enough to offer "回到上次编辑" on the same episode and
      // revision. The same effect runs after an apply so the stored revision
      // follows the applied result instead of pointing at a stale version.
      const positionShot = form ? editShotValue(form.shotIndex) : undefined;
      React.useEffect(() => {
        if (positionShot !== undefined) positionShotRef.current = positionShot;
      }, [positionShot]);
      React.useEffect(() => {
        if (!episodeId || !target || !target.lineId) return;
        if (!['ready', 'applied', 'empty'].includes(state.mode)) return;
        editPositionRemember(editPositionStorage(), episodeId, {
          revision: liveRevision,
          lineId: target.lineId,
          shotIndex: positionShotRef.current,
        });
      }, [episodeId, target && target.lineId, liveRevision, state.mode, positionShot]);

      const chooseVoice = async (event) => {
        const file = event.target.files && event.target.files[0];
        event.target.value = '';
        if (!file) return;
        const problem = editFileError(file);
        if (problem) { setError(problem); return; }
        setError('');
        setSuggestion(null);
        try {
          const data = toBase64(await file.arrayBuffer());
          if (!alive.current) return;
          setVoiceDraft({ data, name: file.name });
          setVoicePending(true);
          setClips({ before: '', after: '' });
          setEditRun(null);
          setNotice('新 WAV 已选好；暂存或预览时才会生效。');
        } catch (cause) {
          handleError(cause);
        }
      };

      const stageNow = async () => {
        if (!form) return null;
        const previous = state.candidate;
        if (previous && !editFresh(previous, revision)) {
          setError('这处候选已过期，不能继续暂存；请先刷新本期。');
          return null;
        }
        const validation = editValidate(form, { plan, lineId: target.lineId });
        if (!validation.ok) { setError('先处理标红的问题，再暂存。'); return null; }
        setSuggestion(null);
        const textChanged = previous
          ? String(form.text ?? '').trim() !== String((previous.after && previous.after.text) ?? '').trim()
          : true;
        const previousVoice = Boolean(previous && previous.impact && previous.impact.voice === 'replaced');
        setBusy('stage');
        setError('');
        setNotice('');
        try {
          const payload = editStagePayload({
            id: episodeId, expectedRevision: revision, lineId: target.lineId, form, plan,
            includeOff: editIncludeOff(form, previous, offTouched), previousCandidate: previous,
          });
          if (voiceDraft) payload.voiceData = voiceDraft.data;
          const result = await api('stageEdit', payload);
          // A new candidate replaces whatever preview intent the old one had.
          editPreviewReattachClear(editPreviewReattachStorage());
          if (!alive.current) return null;
          const staged = result.candidate;
          const timing = editTimingFor(plan, target.lineId, staged.shotIndex, staged);
          setState((current) => ({ mode: 'ready', candidate: staged, undo: result.undo || current.undo }));
          setForm({ ...editFormFromCandidate(staged), ...timing, voiceData: '', voiceName: '' });
          setBaseline(editBaselineFor({
            plan, lineId: target.lineId, shotIndex: staged.shotIndex,
            text: staged.after && staged.after.text, candidate: staged,
          }));
          setVoiceDraft(null);
          setVoicePending(false);
          setOffTouched(false);
          setClips({ before: '', after: '' });
          setEditRun(null);
          setApplied('');
          const droppedVoice = previousVoice && textChanged && !payload.voiceData && !payload.reuseVoiceFrom;
          setNotice(droppedVoice
            ? '改动已暂存。文字变了，上一版候选的 WAV 没有沿用到新文字；请重新选 WAV，或采纳后补配。'
            : '已暂存为候选（未采纳）；可以直接预览，或继续调整。');
          return staged;
        } catch (cause) {
          handleError(cause);
          return null;
        } finally {
          if (alive.current) setBusy('');
        }
      };

      const startPreview = async () => {
        if (busy || editRunActive(editRun)) return;
        if (shotSelectionOnly) {
          setError('已切换镜头，但还没改内容；先调整入点或数字，再生成预览。');
          return;
        }
        let current = state.candidate;
        const change = Boolean(editFormChange(form, current, plan, target.lineId) || voicePending);
        if (change) {
          current = await stageNow();
          if (!current) return;
        }
        if (!current) {
          setError('先改一句文字或镜头，再生成预览。');
          return;
        }
        if (!editFresh(current, revision)) {
          setError('这处候选已过期，不能预览；请先刷新本期。');
          return;
        }
        if (editCandidateNoop(current)) {
          setError('这处候选还没有实际变化，不需要预览。');
          return;
        }
        setBusy('preview');
        setError('');
        setNotice('');
        try {
          const run = await api('previewEdit', { id: episodeId, expectedRevision: revision, candidateId: current.id });
          // Record the intent even when this component unmounted while the
          // request was in flight: the page that replaced it reads the marker
          // when it loads, then polls this same pack-side run.
          editPreviewReattachWrite(editPreviewReattachStorage(), editPreviewReattachRecord({
            episodeId, revision, candidate: current, runId: run && run.id,
          }));
          if (!alive.current) return;
          setEditRun({ ...run, candidateId: current.id });
          setClips({ before: '', after: '' });
          setNotice('本地预览正在生成；只在本机运行，不产生费用。');
        } catch (cause) {
          editPreviewReattachClear(editPreviewReattachStorage());
          handleError(cause);
        } finally {
          if (alive.current) setBusy('');
        }
      };

      React.useEffect(() => {
        if (!editRun || !editRunActive(editRun)) return undefined;
        let stopped = false;
        let inflight = false;
        const timer = setInterval(async () => {
          if (inflight) return;
          inflight = true;
          try {
            const next = await api('runStatus', { runId: editRun.id });
            if (stopped || !alive.current) return;
            setEditRun((current) => ({ ...(current || {}), ...next, candidateId: (current && current.candidateId) || editRun.candidateId }));
            if (next.status === 'succeeded') {
              stopped = true;
              const data = await api('editState', { id: episodeId });
              if (!alive.current) return;
              const nextCandidate = (data && data.candidate) || null;
              if (!nextCandidate || !nextCandidate.preview || nextCandidate.id !== editRun.candidateId) {
                editPreviewReattachClear(editPreviewReattachStorage());
                setError('预览完成时候选已更新，这份预览不能用于采纳；请重新预览。');
                return;
              }
              const timing = editTimingFor(plan, target.lineId, nextCandidate.shotIndex, nextCandidate);
              setState((current) => ({ ...current, mode: 'ready', candidate: nextCandidate, undo: (data && data.undo) || current.undo }));
              setForm({ ...editFormFromCandidate(nextCandidate), ...timing, voiceData: '', voiceName: '' });
              setBaseline(editBaselineFor({
                plan, lineId: target.lineId, shotIndex: nextCandidate.shotIndex,
                text: nextCandidate.after && nextCandidate.after.text, candidate: nextCandidate,
              }));
              setOffTouched(false);
              setVoiceDraft(null);
              setVoicePending(false);
              setNotice('本地预览已生成。播放前后视频，确认后再采纳。');
              for (const side of ['before', 'after']) {
                try {
                  const clip = await api('editClip', { id: episodeId, candidateId: editRun.candidateId, side });
                  if (!alive.current) return;
                  setClips((current) => ({ ...current, [side]: editClipUrl(clip) }));
                } catch (cause) {
                  if (alive.current) setError(`片段载入失败：${cause.message}`);
                }
              }
            } else if (next.status === 'failed') {
              stopped = true;
              editPreviewReattachClear(editPreviewReattachStorage());
              setError(next.error || '本地预览失败，请查看任务日志。');
            } else if (next.status === 'cancelled') {
              stopped = true;
              editPreviewReattachClear(editPreviewReattachStorage());
              setNotice('已取消本地预览。');
            }
          } catch (cause) {
            if (alive.current) setError(cause.message);
          } finally {
            inflight = false;
          }
        }, 1500);
        return () => { stopped = true; clearInterval(timer); };
      }, [editRun, api, episodeId, plan, target.lineId]);

      // Both clips are now on screen, so the "return to this preview after a
      // remount" intent is fulfilled. Keep it briefly past commit: a remount
      // during the next paint must still reopen the panel, while a later visit
      // cannot mistake this preview for new intent. The timer is cancelled on
      // unmount, so the remounted page still finds the marker.
      React.useEffect(() => {
        if (!clips.before || !clips.after) return undefined;
        if (typeof window === 'undefined' || typeof window.setTimeout !== 'function') {
          editPreviewReattachClear(editPreviewReattachStorage());
          return undefined;
        }
        const timer = window.setTimeout(() => {
          editPreviewReattachClear(editPreviewReattachStorage());
        }, EDIT_PREVIEW_REATTACH_ACK_MS);
        return () => {
          if (typeof window.clearTimeout === 'function') window.clearTimeout(timer);
        };
      }, [clips.before, clips.after]);

      React.useEffect(() => {
        const dirty = Boolean((form && editFormDirty(form, state.candidate, baseline)) || voicePending);
        if (!dirty || typeof window === 'undefined') return undefined;
        const warn = (event) => { event.preventDefault(); event.returnValue = ''; };
        window.addEventListener('beforeunload', warn);
        return () => window.removeEventListener('beforeunload', warn);
      }, [form, state.candidate, baseline, voicePending]);

      const loadClips = async () => {
        const candidateId = (editRun && editRun.candidateId) || (state.candidate && state.candidate.id);
        if (!candidateId) return;
        setBusy('clips');
        setError('');
        try {
          for (const side of ['before', 'after']) {
            const clip = await api('editClip', { id: episodeId, candidateId, side });
            if (!alive.current) return;
            setClips((current) => ({ ...current, [side]: editClipUrl(clip) }));
          }
        } catch (cause) {
          handleError(cause);
        } finally {
          if (alive.current) setBusy('');
        }
      };

      const applyNow = async () => {
        const current = state.candidate;
        if (!current) return;
        const dirty = Boolean(editFormDirty(form, current, baseline) || voicePending);
        if (!editCanApply(current, revision, { dirty, busy: Boolean(busy), runningPreview: editRunActive(editRun) })) return;
        setSuggestion(null);
        setBusy('apply');
        setError('');
        setNotice('');
        try {
          const result = await api('applyEdit', { id: episodeId, expectedRevision: revision, candidateId: current.id });
          editPreviewReattachClear(editPreviewReattachStorage());
          if (!alive.current) return;
          // The response is the commit receipt. Bind its revision and undo
          // before asking the page to reload: the old snapshot is not a valid
          // undo for this apply, and it must not flash as "撤回已失效" while
          // the refresh is still in flight.
          const appliedRevision = Number(result && result.episode && result.episode.revision);
          const appliedUndo = (result && result.undo) || null;
          if (Number.isFinite(appliedRevision)) noteRevision(appliedRevision);
          const message = editApplyNotice(current);
          setApplied(message);
          setState({ mode: 'applied', candidate: null, undo: appliedUndo });
          setForm(null);
          setBaseline(null);
          setVoiceDraft(null);
          setVoicePending(false);
          setOffTouched(false);
          setClips({ before: '', after: '' });
          setEditRun(null);
          let refreshed = null;
          let refreshError = null;
          try {
            refreshed = await onChanged(message);
          } catch (cause) {
            refreshError = cause;
          }
          if (!alive.current) return;
          const latestRevision = Number(refreshed && refreshed.episode && refreshed.episode.revision);
          // Only a refreshed episode above the committed revision proves a
          // later version landed. Then the one-step undo belongs to that newer
          // apply, so never offer it as if it reverted this change.
          const overwritten = Number.isFinite(appliedRevision) && Number.isFinite(latestRevision)
            && latestRevision > appliedRevision;
          let latest = null;
          let readError = null;
          if (!overwritten) {
            try {
              latest = await api('editState', { id: episodeId });
            } catch (cause) {
              readError = cause;
            }
          }
          if (!alive.current) return;
          if (overwritten) {
            setState({ mode: 'applied', candidate: null, undo: null });
            setNotice('');
            setError(`改动已采纳到 r${appliedRevision}，但本期随后又被更新到 r${latestRevision}；这次撤回已被后续版本覆盖。请刷新核对后再改。`);
            return;
          }
          const latestUndo = (latest && latest.undo) || null;
          const undoIsOurs = !latestUndo || !Number.isFinite(appliedRevision)
            || Number(latestUndo.revision) === appliedRevision;
          setState({
            mode: 'applied',
            candidate: (latest && latest.candidate) || null,
            undo: undoIsOurs ? (appliedUndo || latestUndo) : null,
          });
          if (refreshError) setError(`改动已采纳，但刷新本期失败：${refreshError.message}；可稍后刷新核对。`);
          else if (readError) setError(`改动已采纳，但读取最新改稿状态失败：${readError.message}；可刷新本期再继续。`);
          else if (!undoIsOurs) setError('改动已采纳，但本期的撤回记录已被后续版本替换；为避免撤错，已停用这次撤回。请刷新核对。');
        } catch (cause) {
          handleError(cause);
        } finally {
          if (alive.current) setBusy('');
        }
      };

      const undoNow = async () => {
        const targetUndo = state.undo;
        if (!targetUndo || state.candidate) return;
        if (Number(targetUndo.revision) !== Number(liveRevision)) {
          setError('撤回已失效：这一期在采纳后又有修改。');
          return;
        }
        setSuggestion(null);
        setBusy('undo');
        setError('');
        try {
          const result = await api('undoEdit', { id: episodeId, expectedRevision: liveRevision, undoId: targetUndo.id });
          editPreviewReattachClear(editPreviewReattachStorage());
          if (!alive.current) return;
          const undoneRevision = Number(result && result.episode && result.episode.revision);
          if (Number.isFinite(undoneRevision)) noteRevision(undoneRevision);
          // The undo response already names the restored revision; this step's
          // undo is consumed, and a later one must not be adopted blindly.
          setState({ mode: 'empty', candidate: null, undo: null });
          setNotice('已撤回上一处改稿。');
          setApplied('');
          try {
            await onChanged('已撤回上一处改稿。');
          } catch (cause) {
            if (alive.current) setError(`已撤回，但刷新本期失败：${cause.message}；可稍后刷新核对。`);
            return;
          }
          let data = null;
          let readError = null;
          try {
            data = await api('editState', { id: episodeId });
          } catch (cause) {
            readError = cause;
          }
          if (!alive.current) return;
          if (readError) setError(`已撤回，但读取最新改稿状态失败：${readError.message}；可刷新本期核对。`);
          const undo = (data && data.undo) || null;
          const sameRevision = !Number.isFinite(undoneRevision) || !undo
            || Number(undo.revision) === undoneRevision;
          setState({ mode: 'empty', candidate: (data && data.candidate) || null, undo: sameRevision ? undo : null });
        } catch (cause) {
          handleError(cause);
        } finally {
          if (alive.current) setBusy('');
        }
      };

      const discardNow = async () => {
        const current = state.candidate;
        if (!current) return;
        setSuggestion(null);
        setBusy('discard');
        setConfirm(null);
        setError('');
        try {
          await api('discardEdit', { id: episodeId, expectedRevision: revision, candidateId: current.id });
          editPreviewReattachClear(editPreviewReattachStorage());
          if (!alive.current) return;
          setState({ mode: 'empty', candidate: null, undo: state.undo });
          setForm(null);
          setBaseline(null);
          setVoiceDraft(null);
          setVoicePending(false);
          setOffTouched(false);
          setClips({ before: '', after: '' });
          setEditRun(null);
          setNotice('已放弃这处候选；本期稿件与分镜没有变化。');
          await onChanged('已放弃这处候选；本期稿件与分镜没有变化。');
          const data = await api('editState', { id: episodeId });
          if (alive.current) setState({ mode: 'empty', candidate: (data && data.candidate) || null, undo: (data && data.undo) || null });
        } catch (cause) {
          handleError(cause);
        } finally {
          if (alive.current) setBusy('');
        }
      };

      const discardConflict = async () => {
        const other = state.candidate;
        if (!other) return;
        setBusy('discard');
        setError('');
        try {
          await api('discardEdit', { id: episodeId, expectedRevision: revision, candidateId: other.id });
          editPreviewReattachClear(editPreviewReattachStorage());
          if (!alive.current) return;
          setState({ mode: 'empty', candidate: null, undo: state.undo });
          setForm(null);
          setBaseline(null);
          await onChanged('已放弃另一句的候选，可以改这一句了。');
          await initialize();
        } catch (cause) {
          handleError(cause);
        } finally {
          if (alive.current) setBusy('');
        }
      };

      const cancelPreview = async () => {
        if (!editRun) return;
        try {
          const next = await api('cancelRun', { runId: editRun.id });
          if (alive.current) setEditRun({ ...next, candidateId: editRun.candidateId });
        } catch (cause) {
          handleError(cause);
        }
      };

      const playClip = (node) => {
        if (!node) return;
        try {
          node.currentTime = 0;
          const started = node.play();
          if (started && typeof started.catch === 'function') {
            started.catch(() => { sequence.current = false; });
          }
        } catch { sequence.current = false; }
      };

      // Playback uses the visible <video> elements; a hidden Audio object would
      // let a preview "pass" while the creator cannot see the picture.
      const playSequence = () => {
        if (!beforeVideo.current || !afterVideo.current) return;
        sequence.current = true;
        if (afterVideo.current) {
          afterVideo.current.pause();
          afterVideo.current.currentTime = 0;
        }
        playClip(beforeVideo.current);
      };

      const onBeforeEnded = () => {
        if (!sequence.current) return;
        sequence.current = false;
        playClip(afterVideo.current);
      };

      const dirtyNow = Boolean((form && editFormDirty(form, state.candidate, baseline)) || voicePending);
      const candidate = state.candidate;
      // Leaving asks only about real unstaged input. Picking another shot is a
      // selection: it changes neither the episode nor the draft's saved text.
      const change = Boolean(editFormChange(form, candidate, plan, target.lineId) || voicePending);
      const unsavedNow = change;
      // The page-level selector, the episode return button and the host's leave
      // guard ask this before leaving: unstaged input must not disappear.
      React.useEffect(() => {
        if (typeof onDirtyChange === 'function') onDirtyChange(dirtyNow);
        if (typeof onUnsavedChange === 'function') onUnsavedChange(unsavedNow);
      }, [dirtyNow, unsavedNow, onDirtyChange, onUnsavedChange]);
      const requestClose = () => {
        if (busy) return;
        if (dirtyNow) { setConfirm({ kind: 'close' }); return; }
        closeRef.current = () => {};
        onClose();
      };
      closeRef.current = requestClose;

      React.useEffect(() => {
        if (typeof window === 'undefined') return undefined;
        const onKey = (event) => {
          if (event.key === 'Escape' && !busy) { event.preventDefault(); closeRef.current(); }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
      }, [busy]);

      const requestDiscard = () => {
        if (busy || !state.candidate) return;
        setConfirm({ kind: 'discard' });
      };

      const refreshStale = async () => {
        if (busy) return;
        editPreviewReattachClear(editPreviewReattachStorage());
        setSuggestion(null);
        setBusy('refresh');
        setError('');
        setNotice('');
        try {
          const data = await onChanged('');
          const nextRevision = (data && data.episode && data.episode.revision) ?? revision;
          const nextPlan = (data && data.plan) || plan;
          const latest = await api('editState', { id: episodeId });
          let existing = (latest && latest.candidate) || null;
          if (existing && editCandidateMatches(existing, target) && !editFresh(existing, nextRevision)) {
            await api('discardEdit', {
              id: episodeId, expectedRevision: nextRevision, candidateId: existing.id,
            });
            existing = null;
          }
          const opened = editOpenState({ candidate: existing, undo: latest && latest.undo }, nextPlan, target);
          if (!alive.current) return;
          if (opened.mode === 'error') {
            handleError(opened.error);
            setState({ mode: 'error', candidate: null, undo: opened.undo || null });
            setForm(null);
            setBaseline(null);
            return;
          }
          setState({ mode: opened.mode, candidate: opened.candidate, undo: opened.undo });
          setForm(opened.form);
          setBaseline(opened.baseline);
          setVoiceDraft(null);
          setVoicePending(false);
          setOffTouched(false);
          setClips({ before: '', after: '' });
          setEditRun(null);
          setApplied('');
          setNotice('已刷新到最新版本；这是本地草稿，还没有暂存。');
        } catch (cause) {
          handleError(cause);
        } finally {
          if (alive.current) setBusy('');
        }
      };

      const requestRestart = () => {
        if (busy) return;
        if (dirtyNow) { setConfirm({ kind: 'restart' }); return; }
        void refreshStale();
      };

      const validation = form
        ? editValidate(form, { plan, lineId: target.lineId })
        : { ok: false, errors: {}, hasNumber: false, fixed: false, shot: null };
      const dirty = dirtyNow;
      const fresh = editFresh(candidate, revision);
      const undoView = editUndoView({
        undo: state.undo, revision: liveRevision, candidate, updating: busy === 'apply',
      });
      const runningPreview = editRunActive(editRun);
      const shotSelectionOnly = Boolean(candidate && form && !change
        && editShotValue(form.shotIndex) !== editShotValue(candidate.shotIndex));
      const canStage = editCanStage(candidate, revision, { dirty: change, busy: Boolean(busy), runningPreview });
      const canPreview = !shotSelectionOnly && editCanPreview(candidate, revision, {
        dirty: change, busy: Boolean(busy), runningPreview, valid: validation.ok,
      });
      const canApply = Boolean(editCanApply(candidate, revision, {
        dirty, busy: Boolean(busy), runningPreview,
      }) && editFindRow(plan, target.lineId));
      const stagedVoice = Boolean(candidate && candidate.impact && candidate.impact.voice === 'replaced');
      const row = editFindRow(plan, target.lineId);
      const originalText = String((row && (row.raw ?? row.text)) ?? '');
      const suggestionProblem = suggestion
        ? editSuggestionProblem(suggestion.binding, suggestionCurrent()) : '';
      const suggestionReplacesDraft = Boolean(suggestion && form
        && String(form.text ?? '').trim() !== originalText.trim());
      const textChanged = Boolean(form && String(form.text ?? '').trim() !== originalText.trim());
      const textChangedSinceStage = Boolean(candidate && form
        && String(form.text ?? '').trim() !== String((candidate.after && candidate.after.text) ?? '').trim());
      const voiceContradiction = Boolean(candidate && candidate.impact && candidate.impact.voice === 'unchanged'
        && String((candidate.before && candidate.before.text) ?? '') !== String((candidate.after && candidate.after.text) ?? ''));
      const voiceRow = ((voice && voice.rows) || []).find((rowItem) => rowItem.stableId === target.lineId);
      const shots = form ? editShotsForLine(plan, target.lineId) : [];
      const selectedShot = editShot(plan, editShotValue(form && form.shotIndex));
      const fixed = editShotFixed(plan, editShotValue(form && form.shotIndex));
      const diffSides = candidate
        ? editDiffSides(candidate.before && candidate.before.text, candidate.after && candidate.after.text)
        : null;
      const diff = diffSides ? diffSides.diff : null;
      const fieldChanges = candidate ? editFieldChanges(candidate, {
        hasNumber: editShotHasNumber(editShot(plan, candidate.shotIndex)),
      }) : [];
      const changeSummary = candidate ? editChangeSummary(candidate, diff, fieldChanges) : '';
      const revisionStatus = candidate ? editRevisionStatus(candidate, revision) : null;
      const voiceOnlyChange = Boolean(candidate && diff && diff.same
        && !fieldChanges.length && candidate.impact && candidate.impact.voice === 'replaced');
      const nextStep = state.mode === 'applied'
        ? '下一步：如这句缺配音或换了文字，可自行补录，云端配音费用待确认；补录后再出片。'
        : !candidate
          ? (dirty
            ? '下一步：预览会自动暂存；也可以只暂存。'
            : '下一步：改文字或镜头；预览会自动暂存。')
          : !fresh
            ? '下一步：先刷新本期，再重新修改；过期候选不能采纳。'
            : shotSelectionOnly
              ? '下一步：已切换镜头；调整入点或数字后再预览。'
              : dirty
                ? '下一步：暂存或直接预览，把草稿变成候选。'
              : runningPreview
                ? '下一步：等待本地预览完成；只在本机运行，不产生费用。'
                : candidate.preview
                  ? '下一步：播放前后视频，确认后采纳；缺配音时采纳后要补配。'
                  : '下一步：生成预览，确认后才能采纳。';

      const header = h('div', { className: 'rf-edit-head' },
        h('div', null,
          h('h3', null, `改稿与节奏 · ${editLineLabel(plan, target.lineId)}`),
          h('p', { className: 'rf-muted' }, `当前稿件版本 r${liveRevision ?? '?'}。只改这一句和可选的一个镜头，其他章节保持原样。`),
          h('p', { className: 'rf-muted', 'data-edit-next': 'true' }, nextStep)),
        h('div', { className: 'rf-actions' },
          h(Chip, { tone: 'blue' }, `版本 r${liveRevision ?? '?'}`),
          candidate
            ? h(Chip, { tone: fresh ? 'blue' : 'red' }, fresh ? '候选已暂存' : '候选已过期')
            : h(Chip, { tone: dirty ? 'orange' : null, 'data-edit-mode': 'draft' }, dirty ? '本地草稿 · 未暂存' : '本地草稿'),
          dirty && candidate ? h(Chip, { tone: 'orange' }, '候选后又改了') : null,
          h('button', { className: 'rf-button', type: 'button', disabled: Boolean(busy), onClick: requestClose }, '关闭')));

      const confirmBar = confirm
        ? h('div', { className: 'rf-edit-confirm', 'data-edit-confirm': confirm.kind },
          h('p', null, confirm.kind === 'discard'
            ? '放弃这处已暂存的候选？本期稿件与分镜不会变，候选会被删除。'
            : confirm.kind === 'restart'
              ? '刷新本期会丢掉你还没暂存的输入；已暂存的候选也会按最新版本重新判断。继续刷新？'
              : '这句还有没暂存的输入。离开会丢掉这些输入；已经暂存的候选和已采纳内容会保留。'),
          h('div', { className: 'rf-actions' },
            h('button', { className: 'rf-button', type: 'button', onClick: () => setConfirm(null) }, '继续编辑'),
            h('button', {
              className: 'rf-button', type: 'button', 'data-primary': 'true',
              onClick: () => {
                const current = confirm;
                setConfirm(null);
                if (current.kind === 'discard') void discardNow();
                else if (current.kind === 'restart') void refreshStale();
                else if (current.kind === 'switch') onSwitchLine(current.lineId, current.shotIndex);
                else onClose();
              },
            }, confirm.kind === 'discard' ? '确认放弃' : confirm.kind === 'restart' ? '刷新本期' : '放弃未暂存改动并离开')))
        : null;

      const staleBar = candidate && !fresh
        ? h('div', { className: 'rf-edit-warn', 'data-edit-stale': 'true' },
          h('p', { style: { margin: 0 } }, `这处候选基于旧版本 r${candidate.baseRevision}，当前是 r${revision}；不能预览或采纳。`),
          h('div', { className: 'rf-actions', style: { marginTop: 6 } },
            h('button', { className: 'rf-button', type: 'button', disabled: Boolean(busy), onClick: requestRestart }, '刷新本期并重新开始')))
        : null;

      if (state.mode === 'loading') {
        return h('section', { id: 'rf-sentence-edit', className: 'rf-card rf-edit', 'data-sentence-edit': target.lineId },
          h('h3', null, '改稿与节奏'),
          h('p', { className: 'rf-muted' }, '正在读取这一句的改稿状态…'));
      }

      if (state.mode === 'error') {
        return h('section', { id: 'rf-sentence-edit', className: 'rf-card rf-edit', 'data-sentence-edit': target.lineId },
          h('h3', null, `改稿与节奏 · ${editLineLabel(plan, target.lineId)}`),
          error ? h('p', { className: 'rf-error', role: 'alert' }, error) : null,
          h('div', { className: 'rf-actions' },
            h('button', { className: 'rf-button', type: 'button', onClick: () => void initialize() }, '重试'),
            h('button', { className: 'rf-button', type: 'button', onClick: onClose }, '关闭')));
      }

      if (state.mode === 'conflict') {
        const other = state.candidate;
        return h('section', { id: 'rf-sentence-edit', className: 'rf-card rf-edit', 'data-sentence-edit': target.lineId },
          h('h3', null, '本期已有一处未采纳的改稿'),
          h('p', { className: 'rf-muted' }, `${editLineLabel(plan, other.lineId)}「${editExcerpt(other.after && other.after.text, 60)}」`),
          h('p', { className: 'rf-muted' }, '每期同时只保留一个候选。先继续处理那一句，或放弃它再改这一句。'),
          error ? h('p', { className: 'rf-error', role: 'alert' }, error) : null,
          h('div', { className: 'rf-actions' },
            h('button', {
              className: 'rf-button', type: 'button', 'data-primary': 'true', disabled: Boolean(busy),
              onClick: () => onSwitchLine(other.lineId, other.shotIndex === undefined ? null : other.shotIndex),
            }, '继续处理那一句'),
            h('button', { className: 'rf-button', type: 'button', disabled: Boolean(busy), onClick: () => void discardConflict() }, '放弃那一处，改这一句'),
            h('button', { className: 'rf-button', type: 'button', onClick: onClose }, '关闭')));
      }

      const formBlock = form
        ? h('div', { className: 'rf-edit-col', 'data-edit-form': 'true' },
          suggestion
            ? h('div', { className: 'rf-edit-block rf-edit-suggestion', 'data-edit-suggestion': 'true' },
              h('div', { className: 'rf-actions', style: { justifyContent: 'space-between' } },
                h('b', null, '侧栏选中的改稿建议'),
                h(Chip, { tone: suggestionProblem ? 'red' : 'blue' }, suggestionProblem ? '已失效' : '待填入')),
              h('p', null, h('b', null, '原句：'), originalText),
              h('p', { 'data-edit-suggestion-text': 'true' }, h('b', null, '建议：'), suggestion.text),
              h('p', { className: 'rf-edit-suggestion-source' },
                `来自侧栏最后一条完成回答 · ${editLineLabel(plan, target.lineId)} · 稿件 r${suggestion.binding.revision}`),
              suggestionProblem
                ? h('p', { className: 'rf-edit-warn' }, suggestionProblem)
                : h('p', { className: 'rf-muted' }, '填入只改本地草稿，不会自动暂存或采纳；填入时会再次核对侧栏回答。'),
              suggestionReplacesDraft && !suggestionProblem
                ? h('p', { className: 'rf-edit-warn' }, '填入会替换编辑框里现在的文字；原句仍保留在上面的「原句」一行。')
                : null,
              h('div', { className: 'rf-actions' },
                h('button', {
                  className: 'rf-button', type: 'button', 'data-edit-suggestion-fill': 'true',
                  disabled: Boolean(busy) || Boolean(suggestionProblem), onClick: fillSuggestion,
                }, '填入编辑草稿'),
                h('button', { className: 'rf-button', type: 'button', onClick: ignoreSuggestion }, '不用这条')))
            : null,
          h('div', { className: 'rf-edit-block' },
            h('b', null, '1 · 改这一句的文字'),
            h('p', { className: 'rf-muted' }, '只改这一句；不带 [编号]，不换行，其他句子和事实变量保持原样。'),
            h('textarea', {
              id: 'rf-edit-text', className: 'rf-textarea', style: { minHeight: 88 }, rows: 3,
              value: form.text, spellCheck: false, autoFocus: true, disabled: Boolean(busy) || runningPreview,
              onChange: (event) => update('text', event.target.value),
            }),
            validation.errors.text ? h('p', { className: 'rf-error' }, validation.errors.text) : null),
          h('div', { className: 'rf-edit-block' },
            h('b', null, '2 · 这句的配音'),
            h('p', { className: 'rf-muted' }, voiceRow && voiceRow.voice
              ? `现有配音 ${Number(voiceRow.voice.duration).toFixed(2)} 秒；改了文字后它不再代表新句子。`
              : '这句现在还没有配音。'),
            h('p', { className: 'rf-muted' }, '需要自己的录音时再选：24kHz 单声道 16bit WAV，20 MB 以内。'),
            h('div', { className: 'rf-actions' },
              h('button', {
                className: 'rf-button', type: 'button', 'data-edit-voice': 'true',
                disabled: Boolean(busy) || runningPreview,
                onClick: () => { if (voiceInput.current) voiceInput.current.click(); },
              }, voiceDraft ? '更换新 WAV' : '选择新 WAV（可选）'),
              h('input', {
                ref: voiceInput,
                type: 'file', accept: 'audio/wav,audio/x-wav,.wav', style: { display: 'none' },
                'aria-label': '选择这句的新 WAV',
                disabled: Boolean(busy) || runningPreview, onChange: (event) => void chooseVoice(event),
              }),
              voiceDraft ? h('span', { className: 'rf-chip', 'data-tone': 'blue' }, `待提交：${editExcerpt(voiceDraft.name, 24)}`) : null,
              stagedVoice ? h('span', { className: 'rf-chip', 'data-tone': 'green' }, '候选已带新 WAV') : null),
            textChanged && !stagedVoice && !voiceDraft && !voicePending
              ? h('p', { className: 'rf-edit-warn' }, '这版文字没有新配音。预览用与原句等长的静音占位并标注；可自行补录，云端配音费用待确认，旧配音不会顶替新句子。')
              : stagedVoice && textChangedSinceStage
                ? h('p', { className: 'rf-edit-warn' }, '候选里的 WAV 对应上一版文字。请确认它仍匹配，或重新选一个 WAV。')
                : voiceDraft || voicePending
                  ? h('p', { className: 'rf-muted' }, '新 WAV 已选好；暂存或预览后生效，请确认它匹配当前文字。')
                    : null),
          h('div', { className: 'rf-edit-block' },
            h('b', null, '3 · 镜头入点'),
            h('div', { className: 'rf-edit-inline' },
              h('div', { className: 'rf-field' },
                h('label', { htmlFor: 'rf-edit-shot' }, '从这句开始的镜头'),
                h('select', {
                  id: 'rf-edit-shot', className: 'rf-select', value: form.shotIndex === null || form.shotIndex === undefined ? '' : form.shotIndex,
                  disabled: Boolean(busy) || runningPreview,
                  onChange: (event) => update('shotIndex', editShotValue(event.target.value)),
                },
                h('option', { value: '' }, '不调镜头（只改文字或配音）'),
                shots.map((shot) => h('option', { key: shot.index, value: shot.index },
                  `#${shot.index} · ${shot.layout}${editShotFixed(plan, shot.index) ? '（章首固定）' : ''}`)))),
              h('div', { className: 'rf-field' },
                h('label', { htmlFor: 'rf-edit-off' }, '入点偏移（秒）'),
                h('input', {
                  id: 'rf-edit-off', className: 'rf-input', type: 'number', step: 0.05, min: -EDIT_OFF_LIMIT, max: EDIT_OFF_LIMIT,
                  value: form.off, disabled: Boolean(busy) || runningPreview || !selectedShot || fixed,
                  onChange: (event) => update('off', event.target.value),
                }))),
            h('p', { className: 'rf-muted' }, fixed
              ? '章首镜头入点固定；如需微调，请选择从这句起的后续镜头。'
              : selectedShot
                ? (offTouched
                  ? `入点相对这一句的口播/关键词，范围 ±${EDIT_OFF_LIMIT} 秒；只影响这个镜头和后续时间。`
                  : '没改数值时沿用这个镜头原来的入点；填入数字才会调整。')
                : '这一句还没有从它开始的镜头；可以先只改文字或配音。'),
            shotSelectionOnly
              ? h('p', { className: 'rf-edit-warn' }, `已切换镜头，但还没改内容；调整入点或数字后才会形成新候选。当前候选仍绑定 #${candidate.shotIndex ?? '无'}。`)
              : null,
            validation.errors.shot ? h('p', { className: 'rf-error' }, validation.errors.shot) : null,
            validation.errors.off ? h('p', { className: 'rf-error' }, validation.errors.off) : null),
          validation.hasNumber
            ? h('div', { className: 'rf-edit-block', 'data-edit-numbers': 'true' },
              h('b', null, '4 · 数字动画'),
              h('p', { className: 'rf-muted' }, `当前镜头带数字元素。两项只影响 #${selectedShot ? selectedShot.index : '?'} 的数字入场；数字来源仍按本期事实表核对。`),
              h('div', { className: 'rf-edit-inline' },
                h('div', { className: 'rf-field' },
                  h('label', { htmlFor: 'rf-edit-number-delay' }, '数字入场（秒）'),
                  h('input', {
                    id: 'rf-edit-number-delay', className: 'rf-input', type: 'number', min: 0, max: 30, step: 0.01,
                    value: form.numberDelay, disabled: Boolean(busy) || runningPreview,
                    onChange: (event) => update('numberDelay', event.target.value),
                  })),
                h('div', { className: 'rf-field' },
                  h('label', { htmlFor: 'rf-edit-number-effect' }, '数字效果'),
                  h('select', {
                    id: 'rf-edit-number-effect', className: 'rf-select', value: form.numberEffect,
                    disabled: Boolean(busy) || runningPreview,
                    onChange: (event) => update('numberEffect', event.target.value),
                  },
                  h('option', { value: 'roll' }, '滚动入数'),
                  h('option', { value: 'pop' }, '直接弹出最终数字')))) ,
              validation.errors.numberDelay ? h('p', { className: 'rf-error' }, validation.errors.numberDelay) : null)
            : null,
          h('div', { className: 'rf-edit-actions' },
            h('button', {
              className: 'rf-button', type: 'button', 'data-edit-stage': 'true',
              disabled: !canStage, onClick: () => void stageNow(),
            }, busy === 'stage' ? '暂存中…' : '只暂存'),
            h('button', {
              className: 'rf-button', type: 'button', 'data-primary': 'true', 'data-edit-preview': 'true',
              disabled: !canPreview,
              onClick: () => void startPreview(),
            }, runningPreview ? editRunLabel(editRun) : '预览（自动暂存）'),
            h('button', {
              className: 'rf-button', type: 'button', 'data-edit-apply': 'true',
              disabled: !canApply || busy === 'apply', onClick: () => void applyNow(),
            }, busy === 'apply' ? '采纳中…' : '采纳这处改动'),
            h('button', {
              className: 'rf-button', type: 'button', 'data-edit-discard': 'true',
              disabled: Boolean(busy) || !candidate, onClick: requestDiscard,
            }, '放弃候选')),
          h('p', { className: 'rf-muted' }, '本地预览只在本机生成，不调用云端模型，不产生费用。如需补录或重配，可自行补录，云端配音费用待确认。'),
          candidate && !candidate.preview
            ? h('p', { className: 'rf-edit-warn' }, '采纳前需要先生成并播放本地预览；预览只在本机运行，不产生费用。')
            : null,
          candidate && editCandidateNoop(candidate)
            ? h('p', { className: 'rf-muted' }, '这处候选还没有实际变化，无需采纳；可以放弃候选。')
            : null)
        : null;

      const diffLine = (parts, tag, prefix) => (parts || []).map((part, index) => (
        part.changed
          ? h(tag, { key: `${prefix}${index}` }, part.text)
          : h('span', { key: `${prefix}${index}` }, part.text)
      ));

      const changeBlock = candidate
        ? h('div', { className: 'rf-edit-col', 'data-edit-change': 'true' },
          h('div', { className: 'rf-edit-block' },
            h('div', { className: 'rf-actions', style: { justifyContent: 'space-between' } },
              h('b', null, voiceOnlyChange ? '前后变化（只换配音）' : '前后变化'),
              revisionStatus
                ? h('span', {
                  className: 'rf-muted', 'data-edit-revision-status': revisionStatus.key,
                }, revisionStatus.label)
                : null),
            dirty ? h('p', { className: 'rf-edit-warn' }, '有未暂存的输入；下面显示的是已暂存版本，点「只暂存」或「预览」后更新。') : null,
            h('div', { className: 'rf-edit-diff', 'data-edit-diff': 'true' },
              h('p', { 'data-edit-diff-before': 'true' },
                h('b', null, '改前：'), diffLine(diffSides && diffSides.before, 'del', 'b')),
              h('p', { 'data-edit-diff-after': 'true' },
                h('b', null, '改后：'), diffLine(diffSides && diffSides.after, 'ins', 'a'))),
            h('p', { className: 'rf-muted', 'data-edit-change-summary': 'true' }, changeSummary),
            fieldChanges.length
              ? h('ul', { className: 'rf-edit-list' }, fieldChanges.map((row) => h('li', { key: row.key },
                h('b', null, row.label), h('span', null, `${row.before} → ${row.after}`))))
              : null,
            h('ul', { className: 'rf-edit-list', 'data-edit-impact': 'true' },
              editImpactRows(candidate.impact, candidate, plan).map((row) => h('li', { key: row.key },
                h('b', null, row.label),
                h('span', {
                  style: {
                    color: row.tone === 'orange' ? 'var(--lwb-orange)'
                      : row.tone === 'red' ? 'var(--lwb-red)'
                        : row.tone === 'green' ? 'var(--lwb-green)' : undefined,
                  },
                }, row.value)))),
            voiceContradiction
              ? h('p', { className: 'rf-edit-warn', 'data-edit-voice-contradiction': 'true' },
                '文字已改，但影响里标为沿用现有配音。旧声不能代表新句子；可自行补录（云端配音费用待确认）后再验收和出片，不要直接拿预览里的旧声当新句配音。')
              : null),
          h('div', { className: 'rf-edit-block', 'data-edit-preview-box': 'true' },
            h('b', null, '观看前后片段'),
            h('p', { className: 'rf-muted' }, candidate.preview
              ? `改前从 ${Number(candidate.preview.before.start).toFixed(2)} 秒起 ${Number(candidate.preview.before.duration).toFixed(2)} 秒；改后从 ${Number(candidate.preview.after.start).toFixed(2)} 秒起 ${Number(candidate.preview.after.duration).toFixed(2)} 秒。两个片段都含句前后的衔接。`
              : '生成预览后，这里会显示改前和改后两个视频片段，并标明各自在片中的起点与时长。'),
            editRun ? h('p', { className: 'rf-muted', 'data-edit-run': editRun.status }, editRunLabel(editRun)) : null,
            editRun && editRun.error ? h('p', { className: 'rf-error' }, editRun.error) : null,
            h('p', { className: 'rf-edit-warn' }, voiceContradiction
              ? '文字已改但影响标记为沿用旧配音：本地预览可能仍是旧声，不能作为验收依据。可自行补录，云端配音费用待确认；预览本身不产生费用。'
              : editPreviewNotice(candidate.impact)),
            runningPreview
              ? h('button', { className: 'rf-button', type: 'button', onClick: () => void cancelPreview() }, '取消预览')
              : null,
            clips.before || clips.after
              ? h('div', { className: 'rf-edit-audio' },
                clips.before ? h('div', null,
                  h('p', { className: 'rf-muted' }, '改前（含衔接）'),
                  h('video', {
                    ref: beforeVideo, controls: true, playsInline: true, preload: 'metadata',
                    src: clips.before, 'data-edit-clip': 'before', onEnded: onBeforeEnded,
                  })) : null,
                clips.after ? h('div', null,
                  h('p', { className: 'rf-muted' }, '改后（含衔接）'),
                  h('video', {
                    ref: afterVideo, controls: true, playsInline: true, preload: 'metadata',
                    src: clips.after, 'data-edit-clip': 'after',
                  })) : null,
                clips.before && clips.after
                  ? h('button', { className: 'rf-button', type: 'button', 'data-edit-play': 'true', onClick: playSequence }, '连续播放前后（含衔接）')
                  : null)
              : candidate.preview
                ? h('button', { className: 'rf-button', type: 'button', disabled: Boolean(busy), onClick: () => void loadClips() }, busy === 'clips' ? '载入中…' : '载入前后视频')
                : null))
        : null;

      const appliedCard = state.mode === 'applied'
        ? h('div', { className: 'rf-edit-block', 'data-edit-applied': 'true' },
          h('b', null, '这处改稿已采纳'),
          h('p', { className: 'rf-muted' }, applied || editApplyNotice(candidate)),
          busy === 'apply'
            ? h('p', { className: 'rf-muted', 'data-edit-updating': 'true' }, `已采纳到 r${liveRevision ?? '?'}，正在刷新本期版本与撤回状态…`)
            : null,
          h('div', { className: 'rf-actions' },
            h('button', {
              className: 'rf-button', type: 'button', 'data-edit-undo': 'true',
              disabled: Boolean(busy) || undoView.disabled, onClick: () => void undoNow(),
            }, undoView.label),
            h('button', {
              className: 'rf-button', type: 'button', disabled: Boolean(busy),
              onClick: () => void initialize(),
            }, '再改这一句'),
            h('button', { className: 'rf-button', type: 'button', onClick: onClose }, '关闭')))
        : null;

      const emptyCard = state.mode === 'empty'
        ? h('div', { className: 'rf-edit-block', 'data-edit-empty': 'true' },
          h('b', null, '这处候选已放弃'),
          h('p', { className: 'rf-muted' }, '本期稿件与分镜没有变化。需要的话可以重新开始；已有配音不会因为放弃候选而改变。'),
          h('div', { className: 'rf-actions' },
            h('button', { className: 'rf-button', type: 'button', disabled: Boolean(busy), onClick: () => void initialize() }, '重新开始改这一句'),
            state.undo
              ? h('button', {
                className: 'rf-button', type: 'button', 'data-edit-undo': 'true',
                disabled: Boolean(busy) || undoView.disabled, onClick: () => void undoNow(),
              }, undoView.label)
              : null,
            h('button', { className: 'rf-button', type: 'button', onClick: onClose }, '关闭')))
        : null;

      return h('section', {
        id: 'rf-sentence-edit', className: 'rf-card rf-edit', 'data-sentence-edit': target.lineId,
        tabIndex: -1,
      },
      header,
      error ? h('p', { className: 'rf-error', role: 'alert' }, error) : null,
      notice ? h('p', { className: 'rf-notice' }, notice) : null,
      staleBar,
      appliedCard,
      emptyCard,
      state.mode === 'ready' && form
        ? h('div', { className: 'rf-edit-grid' }, formBlock, changeBlock)
        : null,
      state.mode === 'ready' && !form && candidate
        ? h('div', { className: 'rf-edit-block' }, h('p', { className: 'rf-muted' }, '候选已暂存。'), h('div', { className: 'rf-actions' },
          h('button', { className: 'rf-button', type: 'button', onClick: () => void initialize() }, '继续编辑')))
        : null,
      state.mode === 'ready' && state.undo && !candidate
        ? h('div', { className: 'rf-edit-block' },
          h('p', { className: 'rf-muted' }, undoView.fresh ? editUndoLabel(plan, state.undo) : undoView.hint),
          h('button', {
            className: 'rf-button', type: 'button', disabled: Boolean(busy) || undoView.disabled,
            onClick: () => void undoNow(),
          }, undoView.label))
        : null,
      confirmBar);
    }

    function MetaPanel({ detail, busy, onSave, onClose }) {
      const episode = detail.episode;
      const [form, setForm] = React.useState({
        title: episode.title,
        subtitle: episode.subtitle || '',
        summary: episode.summary || '',
        accent: episode.accent,
        coverAt: episode.coverAt,
        tail: episode.tail,
      });
      const update = (key, value) => setForm((current) => ({ ...current, [key]: value }));
      return h('div', { className: 'rf-card' },
        h('div', { className: 'rf-actions', style: { justifyContent: 'space-between' } },
          h('h3', null, '本期设置'),
          h('button', { className: 'rf-button', type: 'button', onClick: onClose }, '收起')),
        h('p', { className: 'rf-muted' }, '标题与副标题会用在封面和发布草稿上；主题色用于标注与强调；片尾留白影响最后一章的时长。'),
        h('div', { className: 'rf-grid', style: { gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))' } },
          h('div', { className: 'rf-field' }, h('label', null, '标题'), h('input', { className: 'rf-input', value: form.title, onChange: (event) => update('title', event.target.value) })),
          h('div', { className: 'rf-field' }, h('label', null, '副标题'), h('input', { className: 'rf-input', value: form.subtitle, onChange: (event) => update('subtitle', event.target.value) })),
          h('div', { className: 'rf-field' }, h('label', null, '主题色'), h('input', { className: 'rf-input', value: form.accent, onChange: (event) => update('accent', event.target.value) })),
          h('div', { className: 'rf-field' }, h('label', null, '分镜密度'),
            h('select', { className: 'rf-input', value: form.shotDensity || detail.episode.shotDensity || 'standard', onChange: e => update('shotDensity', e.target.value) },
              h('option', { value: 'standard' }, '按段分镜'), h('option', { value: 'detailed' }, '按句细分，每章最多 24 镜'))),
          h('div', { className: 'rf-field' }, h('label', null, '封面选帧（秒）'), h('input', { className: 'rf-input', type: 'number', min: 0, step: 0.5, value: form.coverAt, onChange: (event) => update('coverAt', Number(event.target.value)) })),
          h('div', { className: 'rf-field' }, h('label', null, '片尾留白（秒）'), h('input', { className: 'rf-input', type: 'number', min: 0, max: 10, step: 0.1, value: form.tail, onChange: (event) => update('tail', Number(event.target.value)) }))),
        h('div', { className: 'rf-field' }, h('label', null, '发布摘要'), h('textarea', { className: 'rf-textarea', style: { minHeight: 80 }, value: form.summary, onChange: (event) => update('summary', event.target.value) })),
        h('div', { className: 'rf-actions' },
          h('button', { className: 'rf-button', type: 'button', 'data-primary': 'true', disabled: busy, onClick: () => onSave(form) }, busy ? '保存中…' : '保存设置')));
    }

    function EnvPanel({ api, onClose }) {
      const [state, setState] = React.useState({ loading: true, data: null, error: '' });
      const load = React.useCallback(() => {
        setState({ loading: true, data: null, error: '' });
        api('checkEnvironment')
          .then((data) => setState({ loading: false, data, error: '' }))
          .catch((cause) => setState({ loading: false, data: null, error: cause.message }));
      }, [api]);
      React.useEffect(() => { load(); }, [load]);
      return h('div', { className: 'rf-card' },
        h('div', { className: 'rf-actions', style: { justifyContent: 'space-between' } },
          h('h3', null, '制作环境'),
          h('div', { className: 'rf-actions' },
            h('button', { className: 'rf-button', type: 'button', onClick: load }, '重新检查'),
            h('button', { className: 'rf-button', type: 'button', onClick: onClose }, '收起'))),
        state.loading ? h('p', { className: 'rf-muted' }, '正在检查…') : null,
        state.error ? h('p', { className: 'rf-error' }, state.error) : null,
        state.data ? h('ul', { className: 'rf-check-list' }, state.data.checks.map((check) => h('li', { key: check.id, className: 'rf-check', 'data-status': check.status },
          h('i', { className: 'rf-dot', 'aria-hidden': 'true' }),
          h('div', null,
            h('b', null, `${check.label}：${check.value}`),
            check.fix ? h('span', null, check.fix) : null)))) : null,
        state.data ? h('p', { className: 'rf-muted' }, state.data.renderReady ? '出片依赖已就绪。' : '出片依赖尚未齐备；编辑不受影响。') : null);
    }

    function StudioPage(props) {
      const api = useApi();
      const [episodeId, setEpisodeId] = React.useState(props.studioItem || activeEpisodeId || (lastEpisodes[0] && lastEpisodes[0].id) || null);
      const [episodes, setEpisodes] = React.useState(lastEpisodes.length ? lastEpisodes : null);
      const [detail, setDetail] = React.useState(null);
      const [plan, setPlan] = React.useState(null);
      const [stage, setStage] = React.useState('storyboard');
      const [error, setError] = React.useState('');
      const [notice, setNotice] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      const [showMeta, setShowMeta] = React.useState(false);
      const [showEnv, setShowEnv] = React.useState(false);
      const [media, setMedia] = React.useState(null);
      const [mediaError, setMediaError] = React.useState('');
      const [analyzing, setAnalyzing] = React.useState(false);
      const [uploading, setUploading] = React.useState(0);
      const [voice, setVoice] = React.useState(null);
      const [uploadingVoice, setUploadingVoice] = React.useState(null);
      const [run, setRun] = React.useState(null);
      const [video, setVideo] = React.useState(null);
      const [previewImage, setPreviewImage] = React.useState(null);
      const [chapter, setChapter] = React.useState('h1');
      const [covers, setCovers] = React.useState({});
      const [lastProduce, setLastProduce] = React.useState(null);
      const [archive, setArchive] = React.useState(null);
      const [archiveCheck, setArchiveCheck] = React.useState(null);
      const [proposal, setProposal] = React.useState(null);
      const [suggestion, setSuggestion] = React.useState(null);
      const [semanticMode, setSemanticMode] = React.useState('');
      const [semanticError, setSemanticError] = React.useState('');
      const semanticBusy = semanticMode !== '';
      const [voiceAccount, setVoiceAccount] = React.useState(null);
      const [voiceConsent, setVoiceConsent] = React.useState(null);
      const [voiceConsentBusy, setVoiceConsentBusy] = React.useState(false);
      const [voiceConsentError, setVoiceConsentError] = React.useState('');
      const [advanced, setAdvanced] = React.useState(false);
      const [recordingEnv, setRecordingEnv] = React.useState(null);
      // A sentence edit is a page-level focus: it stays visible in simple mode
      // and follows the episode selected in this page.
      const [editTarget, setEditTarget] = React.useState(null);
      const [editSummary, setEditSummary] = React.useState({ candidate: null, undo: null });
      // A preview can outlive this page: the host may remount the editor while
      // the pack keeps rendering. This is the reattached handle for that run.
      const [editResume, setEditResume] = React.useState(null);
      const resumedRunIds = React.useRef(new Set());
      const [editDirty, setEditDirty] = React.useState(false);
      const [editSwitch, setEditSwitch] = React.useState(null);
      // A same-episode position is offered only while the revision still
      // matches; a changed version never jumps the creator into stale text.
      const [resumeView, setResumeView] = React.useState(null);
      // The manual question/model/video picker stays folded until asked for: it
      // must not push the writing editor off the first screen.
      const [footageOpen, setFootageOpen] = React.useState(false);
      // Whether the open editor holds input that only this page's React state
      // knows about. "Dirty" also covers a bare shot selection; leaving must
      // ask only about text, timing, animation or a chosen WAV.
      const [editUnsaved, setEditUnsaved] = React.useState(false);
      // The host asks this page before an in-app route replaces it. The ref
      // carries the latest answer, so a render can never leave an older guard
      // answering for the current page; the returned release is effect-scoped.
      const editLeaveState = React.useRef({ editTarget: null, editUnsaved: false });
      editLeaveState.current = { editTarget, editUnsaved };
      React.useEffect(
        () => editAttachLeaveGuard(props.leaveGuard, editLeaveState),
        [props.leaveGuard],
      );
      // The in-page card already confirmed a switch to the episode list. Let
      // that render clear the dirty state before the host asks its own question,
      // so one transition never produces two prompts.
      const [editPageAfterLeave, setEditPageAfterLeave] = React.useState(false);
      React.useEffect(() => {
        if (!editPageAfterLeave) return;
        setEditPageAfterLeave(false);
        if (props.openPackMenu) props.openPackMenu('episodes');
      }, [editPageAfterLeave, props.openPackMenu]);

      React.useEffect(() => {
        api('voiceAccount').then(setVoiceAccount).catch(() => {});
      }, [api]);

      React.useEffect(() => {
        api('recordingEnvironment')
          .then((value) => setRecordingEnv(value))
          .catch((cause) => setRecordingEnv({ available: false, reason: cause.message }));
      }, [api]);

      React.useEffect(() => {
        api('listEpisodes')
          .then((rows) => {
            lastEpisodes = rows;
            setEpisodes(rows);
            if (props.studioItem && !rows.some((row) => row.id === props.studioItem)) {
              setError('没有找到这次交接的制片项目，可能已被删除或不在当前工作区。');
            }
            if (!episodeId && rows.length) setEpisodeId(rows[0].id);
          })
          .catch((cause) => setError(cause.message));
      }, [api]);

      const load = React.useCallback(async (id) => {
        if (!id) return;
        const data = await api('getEpisode', { id });
        setDetail(data);
        setPlan(data.plan);
        setProposal(data.proposal ?? null);
        setSuggestion(data.suggestion ?? null);
        setError('');
        return data;
      }, [api]);

      React.useEffect(() => {
        if (!episodeId) return;
        let alive = true;
        setBusy(true);
        setMedia(null);
        setVoice(null);
        setRun(null);
        setVoiceConsent(null);
        setVoiceConsentError('');
        setVideo(null);
        setPreviewImage(null);
        setChapter('h1');
        setCovers({});
        setArchive(null);
        setArchiveCheck(null);
        setLastProduce(null);
        setProposal(null);
        setSuggestion(null);
        setSemanticMode('');
        setSemanticError('');
        setAdvanced(false);
        setFootageOpen(false);
        setEditTarget(null);
        setEditSummary({ candidate: null, undo: null });
        setEditResume(null);
        setEditDirty(false);
        setEditUnsaved(false);
        setEditSwitch(null);
        setStage('storyboard');
        load(episodeId)
          .catch((cause) => { if (alive) setError(cause.message); })
          .finally(() => { if (alive) setBusy(false); });
        return () => { alive = false; };
      }, [episodeId, load]);

      // The stored position only names the episode, revision and sentence/shot;
      // it never stores text or an account. Offering it is read-only.
      React.useEffect(() => {
        if (!episodeId || !detail || !plan || detail.episode.id !== episodeId || editTarget) {
          setResumeView(null);
          return;
        }
        const position = editPositionFor(editPositionStorage(), episodeId);
        setResumeView(editPositionView(position, {
          episodeId, revision: detail.episode.revision, plan,
        }));
      }, [episodeId, detail, plan, editTarget]);

      // A preview is a page-level intent, not just panel state: the host can
      // remount the page while the pack keeps rendering. Reopen only the
      // preview the creator explicitly started for this episode, and only while
      // its candidate/revision is still current. A finished run qualifies too,
      // so a remount after completion still loads its stored clips instead of
      // falling back to the "未采纳" summary. Manual close and episode switch
      // clear that marker in their handlers, so history alone never expands.
      React.useEffect(() => {
        if (!episodeId || !detail || !detail.episode || detail.episode.id !== episodeId) return undefined;
        if (editTarget) return undefined;
        let alive = true;
        const storage = editPreviewReattachStorage();
        const record = editPreviewReattachRead(storage);
        Promise.all([
          api('listRuns', { id: episodeId }).catch(() => []),
          api('editState', { id: episodeId }).catch(() => null),
        ]).then(([runs, state]) => {
          if (!alive) return;
          const revision = detail.episode.revision;
          const found = editResumeFor({ runs, state, episodeId, revision: detail.episode.revision });
          const reattach = editPreviewReattachFor({
            record, found, state, runs, episodeId, revision,
          });
          if (reattach) {
            setEditResume(reattach.run ? { episodeId, run: reattach.run } : null);
            if (reattach.run) resumedRunIds.current.add(reattach.run.id);
            setEditTarget({ lineId: reattach.lineId, shotIndex: reattach.shotIndex ?? null });
            setNotice('已回到本次预览的改稿面板，沿用同一任务。');
            return;
          }
          // Drop a marker that can no longer describe the current candidate:
          // another candidate was staged, the revision moved on, or the run
          // failed/cancelled. An ordinary staged edit has no marker at all.
          if (record && record.episodeId === episodeId) {
            const candidate = state && state.candidate;
            const current = candidate && candidate.id === record.candidateId
              && Number(candidate.baseRevision) === Number(revision)
              && record.baseRevision === Number(revision);
            if (!current) {
              editPreviewReattachClear(storage);
            } else {
              const recorded = record.runId
                ? (runs || []).find((item) => item && item.id === record.runId) : null;
              const dead = recorded && ['failed', 'cancelled'].includes(recorded.status);
              if (dead || (!candidate.preview && (!recorded || !editRunActive(recorded)))) {
                editPreviewReattachClear(storage);
              }
            }
          }
        }).catch(() => {});
        return () => { alive = false; };
      }, [api, episodeId, detail, editTarget]);

      // The assistant follows the episode selected in this page. Switching the
      // dropdown or the studio handoff reports the new episode; only its title
      // is used as a label, never the internal id.
      const reportedEpisode = episodeId
        ? (episodes || []).find((row) => row.id === episodeId)
          || (detail?.episode?.id === episodeId ? detail.episode : null)
        : null;
      const reportedEpisodeSummary = reportedEpisode?.summary || null;
      const reportedEpisodeTitle = typeof reportedEpisode?.title === 'string' ? reportedEpisode.title.trim() : '';
      const reportedEpisodeStatus = reportedEpisode
        ? (reportedEpisodeSummary?.issues > 0 ? `${reportedEpisodeSummary.issues} 个问题`
          : reportedEpisodeSummary?.ready ? '可出片'
            : STAGE_LABEL[reportedEpisodeSummary?.stage] || '制作中')
        : '';
      React.useEffect(() => {
        if (typeof props.onWorkItemChange !== 'function') return;
        if (episodeId && !reportedEpisode) return;
        props.onWorkItemChange(reportedEpisode && reportedEpisodeTitle
          ? { id: episodeId, title: reportedEpisodeTitle, status: reportedEpisodeStatus }
          : null);
      }, [props.onWorkItemChange, episodeId, Boolean(reportedEpisode), reportedEpisodeTitle, reportedEpisodeStatus]);

      const loadMedia = React.useCallback(async () => {
        if (!episodeId) return;
        setAnalyzing(true);
        setMediaError('');
        try {
          const result = await api('episodeMedia', { id: episodeId });
          setMedia(result.media);
        } catch (cause) {
          setMediaError(cause.message);
        } finally {
          setAnalyzing(false);
        }
      }, [api, episodeId]);

      const loadVoice = React.useCallback(async () => {
        if (!episodeId) return;
        try {
          setVoice(await api('voiceStatus', { id: episodeId }));
        } catch (cause) {
          setError(cause.message);
        }
      }, [api, episodeId]);

      // The edit summary makes a staged candidate or a one-step undo visible
      // even when the sentence editor is closed. It is per episode and is
      // allowed to be absent when an older gateway has no edit methods yet.
      const loadEditSummary = React.useCallback(async () => {
        if (!episodeId) return null;
        try {
          const data = await api('editState', { id: episodeId });
          setEditSummary({ candidate: (data && data.candidate) || null, undo: (data && data.undo) || null });
          return data;
        } catch {
          setEditSummary({ candidate: null, undo: null });
          return null;
        }
      }, [api, episodeId]);

      const loadVideo = React.useCallback(async () => {
        if (!episodeId) return;
        try {
          const data = await api('readMedia', { id: episodeId, kind: 'video' });
          setVideo(`data:${data.mediaType};base64,${data.data}`);
        } catch (cause) {
          setError(cause.message);
        }
      }, [api, episodeId]);

      React.useEffect(() => {
        if (stage === 'evidence' && detail && media === null && !analyzing) void loadMedia();
      }, [stage, detail, media, analyzing, loadMedia]);

      // Voice status is cheap (a few file stats) and the header depends on it,
      // so load it with the episode instead of waiting for the voice tab.
      React.useEffect(() => {
        if (detail && voice === null) void loadVoice();
      }, [detail, voice, loadVoice]);

      React.useEffect(() => {
        if (!detail) return undefined;
        let active = true;
        api('editState', { id: episodeId })
          .then((data) => {
            if (!active) return;
            setEditSummary({ candidate: (data && data.candidate) || null, undo: (data && data.undo) || null });
          })
          .catch(() => { if (active) setEditSummary({ candidate: null, undo: null }); });
        return () => { active = false; };
      }, [api, episodeId, detail]);

      React.useEffect(() => {
        if (!run || !['queued', 'running', 'cancelling'].includes(run.status)) return undefined;
        const timer = setInterval(() => {
          api('runStatus', { runId: run.id })
            .then((next) => {
              setRun(next);
              if (next.kind === 'preview' && next.status === 'succeeded' && next.result) {
                void api('previewImage', { id: episodeId, chapter: next.result.chapter })
                  .then((result) => setPreviewImage(result.image))
                  .catch((cause) => setError(cause.message));
              }
              if (next.kind === 'produce' && next.status === 'succeeded') {
                setLastProduce(next.result);
                void load(episodeId);
                void loadVideo();
              }
              if (next.kind === 'draft' && next.status === 'succeeded') {
                setProposal(next.result.proposal);
                void load(episodeId);
                setStage('storyboard');
                setNotice('分镜草案已生成，请逐章确认。');
              }
              if (next.kind === 'voice' && next.status === 'succeeded') {
                if (next.result && next.result.errors && next.result.errors.length) {
                  setError(`还有 ${next.result.errors.length} 句配音失败：${next.result.errors[0].message}`);
                } else {
                  setNotice('配音已生成。');
                }
                void loadVoice();
                void load(episodeId);
              }
              if (next.kind === 'record' && next.status === 'succeeded') {
                setNotice('自动录屏已完成，并已登记为素材；联系表与自动打点已生成。');
                void load(episodeId);
                void loadMedia();
              }
              if (next.kind === 'record' && next.status === 'cancelled') {
                setNotice('已取消自动录屏，没有登记素材。');
              }
              if (next.kind === 'production' && next.status === 'succeeded') {
                setLastProduce(next.result);
                setNotice('成片完成，验收结果已更新。');
                void load(episodeId);
                void loadVideo();
              }
              if (next.status === 'failed' && next.error) setError(next.error);
              if (next.kind === 'covers' && next.status === 'succeeded') {
                (async () => {
                  const loaded = {};
                  for (const name of ['16比9', '4比3', '3比4']) {
                    try {
                      const cover = await api('readCover', { id: episodeId, name });
                      loaded[name] = `data:${cover.mediaType};base64,${cover.data}`;
                    } catch { /* one missing ratio should not hide the others */ }
                  }
                  setCovers(loaded);
                })();
              }
              if (next.kind === 'archive' && next.status === 'succeeded') setArchive(next.result);
            })
            .catch((cause) => setError(cause.message));
        }, 1500);
        return () => clearInterval(timer);
      }, [run, api, episodeId, load, loadVideo, loadMedia]);

      const save = async (kind, value, payloadKey) => {
        setBusy(true);
        setError('');
        setNotice('');
        try {
          const request = { id: episodeId, expectedRevision: detail.episode.revision };
          request[payloadKey] = value;
          const method = kind === 'Episode' ? 'updateEpisode' : `save${kind}`;
          await api(method, request);
          await load(episodeId);
          setNotice('已保存，并重新检查过这一期。');
        } catch (cause) {
          const message = cause.message;
          if (/已在别处修改/u.test(message)) await load(episodeId).catch(() => {});
          setError(message);
        } finally {
          setBusy(false);
        }
      };

      const uploadMedia = async (file) => {
        setUploading(0.01);
        setMediaError('');
        try {
          const begin = await api('beginUpload', { id: episodeId, name: file.name, size: file.size });
          const limit = begin.chunkLimit || 4 * 1024 * 1024;
          for (let offset = 0; offset < file.size; offset += limit) {
            const bytes = await file.slice(offset, Math.min(file.size, offset + limit)).arrayBuffer();
            await api('putUpload', { id: episodeId, uploadId: begin.uploadId, data: toBase64(bytes) });
            setUploading(Math.min(1, (offset + limit) / file.size));
          }
          const result = await api('finishUpload', { id: episodeId, uploadId: begin.uploadId });
          setMedia(result.media);
          setUploading(0);
          await load(episodeId);
        } catch (cause) {
          setUploading(0);
          setMediaError(cause.message);
        }
      };

      const analyze = async () => {
        setAnalyzing(true);
        setMediaError('');
        try {
          const result = await api('analyzeEpisode', { id: episodeId });
          setMedia(result.media);
          await load(episodeId);
        } catch (cause) {
          setMediaError(cause.message);
        } finally {
          setAnalyzing(false);
        }
      };

      const uploadVoice = async (stableId, file) => {
        setUploadingVoice(stableId);
        setError('');
        try {
          const data = toBase64(await file.arrayBuffer());
          setVoice(await api('uploadVoice', { id: episodeId, stableId, data }));
        } catch (cause) {
          setError(cause.message);
        } finally {
          setUploadingVoice(null);
        }
      };

      const deleteVoice = async (stableId) => {
        setError('');
        try {
          setVoice(await api('deleteVoice', { id: episodeId, stableId }));
        } catch (cause) {
          setError(cause.message);
        }
      };

      const saveNumbers = async (entries) => {
        setBusy(true);
        setError('');
        try {
          const result = await api('saveNumbers', {
            id: episodeId,
            entries,
            expectedRevision: detail.episode.revision,
          });
          setDetail((current) => ({ ...current, episode: result.episode, plan: result.plan }));
          setPlan(result.plan);
          setNotice('数字来源已更新。');
        } catch (cause) {
          setError(cause.message);
        } finally {
          setBusy(false);
        }
      };

      const startMaking = async () => {
        setError('');
        setNotice('');
        try {
          setRun(await api('startDraft', { id: episodeId }));
          setStage('storyboard');
        } catch (cause) {
          setError(cause.message);
        }
      };

      const approveChapter = async (chapterIndex) => {
        setError('');
        try {
          const result = await api('approveChapter', {
            id: episodeId,
            chapterIndex,
            expectedRevision: detail.episode.revision,
          });
          setProposal(result.proposal);
          setDetail((current) => ({ ...current, episode: result.episode, plan: result.plan }));
          setPlan(result.plan);
          if (result.proposal.status === 'approved') setNotice('分镜已确认，可以生成配音并出片。');
        } catch (cause) {
          setError(cause.message);
        }
      };

      const approveAll = async () => {
        setError('');
        try {
          const result = await api('approveAll', { id: episodeId, expectedRevision: detail.episode.revision });
          setProposal(result.proposal);
          setDetail((current) => ({ ...current, episode: result.episode, plan: result.plan }));
          setPlan(result.plan);
          setNotice('分镜已全部确认，可以生成配音并出片。');
        } catch (cause) {
          setError(cause.message);
        }
      };

      const suggestStoryboard = async () => {
        setSemanticMode('suggest');
        setSemanticError('');
        setNotice('');
        try {
          await api('suggestStoryboard', { id: episodeId });
          await load(episodeId);
          setNotice('AI 语义选镜建议已生成，尚未采用。请核对后再决定是否替换当前分镜。');
        } catch (cause) {
          setSemanticError(cause.message);
        } finally {
          setSemanticMode('');
        }
      };

      const startRecording = async (request) => {
        setError('');
        setNotice('');
        try {
          setRun(await api('startRecording', { id: episodeId, ...request }));
        } catch (cause) {
          setError(cause.message);
        }
      };

      const applySuggestion = async () => {
        setSemanticMode('apply');
        setSemanticError('');
        setNotice('');
        try {
          await api('applyStoryboardSuggestion', {
            id: episodeId,
            expectedRevision: detail.episode.revision,
          });
          await load(episodeId);
          setNotice('已采用 AI 语义选镜建议，当前分镜已替换；之后仍可在高级模式中手动修改。');
        } catch (cause) {
          setSemanticError(cause.message);
        } finally {
          setSemanticMode('');
        }
      };

      const discardSuggestion = async () => {
        setSemanticMode('discard');
        setSemanticError('');
        setNotice('');
        try {
          await api('discardStoryboardSuggestion', { id: episodeId });
          await load(episodeId);
          setNotice('已忽略这份 AI 建议，当前分镜未改动。');
        } catch (cause) {
          setSemanticError(cause.message);
        } finally {
          setSemanticMode('');
        }
      };

      const generateVoice = async (quote) => {
        setError('');
        setNotice('');
        try {
          setRun(await api('startVoiceover', {
            id: episodeId,
            quoteId: quote.id,
            expectedRevision: quote.project.revision,
          }));
        } catch (cause) {
          setError(cause.message);
          throw cause;
        }
      };

      const startContinueProduction = async (quote) => {
        setError('');
        setNotice('');
        setVideo(null);
        setRun(await api('continueProduction', {
          id: episodeId,
          ...(quote ? { quoteId: quote.id, expectedRevision: quote.project.revision } : {}),
        }));
      };

      /**
       * Complete voice is local and needs no confirmation. A missing sentence
       * first shows the exact range, route, replacements and unknown cost;
       * nothing is sent until the creator clicks agree.
       */
      const continueProduction = async () => {
        if (voice && voice.complete) {
          try {
            await startContinueProduction(null);
          } catch (cause) {
            setError(cause.message);
          }
          return;
        }
        setError('');
        setNotice('');
        try {
          const result = await api('voiceQuote', { id: episodeId, action: 'fill' });
          if (!result || !result.needed) {
            await startContinueProduction(null);
            return;
          }
          setVoiceConsentError('');
          setVoiceConsent(result.quote);
        } catch (cause) {
          setError(cause.message);
        }
      };

      const confirmVoiceConsent = async () => {
        setVoiceConsentBusy(true);
        setVoiceConsentError('');
        try {
          await startContinueProduction(voiceConsent);
          setVoiceConsent(null);
        } catch (cause) {
          setVoiceConsentError(cause.message);
        } finally {
          setVoiceConsentBusy(false);
        }
      };

      const makeCovers = async () => {
        setError('');
        try {
          setRun(await api('buildCovers', { id: episodeId }));
        } catch (cause) {
          setError(cause.message);
        }
      };

      const makeArchive = async () => {
        setError('');
        setArchiveCheck(null);
        try {
          setRun(await api('archiveEpisode', { id: episodeId }));
        } catch (cause) {
          setError(cause.message);
        }
      };

      const verifyArchive = async () => {
        setError('');
        try {
          setArchiveCheck(await api('checkArchive', { id: episodeId }));
        } catch (cause) {
          setError(cause.message);
        }
      };

      const produce = async () => {
        setError('');
        setNotice('');
        setVideo(null);
        setPreviewImage(null);
        try {
          setRun(await api('produce', { id: episodeId }));
        } catch (cause) {
          setError(cause.message);
        }
      };

      // The evidence card is a shortcut into this episode's own media tab.
      // Recording and upload stay in the existing panel; nothing new writes paths.
      const focusEvidenceMedia = () => {
        setAdvanced(true);
        setStage('evidence');
        setNotice('已打开本期素材与录屏：可上传视频，或用「自动录屏」补上待补画面。');
        if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
          window.setTimeout(() => {
            if (typeof document === 'undefined') return;
            const node = document.getElementById('rf-evidence-recording');
            if (node && typeof node.scrollIntoView === 'function') node.scrollIntoView({ block: 'start', behavior: 'smooth' });
          }, 0);
        }
      };

      // Manual footage links only name existing ids. The gateway re-reads this
      // episode's assets, verifies the file/hash and saves under the same
      // revision guard; a refresh then re-counts pending runs from real data.
      const focusEditPanel = () => {
        if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
          window.setTimeout(() => {
            if (typeof document === 'undefined') return;
            const node = document.getElementById('rf-sentence-edit');
            if (node && typeof node.scrollIntoView === 'function') node.scrollIntoView({ block: 'start', behavior: 'smooth' });
          }, 60);
        }
      };

      const applyEditTarget = (lineId, shotIndex) => {
        setEditTarget({ lineId, shotIndex });
        setEditSwitch(null);
        setError('');
        setNotice('');
        focusEditPanel();
      };

      // Opening another sentence never writes: an existing candidate stays put and
      // the panel offers to continue it or discard it explicitly.
      const openEditLine = (lineId, shotIndex = null) => {
        if (!lineId) return;
        // A deliberate move to another sentence retires the previous preview
        // intent; it must not expand again after a later remount.
        editPreviewReattachClear(editPreviewReattachStorage());
        const nextShot = shotIndex === null || shotIndex === undefined ? null : Number(shotIndex);
        if (editTarget && editDirty
          && (editTarget.lineId !== lineId || editTarget.shotIndex !== nextShot)) {
          setEditSwitch({ kind: 'line', lineId, shotIndex: nextShot });
          return;
        }
        applyEditTarget(lineId, nextShot);
      };

      const requestEpisodeChange = (id) => {
        if (!id || id === episodeId) return;
        if (editTarget && editDirty) { setEditSwitch({ kind: 'episode', id }); return; }
        editPreviewReattachClear(editPreviewReattachStorage());
        setEditTarget(null);
        setEditDirty(false);
        setEditUnsaved(false);
        setEpisodeId(id);
        activeEpisodeId = id;
      };

      const requestEpisodesPage = () => {
        if (editTarget && editDirty) { setEditSwitch({ kind: 'page' }); return; }
        editPreviewReattachClear(editPreviewReattachStorage());
        setEditTarget(null);
        setEditDirty(false);
        setEditUnsaved(false);
        if (props.openPackMenu) props.openPackMenu('episodes');
      };

      const markEditDirty = React.useCallback((value) => { setEditDirty(Boolean(value)); }, []);
      const markEditUnsaved = React.useCallback((value) => { setEditUnsaved(Boolean(value)); }, []);

      const dismissResume = () => {
        editPositionForget(editPositionStorage(), episodeId);
        setResumeView(null);
      };

      const confirmEditSwitch = () => {
        const pending = editSwitch;
        if (!pending) return;
        editPreviewReattachClear(editPreviewReattachStorage());
        setEditSwitch(null);
        setEditTarget(null);
        setEditDirty(false);
        setEditUnsaved(false);
        if (pending.kind === 'episode') {
          setEpisodeId(pending.id);
          activeEpisodeId = pending.id;
        } else if (pending.kind === 'line') {
          setEditTarget({ lineId: pending.lineId, shotIndex: pending.shotIndex });
          focusEditPanel();
        } else {
          // The card already answered the only question. Navigate after this
          // render has cleared the dirty ref, so the host never asks again.
          setEditPageAfterLeave(true);
        }
      };

      // Re-read the episode, voice and edit state after an edit mutation. The
      // returned detail carries the new revision for the next staged change.
      const refreshAfterEdit = React.useCallback(async (message) => {
        const data = await load(episodeId);
        await loadVoice();
        await loadEditSummary();
        if (message) setNotice(message);
        return data;
      }, [episodeId, load, loadVoice, loadEditSummary]);

      const discardSummaryCandidate = async (candidate) => {
        setBusy(true);
        setError('');
        setNotice('');
        try {
          await api('discardEdit', {
            id: episodeId,
            expectedRevision: detail.episode.revision,
            candidateId: candidate.id,
          });
          await refreshAfterEdit('已放弃未采纳的候选；本期稿件与分镜没有变化。');
        } catch (cause) {
          if (/已在别处修改|过期/u.test(cause.message)) await load(episodeId).catch(() => {});
          setError(cause.message);
        } finally {
          setBusy(false);
        }
      };

      const undoSummaryEdit = async (undo) => {
        if (!undo || Number(undo.revision) !== Number(detail.episode.revision)) {
          setError('撤回已失效：这一期在采纳后又有修改。');
          return;
        }
        setBusy(true);
        setError('');
        setNotice('');
        try {
          await api('undoEdit', {
            id: episodeId,
            expectedRevision: detail.episode.revision,
            undoId: undo.id,
          });
          await refreshAfterEdit('已撤回上一处改稿。');
        } catch (cause) {
          if (/已在别处修改|过期/u.test(cause.message)) await load(episodeId).catch(() => {});
          setError(cause.message);
        } finally {
          setBusy(false);
        }
      };

      const linkEpisodeFootage = async (taskId, runId, alias) => {
        setBusy(true);
        setError('');
        setNotice('');
        try {
          await api('linkFootage', {
            id: episodeId,
            taskId,
            runId,
            alias,
            expectedRevision: detail.episode.revision,
          });
          await load(episodeId);
          setNotice('已补上参考画面；待补画面已按当前证据重算。');
        } catch (cause) {
          if (/已在别处修改/u.test(cause.message)) await load(episodeId).catch(() => {});
          setError(cause.message);
        } finally {
          setBusy(false);
        }
      };

      const unlinkEpisodeFootage = async (taskId, runId, alias) => {
        setBusy(true);
        setError('');
        setNotice('');
        try {
          await api('unlinkFootage', {
            id: episodeId,
            taskId,
            runId,
            alias,
            expectedRevision: detail.episode.revision,
          });
          await load(episodeId);
          setNotice('已撤销这条参考画面；视频文件和其他记录未改动。');
        } catch (cause) {
          if (/已在别处修改/u.test(cause.message)) await load(episodeId).catch(() => {});
          setError(cause.message);
        } finally {
          setBusy(false);
        }
      };

      const previewChapter = async (target) => {
        setError('');
        setPreviewImage(null);
        try {
          setRun(await api('previewChapter', { id: episodeId, chapter: target }));
        } catch (cause) {
          setError(cause.message);
        }
      };

      const cancelRun = async () => {
        if (!run) return;
        try {
          setRun(await api('cancelRun', { runId: run.id }));
        } catch (cause) {
          setError(cause.message);
        }
      };

      if (!episodeId) {
        return h('section', { className: 'rf-page' },
          h('header', { className: 'rf-top' }, h('div', null, h('h1', null, '制片台'), h('p', null, '先选一期。'))),
          h('div', { className: 'rf-empty' },
            h('strong', null, '还没有可制作的剧集'),
            h('button', { className: 'rf-button', type: 'button', 'data-primary': 'true', onClick: () => props.openPackMenu && props.openPackMenu('episodes') }, '去剧集新建')));
      }

      if (!detail || !plan) {
        return h('section', { className: 'rf-page' },
          h('header', { className: 'rf-top' }, h('div', null, h('h1', null, '制片台'), h('p', null, '正在读取…'))),
          error ? h('p', { className: 'rf-error' }, error) : null);
      }

      const evidenceView = multiEvidenceView(detail);
      const stages = plan.stages.map((item) => {
        if (item.id === 'voice') {
          return {
            ...item,
            state: voice ? (voice.complete ? 'ready' : 'issues') : item.state,
            detail: voice ? `${voice.voiced}/${voice.total} 句已配音` : item.detail,
          };
        }
        if (item.id === 'cut') {
          const produced = lastProduce || (detail.delivery && detail.delivery.pass ? detail.delivery : null);
          const produceRun = run && (run.kind === 'produce' || run.kind === 'production') ? run : null;
          const failed = produceRun && produceRun.status === 'failed';
          return {
            ...item,
            state: produced && produced.pass ? 'ready' : failed ? 'issues' : item.state,
            detail: produced && produced.pass ? `${Number(produced.duration || 0).toFixed(1)}s · 验收通过` : produceRun ? '制作中' : '还未出片',
          };
        }
        return item;
      });
      const next = stages.find((item) => item.state !== 'ready') || stages[stages.length - 1];
      const allReady = stages.every((item) => item.state === 'ready');
      // The provider only exports a cut whose delivery is the current revision;
      // the strip must make the same promise before offering the next step.
      const deliverable = Boolean(detail.delivery?.pass) && Number(detail.delivery.revision) === Number(detail.episode.revision);
      const errors = plan.diagnostics.filter((item) => item.level === 'error');
      const running = run && ['queued', 'running', 'cancelling'].includes(run.status);
      const storyboardPending = proposal && proposal.status !== 'approved';
      const hasStoryboard = plan.shots.length > 0;
      const unresolvedNumbers = (plan.summary.numbers && plan.summary.numbers.unresolved) || 0;
      let primary = null;
      if (!plan.rows.length) primary = { label: '写口播稿', action: () => { setAdvanced(true); setStage('script'); } };
      else if (storyboardPending) primary = { label: '确认分镜提案', action: () => setStage('storyboard') };
      else if (!hasStoryboard) primary = { label: '开始制作', action: startMaking };
      else if (unresolvedNumbers > 0) primary = { label: `补 ${unresolvedNumbers} 个数字来源`, action: () => { setAdvanced(true); setStage('evidence'); } };
      else if (!voice || !voice.complete) primary = voiceAccount && voiceAccount.authenticated
        ? { label: '生成配音并出片', action: continueProduction }
        : {
          label: '查看补配范围',
          // Without an account this opens the same read-only quote card the
          // voice page uses (cancel leaves everything untouched). While the
          // episode is still loading, go to the page first.
          action: () => { if (voice) void continueProduction(); else setStage('voice'); },
        };
      else if (!(lastProduce && lastProduce.pass) && !(detail.delivery && detail.delivery.pass)) primary = { label: '出片', action: produce };
      const tab = (id) => {
        if (id === 'script') return h(ScriptTab, {
          key: `s-${detail.episode.revision}`,
          detail,
          plan,
          busy,
          onSave: (kind, value) => save(kind, value, 'text'),
          onEditLine: openEditLine,
          editingLineId: editTarget && editTarget.lineId,
        });
        if (id === 'evidence') {
          return h(EvidenceTab, {
            key: `e-${detail.episode.revision}`,
            detail,
            plan,
            busy,
            media,
            mediaError,
            analyzing,
            uploading,
            onSave: (kind, value) => save(kind, value, 'source'),
            onAnalyze: analyze,
            onUpload: uploadMedia,
            onSaveNumbers: saveNumbers,
            recordings: detail.recordings || [],
            recordingEnv,
            recordRun: run && run.kind === 'record' ? run : null,
            onRecord: startRecording,
            onCancelRecord: cancelRun,
          });
        }
        if (id === 'storyboard') {
          return h(StoryboardTab, {
            key: `b-${detail.episode.revision}`,
            detail,
            plan,
            busy: busy || running || semanticBusy,
            onSave: (kind, value) => save(kind, value, 'source'),
            proposal,
            suggestion,
            semanticBusy,
            semanticMode,
            semanticError,
            onSuggest: suggestStoryboard,
            onApplySuggestion: applySuggestion,
            onDiscardSuggestion: discardSuggestion,
            onApproveChapter: approveChapter,
            onApproveAll: approveAll,
            onRedraft: startMaking,
            onEditLine: openEditLine,
            editingLineId: editTarget && editTarget.lineId,
          });
        }
        if (id === 'voice') {
          return h(VoiceTab, {
            plan,
            voice,
            busy,
            uploadingId: uploadingVoice,
            onUpload: uploadVoice,
            onDelete: deleteVoice,
            onRefresh: () => {
              void loadVoice();
              api('voiceAccount').then(setVoiceAccount).catch(() => {});
            },
            account: voiceAccount,
            onQuote: (action) => api('voiceQuote', { id: episodeId, action }),
            onGenerate: generateVoice,
            onSmoke: (quote) => api('testVoice', {
              id: episodeId,
              quoteId: quote.id,
              expectedRevision: quote.project.revision,
            }),
            run,
            onCancel: cancelRun,
          });
        }
        return h(CutTab, {
          detail,
          plan,
          voice,
          run,
          previewImage,
          video,
          chapter,
          setChapter,
          busy: running,
          onProduce: produce,
          onCancel: cancelRun,
          onPreview: previewChapter,
          onLoadVideo: loadVideo,
          covers,
          archive,
          archiveCheck,
          onCovers: makeCovers,
          onArchive: makeArchive,
          onCheckArchive: verifyArchive,
        });
      };

      return h('section', { className: 'rf-page' },
        h('header', { className: 'rf-top' },
          h('div', { style: { minWidth: 0 } },
            h('div', { className: 'rf-actions' },
              h('button', { className: 'rf-button', type: 'button', onClick: requestEpisodesPage }, '← 剧集')),
            h('h1', { style: { marginTop: 8 } }, `${detail.episode.title}`),
            h('p', null, `${plan.summary.chapters} 章 · ${plan.summary.lines} 句 · ${plan.summary.shots} 镜 · 最近保存 ${ago(detail.episode.updatedAt)}`)),
          h('div', { className: 'rf-actions' },
            props.openStudio ? h('button', { className: 'rf-button', type: 'button', onClick: props.openStudio }, '← 工作室') : null,
            running ? h(Chip, { tone: 'orange' }, `任务：${run.phase}`) : null,
            primary ? h('button', { className: 'rf-button', type: 'button', 'data-primary': 'true', disabled: running || busy, onClick: primary.action }, primary.label) : null,
            h(Chip, { tone: errors.length ? 'red' : allReady ? 'green' : 'blue' }, errors.length ? `${errors.length} 个问题` : allReady ? '可交付' : `下一步：${next.label}`),
            h('select', {
              className: 'rf-select',
              style: { width: 210 },
              value: episodeId,
              onChange: (event) => requestEpisodeChange(event.target.value),
            }, (episodes || []).map((episode) => h('option', { key: episode.id, value: episode.id }, `${episode.title}`))),
            h('button', { className: 'rf-button', type: 'button', onClick: () => {
              const next = !advanced;
              setAdvanced(next);
              if (!next && ['script', 'evidence'].includes(stage)) setStage('storyboard');
            } }, advanced ? '退出高级' : '高级模式'),
            h('button', { className: 'rf-button', type: 'button', onClick: () => setShowEnv((value) => !value) }, '环境'),
            h('button', { className: 'rf-button', type: 'button', onClick: () => setShowMeta((value) => !value) }, '设置'))),
        error ? h('p', { className: 'rf-error', role: 'alert' }, error) : null,
        notice ? h('p', { className: 'rf-notice' }, notice) : null,
        voiceConsent
          ? h(VoiceConsentCard, {
            quote: voiceConsent,
            busy: voiceConsentBusy,
            error: voiceConsentError,
            onConfirm: () => void confirmVoiceConsent(),
            onCancel: () => { setVoiceConsent(null); setVoiceConsentError(''); },
          })
          : null,
        editSwitch
          ? h('div', { className: 'rf-card rf-edit-confirm', 'data-edit-switch': editSwitch.kind },
            h('p', null, '改稿面板里还有没暂存的输入。离开会丢掉这些输入；已经暂存的候选和已采纳内容会保留。'),
            h('div', { className: 'rf-actions' },
              h('button', { className: 'rf-button', type: 'button', onClick: () => setEditSwitch(null) }, '继续编辑'),
              h('button', { className: 'rf-button', type: 'button', 'data-primary': 'true', onClick: confirmEditSwitch }, '放弃未暂存改动并离开')))
          : null,
        !editTarget && resumeView && !editSummary.candidate
          ? h('div', {
            className: 'rf-card rf-edit-summary', 'data-edit-resume': resumeView.canResume ? 'ready' : 'stale',
          },
          h('div', { className: 'rf-actions', style: { justifyContent: 'space-between' } },
            h('div', { style: { minWidth: 0 } },
              h('h3', null, '回到上次编辑'),
              h('p', { className: 'rf-muted' }, resumeView.canResume
                ? `上次停在 ${resumeView.label}（r${detail.episode.revision}）。`
                : resumeView.hint)),
            h('div', { className: 'rf-actions' },
              resumeView.canResume
                ? h('button', {
                  className: 'rf-button', type: 'button', 'data-primary': 'true', 'data-edit-resume-go': 'true',
                  disabled: busy,
                  onClick: () => openEditLine(resumeView.lineId, resumeView.shotIndex),
                }, '回到上次编辑')
                : null,
              h('button', {
                className: 'rf-button', type: 'button', 'data-edit-resume-ignore': 'true',
                onClick: dismissResume,
              }, '忽略'))))
          : null,
        editTarget
          ? h(SentenceEditPanel, {
            key: `edit-${episodeId}-${editTarget.lineId}-${editTarget.shotIndex ?? 'none'}`,
            api,
            episodeId,
            detail,
            plan,
            target: editTarget,
            voice,
            resumeRun: editResume && editResume.episodeId === episodeId ? editResume.run : null,
            sideChat: props.sideChat,
            onClose: () => {
              // Closing the editor is a deliberate dismissal; the next mount
              // must not reopen this preview on its own.
              editPreviewReattachClear(editPreviewReattachStorage());
              setEditTarget(null);
              setEditDirty(false);
              setEditUnsaved(false);
              void loadEditSummary();
            },
            onSwitchLine: (lineId, shotIndex) => openEditLine(lineId, shotIndex),
            onChanged: refreshAfterEdit,
            onDirtyChange: markEditDirty,
            onUnsavedChange: markEditUnsaved,
          })
          : h(EditStateCard, {
            plan,
            episode: detail.episode,
            candidate: editSummary.candidate,
            undo: editSummary.undo,
            busy,
            onContinue: (candidate) => openEditLine(candidate.lineId, candidate.shotIndex === undefined ? null : candidate.shotIndex),
            onDiscard: (candidate) => void discardSummaryCandidate(candidate),
            onUndo: (undo) => void undoSummaryEdit(undo),
          }),
        evidenceView ? h(MultiEvidencePanel, {
          view: evidenceView,
          onFillMissing: focusEvidenceMedia,
          manualOpen: footageOpen,
          onToggleManual: () => setFootageOpen((value) => !value),
        }) : null,
        evidenceView && footageOpen ? h(FootageLinkPanel, {
          view: evidenceView,
          detail,
          busy,
          onLink: linkEpisodeFootage,
          onUnlink: unlinkEpisodeFootage,
        }) : null,
        deliverable && props.StudioNext ? h(props.StudioNext, {
          item: {
            from: 'review-film', id: detail.episode.id, version: detail.episode.revision, type: 'video',
            title: detail.episode.title, labels: { prepare: '准备多平台发布' },
          },
          label: '这版成片已验收',
          description: '交给多平台自动发布创建本地草稿；冻结当前版本，不上传、不提交。',
          openPacks: props.openPacks,
          compact: true,
        }) : null,
        showEnv ? h(EnvPanel, { api, onClose: () => setShowEnv(false) }) : null,
        showMeta ? h(MetaPanel, { detail, busy, onSave: (form) => save('Episode', form, 'patch'), onClose: () => setShowMeta(false) }) : null,
        !hasStoryboard && !storyboardPending
          ? h('div', { className: 'rf-card' },
            h('div', { className: 'rf-actions', style: { justifyContent: 'space-between' } },
              h('div', null,
                h('h3', null, primary ? primary.label : '开始制作'),
                h('p', { className: 'rf-muted' }, plan.rows.length
                  ? '稿子已就位。系统会按素材名称和时间位置生成候选分镜，请逐章核对证据与画面。'
                  : '先保存口播稿，再上传录屏或图片。')),
              primary ? h('button', { className: 'rf-button', type: 'button', 'data-primary': 'true', disabled: running || busy, onClick: primary.action }, primary.label) : null))
          : null,
        h(StageRail, { stages: advanced ? stages : stages.filter((item) => ['storyboard', 'voice', 'cut'].includes(item.id)), active: stage, onSelect: setStage }),
        h('div', { className: 'rf-layout' },
          h('div', null, tab(stage)),
          h('aside', { className: 'rf-rail' },
            h('div', { className: 'rf-card' },
              h('h3', null, '诊断'),
              h('p', { className: 'rf-muted' }, '硬问题会阻止出片；提示只是需要确认。'),
              h(Diagnostics, { items: plan.diagnostics })),
            plan.numbers && plan.numbers.length
              ? h('div', { className: 'rf-card' },
                h('h3', null, `数字待核 · ${plan.numbers.length}`),
                h('ul', { className: 'rf-check-list' }, plan.numbers.slice(0, 12).map((item) => h('li', { key: item.stableId, className: 'rf-check', 'data-status': 'warn' },
                  h('i', { className: 'rf-dot', 'aria-hidden': 'true' }),
                  h('div', null, h('b', null, item.text), h('span', null, `${item.chapter} · ${item.stableId}`))))))
              : null,
            h('div', { className: 'rf-card' },
              h('h3', null, '下一步'),
              h('p', { className: 'rf-muted' }, next.state === 'ready' ? '所有阶段都就绪了。' : `${next.label}：${next.detail}`),
              h('button', { className: 'rf-button', type: 'button', 'data-primary': 'true', onClick: () => setStage(next.id) }, `打开${next.label}`)))));
    }


    /* ---------------------------------------------------------------- 素材库 */

    function LibraryPage() {
      const api = useApi();
      const [state, setState] = React.useState({ loading: true, data: null, error: '' });
      const [source, setSource] = React.useState('');
      const [picking, setPicking] = React.useState(false);
      const [run, setRun] = React.useState(null);
      const [report, setReport] = React.useState(null);
      const [error, setError] = React.useState('');
      const directoryPicker = nativeDirectoryPicker();

      const load = React.useCallback(() => {
        setState((current) => ({ ...current, loading: true }));
        api('library')
          .then((data) => setState({ loading: false, data, error: '' }))
          .catch((cause) => setState({ loading: false, data: null, error: cause.message }));
      }, [api]);

      React.useEffect(() => { load(); }, [load]);

      React.useEffect(() => {
        if (!run || !['queued', 'running', 'cancelling'].includes(run.status)) return undefined;
        const timer = setInterval(() => {
          api('runStatus', { runId: run.id })
            .then((next) => {
              setRun(next);
              if (next.status === 'succeeded' || next.status === 'failed') {
                setReport(next.result || (next.error ? { error: next.error } : null));
                if (next.status === 'succeeded') load();
              }
            })
            .catch((cause) => setError(cause.message));
        }, 1500);
        return () => clearInterval(timer);
      }, [run, api, load]);

      const chooseDirectory = async () => {
        if (!directoryPicker) {
          setError('当前是网页版，不能打开本机文件夹选择器；请在下方填写素材库目录的绝对路径。');
          return;
        }
        setPicking(true); setError(''); setReport(null);
        try {
          const path = await directoryPicker();
          if (path) setSource(String(path));
        } catch (cause) {
          setError(cause?.message || '打开文件夹选择器失败。');
        } finally {
          setPicking(false);
        }
      };

      const startImport = async () => {
        if (!source.trim()) return;
        setError('');
        setReport(null);
        try {
          setRun(await api('importLibrary', { sourcePath: source.trim() }));
        } catch (cause) {
          setError(cause.message);
        }
      };

      const audit = async () => {
        setError('');
        try {
          setReport(await api('auditLibrary'));
        } catch (cause) {
          setError(cause.message);
        }
      };

      const importing = run && ['queued', 'running', 'cancelling'].includes(run.status);

      return h('section', { className: 'rf-page' },
        h('header', { className: 'rf-top' },
          h('div', null,
            h('h1', null, '素材库'),
            h('p', null, '按内容寻址保存录屏与图片；下一期能不能想起用它，取决于这里的标记和引用。')),
          h('div', { className: 'rf-actions' },
            h('span', { className: 'rf-chip' }, state.data ? `${state.data.count} 条` : '读取中'),
            h('button', { className: 'rf-button', type: 'button', onClick: audit }, '审计'))),
        error ? h('p', { className: 'rf-error', role: 'alert' }, error) : null,
        h('div', { className: 'rf-card' },
          h('h3', null, '导入现有素材库'),
          h('p', { className: 'rf-muted' }, '选一个已有素材库的文件夹（含 catalog.json、原件、关键帧）。导入会逐条校验 sha256，重复内容只保留一份。'),
          h('div', { className: 'rf-picker' },
            h('div', { className: 'rf-picker-body' },
              h('b', null, source ? baseName(source) : '选择现有素材库目录'),
              h('span', null, source || '你选中的路径会填在下方高级选项里，导入前仍可核对。')),
            h('div', { className: 'rf-actions' },
              directoryPicker ? h('button', {
                className: 'rf-button', type: 'button', disabled: importing || picking,
                onClick: () => void chooseDirectory(),
              }, picking ? '正在打开…' : source ? '更换文件夹' : '选择文件夹') : null,
              h('button', {
                className: 'rf-button', type: 'button', 'data-primary': 'true',
                disabled: importing || !source.trim(), onClick: startImport,
              }, importing ? '导入中…' : '开始导入'))),
          directoryPicker
            ? h('details', { className: 'rf-advanced' },
              h('summary', null, '高级：填写目录绝对路径'),
              h('input', {
                className: 'rf-input', value: source,
                placeholder: '/Users/…/00-公共素材库',
                onChange: (event) => setSource(event.target.value),
              }))
            : h(React.Fragment, null,
              h('p', { className: 'rf-muted' }, '当前是网页版，不能打开本机文件夹选择器；请在下方填写素材库目录的绝对路径。'),
              h('input', {
                className: 'rf-input', value: source,
                placeholder: '/Users/…/00-公共素材库',
                onChange: (event) => setSource(event.target.value),
              })),
          importing ? h('p', { className: 'rf-muted' }, `${run.phase} · ${JSON.stringify((run.progress || []).slice(-1)[0] || {})}`) : null,
          run && run.status === 'failed' ? h('p', { className: 'rf-error' }, run.error) : null,
          report && report.imported !== undefined
            ? h('p', { className: 'rf-notice' }, `导入完成：新增 ${report.imported}，复用 ${report.reused}，损坏 ${report.corrupt}，当前 ${report.total} 条。`)
            : null,
          report && report.total !== undefined && report.imported === undefined
            ? h('div', null,
              h('p', { className: report.problems.length ? 'rf-error' : 'rf-notice' }, `审计：${report.ok}/${report.total} 通过，${report.problems.length} 个问题。`),
              report.problems && report.problems.length
                ? h('ul', { className: 'rf-check-list' }, report.problems.slice(0, 10).map((item, index) => h('li', { key: index, className: 'rf-check', 'data-status': 'warn' },
                  h('i', { className: 'rf-dot', 'aria-hidden': 'true' }),
                  h('div', null, h('b', null, item.id), h('span', null, item.reason)))))
                : null)
            : null,
          state.data ? h('p', { className: 'rf-muted' }, `库目录：${state.data.libraryPath}`) : null),
        state.loading ? h('p', { className: 'rf-muted' }, '正在读取素材库…') : null,
        state.data && state.data.empty
          ? h('div', { className: 'rf-empty' },
            h('strong', null, '素材库还是空的'),
            h('p', { className: 'rf-muted' }, '把现有素材库导入进来，或者在「制片台 → 证据」里上传本期录屏。'))
          : state.data
            ? h('div', { className: 'rf-lib' }, state.data.items.map((item) => h('article', { className: 'rf-lib-item', key: item.id },
              h('strong', null, item.title || item.id),
              h('span', { className: 'rf-episode-meta' },
                h('span', null, item.kind === 'video' ? `${Number(item.duration || 0).toFixed(1)}s` : '图片'),
                item.width ? h('span', null, `${item.width}×${item.height}`) : null,
                item.origin ? h(Chip, { tone: 'orange' }, `旧期 · ${item.origin}`) : null,
                item.usedBy && item.usedBy.length ? h('span', null, `已用于 ${item.usedBy.join('、')}`) : null),
              Object.keys(item.marks || {}).length
                ? h('span', { className: 'rf-muted' }, `标记：${Object.entries(item.marks).map(([name, at]) => `${name} ${at}s`).join(' · ')}`)
                : h('span', { className: 'rf-muted' }, '还没有打点，分镜时只能按秒找。'))))
            : null,
      );
    }


    function apply(ctx) {
      ctx.effect(() => {
        const style = document.createElement('style');
        style.dataset.plugin = '@scitiger-ai/lwb-review-film';
        style.textContent = css;
        document.head.append(style);
        return () => style.remove();
      }, 'review-film: styles');
      ctx.effect(() => ctx.lwbPackClient.register({
        packId: 'review-film',
        pages: { episodes: EpisodesPage, studio: StudioPage, library: LibraryPage },
      }), 'review-film: register pages');
    }

    exports.inject = ['lwbPackClient'];
    exports.apply = apply;
    return module.exports;
  },
});
