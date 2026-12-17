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

    const css = `
      .rf-page { display:grid; gap:16px; max-width:1420px; margin:0 auto; color:var(--lwb-ink); font-size:var(--lwb-text-base,14px); }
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
      .rf-lib { display:grid; gap:10px; grid-template-columns:repeat(auto-fill,minmax(220px,1fr)); }
      .rf-lib-item { display:grid; gap:6px; padding:12px; border:1px solid var(--lwb-line); border-radius:9px; background:var(--lwb-surface); }
      @media (max-width:1100px) { .rf-layout, .rf-split { grid-template-columns:1fr; } }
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
                    h('h2', null, `继续：${continueEpisode.number} · ${continueEpisode.title}`),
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
                h('strong', null, `${episode.number} · ${episode.title}`),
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
          h('h3', null, '句子'),
          plan.rows.length === 0
            ? h('p', { className: 'rf-muted' }, '保存后会在这里看到句子、稳定 ID 和数字标记。')
            : h('div', null, plan.chapters.map((chapter) => h('div', { key: chapter.index, style: { marginBottom: 12 } },
              h('div', { className: 'rf-actions', style: { justifyContent: 'space-between' } },
                h('b', null, `${String(chapter.index + 1).padStart(2, '0')} ${chapter.name}`),
                h('span', { className: 'rf-muted' }, `${chapter.lines} 句 · ${chapter.chars} 字`)),
              plan.rows.filter((row) => row.chapterIndex === chapter.index).map((row) => h('div', { className: 'rf-row', key: row.stableId },
                h('code', null, row.stableId),
                h('div', null,
                  h('p', null, row.sub),
                  row.text !== row.sub ? h('p', { className: 'rf-row-sub' }, `朗读：${row.text}`) : null,
                  row.hasNumber ? h('p', { className: 'rf-row-sub' }, '含数字，需核对来源') : null))))))));
    }

    function FactsTab({ detail, plan, busy, onSave }) {
      const [text, setText] = React.useState(detail.facts);
      const dirty = text !== detail.facts;
      let parseError = '';
      try { JSON.parse(text); } catch (error) { parseError = error.message; }
      const entries = Object.entries(plan.facts || {});
      return h('div', { className: 'rf-split' },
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
                h('td', null, String(value))))))));
    }

    function StoryboardTab({ detail, plan, busy, onSave }) {
      const [text, setText] = React.useState(detail.storyboard);
      const dirty = text !== detail.storyboard;
      let parseError = '';
      try { JSON.parse(text); } catch (error) { parseError = error.message; }
      return h('div', { className: 'rf-split' },
        h('div', { className: 'rf-card' },
          h('div', { className: 'rf-actions', style: { justifyContent: 'space-between' } },
            h('h3', null, '分镜'),
            h('div', { className: 'rf-actions' },
              h('span', { className: 'rf-muted' }, dirty ? '有未保存改动' : '已保存'),
              h('button', { className: 'rf-button', type: 'button', 'data-primary': 'true', disabled: busy || !dirty || Boolean(parseError), onClick: () => onSave('Storyboard', text) }, busy ? '保存中…' : '保存并校验'))),
          h('p', { className: 'rf-muted' }, 'shots 按口播顺序排列。版式：全屏 / 左右 / 三联 / 四格 / 八格 / 竖屏 / 擦除；每章首镜必须绑定该章第一句。'),
          parseError ? h('p', { className: 'rf-error' }, `JSON 格式错误：${parseError}`) : null,
          h('textarea', {
            className: 'rf-textarea',
            'data-code': 'true',
            value: text,
            spellCheck: false,
            onChange: (event) => setText(event.target.value),
          })),
        h('div', { className: 'rf-card' },
          h('h3', null, '镜头'),
          plan.shots.length === 0
            ? h('p', { className: 'rf-muted' }, '还没有镜头。可以先按章各写一个全屏镜头，再逐步替换素材和版式。')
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
      const [episodeId, setEpisodeId] = React.useState(activeEpisodeId || (lastEpisodes[0] && lastEpisodes[0].id) || null);
      const [episodes, setEpisodes] = React.useState(lastEpisodes.length ? lastEpisodes : null);
      const [detail, setDetail] = React.useState(null);
      const [plan, setPlan] = React.useState(null);
      const [stage, setStage] = React.useState('script');
      const [error, setError] = React.useState('');
      const [notice, setNotice] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      const [showMeta, setShowMeta] = React.useState(false);
      const [showEnv, setShowEnv] = React.useState(false);

      React.useEffect(() => {
        api('listEpisodes')
          .then((rows) => {
            lastEpisodes = rows;
            setEpisodes(rows);
            if (!episodeId && rows.length) setEpisodeId(rows[0].id);
          })
          .catch((cause) => setError(cause.message));
      }, [api]);

      const load = React.useCallback(async (id) => {
        if (!id) return;
        const data = await api('getEpisode', { id });
        setDetail(data);
        setPlan(data.plan);
        setError('');
        return data;
      }, [api]);

      React.useEffect(() => {
        if (!episodeId) return;
        let alive = true;
        setBusy(true);
        load(episodeId)
          .catch((cause) => { if (alive) setError(cause.message); })
          .finally(() => { if (alive) setBusy(false); });
        return () => { alive = false; };
      }, [episodeId, load]);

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

      const saveMeta = (form) => save('Episode', form, 'patch');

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

      const next = plan.stages.find((item) => item.state !== 'ready') || plan.stages[plan.stages.length - 1];
      const errors = plan.diagnostics.filter((item) => item.level === 'error');
      const tab = (id) => {
        if (id === 'script') return h(ScriptTab, { key: `s-${detail.episode.revision}`, detail, plan, busy, onSave: (kind, value) => save(kind, value, 'text') });
        if (id === 'evidence') return h(FactsTab, { key: `f-${detail.episode.revision}`, detail, plan, busy, onSave: (kind, value) => save(kind, value, 'source') });
        if (id === 'storyboard') return h(StoryboardTab, { key: `b-${detail.episode.revision}`, detail, plan, busy, onSave: (kind, value) => save(kind, value, 'source') });
        if (id === 'voice') {
          return h(PlannedStage, {
            title: '声音',
            summary: `这一期有 ${plan.rows.length} 句。下一阶段会在这里逐句生成或上传配音，并用词时间校准镜头卡点。`,
            items: [
              '逐句 WAV 或 LWB / 百炼配音，失败可单句重试',
              '词时间状态：已验证 / 按字估算',
              '复听队列直接读取引擎的复核结果',
              '锁定配音后，改字幕不会重配音',
            ],
          });
        }
        return h(PlannedStage, {
          title: '成片',
          summary: '渲染链路接入后，这里会先列出复用与重渲染章节，再逐章渲染、混音、验收。',
          items: [
            '逐章 HyperFrames 渲染与缓存复用',
            '响度、黑帧、静止段与帧数验收',
            '720p 审片版与母版下载',
            '三比例封面与发布草稿',
          ],
        });
      };

      return h('section', { className: 'rf-page' },
        h('header', { className: 'rf-top' },
          h('div', { style: { minWidth: 0 } },
            h('div', { className: 'rf-actions' },
              h('button', { className: 'rf-button', type: 'button', onClick: () => props.openPackMenu && props.openPackMenu('episodes') }, '← 剧集')),
            h('h1', { style: { marginTop: 8 } }, `${detail.episode.number} · ${detail.episode.title}`),
            h('p', null, `${plan.summary.chapters} 章 · ${plan.summary.lines} 句 · ${plan.summary.shots} 镜 · 最近保存 ${ago(detail.episode.updatedAt)}`)),
          h('div', { className: 'rf-actions' },
            h(Chip, { tone: errors.length ? 'red' : plan.summary.ready ? 'green' : 'blue' }, errors.length ? `${errors.length} 个问题` : plan.summary.ready ? '可出片' : `下一步：${next.label}`),
            h('select', {
              className: 'rf-select',
              style: { width: 210 },
              value: episodeId,
              onChange: (event) => { setEpisodeId(event.target.value); activeEpisodeId = event.target.value; },
            }, (episodes || []).map((episode) => h('option', { key: episode.id, value: episode.id }, `${episode.number} · ${episode.title}`))),
            h('button', { className: 'rf-button', type: 'button', onClick: () => setShowEnv((value) => !value) }, '环境'),
            h('button', { className: 'rf-button', type: 'button', onClick: () => setShowMeta((value) => !value) }, '设置'))),
        error ? h('p', { className: 'rf-error', role: 'alert' }, error) : null,
        notice ? h('p', { className: 'rf-notice' }, notice) : null,
        showEnv ? h(EnvPanel, { api, onClose: () => setShowEnv(false) }) : null,
        showMeta ? h(MetaPanel, { detail, busy, onSave: saveMeta, onClose: () => setShowMeta(false) }) : null,
        h(StageRail, { stages: plan.stages, active: stage, onSelect: setStage }),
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
              h('p', { className: 'rf-muted' }, next.state === 'ready' ? '所有已接入的阶段都就绪了。' : `${next.label}：${next.detail}`),
              h('button', { className: 'rf-button', type: 'button', 'data-primary': 'true', onClick: () => setStage(next.id) }, `打开${next.label}`)))));
    }

    /* ---------------------------------------------------------------- 素材库 */

    function LibraryPage() {
      const api = useApi();
      const [state, setState] = React.useState({ loading: true, data: null, error: '' });

      React.useEffect(() => {
        let alive = true;
        api('library')
          .then((data) => { if (alive) setState({ loading: false, data, error: '' }); })
          .catch((cause) => { if (alive) setState({ loading: false, data: null, error: cause.message }); });
        return () => { alive = false; };
      }, [api]);

      return h('section', { className: 'rf-page' },
        h('header', { className: 'rf-top' },
          h('div', null,
            h('h1', null, '素材库'),
            h('p', null, '按内容寻址保存录屏与图片；下一期能不能想起用它，取决于这里的标记和引用。')),
          h('span', { className: 'rf-chip' }, state.data ? `${state.data.count} 条` : '读取中')),
        state.error ? h('p', { className: 'rf-error' }, state.error) : null,
        state.loading ? h('p', { className: 'rf-muted' }, '正在读取素材库…') : null,
        state.data && state.data.empty
          ? h('div', { className: 'rf-empty' },
            h('strong', null, '素材库还是空的'),
            h('p', { className: 'rf-muted' }, '下一阶段会提供两件事：把现有素材库按 sha256 迁进来，以及把本期录屏收进来。'),
            h('p', { className: 'rf-muted' }, `库目录：${state.data.libraryPath}`))
          : state.data
            ? h('div', { className: 'rf-lib' }, state.data.items.map((item) => h('article', { className: 'rf-lib-item', key: item.id },
              h('strong', null, item.title || item.id),
              h('span', { className: 'rf-episode-meta' },
                h('span', null, item.kind === 'video' ? `${Number(item.duration || 0).toFixed(1)}s` : '图片'),
                item.width ? h('span', null, `${item.width}×${item.height}`) : null,
                item.origin ? h(Chip, { tone: 'orange' }, `旧期 · ${item.origin}`) : null),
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
