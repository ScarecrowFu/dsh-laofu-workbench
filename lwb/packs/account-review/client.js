window.__ModuleLoader__.load({
  id: '@scitiger-ai/lwb-account-review',
  factory: (require) => {
    // DSH evaluates this factory in the browser without global CommonJS exports.
    const module = { exports: {} };
    const React = require('react');
    const { ui } = require('@scitiger-ai/lwb-dsh-bundle');
    const h = React.createElement;

    const css = `
      .ar-page { display:grid; gap:16px; max-width:1120px; margin:0 auto; color:var(--lwb-ink); font-size:var(--lwb-text-base,14px); }
      .ar-head { display:flex; gap:16px; align-items:flex-start; justify-content:space-between; flex-wrap:wrap; }
      .ar-kicker { margin:0 0 4px; color:var(--lwb-muted); font-size:var(--lwb-text-xs,12px); letter-spacing:.08em; text-transform:uppercase; }
      .ar-title { margin:0; font-size:var(--lwb-text-heading,24px); font-weight:680; letter-spacing:-.02em; }
      .ar-sub { margin:6px 0 0; max-width:64ch; color:var(--lwb-muted); line-height:1.65; }
      .ar-actions { display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
      .ar-grid { display:grid; gap:12px; grid-template-columns:repeat(auto-fit,minmax(180px,1fr)); }
      .ar-card { padding:16px 18px; border:1px solid var(--lwb-line); border-radius:var(--lwb-radius-lg,12px); background:var(--lwb-surface); box-shadow:var(--lwb-shadow-flat); }
      .ar-card h3 { margin:0 0 8px; font-size:var(--lwb-text-md,15px); }
      .ar-card p { margin:0; color:var(--lwb-muted); line-height:1.65; }
      .ar-stat { display:grid; gap:2px; }
      .ar-stat b { font-size:26px; font-weight:700; letter-spacing:-.03em; }
      .ar-stat span { color:var(--lwb-muted); font-size:var(--lwb-text-sm,13px); }
      .ar-tag { display:inline-flex; align-items:center; gap:5px; padding:2px 8px; border-radius:999px; border:1px solid var(--lwb-line); color:var(--lwb-muted); font-size:var(--lwb-text-xs,12px); }
      .ar-tag.ok { border-color:var(--lwb-green); color:var(--lwb-green); background:var(--lwb-green-soft); }
      .ar-tag.warn { border-color:var(--lwb-warm); color:var(--lwb-warm); background:var(--lwb-warm-soft); }
      .ar-tag.bad { border-color:var(--lwb-red-line); color:var(--lwb-red); background:var(--lwb-red-soft); }
      .ar-note { margin:0; padding:10px 12px; border:1px solid var(--lwb-blue-line); border-radius:var(--lwb-radius-sm,8px); background:var(--lwb-blue-soft); color:var(--lwb-ink); line-height:1.6; }
      .ar-error { margin:0; padding:10px 12px; border:1px solid var(--lwb-red-line); border-radius:var(--lwb-radius-sm,8px); background:var(--lwb-red-soft); color:var(--lwb-red); }
      .ar-muted { color:var(--lwb-muted); }
      .ar-table { width:100%; border-collapse:collapse; }
      .ar-table th, .ar-table td { padding:9px 10px; border-bottom:1px solid var(--lwb-line); text-align:left; vertical-align:top; }
      .ar-table th { color:var(--lwb-muted); font-size:var(--lwb-text-xs,12px); font-weight:600; }
      .ar-table tr:last-child td { border-bottom:none; }
      .ar-table .num { font-variant-numeric:tabular-nums; font-weight:650; }
      .ar-group { margin:14px 0 6px; color:var(--lwb-muted); font-size:var(--lwb-text-xs,12px); letter-spacing:.08em; }
      .ar-empty { padding:34px 24px; border:1px dashed var(--lwb-line); border-radius:var(--lwb-radius-lg,12px); text-align:center; color:var(--lwb-muted); background:var(--lwb-sunken); }
      .ar-empty b { display:block; margin-bottom:6px; color:var(--lwb-ink); font-size:var(--lwb-text-md,15px); }
      .ar-tabs { display:flex; gap:6px; flex-wrap:wrap; }
      .ar-tab { padding:6px 12px; border:1px solid var(--lwb-line); border-radius:999px; background:var(--lwb-surface); color:var(--lwb-ink); font:inherit; cursor:pointer; }
      .ar-tab[aria-selected="true"] { border-color:var(--lwb-blue); color:var(--lwb-blue); background:var(--lwb-blue-soft); }
      .ar-tab:disabled { opacity:.45; cursor:not-allowed; }
      .ar-report { display:grid; gap:10px; }
      .ar-report-frame { width:100%; height:min(72vh,860px); border:1px solid var(--lwb-line); border-radius:var(--lwb-radius-md,10px); background:#fff; }
      .ar-form { display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
      .ar-input { height:36px; flex:1 1 320px; padding:0 10px; border:1px solid var(--lwb-line); border-radius:var(--lwb-radius-sm,8px); background:var(--lwb-surface); color:var(--lwb-ink); font:inherit; }
      .ar-check { display:inline-flex; gap:6px; align-items:center; color:var(--lwb-muted); }
      .ar-button { padding:8px 14px; border:1px solid var(--lwb-line); border-radius:var(--lwb-radius-sm,8px); background:var(--lwb-surface); color:var(--lwb-ink); font:inherit; cursor:pointer; }
      .ar-button.primary { border-color:var(--lwb-blue); background:var(--lwb-blue); color:#fff; }
      .ar-button:disabled { opacity:.5; cursor:not-allowed; }
      .ar-list { display:grid; gap:8px; margin:0; padding:0; list-style:none; }
      .ar-list li { display:flex; gap:12px; align-items:center; justify-content:space-between; padding:10px 12px; border:1px solid var(--lwb-line); border-radius:var(--lwb-radius-sm,8px); }
      .ar-log { max-height:220px; overflow:auto; margin:0; padding:10px 12px; border:1px solid var(--lwb-line); border-radius:var(--lwb-radius-sm,8px); background:var(--lwb-sunken); color:var(--lwb-muted); font:12px/1.55 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace; white-space:pre-wrap; }
      .ar-dialog-backdrop { position:fixed; inset:0; z-index:80; background:rgba(15,20,25,.45); }
      .ar-dialog { position:fixed; z-index:81; top:50%; left:50%; width:min(440px,calc(100vw - 32px)); transform:translate(-50%,-50%); padding:20px; border:1px solid var(--lwb-line); border-radius:var(--lwb-radius-lg,12px); background:var(--lwb-surface); box-shadow:var(--lwb-shadow-float); display:grid; gap:12px; }
      .ar-dialog h2 { margin:0; font-size:var(--lwb-text-section,18px); }
      .ar-dialog p { margin:0; color:var(--lwb-muted); line-height:1.6; }
      @media (max-width:820px) { .ar-title { font-size:22px; } .ar-report-frame { height:60vh; } }
    `;

    function useApi() {
      return React.useMemo(() => ui.api('accountReview'), []);
    }

    function useAsync(load, deps) {
      const [state, setState] = React.useState({ loading: true, value: null, error: '' });
      const sequence = React.useRef(0);
      const reload = React.useCallback(() => {
        const id = ++sequence.current;
        setState((previous) => ({ ...previous, loading: true, error: '' }));
        Promise.resolve().then(load).then(
          (value) => { if (id === sequence.current) setState({ loading: false, value, error: '' }); },
          (error) => { if (id === sequence.current) setState({ loading: false, value: null, error: error?.message || '读取失败。' }); },
        );
      }, deps);
      React.useEffect(() => { reload(); }, [reload]);
      return { ...state, reload };
    }

    const bytesText = (value) => {
      if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
      if (value < 1024) return `${value} B`;
      if (value < 1024 * 1024) return `${(value / 1024).toFixed(0)} KB`;
      return `${(value / 1024 / 1024).toFixed(1)} MB`;
    };

    const stampText = (value) => {
      if (!value) return '—';
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) return '—';
      const pad = (number) => String(number).padStart(2, '0');
      return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
    };

    const numberText = (value) => typeof value === 'number' && Number.isFinite(value)
      ? value.toLocaleString('zh-CN')
      : '—';

    const RUN_STATUS = Object.freeze({
      running: '采集中',
      partial: '部分完成',
      succeeded: '已完成',
      failed: '失败',
      cancelled: '已取消',
      interrupted: '已中断',
    });

    const WEEKLY_STATUS = Object.freeze({
      running: '进行中',
      succeeded: '已完成',
      partial: '部分成功',
      failed: '失败',
      cancelled: '已取消',
    });

    const CHAIN_STATUS = Object.freeze({
      pending: '等待中',
      running: '采集中',
      succeeded: '完成',
      partial: '被守卫拦下',
      failed: '失败',
      cancelled: '已取消',
      interrupted: '已中断',
    });

    const PHASE_STATUS = Object.freeze({
      pending: '等待中',
      running: '进行中',
      succeeded: '完成',
      partial: '部分完成',
      failed: '失败',
    });

    function Loading({ label = '读取中…' }) {
      return h('p', { className: 'ar-muted' }, label);
    }

    function ErrorBox({ message, onRetry }) {
      return h('div', { className: 'ar-card' },
        h('p', { className: 'ar-error', role: 'alert' }, message),
        onRetry ? h('div', { className: 'ar-actions', style: { marginTop: 10 } },
          h('button', { type: 'button', className: 'ar-button', onClick: onRetry }, '重试')) : null);
    }

    function Frame({ kicker, title, subtitle, actions, children }) {
      return h('section', { className: 'ar-page' },
        h('header', { className: 'ar-head' },
          h('div', null,
            kicker ? h('p', { className: 'ar-kicker' }, kicker) : null,
            h('h1', { className: 'ar-title' }, title),
            subtitle ? h('p', { className: 'ar-sub' }, subtitle) : null),
          actions ? h('div', { className: 'ar-actions' }, actions) : null),
        children);
    }

    function Stat({ value, label }) {
      return h('div', { className: 'ar-card ar-stat' }, h('b', null, value), h('span', null, label));
    }

    function Empty({ title, copy, action }) {
      return h('div', { className: 'ar-empty' },
        h('b', null, title),
        h('p', { className: 'ar-muted' }, copy),
        action ? h('div', { className: 'ar-actions', style: { justifyContent: 'center', marginTop: 12 } }, action) : null);
    }

    function StatusTag({ ok, warn, children }) {
      return h('span', { className: `ar-tag ${ok ? 'ok' : warn ? 'warn' : 'bad'}` }, children);
    }

    function Home({ openPackMenu }) {
      const api = useApi();
      const data = useAsync(() => api('status'), []);
      if (data.loading && !data.value) return h(Frame, { kicker: '账号复盘', title: '复盘' }, h(Loading, { label: '正在读取复盘状态…' }));
      if (data.error) return h(Frame, { kicker: '账号复盘', title: '复盘' }, h(ErrorBox, { message: data.error, onRetry: data.reload }));
      const status = data.value;
      if (!status.imported) {
        return h(Frame, {
          kicker: '账号复盘',
          title: '先把你的复盘项目接进来',
          subtitle: '这个包不内置任何账号数据。导入现有项目后，这里会显示账号状态、数据新鲜度和下一步动作。',
        }, h(Empty, {
          title: '还没有数据',
          copy: '在「数据」里导入现有的复盘项目，或等采集链路接入后直接采集。',
          action: h('button', { type: 'button', className: 'ar-button primary', onClick: () => openPackMenu('data') }, '去导入'),
        }));
      }

      const account = status.account || {};
      const douyin = status.chains.find((chain) => chain.id === 'douyin-l0');
      const peers = status.chains.filter((chain) => chain.group === '对标').reduce((sum, chain) => sum + (chain.count || 0), 0);
      const contract = status.contract?.platforms?.douyin || null;
      const existing = status.reports.filter((report) => report.exists);
      const warnings = status.chains.flatMap((chain) => (chain.state?.警告 || []).map((text) => ({ chain, text })));

      return h(Frame, {
        kicker: '账号复盘',
        title: `${account.nick || '账号'}的本期复盘`,
        subtitle: status.updatedAt ? `数据最近更新于 ${stampText(status.updatedAt)}。报告里的数字来自契约层与固定快照；缺口会在数据页逐条解释。` : '数据已导入，但还没有生成报告。',
        actions: h(React.Fragment, null,
          h('button', { type: 'button', className: 'ar-button', onClick: () => openPackMenu('data') }, '看数据'),
          h('button', { type: 'button', className: 'ar-button primary', onClick: () => openPackMenu('reports') }, '看报告')),
      },
        h('div', { className: 'ar-grid' },
          h(Stat, { value: numberText(douyin?.count ?? account.works), label: '抖音作品' }),
          h(Stat, { value: numberText(contract?.播放合计), label: '抖音播放合计' }),
          h(Stat, { value: numberText(account.follower), label: '抖音粉丝' }),
          h(Stat, { value: numberText(peers), label: '对标作品' })),
        h('div', { className: 'ar-card' },
          h('h3', null, '现在能做什么'),
          h('ul', { className: 'ar-list' },
            existing.length
              ? existing.map((report) => h('li', { key: report.kind },
                h('span', null, h('b', null, report.label), h('span', { className: 'ar-muted' }, ` · ${report.name} · ${bytesText(report.bytes)}`)),
                h('button', { type: 'button', className: 'ar-button', onClick: () => openPackMenu('reports') }, '打开')))
              : h('li', null, h('span', { className: 'ar-muted' }, '还没有报告。报告生成在 P1 接入。')))),
        warnings.length
          ? h('div', { className: 'ar-card' },
            h('h3', null, '数据健康'),
            h('ul', { className: 'ar-list' },
              warnings.slice(0, 4).map((item, index) => h('li', { key: `${item.chain.id}-${index}` },
                h('span', null, h('b', null, item.chain.label), h('span', { className: 'ar-muted' }, ` · ${item.text}`))))))
          : null);
    }

    function Data({ openPackMenu }) {
      const api = useApi();
      const data = useAsync(() => api('status'), []);
      const [sourcePath, setSourcePath] = React.useState('');
      const [replace, setReplace] = React.useState(false);
      const [busy, setBusy] = React.useState(false);
      const [notice, setNotice] = React.useState('');
      const [error, setError] = React.useState('');
      const [run, setRun] = React.useState(null);
      const [runError, setRunError] = React.useState('');
      const [weekly, setWeekly] = React.useState(null);
      const [weeklyError, setWeeklyError] = React.useState('');
      const dialog = ui.useDialog();
      const reload = data.reload;

      React.useEffect(() => {
        if (!run && data.value?.activeRun) setRun(data.value.activeRun);
      }, [data.value, run]);

      React.useEffect(() => {
        if (!weekly && data.value?.weeklyActive) setWeekly(data.value.weeklyActive);
      }, [data.value, weekly]);

      React.useEffect(() => {
        const weeklyId = weekly?.id;
        if (!weeklyId || weekly.status !== 'running') return undefined;
        let live = true;
        const timer = setInterval(async () => {
          try {
            const next = await api('weeklyStatus', { id: weeklyId });
            if (!live) return;
            setWeekly(next);
            if (next.status !== 'running') { clearInterval(timer); reload(); }
          } catch (cause) {
            if (!live) return;
            clearInterval(timer);
            setWeeklyError(cause?.message || '读取周更状态失败。');
          }
        }, 3000);
        return () => { live = false; clearInterval(timer); };
      }, [api, reload, weekly?.id, weekly?.status]);

      React.useEffect(() => {
        const runId = run?.id;
        if (!runId || run.status !== 'running') return undefined;
        let live = true;
        const timer = setInterval(async () => {
          try {
            const next = await api('runStatus', { runId });
            if (!live) return;
            setRun(next);
            if (next.status !== 'running') {
              clearInterval(timer);
              reload();
            }
          } catch (cause) {
            if (!live) return;
            clearInterval(timer);
            setRunError(cause?.message || '读取采集状态失败。');
          }
        }, 2000);
        return () => { live = false; clearInterval(timer); };
      }, [api, reload, run?.id, run?.status]);

      if (data.loading && !data.value) return h(Frame, { kicker: '数据', title: '数据' }, h(Loading, { label: '正在读取数据状态…' }));
      if (data.error) return h(Frame, { kicker: '数据', title: '数据' }, h(ErrorBox, { message: data.error, onRetry: data.reload }));
      const status = data.value;

      const doImport = async () => {
        const path = sourcePath.trim();
        if (!path) { setError('请填写复盘项目的绝对路径。'); return; }
        if (status.imported && !replace) { setError('已经导入过项目。要替换请勾选「替换现有项目」。'); return; }
        const confirmed = await dialog.confirm({
          title: '导入这个项目？',
          description: status.imported ? '现有项目会移到可恢复副本，然后用新的目录替换。' : '会把配置、脚本、数据与报告复制到这个能力包的工作区。',
          confirmLabel: '导入',
        });
        if (!confirmed) return;
        setBusy(true); setError(''); setNotice('');
        try {
          await api('importProject', { sourcePath: path, replace });
          setNotice('导入完成。');
          data.reload();
        } catch (cause) {
          setError(cause?.message || '导入失败。');
        } finally {
          setBusy(false);
        }
      };

      const start = async (chain) => {
        setRunError(''); setNotice('');
        try {
          setRun(await api('startCollect', { chain }));
        } catch (cause) {
          setRunError(cause?.message || '启动采集失败。');
        }
      };

      const cancel = async () => {
        if (!run) return;
        try {
          setRun(await api('cancelRun', { runId: run.id }));
        } catch (cause) {
          setRunError(cause?.message || '取消失败。');
        }
      };

      const startWeekly = async () => {
        setWeeklyError('');
        try {
          setWeekly(await api('startWeekly'));
        } catch (cause) {
          setWeeklyError(cause?.message || '启动周更失败。');
        }
      };

      const cancelWeekly = async () => {
        if (!weekly) return;
        try {
          setWeekly(await api('cancelWeekly'));
        } catch (cause) {
          setWeeklyError(cause?.message || '取消周更失败。');
        }
      };

      const groups = ['本号', '对标'];
      const chainRows = (group) => status.chains
        .filter((chain) => chain.group === group)
        .map((chain) => {
          const state = chain.state;
          const statusCell = state?.被守卫拦下
            ? h(StatusTag, { warn: true }, '被守卫拦下')
            : state?.警告?.length
              ? h(StatusTag, { warn: true }, `${state.警告.length} 条警告`)
              : chain.count === null
                ? h(StatusTag, null, '未采到')
                : h(StatusTag, { ok: true }, '可读');
          return h('tr', { key: chain.id },
            h('td', null, chain.label),
            h('td', { className: 'num' }, chain.count === null ? '未采到' : numberText(chain.count)),
            h('td', null, state?.快照 || '—'),
            h('td', null, statusCell),
            h('td', null, h('button', {
              type: 'button',
              className: 'ar-button',
              disabled: run?.status === 'running' || weekly?.status === 'running',
              onClick: () => void start(chain.id),
            }, run?.status === 'running' ? '采集中…' : '运行')));
        });
      return h(Frame, {
        kicker: '数据',
        title: '数据',
        subtitle: '九条采集链路与六份报告。一次周更按依赖顺序跑完；单条链路可以单独重跑。',
        actions: h(React.Fragment, null,
          h('button', {
            type: 'button',
            className: 'ar-button primary',
            disabled: !status.imported || weekly?.status === 'running' || run?.status === 'running',
            onClick: () => void startWeekly(),
          }, weekly?.status === 'running' ? '周更进行中…' : '一键周更'),
          h('button', { type: 'button', className: 'ar-button', onClick: data.reload }, '刷新')),
      },
        h('div', { className: 'ar-card' },
          h('h3', null, status.imported ? '已导入项目' : '导入现有项目'),
          h('p', { className: 'ar-muted' }, status.imported
            ? `当前项目里有 ${numberText(status.chains.find((chain) => chain.id === 'douyin-l0')?.count)} 条抖音作品。`
            : '选择原复盘项目目录；归档、探针与调试快照不会被复制。'),
          h('div', { className: 'ar-form', style: { marginTop: 12 } },
            h('input', {
              className: 'ar-input',
              value: sourcePath,
              placeholder: '例如 /Users/you/Documents/03_自媒体/抖音账号复盘',
              onChange: (event) => setSourcePath(event.target.value),
            }),
            h('label', { className: 'ar-check' },
              h('input', { type: 'checkbox', checked: replace, onChange: (event) => setReplace(event.target.checked) }),
              '替换现有项目'),
            h('button', { type: 'button', className: 'ar-button primary', disabled: busy, onClick: () => void doImport() }, busy ? '导入中…' : '导入')),
          notice ? h('p', { className: 'ar-note', style: { marginTop: 10 } }, notice) : null,
          error ? h('p', { className: 'ar-error', style: { marginTop: 10 }, role: 'alert' }, error) : null),
        runError ? h('p', { className: 'ar-error', role: 'alert' }, runError) : null,
        weeklyError ? h('p', { className: 'ar-error', role: 'alert' }, weeklyError) : null,
        weekly ? h('div', { className: 'ar-card' },
          h('div', { className: 'ar-head' },
            h('div', null,
              h('h3', null, `一键周更 · ${WEEKLY_STATUS[weekly.status] || weekly.status}`),
              h('p', { className: 'ar-muted' }, [
                weekly.startedAt ? `开始于 ${stampText(weekly.startedAt)}` : null,
                weekly.status === 'running' ? '可以离开这个页面' : weekly.endedAt ? `结束于 ${stampText(weekly.endedAt)}` : null,
                weekly.error ? weekly.error : null,
              ].filter(Boolean).join(' · '))),
            h('div', { className: 'ar-actions' },
              weekly.status === 'running'
                ? h('button', { type: 'button', className: 'ar-button', onClick: () => void cancelWeekly() }, '取消周更')
                : h('button', { type: 'button', className: 'ar-button', onClick: () => setWeekly(null) }, '收起'))),
          h('ul', { className: 'ar-list' },
            weekly.phases.map((phase) => h('li', { key: phase.id },
              h('span', null,
                h('b', null, phase.label),
                phase.chains.length
                  ? h('span', { className: 'ar-muted' }, ` · ${phase.chains.map((chain) => `${chain.label} ${CHAIN_STATUS[chain.status] || chain.status}`).join(' · ')}`)
                  : h('span', { className: 'ar-muted' }, weekly.report ? ` · ${weekly.report.ok ? '已生成' : '生成失败'}` : ' · 等待中')),
              h(StatusTag, { ok: phase.status === 'succeeded', warn: phase.status === 'partial' }, PHASE_STATUS[phase.status] || phase.status)))),
          weekly.report?.output
            ? h('details', null, h('summary', { className: 'ar-muted' }, '查看报告生成日志'), h('pre', { className: 'ar-log' }, weekly.report.output))
            : null) : null,
        run ? h('div', { className: 'ar-card' },
          h('div', { className: 'ar-head' },
            h('div', null,
              h('h3', null, `${run.label} · ${RUN_STATUS[run.status] || run.status}`),
              h('p', { className: 'ar-muted' }, [
                run.startedAt ? `开始于 ${stampText(run.startedAt)}` : null,
                run.status === 'running' ? '正在采集，可以离开这个页面' : run.endedAt ? `结束于 ${stampText(run.endedAt)}` : null,
              ].filter(Boolean).join(' · '))),
            h('div', { className: 'ar-actions' },
              run.status === 'running'
                ? h('button', { type: 'button', className: 'ar-button', onClick: () => void cancel() }, '取消')
                : h('button', { type: 'button', className: 'ar-button', onClick: () => setRun(null) }, '收起'))),
          h('pre', { className: 'ar-log' }, run.outputTail || '等待输出…')) : null,
        status.imported
          ? h('div', { className: 'ar-card' },
            h('h3', null, '采集链路'),
            groups.map((group) => h('div', { key: group },
              h('p', { className: 'ar-group' }, group),
              h('table', { className: 'ar-table' },
                h('thead', null, h('tr', null,
                  h('th', null, '链路'), h('th', null, '条数'), h('th', null, '快照'), h('th', null, '状态'), h('th', null, '操作'))),
                h('tbody', null, chainRows(group))))))
          : null,
        status.contract
          ? h('div', { className: 'ar-card' },
            h('h3', null, '契约层'),
            h('p', { className: 'ar-muted' }, `生成于 ${stampText(status.contract.generatedAt)}，合计 ${numberText(status.contract.works)} 条作品 / ${numberText(status.contract.contents)} 个内容。`),
            status.contract.warnings?.length
              ? h('ul', { className: 'ar-list', style: { marginTop: 10 } }, status.contract.warnings.map((warning, index) => h('li', { key: index }, warning)))
              : null)
          : null,
        dialog.request ? h(ConfirmDialog, { dialog }) : null);
    }

    function Reports() {
      const api = useApi();
      const data = useAsync(() => api('status'), []);
      const [kind, setKind] = React.useState('');
      const report = useAsync(() => kind ? api('reportContent', { kind }) : Promise.resolve(null), [api, kind]);
      const [url, setUrl] = React.useState('');
      const [building, setBuilding] = React.useState(false);
      const [buildNote, setBuildNote] = React.useState('');
      const [buildOutput, setBuildOutput] = React.useState('');
      const [buildError, setBuildError] = React.useState('');

      const build = async (targetKind) => {
        if (!targetKind) return;
        setBuilding(true); setBuildNote(''); setBuildOutput(''); setBuildError('');
        try {
          const result = await api('buildReport', { kinds: [targetKind] });
          setBuildOutput(result?.output || '');
          if (!result?.ok) throw new Error(`生成失败（退出码 ${result?.code ?? '—'}）。`);
          setBuildNote(`生成完成，用时 ${result.seconds ?? '—'} 秒。`);
          data.reload();
          if (kind === targetKind) report.reload();
          else setKind(targetKind);
        } catch (error) {
          setBuildError(error?.message || '生成失败。');
        } finally {
          setBuilding(false);
        }
      };

      React.useEffect(() => {
        if (!report.value?.html) { setUrl(''); return undefined; }
        const next = URL.createObjectURL(new Blob([report.value.html], { type: 'text/html;charset=utf-8' }));
        setUrl(next);
        return () => URL.revokeObjectURL(next);
      }, [report.value]);

      React.useEffect(() => {
        if (kind || !data.value) return;
        const first = data.value.reports.find((item) => item.exists);
        if (first) setKind(first.kind);
      }, [data.value, kind]);

      if (data.loading && !data.value) return h(Frame, { kicker: '报告', title: '报告' }, h(Loading, { label: '正在读取报告…' }));
      if (data.error) return h(Frame, { kicker: '报告', title: '报告' }, h(ErrorBox, { message: data.error, onRetry: data.reload }));
      const reports = data.value.reports;
      const existing = reports.filter((item) => item.exists);
      if (!existing.length) {
        return h(Frame, { kicker: '报告', title: '报告' },
          h(Empty, {
            title: '还没有报告',
            copy: data.value.imported ? '项目已导入，可以先生成一份抖音诊断。' : '先在「数据」导入项目，再生成报告。',
            action: data.value.imported
              ? h('button', { type: 'button', className: 'ar-button primary', disabled: building, onClick: () => void build('douyin') }, building ? '生成中…' : '生成抖音诊断')
              : null,
          }),
          buildNote ? h('p', { className: 'ar-note' }, buildNote) : null,
          buildError ? h('p', { className: 'ar-error', role: 'alert' }, buildError) : null,
          buildOutput ? h('details', null, h('summary', { className: 'ar-muted' }, '查看生成日志'), h('pre', { className: 'ar-log' }, buildOutput)) : null);
      }

      const current = reports.find((item) => item.kind === kind) || existing[0];
      return h(Frame, {
        kicker: '报告',
        title: '报告',
        subtitle: '报告是原样的单文件 HTML，在沙箱里打开；页面只加导航，不改写其中的数字。',
      },
        h('div', { className: 'ar-tabs' }, reports.map((item) => h('button', {
          key: item.kind,
          type: 'button',
          className: 'ar-tab',
          'aria-selected': item.kind === current.kind ? 'true' : 'false',
          disabled: !item.exists,
          onClick: () => setKind(item.kind),
        }, item.exists ? item.label : `${item.label}（未生成）`))),
        h('div', { className: 'ar-card ar-report' },
          h('div', { className: 'ar-head' },
            h('div', null,
              h('h3', null, current.label),
              h('p', { className: 'ar-muted' }, `${current.name} · ${bytesText(current.bytes)} · ${stampText(current.updatedAt)}`)),
            h('div', { className: 'ar-actions' },
              h('button', { type: 'button', className: 'ar-button', disabled: building, onClick: () => void build(current.kind) }, building ? '生成中…' : '生成这份报告'),
              url ? h('a', { className: 'ar-button', href: url, download: current.name }, '下载') : null,
              h('button', { type: 'button', className: 'ar-button', onClick: report.reload }, '重新读取'))),
          buildNote ? h('p', { className: 'ar-note' }, buildNote) : null,
          buildError ? h('p', { className: 'ar-error', role: 'alert' }, buildError) : null,
          buildOutput ? h('details', null, h('summary', { className: 'ar-muted' }, '查看生成日志'), h('pre', { className: 'ar-log' }, buildOutput)) : null,
          report.loading ? h(Loading, { label: '正在打开报告…' }) : null,
          report.error ? h('p', { className: 'ar-error', role: 'alert' }, report.error) : null,
          url ? h('iframe', { className: 'ar-report-frame', src: url, sandbox: 'allow-scripts', title: current.label }) : null),
        h('p', { className: 'ar-note' }, '报告在 iframe 沙箱里运行：图表能动，但访问不到工作台。'));
    }

    function Topics({ openPackMenu }) {
      return h(Frame, {
        kicker: '选题',
        title: '选题',
        subtitle: '把对标缺口收敛成「为什么是它、证据是谁、拍了讲什么」。',
      },
        h('div', { className: 'ar-card' },
          h('h3', null, '本期选题还没有接入'),
          h('p', null, '选题页会在 P3 接上对标报告的结构化输出：每条带 ≥3 条作品、≥3 位博主的证据，并导出为口播包的 handoff JSON。'),
          h('div', { className: 'ar-actions', style: { marginTop: 12 } },
            h('button', { type: 'button', className: 'ar-button', onClick: () => openPackMenu('reports') }, '先看对标选题报告'))));
    }

    function Settings() {
      const api = useApi();
      const data = useAsync(() => api('status'), []);
      const [checking, setChecking] = React.useState(false);
      const [dependencies, setDependencies] = React.useState(null);

      if (data.loading && !data.value) return h(Frame, { kicker: '设置', title: '设置' }, h(Loading));
      if (data.error) return h(Frame, { kicker: '设置', title: '设置' }, h(ErrorBox, { message: data.error, onRetry: data.reload }));
      const status = data.value;
      const deps = dependencies || status.dependencies;

      const check = async () => {
        setChecking(true);
        try {
          setDependencies(await api('dependencies'));
        } finally {
          setChecking(false);
        }
      };

      return h(Frame, {
        kicker: '设置',
        title: '设置',
        subtitle: '账号档案、分析口径、分桶规则与数据保留会在 P2 接入；这里先做依赖检查与工作区状态。',
      },
        h('div', { className: 'ar-card' },
          h('h3', null, '依赖检查'),
          h('ul', { className: 'ar-list' },
            h('li', null,
              h('span', null, h('b', null, 'Python 3'), h('span', { className: 'ar-muted' }, deps.python.ok ? ` · ${deps.python.version}` : ` · ${deps.python.error}`)),
              h(StatusTag, { ok: deps.python.ok, warn: !deps.python.ok }, deps.python.ok ? '可用' : '缺失')),
            h('li', null,
              h('span', null, h('b', null, 'ego-browser'), h('span', { className: 'ar-muted' }, deps.ego.ok ? ` · ${deps.ego.version}` : ` · ${deps.ego.error}`)),
              h(StatusTag, { ok: deps.ego.ok, warn: !deps.ego.ok }, deps.ego.ok ? '可用' : '缺失'))),
          h('div', { className: 'ar-actions', style: { marginTop: 12 } },
            h('button', { type: 'button', className: 'ar-button', disabled: checking, onClick: () => void check() }, checking ? '检查中…' : '重新检查'))),
        h('div', { className: 'ar-card' },
          h('h3', null, '工作区'),
          h('p', { className: 'ar-muted' }, status.imported
            ? `已导入项目，最近更新 ${stampText(status.updatedAt)}。数据保存在能力包专属工作区，卸载包不会删除。`
            : '还没有导入项目。数据保存在能力包专属工作区，卸载包不会删除。')),
        h('p', { className: 'ar-note' }, '采集、报告生成、周更计划与 AI 解读会在后续阶段接入；本版先验证「包加载 → 导入 → 读报告」这条链路。'));
    }

    function ConfirmDialog({ dialog }) {
      const { request, resolve, panelProps } = dialog;
      return h(React.Fragment, null,
        h('div', { className: 'ar-dialog-backdrop', onClick: () => resolve(false), 'aria-hidden': true }),
        h('div', { className: 'ar-dialog', role: 'dialog', 'aria-label': request.title, ...panelProps },
          h('h2', null, request.title),
          h('p', null, request.description),
          h('div', { className: 'ar-actions', style: { justifyContent: 'flex-end' } },
            h('button', { type: 'button', className: 'ar-button', onClick: () => resolve(false) }, '取消'),
            h('button', { type: 'button', className: 'ar-button primary', onClick: () => resolve(true) }, request.confirmLabel))));
    }

    function apply(ctx) {
      ctx.effect(() => {
        const style = document.createElement('style');
        style.dataset.plugin = '@scitiger-ai/lwb-account-review';
        style.textContent = css;
        document.head.append(style);
        return () => style.remove();
      }, 'account-review: styles');
      ctx.effect(() => ctx.lwbPackClient.register({
        packId: 'account-review',
        pages: { home: Home, data: Data, reports: Reports, topics: Topics, settings: Settings },
      }), 'account-review: register pages');
    }

    module.exports = { inject: ['lwbPackClient'], apply };
    return module.exports;
  },
});
