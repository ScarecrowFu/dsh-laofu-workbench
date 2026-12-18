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
      @media (max-width:1100px) { .rf-layout, .rf-split { grid-template-columns:1fr; } }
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

    function Chip({ children, tone }) {
      return h('span', { className: 'rf-chip', 'data-tone': tone }, children);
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

    function ScriptTab({ detail, plan, busy, onSave }) {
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
                return h('div', { className: 'rf-row', key: row.stableId },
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
                      : row.hasNumber ? h('p', { className: 'rf-row-sub' }, '含数字，需核对来源') : null));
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

    function VoiceTab({ plan, voice, busy, uploadingId, onUpload, onDelete, onRefresh, account, onGenerate, onSmoke, run, onCancel }) {
      const rows = (voice && voice.rows) || [];
      const complete = voice && voice.complete;
      const blocked = account && !account.authenticated;
      const [smoke, setSmoke] = React.useState(null);
      const [testing, setTesting] = React.useState(false);
      const [smokeError, setSmokeError] = React.useState('');
      const running = run && ['queued', 'running', 'cancelling'].includes(run.status)
        && (run.kind === 'voice' || run.kind === 'production');
      const latest = running ? [...(run.progress || [])].reverse().find((item) => item.done !== undefined) : null;
      const smokeTest = async () => {
        setTesting(true);
        setSmokeError('');
        try {
          setSmoke(await onSmoke());
        } catch (cause) {
          setSmokeError(cause.message);
        } finally {
          setTesting(false);
        }
      };
      return h('div', { className: 'rf-card' },
        h('div', { className: 'rf-actions', style: { justifyContent: 'space-between' } },
          h('h3', null, complete ? '声音 · 已就绪' : `声音 · ${voice ? voice.voiced : 0}/${plan.rows.length} 句`),
          h('div', { className: 'rf-actions' },
            running
              ? h(Chip, { tone: 'orange' }, latest ? `配音 ${latest.done}/${latest.total}` : `配音 ${run.phase}`)
              : h('span', { className: 'rf-chip', 'data-tone': complete ? 'green' : 'orange' }, complete ? '全部有配音' : '还差配音'),
            running
              ? h('button', { className: 'rf-button', type: 'button', onClick: onCancel }, '取消')
              : h('button', { className: 'rf-button', type: 'button', onClick: onRefresh }, '刷新'),
            complete || running ? null : h('button', { className: 'rf-button', type: 'button', disabled: testing || blocked, onClick: smokeTest }, testing ? '试配中…' : '试配一句'),
            complete || running ? null : h('button', { className: 'rf-button', type: 'button', 'data-primary': 'true', disabled: busy || blocked, onClick: onGenerate }, busy ? '生成中…' : '用 LWB 生成配音'))),
        account && !account.authenticated
          ? h('p', { className: 'rf-error' }, account.reason || '请先在设置里登录 LWB 账号，再用 LWB 生成配音。')
          : null,
        account && account.authenticated && !account.configured
          ? h('p', { className: 'rf-error' }, account.reason || 'LWB 配音服务暂不可用。')
          : null,
        smokeError ? h('p', { className: 'rf-error' }, smokeError) : null,
        smoke
          ? h('div', { className: 'rf-card', style: { background: 'var(--lwb-blue-soft)' } },
            h('p', { className: 'rf-muted' }, `试配成功：第 1 句「${smoke.text}」· ${Number(smoke.duration).toFixed(2)} 秒`),
            h('audio', { controls: true, src: `data:${smoke.mediaType};base64,${smoke.data}`, style: { width: '100%' } }))
          : null,
        h('p', { className: 'rf-muted' }, '逐句合成、按文字缓存，改一句只重配一句。下面的逐句上传只在你要用自己的录音时使用。'),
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
            : h('table', { className: 'rf-table' },
              h('thead', null, h('tr', null, h('th', null, '#'), h('th', null, '句'), h('th', null, '版式'), h('th', null, '素材'))),
              h('tbody', null, plan.shots.map((shot) => h('tr', { key: shot.index },
                h('td', null, shot.index),
                h('td', null, h('code', null, shot.line)),
                h('td', null, shot.layout),
                h('td', null, Array.isArray(shot.sources)
                  ? shot.sources.map((source) => (typeof source === 'string' ? source : source?.id)).filter(Boolean).join(' / ')
                  : '')))))));
    }


    function PlannedStage({ title, summary, items }) {
      return h('div', { className: 'rf-card' },
        h('h3', null, title),
        h('p', { className: 'rf-muted' }, summary),
        h('ul', { className: 'rf-check-list' }, items.map((item) => h('li', { className: 'rf-check', 'data-status': 'warn', key: item },
          h('i', { className: 'rf-dot', 'aria-hidden': 'true' }),
          h('div', null, h('b', null, item), h('span', null, '下一阶段接入'))))));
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
      const [advanced, setAdvanced] = React.useState(false);
      const [recordingEnv, setRecordingEnv] = React.useState(null);
      // The manual question/model/video picker stays folded until asked for: it
      // must not push the writing editor off the first screen.
      const [footageOpen, setFootageOpen] = React.useState(false);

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
        setStage('storyboard');
        load(episodeId)
          .catch((cause) => { if (alive) setError(cause.message); })
          .finally(() => { if (alive) setBusy(false); });
        return () => { alive = false; };
      }, [episodeId, load]);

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

      const generateVoice = async () => {
        setError('');
        setNotice('');
        try {
          setRun(await api('startVoiceover', { id: episodeId }));
        } catch (cause) {
          setError(cause.message);
        }
      };

      const continueProduction = async () => {
        setError('');
        setNotice('');
        setVideo(null);
        try {
          setRun(await api('continueProduction', { id: episodeId }));
        } catch (cause) {
          setError(cause.message);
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
      else if (!voice || !voice.complete) primary = voiceAccount && !voiceAccount.authenticated
        ? { label: '登录 LWB 后配音', action: () => setStage('voice') }
        : { label: '生成配音并出片', action: continueProduction };
      else if (!(lastProduce && lastProduce.pass) && !(detail.delivery && detail.delivery.pass)) primary = { label: '出片', action: produce };
      const tab = (id) => {
        if (id === 'script') return h(ScriptTab, { key: `s-${detail.episode.revision}`, detail, plan, busy, onSave: (kind, value) => save(kind, value, 'text') });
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
            onGenerate: generateVoice,
            onSmoke: () => api('testVoice', { id: episodeId }),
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
              h('button', { className: 'rf-button', type: 'button', onClick: () => props.openPackMenu && props.openPackMenu('episodes') }, '← 剧集')),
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
              onChange: (event) => { setEpisodeId(event.target.value); activeEpisodeId = event.target.value; },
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
