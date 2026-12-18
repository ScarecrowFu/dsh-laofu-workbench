window.__ModuleLoader__.load({
  id: '@scitiger-ai/lwb-account-review',
  factory: (require) => {
    // DSH evaluates this factory in the browser without global CommonJS exports.
    const module = { exports: {} };
    const React = require('react');
    const { ui } = require('@scitiger-ai/lwb-dsh-bundle');
    const h = React.createElement;

    const css = `
      .ar-page { display:grid; gap:16px; width:100%; min-width:0; color:var(--lwb-ink); font-size:var(--lwb-text-base,14px); }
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
      .ar-picker { display:flex; flex-wrap:wrap; align-items:center; gap:10px; padding:10px 12px; border:1px solid var(--lwb-line); border-radius:var(--lwb-radius-sm,8px); background:var(--lwb-page); }
      .ar-picker-body { display:grid; min-width:0; flex:1 1 240px; gap:2px; }
      .ar-picker-body b { color:var(--lwb-ink); font-size:var(--lwb-text-sm,13px); font-weight:650; }
      .ar-picker-body span { color:var(--lwb-muted); font-size:var(--lwb-text-xs,12px); line-height:1.5; overflow-wrap:anywhere; }
      .ar-advanced { display:grid; gap:8px; padding:10px 12px; border:1px dashed var(--lwb-line-strong); border-radius:var(--lwb-radius-sm,8px); background:var(--lwb-page); }
      .ar-advanced summary { cursor:pointer; color:var(--lwb-muted); font-size:var(--lwb-text-xs,12px); font-weight:600; }
      .ar-advanced[open] summary { margin-bottom:2px; }
      .ar-input { height:36px; flex:1 1 320px; padding:0 10px; border:1px solid var(--lwb-line); border-radius:var(--lwb-radius-sm,8px); background:var(--lwb-surface); color:var(--lwb-ink); font:inherit; }
      .ar-check { display:inline-flex; gap:6px; align-items:center; color:var(--lwb-muted); }
      .ar-button { padding:8px 14px; border:1px solid var(--lwb-line); border-radius:var(--lwb-radius-sm,8px); background:var(--lwb-surface); color:var(--lwb-ink); font:inherit; cursor:pointer; }
      .ar-button.primary { border-color:var(--lwb-blue); background:var(--lwb-blue); color:#fff; }
      .ar-button:disabled { opacity:.5; cursor:not-allowed; }
      .ar-list { display:grid; gap:8px; margin:0; padding:0; list-style:none; }
      .ar-list li { display:flex; gap:12px; align-items:center; justify-content:space-between; padding:10px 12px; border:1px solid var(--lwb-line); border-radius:var(--lwb-radius-sm,8px); }
      .ar-steps { margin:12px 0 0; padding-left:20px; display:grid; gap:8px; color:var(--lwb-muted); line-height:1.6; }
      .ar-steps b { margin-right:6px; color:var(--lwb-ink); }
      .ar-card summary { cursor:pointer; font-weight:650; color:var(--lwb-ink); }
      .ar-card[open] summary { margin-bottom:4px; }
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

    /** The last path segment, for naming a chosen folder without showing a path form. */
    function baseName(path) {
      return String(path || '').split(/[\\/]/u).filter(Boolean).pop() || '';
    }

    /**
     * The desktop's directory chooser, or `null` in a plain web preview.
     * The bridge only returns a path the user picked; migration still needs an
     * explicit click and the pack reads the directory only then.
     */
    function nativeDirectoryPicker() {
      if (typeof window === 'undefined') return null;
      const bridge = window.lwbNativePicker;
      if (bridge && typeof bridge.pickDirectory === 'function') return () => bridge.pickDirectory();
      const legacy = window.__DSH_DIRECTORY_PICKER__;
      if (legacy && typeof legacy.pick === 'function') return () => legacy.pick();
      return null;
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

    const archiveStampText = (stamp) => {
      const match = /^(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})$/u.exec(String(stamp || ''));
      return match ? `${match[1]}/${Number(match[2])}/${Number(match[3])} ${match[4]}:${match[5]}` : String(stamp || '—');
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
      cancelling: '正在取消…',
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
      cancelled: '已取消',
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

    /**
     * The first-run path: no project, no path, no Python setup.
     *
     * Clicking the only button starts the Douyin L0 collector. The collector
     * opens the owner's signed-in browser; once it succeeds the pack builds the
     * first diagnosis automatically, so the new user sees a review rather than
     * a file manager.
     */
    function FirstReview({ api, openPackMenu, onDone }) {
      const [run, setRun] = React.useState(null);
      const [building, setBuilding] = React.useState(false);
      const [report, setReport] = React.useState(null);
      const [error, setError] = React.useState('');

      React.useEffect(() => {
        if (!run || run.status !== 'running') return undefined;
        let live = true;
        const timer = setInterval(async () => {
          try {
            const next = await api('runStatus', { runId: run.id });
            if (!live) return;
            setRun(next);
            if (next.status === 'running') return;
            clearInterval(timer);
            if (next.status !== 'succeeded') {
              setError(next.error || '采集没有完成。可以重试，或先确认浏览器里的抖音已登录。');
              return;
            }
            setBuilding(true);
            try {
              const built = await api('buildReport', { kinds: ['first'] });
              if (!built?.ok) throw new Error((built?.output || '报告生成失败。').slice(-1_200));
              setReport(built);
            } catch (cause) {
              setError(cause?.message || '报告生成失败。');
            } finally {
              if (live) setBuilding(false);
            }
          } catch (cause) {
            if (!live) return;
            clearInterval(timer);
            setError(cause?.message || '读取采集状态失败。');
          }
        }, 2000);
        return () => { live = false; clearInterval(timer); };
      }, [api, run?.id, run?.status]);

      const start = async () => {
        setError(''); setReport(null);
        try {
          setRun(await api('startCollect', { chain: 'douyin-l0' }));
        } catch (cause) {
          setError(cause?.message || '启动失败。');
        }
      };

      const cancel = async () => {
        if (!run) return;
        try {
          setRun(await api('cancelRun', { runId: run.id }));
        } catch (cause) {
          setError(cause?.message || '取消失败。');
        }
      };

      const running = run?.status === 'running';
      return h('div', { className: 'ar-card' },
        h('h3', null, '第一次复盘'),
        h('p', { className: 'ar-muted' }, '不需要准备目录或填路径。点开始后，浏览器会打开抖音创作者中心；如果还没登录，先登录，采集会自动继续。'),
        h('ol', { className: 'ar-steps' },
          h('li', null, h('b', null, '连接账号'), h('span', null, '打开你的抖音创作者中心，用已登录的浏览器。')),
          h('li', null, h('b', null, '采集最近作品'), h('span', null, '约 1–2 分钟，只读页面已经返回的数据。')),
          h('li', null, h('b', null, '自动生成第一份诊断'), h('span', null, '采集成功后自动生成，不需要再点“生成报告”。'))),
        h('div', { className: 'ar-actions', style: { marginTop: 14 } },
          h('button', {
            type: 'button',
            className: 'ar-button primary',
            disabled: running || building,
            onClick: () => void start(),
          }, running ? '正在采集…' : building ? '正在生成报告…' : report ? '再采一次' : '开始第一次复盘'),
          running ? h('button', { type: 'button', className: 'ar-button', onClick: () => void cancel() }, '取消') : null,
          report ? h('button', { type: 'button', className: 'ar-button', onClick: () => { onDone(); openPackMenu('reports'); } }, '看第一份报告') : null),
        run ? h('p', { className: 'ar-muted', style: { marginTop: 10 } }, [
          `${RUN_STATUS[run.status] || run.status}`,
          run.startedAt ? ` · 开始于 ${stampText(run.startedAt)}` : '',
        ].join('')) : null,
        run?.outputTail ? h('pre', { className: 'ar-log', style: { marginTop: 10 } }, run.outputTail) : null,
        report ? h('p', { className: 'ar-note', style: { marginTop: 10 } }, `第一份诊断已生成，用时 ${report.seconds ?? '—'} 秒。`) : null,
        error ? h('div', { className: 'ar-error', role: 'alert', style: { marginTop: 10 } },
          h('p', { style: { margin: 0 } }, error)) : null);
    }

    function ReceiptCrossCheck({ api, onChanged }) {
      const auto = React.useMemo(() => ui.api('autoPublish', '多平台自动发布尚未加载，无法对账。'), []);
      const [busy, setBusy] = React.useState(false);
      const [result, setResult] = React.useState(null);
      const [error, setError] = React.useState('');
      const [flash, setFlash] = React.useState('');
      const decisionInput = React.useRef(null);
      const receiptsRef = React.useRef([]);
      const dialog = ui.useDialog();
      const labels = { exact: 'ID 精确匹配', candidate: '标题/时间候选（待确认）', unmatched: '未对上', unsupported: '该平台不参与复盘' };
      const refresh = async () => {
        const index = await auto('receiptWorkIndex');
        receiptsRef.current = Array.isArray(index?.rows) ? index.rows : [];
        setResult(await api('receiptCrossCheck', { receipts: receiptsRef.current }));
      };
      const run = async () => {
        setBusy(true); setError('');
        try { await refresh(); } catch (cause) { setError(cause?.message || '对账失败。'); }
        setBusy(false);
      };
      const act = async (payload) => {
        setBusy(true); setError('');
        try { await api('confirmReceiptLink', payload); await refresh(); }
        catch (cause) { setError(cause?.message || '保存人工判断失败。'); }
        setBusy(false);
      };
      // 确认必须带上平台作品ID：同一内容ID 可能对应多条作品/切片，不能只凭
      // 内容ID 让后端取第一条。撤销/清空仍只需要 runId。
      const decide = (row, candidate, clear = false) => act({
        runId: row.runId, platform: row.platform,
        ...(clear ? { clear: true } : { contentId: candidate?.contentId, workId: candidate?.workId }),
      });
      const rejectCandidate = (row) => act({ runId: row.runId, platform: row.platform, action: 'reject' });
      const clearAll = async () => {
        const confirmed = await dialog.confirm({
          title: '清空全部人工判断？',
          description: '只清空账号复盘状态里确认 / 排除的回执判断，不改内容映射、报告或旧库。需要时可以重新对账或导入判断文件。',
          confirmLabel: '清空',
        });
        if (!confirmed) return;
        setBusy(true); setError(''); setFlash('');
        try {
          const result = await api('clearReceiptLinks');
          setFlash(`已清空人工判断：${result.cleared} 条；已应用的回执补充映射也一并移除。`);
          await refresh();
          onChanged?.();
        } catch (cause) { setError(cause?.message || '清空人工判断失败。'); }
        setBusy(false);
      };
      const applyReceipts = async () => {
        setBusy(true); setError(''); setFlash('');
        try {
          const applied = await api('applyReceiptLinks', { receipts: receiptsRef.current });
          await refresh();
          onChanged?.();
          setFlash(`已应用 ${applied.counts?.applied ?? 0} 条已确认回执${applied.counts?.invalid ? `；${applied.counts.invalid} 条确认未通过当前映射校验` : ''}。回执补充映射已更新，内容映射.csv 未改动。`);
        } catch (cause) { setError(cause?.message || '应用已确认回执失败。'); }
        setBusy(false);
      };
      const downloadSupplement = async () => {
        setError('');
        try {
          const doc = await api('receiptFeedback');
          if (!doc?.available) throw new Error(doc?.reason || '还没有可下载的回执补充映射。');
          const blob = new Blob([doc.supplementCsv || ''], { type: 'text/csv;charset=utf-8' });
          const href = URL.createObjectURL(blob);
          const anchor = document.createElement('a');
          anchor.href = href; anchor.download = 'lwb-receipt-supplement-map.csv'; anchor.click();
          setTimeout(() => URL.revokeObjectURL(href), 5_000);
        } catch (cause) { setError(cause?.message || '下载回执补充映射失败。'); }
      };
      const downloadEvidence = () => {
        const blob = new Blob([result.evidenceCsv || ''], { type: 'text/csv;charset=utf-8' });
        const href = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = href; anchor.download = 'lwb-receipt-review-evidence.csv'; anchor.click();
        setTimeout(() => URL.revokeObjectURL(href), 5_000);
      };
      const importDecisions = async (event) => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (!file) return;
        setBusy(true); setError(''); setFlash('');
        try {
          const document = JSON.parse(await file.text());
          const resultImport = await api('importReceiptDecisions', { document });
          setFlash(`已导入人工判断：${resultImport.imported} 条${resultImport.skipped ? `，跳过 ${resultImport.skipped} 条` : ''}。`);
          if (result) await refresh();
        } catch (cause) { setError(cause?.message || '导入人工判断失败。'); }
        setBusy(false);
      };
      const downloadDecisions = () => {
        const decisions = result.results.filter(row => row.humanConfirmed || row.humanRejected).map(row => ({
          runId: row.runId, platform: row.platform, title: row.title,
          decision: row.humanConfirmed ? 'confirmed' : 'rejected',
          contentId: row.humanConfirmed ? row.confirmedContentId : null,
          mappingWorkId: row.humanConfirmed ? (row.confirmedWorkId || (row.status === 'exact' ? row.workId : null)) : null,
          slice: row.humanConfirmed ? (row.confirmedSlice || row.slice || null) : null,
          candidates: row.status === 'candidate' ? row.candidates.map(candidate => ({
            contentId: candidate.contentId, workId: candidate.workId, title: candidate.title,
            similarity: candidate.similarity, slice: candidate.slice || null,
          })) : [],
          decidedAt: row.confirmedAt || null,
        }));
        const blob = new Blob([JSON.stringify({ schema: 'lwb.receipt-review-decisions/1', generatedAt: new Date().toISOString(), decisions }, null, 2)], { type: 'application/json;charset=utf-8' });
        const href = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = href; anchor.download = 'lwb-receipt-review-decisions.json'; anchor.click();
        setTimeout(() => URL.revokeObjectURL(href), 5_000);
      };
      const feedbackState = result?.receiptFeedback || null;
      const canApply = Boolean(feedbackState && (feedbackState.status === 'stale' || (feedbackState.status === 'none' && feedbackState.confirmed > 0)));
      const canDownloadSupplement = Boolean(feedbackState && feedbackState.status === 'applied' && feedbackState.applied > 0);
      let body = null;
      if (result?.available === false) body = h('p', { className: 'ar-note', style: { marginTop: 10 } }, result.reason);
      else if (result?.available === true) {
        const counts = result.counts || {};
        const feedback = result.receiptFeedback || null;
        const invalidRows = feedback?.invalidRows || [];
        const suggestions = feedback?.suggestions || [];
        const rows = result.results.map((row) => {
          const confirmedCandidate = row.humanConfirmed && row.confirmedContentId
            ? (row.candidates || []).find(candidate => candidate.contentId === row.confirmedContentId
              && (!row.confirmedWorkId || candidate.workId === row.confirmedWorkId)) || null
            : null;
          const rowSlice = row.humanConfirmed ? (row.confirmedSlice || row.slice) : row.slice;
          const rowRelated = row.relatedWorks || [];
          const rowSliceCount = rowRelated.filter(work => work.isSlice).length;
          const reviewCell = row.contentId
            ? h('span', null, h('b', null, row.humanConfirmed ? (row.confirmedContentId || row.contentId) : row.contentId),
              h('div', { className: 'ar-muted' }, row.humanConfirmed ? (confirmedCandidate?.title || row.matchedTitle) : row.matchedTitle,
                rowSlice === '是' ? ' · 切片' : ''),
              rowRelated.length > 1
                ? h('div', { className: 'ar-muted' }, `同内容共 ${rowRelated.length} 条平台作品（切片 ${rowSliceCount} 条），不取第一条当唯一`)
                : null)
            : h('span', { className: 'ar-muted' }, '—');
          let decisionCell = h('span', { className: 'ar-muted' }, '—');
          if (row.humanConfirmed) {
            decisionCell = h('div', null, h('b', null, '人工已确认'),
              h('button', { type: 'button', className: 'ar-button', disabled: busy, onClick: () => void decide(row, null, true) }, '撤销确认'));
          } else if (row.humanRejected) {
            decisionCell = h('div', null, h('b', null, '人工已排除（候选都不对）'),
              h('button', { type: 'button', className: 'ar-button', disabled: busy, onClick: () => void decide(row, null, true) }, '撤销排除'));
          } else if (row.status === 'exact') {
            // ID 精确匹配只是对账结果，不会自动写入 decisions；必须给一个人工
            // 确认入口，否则 exact-only 的回执永远无法进入 applyReceiptLinks。
            const exactWorkId = row.matchedWorkId || row.workId;
            decisionCell = h('div', null,
              h('button', {
                type: 'button', className: 'ar-button primary', disabled: busy,
                title: `确认 ${row.contentId} ↔ ${exactWorkId}`,
                onClick: () => void decide(row, { contentId: row.contentId, workId: exactWorkId }),
              }, '确认这条精确匹配'),
              h('div', { className: 'ar-muted', style: { marginTop: 4 } }, 'ID 一致也要人工确认后才会进入应用'));
          } else if (row.status === 'candidate') {
            decisionCell = h('div', null, (row.candidates || []).slice(0, 3).map(candidate =>
              h('button', {
                key: `${candidate.contentId}-${candidate.workId}`, type: 'button', className: 'ar-button', disabled: busy,
                title: candidate.title, onClick: () => void decide(row, candidate),
              }, `确认 ${candidate.contentId}${candidate.slice === '是' ? '（切片）' : ''}`
                + `${(row.candidates || []).filter(item => item.contentId === candidate.contentId).length > 1 ? ` · ${candidate.workId}` : ''}`)),
              h('button', { type: 'button', className: 'ar-button', disabled: busy, onClick: () => void rejectCandidate(row) }, '都不对，排除'));
          }
          const displayLabel = row.humanConfirmed
            ? (row.status === 'exact' ? '人工已确认（ID 精确匹配）' : '人工已确认（标题/时间）')
            : row.humanRejected ? '人工已排除（候选都不对）'
              : row.candidateAmbiguous ? '多个候选（请人工选择）' : (labels[row.status] || row.status);
          return h('tr', { key: row.runId || `${row.platform}-${row.title}` },
            h('td', null, row.platformName || row.platform),
            h('td', null, h('b', null, row.title || '（无标题）'),
              h('div', { className: 'ar-muted' }, `${row.state || ''}${row.workId ? ' · ' + row.workId : ' · 无作品 ID'}`)),
            h('td', null, h('b', null, displayLabel),
              row.note ? h('div', { className: 'ar-muted' }, row.note) : null),
            h('td', null, reviewCell,
              row.status === 'candidate'
                ? h('div', { className: 'ar-muted' }, `相似度 ${row.similarity}${row.timeDeltaDays === null ? '' : ` · 时间差 ${row.timeDeltaDays} 天`}`)
                : null),
            h('td', null, decisionCell));
        });
        body = h('div', null,
          h('p', { className: 'ar-note', style: { marginTop: 10 } },
            `回执 ${counts.receipts} 条：精确 ${counts.exact} · 候选 ${counts.candidates} · 未对上 ${counts.unmatched} · 不参与 ${counts.unsupported} · 已确认 ${counts.confirmed || 0} · 已排除 ${counts.rejected || 0}；复盘映射 ${result.mappingRows} 行。${result.truncated ? ` 回执超过 ${result.receiptLimit} 条，本页只对账前 ${result.receiptLimit} 条。` : ''}`),
          feedback
            ? h('div', { style: { marginTop: 8 } },
              h('p', { className: 'ar-note' }, feedback.summary),
              invalidRows.length
                ? h('div', { className: 'ar-note', style: { marginTop: 8 } },
                  h('b', null, `未应用的已确认回执（${invalidRows.length} 条）`),
                  h('ul', { className: 'ar-list', style: { marginTop: 6 } }, invalidRows.map((item, index) => h('li', { key: `${item.runId || index}-${item.code}`, style: { display: 'block' } },
                    h('div', null, h('b', null, `${item.contentId || '—'} · ${item.platformName || item.platform || '—'}`),
                      h('span', { className: 'ar-muted' }, ` · 回执 ${item.runId || '—'} · ${item.code}`)),
                    h('div', { className: 'ar-muted' }, item.reason)))))
                : null)
            : null,
          result.results.length
            ? h('div', { style: { overflowX: 'auto', marginTop: 10 } },
              h('table', { className: 'ar-table' },
                h('thead', null, h('tr', null, ['平台', '回执', '对账结果', '复盘内容', '人工确认'].map(name => h('th', { key: name }, name)))),
                h('tbody', null, rows)))
            : null,
          suggestions.length
            ? h('div', { style: { marginTop: 12 } },
              h('h4', { style: { margin: '0 0 6px' } }, '反馈建议（以已确认回执为证据）'),
              suggestions.map((item, index) => h('div', { key: `${item.runId}-${item.contentId}-${index}`, className: 'ar-note', style: { marginTop: 8 } },
                h('div', null,
                  h('b', null, `${item.contentId} ↔ ${item.workId}`),
                  h('span', { className: 'ar-muted' }, ` · ${item.platformName} · 回执 ${item.runId} · ${item.receiptStateLabel || '状态未知'} · ${item.applied ? '已应用' : '待应用'}`)),
                h('p', { style: { margin: '6px 0 0' } }, item.suggestion),
                h('details', { style: { marginTop: 6 } },
                  h('summary', { className: 'ar-muted' }, '能证明 / 不能证明'),
                  h('ul', { style: { margin: '6px 0 0', paddingLeft: 20 } },
                    h('li', null, h('b', null, '能证明：'), (item.canProve || []).join(' ')),
                    h('li', null, h('b', null, '不能证明：'), (item.cannotProve || []).join(' ')))))))
            : null,
          result.relations && result.relations.length
            ? h('div', { style: { marginTop: 12 } },
              h('h4', { style: { margin: '0 0 6px' } }, '一对多与切片地图（同一内容的多条关系都列出）'),
              h('div', { style: { overflowX: 'auto' } },
                h('table', { className: 'ar-table' },
                  h('thead', null, h('tr', null, ['内容ID', '关联平台作品（全部列出）', '作品数', '切片数', '已确认回执'].map(name => h('th', { key: name }, name)))),
                  h('tbody', null, result.relations.map(rel => h('tr', { key: rel.contentId },
                    h('td', null, h('b', null, rel.contentId)),
                    h('td', null, (rel.works || []).map(work => h('div', { key: `${work.platform}-${work.workId}` },
                      `${work.platformName} · ${work.workId} · ${work.title}`,
                      work.isSlice ? h('b', null, ' · 切片') : null,
                      (work.runIds || []).length ? h('span', { className: 'ar-muted' }, ` · 回执 ${work.runIds.join('、')} · ${work.receiptStateLabel || '状态未知'}`) : null))),
                    h('td', null, String(rel.workCount)),
                    h('td', null, String(rel.sliceCount)),
                    h('td', null, (rel.receipts || []).length
                      ? rel.receipts.map(item => h('div', { key: `${item.runId}-${item.workId || 'w'}`, className: 'ar-muted' },
                        `${item.platformName} · 回执 ${item.runId} · ${item.receiptStateLabel || '状态未知'}`))
                      : '—'))))),
              h('p', { className: 'ar-note', style: { marginTop: 8 } },
                `内容映射 ${result.relationSummary?.mappingRows ?? 0} 行 / ${result.relationSummary?.contentCount ?? 0} 个内容：`
                + `同一内容多条作品 ${result.relationSummary?.multiWorkContents ?? 0} 个，切片行 ${result.relationSummary?.sliceRows ?? 0} 条。`
                + (result.relationSummary?.hasSliceColumn === false ? ' 当前内容映射缺少切片列，无法识别切片。' : ''))))
            : h('p', { className: 'ar-note', style: { marginTop: 10 } },
              `一对多与切片地图：内容映射 ${result.relationSummary?.mappingRows ?? 0} 行 / ${result.relationSummary?.contentCount ?? 0} 个内容，`
              + `同一内容多条作品 ${result.relationSummary?.multiWorkContents ?? 0} 个、切片行 ${result.relationSummary?.sliceRows ?? 0} 条。`
              + (result.relationSummary?.hasSliceColumn === false ? ' 当前内容映射缺少切片列，无法识别切片。' : ' 当前没有可展示的一对多/切片关系，不推断平台上的切片。')),
          h('p', { className: 'ar-note', style: { marginTop: 10 } }, result.note));
      }
      return h('div', { className: 'ar-card' },
        h('h3', null, '发布回执对账'),
        h('p', { className: 'ar-muted' }, '把「多平台自动发布」已确认的回执和这里的「内容映射」只读对照：有平台作品 ID 的按 ID 精确匹配；没有 ID 的只给标题/时间候选，若多条相似会标「多个候选」并列出切片，需人工选择。确认候选只记录在账号复盘自己的状态里；点「应用已确认回执」只生成 state/receipt-feedback.json 与 数据/契约/回执映射.csv 两份派生结果，不改内容映射、旧库或报告；候选也不会自动变成 exact。'),
        h('div', { className: 'ar-actions', style: { marginTop: 12 } },
          h('button', { type: 'button', className: 'ar-button', disabled: busy, onClick: () => void run() }, busy ? '正在处理…' : '开始只读对账'),
          result?.available === true ? h('button', { type: 'button', className: 'ar-button', onClick: downloadEvidence }, '下载对账对照 CSV') : null,
          canApply ? h('button', { type: 'button', className: 'ar-button primary', disabled: busy, onClick: () => void applyReceipts() }, feedbackState?.status === 'stale' ? '重新应用已确认回执' : '应用已确认回执') : null,
          canDownloadSupplement ? h('button', { type: 'button', className: 'ar-button', disabled: busy, onClick: () => void downloadSupplement() }, '下载回执补充映射') : null,
          (result?.counts?.confirmed || 0) + (result?.counts?.rejected || 0) > 0
            ? h('button', { type: 'button', className: 'ar-button', onClick: downloadDecisions }, '下载人工判断')
            : null,
          (result?.counts?.confirmed || 0) + (result?.counts?.rejected || 0) > 0
            ? h('button', { type: 'button', className: 'ar-button', disabled: busy, onClick: () => void clearAll() }, '清空人工判断')
            : null,
          h('input', { type: 'file', accept: '.json,application/json', hidden: true, ref: decisionInput, onChange: (event) => void importDecisions(event) }),
          h('button', { type: 'button', className: 'ar-button', disabled: busy, onClick: () => decisionInput.current?.click() }, '导入人工判断')),
        error ? h('p', { className: 'ar-error', role: 'alert', style: { marginTop: 10 } }, error) : null,
        flash ? h('p', { className: 'ar-note', role: 'status', style: { marginTop: 10 } }, flash) : null,
        body,
        dialog.request ? h(ConfirmDialog, { dialog }) : null);
    }

    function Home({ openPackMenu }) {
      const api = useApi();
      const data = useAsync(() => api('status'), []);
      const factsData = useAsync(() => api('facts').catch(() => null), []);
      if (data.loading && !data.value) return h(Frame, { kicker: '账号复盘', title: '复盘' }, h(Loading, { label: '正在读取复盘状态…' }));
      if (data.error) return h(Frame, { kicker: '账号复盘', title: '复盘' }, h(ErrorBox, { message: data.error, onRetry: data.reload }));
      const status = data.value;
      if (!status.hasData) {
        return h(Frame, {
          kicker: '账号复盘',
          title: '开始你的第一次复盘',
          subtitle: '连接你的抖音账号，采集最近作品，生成第一份诊断。整个过程不需要准备任何目录。',
        }, h(FirstReview, { api, openPackMenu, onDone: data.reload }));
      }

      const account = status.account || {};
      const douyin = status.chains.find((chain) => chain.id === 'douyin-l0');
      const peers = status.chains.filter((chain) => chain.group === '对标').reduce((sum, chain) => sum + (chain.count || 0), 0);
      const contract = status.contract?.platforms?.douyin || null;
      const existing = status.reports.filter((report) => report.exists);
      const warnings = status.chains.flatMap((chain) => (chain.state?.警告 || []).map((text) => ({ chain, text })));
      const facts = factsData.value;
      const dyFacts = facts?.platforms?.douyin || null;
      const receiptFeedback = facts?.receiptFeedback || null;

      return h(Frame, {
        kicker: '账号复盘',
        title: `${account.nick || '账号'}的本期复盘`,
        subtitle: status.updatedAt ? `数据最近更新于 ${stampText(status.updatedAt)}。报告里的数字来自契约层与固定快照；缺口会在数据页逐条解释。` : '数据已导入，但还没有生成报告。',
        actions: h(React.Fragment, null,
          h('button', { type: 'button', className: 'ar-button', onClick: () => openPackMenu('data') }, '看数据'),
          h('button', { type: 'button', className: 'ar-button primary', onClick: () => openPackMenu('reports') }, '看报告')),
      },
        h('div', { className: 'ar-grid' },
          h(Stat, { value: numberText(dyFacts?.works ?? douyin?.count ?? account.works), label: '抖音作品' }),
          h(Stat, { value: numberText(dyFacts?.playSum ?? contract?.播放合计), label: '抖音播放合计' }),
          h(Stat, { value: numberText(dyFacts?.fans ?? account.follower), label: '抖音粉丝' }),
          h(Stat, { value: numberText(peers), label: '对标作品' })),
        facts
          ? h('div', { className: 'ar-card' },
            h('h3', null, '本期事实'),
            h('p', { className: 'ar-muted' }, `由契约层现算 · ${stampText(facts.generatedAt)} · 阶段起点 ${facts.phaseStart || '—'}`),
            h('ul', { className: 'ar-list', style: { marginTop: 10 } },
              facts.facts.slice(0, 8).map((item) => h('li', { key: item.id },
                h('span', null,
                  h('b', null, item.label),
                  h('span', { className: 'ar-muted' }, ` · ${typeof item.value === 'number' ? numberText(item.value) : String(item.value ?? '—')}`),
                  item.sample ? h('span', { className: 'ar-muted' }, ` · 样本 ${item.sample}`) : null),
                item.caveats?.length ? h('span', { className: 'ar-muted', style: { maxWidth: '46%' } }, item.caveats.join('；')) : null))))
          : null,
        h('div', { className: 'ar-card' },
          h('h3', null, '现在能做什么'),
          h('ul', { className: 'ar-list' },
            existing.length
              ? existing.map((report) => h('li', { key: report.kind },
                h('span', null, h('b', null, report.label), h('span', { className: 'ar-muted' }, ` · ${report.name} · ${bytesText(report.bytes)}`)),
                h('button', { type: 'button', className: 'ar-button', onClick: () => openPackMenu('reports') }, '打开')))
              : h('li', null,
                h('span', { className: 'ar-muted' }, '还没有报告。到「报告」里可以生成一份首次账号体检。'),
                h('button', { type: 'button', className: 'ar-button', onClick: () => openPackMenu('reports') }, '去报告')))),
        warnings.length
          ? h('div', { className: 'ar-card' },
            h('h3', null, '数据健康'),
            h('ul', { className: 'ar-list' },
              warnings.slice(0, 4).map((item, index) => h('li', { key: `${item.chain.id}-${index}` },
                h('span', null, h('b', null, item.chain.label), h('span', { className: 'ar-muted' }, ` · ${item.text}`))))))
          : null,
        receiptFeedback
          ? h('div', { className: 'ar-card' },
            h('h3', null, '回执反馈（发布流程证据）'),
            h('p', { className: 'ar-muted' }, receiptFeedback.summary || ''),
            receiptFeedback.status === 'applied'
              ? h('p', { className: 'ar-note' },
                `已应用回执 ${receiptFeedback.appliedCount || 0} 条 · 回执显示已公开 ${receiptFeedback.stateCounts?.published || 0} · `
                + `未确认已公开 ${Math.max(0, (receiptFeedback.appliedCount || 0) - (receiptFeedback.stateCounts?.published || 0))} · `
                + `人工确认来源 human-confirmed；一对多内容 ${receiptFeedback.relationSummary?.multiWorkContents || 0} 个、`
                + `切片映射行 ${receiptFeedback.relationSummary?.sliceRows || 0} 条。`)
              : null,
            (receiptFeedback.reasons || []).length
              ? h('ul', { className: 'ar-list', style: { marginTop: 8 } },
                receiptFeedback.reasons.slice(0, 6).map((line, index) => h('li', { key: index }, line)))
              : null,
            (receiptFeedback.rows || []).filter(row => row.consumed).length
              ? h('div', { style: { overflowX: 'auto', marginTop: 8 } },
                h('table', { className: 'ar-table' },
                  h('thead', null, h('tr', null, ['复盘内容', '平台作品', '回执', '回执状态', '切片', '来源'].map(name => h('th', { key: name }, name)))),
                  h('tbody', null, receiptFeedback.rows.filter(row => row.consumed).slice(0, 12).map(row => h('tr', { key: `${row.runId}-${row.workId}` },
                    h('td', null, row.contentId),
                    h('td', null, `${row.platformName} · ${row.workId} · ${row.title}`),
                    h('td', null, row.runId),
                    h('td', null, row.receiptStateLabel || row.receiptState || '未知'),
                    h('td', null, row.slice === '是' ? '是' : '—'),
                    h('td', null, row.source === 'human-confirmed' ? '人工确认' : (row.source || '—')),
                  )))),
                h('p', { className: 'ar-muted', style: { marginTop: 6 } },
                  `只展示前 12 条；完整 ${receiptFeedback.appliedCount || 0} 条、每条「能证明 / 不能证明」见 facts.json 的 receiptFeedback.rows。`))
              : null,
            h('p', { className: 'ar-note', style: { marginTop: 8 } },
              '回执只说明发布流程，不代表播放/互动/涨粉；submitted / scheduled 不等于已公开。回执反馈不改写 内容映射.csv，不进入表现统计。'))
          : null,
        h(ReceiptCrossCheck, { api, onChanged: () => factsData.reload() }));
    }

    function Data({ openPackMenu }) {
      const api = useApi();
      const data = useAsync(() => api('status'), []);
      const [sourcePath, setSourcePath] = React.useState('');
      const [pickingLegacy, setPickingLegacy] = React.useState(false);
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
        if (!weeklyId || (weekly.status !== 'running' && weekly.status !== 'cancelling')) return undefined;
        let live = true;
        const timer = setInterval(async () => {
          try {
            const next = await api('weeklyStatus', { id: weeklyId });
            if (!live) return;
            setWeekly(next);
            if (next.status !== 'running' && next.status !== 'cancelling') { clearInterval(timer); reload(); }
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
      const directoryPicker = nativeDirectoryPicker();

      const chooseLegacyDirectory = async () => {
        if (!directoryPicker) {
          setError('当前是网页版，不能打开本机文件夹选择器；请在下方填写旧项目目录的绝对路径。');
          return;
        }
        setPickingLegacy(true); setError(''); setNotice('');
        try {
          const path = await directoryPicker();
          if (path) setSourcePath(String(path));
        } catch (cause) {
          setError(cause?.message || '打开文件夹选择器失败。');
        } finally {
          setPickingLegacy(false);
        }
      };

      const legacyPathInput = h('input', {
        className: 'ar-input',
        value: sourcePath,
        placeholder: '旧版复盘项目目录',
        onChange: (event) => setSourcePath(event.target.value),
      });

      const doImport = async () => {
        const path = sourcePath.trim();
        if (!path) { setError('请填写旧版复盘项目的目录。'); return; }
        if (status.hasData && !replace) { setError('已经有账号数据了。要替换请勾选「替换现有数据」。'); return; }
        const confirmed = await dialog.confirm({
          title: '迁移这个旧项目？',
          description: status.hasData ? '现有数据会移到可恢复副本，然后用旧项目的数据替换。' : '会把配置、脚本、数据与报告复制到这个能力包的工作区，不会删除原目录。',
          confirmLabel: '迁移',
        });
        if (!confirmed) return;
        setBusy(true); setError(''); setNotice('');
        try {
          await api('importProject', { sourcePath: path, replace });
          setNotice('迁移完成。');
          data.reload();
        } catch (cause) {
          setError(cause?.message || '迁移失败。');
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
      const hasData = status.hasData === true;
      const douyinCount = status.chains.find((chain) => chain.id === 'douyin-l0')?.count;
      const biliCount = status.chains.find((chain) => chain.id === 'bili-l0')?.count;
      const peerCount = status.chains.filter((chain) => chain.group === '对标').reduce((sum, chain) => sum + (chain.count || 0), 0);
      return h(Frame, {
        kicker: '数据',
        title: '数据',
        subtitle: hasData ? '账号数据、采集与迁移。日常复盘从「复盘」开始，这里管理数据源和高级操作。' : '还没有采集过。回到「复盘」点「开始第一次复盘」，不需要导入任何目录。',
        actions: h(React.Fragment, null,
          hasData
            ? h('button', {
              type: 'button',
              className: 'ar-button primary',
              disabled: weekly?.status === 'running' || weekly?.status === 'cancelling' || run?.status === 'running',
              onClick: () => void startWeekly(),
            }, weekly?.status === 'running' ? '周更进行中…' : weekly?.status === 'cancelling' ? '正在取消…' : '一键周更')
            : h('button', { type: 'button', className: 'ar-button primary', onClick: () => openPackMenu('home') }, '开始第一次复盘'),
          h('button', { type: 'button', className: 'ar-button', onClick: data.reload }, '刷新')),
      },
        h('div', { className: 'ar-card' },
          h('h3', null, hasData ? '账号数据' : '还没有采集过'),
          h('p', { className: 'ar-muted' }, hasData
            ? `抖音 ${numberText(douyinCount)} 条 · B站 ${numberText(biliCount)} 条 · 对标 ${numberText(peerCount)} 条。上次更新 ${stampText(status.updatedAt)}。`
            : '第一次复盘会打开浏览器，采集你的抖音作品，并自动生成第一份诊断。'),
          hasData
            ? null
            : h('div', { className: 'ar-actions', style: { marginTop: 12 } },
              h('button', { type: 'button', className: 'ar-button primary', onClick: () => openPackMenu('home') }, '去开始'))),
        h('details', { className: 'ar-card' },
          h('summary', null, '从旧版复盘项目迁移（高级）'),
          h('p', { className: 'ar-muted', style: { marginTop: 10 } }, '只有你之前用过旧版复盘目录时才需要。它会把配置、数据、脚本和报告复制到本能力包，不删除原目录。'),
          h('div', { className: 'ar-picker', style: { marginTop: 12 } },
            h('div', { className: 'ar-picker-body' },
              h('b', null, sourcePath ? baseName(sourcePath) : '选择旧版复盘项目目录'),
              h('span', null, sourcePath || '选中目录后还要点「迁移」；原目录不会被删除。')),
            h('div', { className: 'ar-actions' },
              directoryPicker ? h('button', {
                type: 'button', className: 'ar-button', disabled: busy || pickingLegacy,
                onClick: () => void chooseLegacyDirectory(),
              }, pickingLegacy ? '正在打开…' : sourcePath ? '更换目录' : '选择目录') : null)),
          directoryPicker
            ? h('details', { className: 'ar-advanced', style: { marginTop: 8 } },
              h('summary', null, '高级：填写目录路径'),
              legacyPathInput)
            : h(React.Fragment, null,
              h('p', { className: 'ar-muted', style: { marginTop: 8 } }, '当前是网页版，不能打开本机文件夹选择器；请在下方填写旧项目目录的绝对路径。'),
              legacyPathInput),
          h('div', { className: 'ar-form', style: { marginTop: 10 } },
            h('label', { className: 'ar-check' },
              h('input', { type: 'checkbox', checked: replace, onChange: (event) => setReplace(event.target.checked) }),
              '替换现有数据'),
            h('button', { type: 'button', className: 'ar-button', disabled: busy, onClick: () => void doImport() }, busy ? '迁移中…' : '迁移')),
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
              weekly.status === 'running' || weekly.status === 'cancelling'
                ? h('button', {
                  type: 'button',
                  className: 'ar-button',
                  disabled: weekly.status === 'cancelling',
                  onClick: () => void cancelWeekly(),
                }, weekly.status === 'cancelling' ? '正在取消…' : '取消周更')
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
        status.weeklyRecent?.length
          ? h('div', { className: 'ar-card' },
            h('h3', null, '最近周更'),
            h('ul', { className: 'ar-list' },
              status.weeklyRecent.map((item) => {
                const done = item.phases.reduce((sum, phase) => sum + phase.chains.filter((chain) => chain.status === 'succeeded').length, 0);
                const total = item.phases.reduce((sum, phase) => sum + phase.chains.length, 0);
                return h('li', { key: item.id },
                  h('span', null,
                    h('b', null, WEEKLY_STATUS[item.status] || item.status),
                    h('span', { className: 'ar-muted' }, ` · ${stampText(item.startedAt)} · ${done}/${total} 条链路`)),
                  h(StatusTag, { ok: item.status === 'succeeded', warn: item.status === 'partial' }, item.status === 'partial' ? '部分成功' : WEEKLY_STATUS[item.status] || item.status));
              }))) : null,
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
        hasData ? h('details', { className: 'ar-card' },
          h('summary', null, '采集详情（高级）'),
          h('p', { className: 'ar-muted', style: { marginTop: 10 } }, '九条链路、快照与数据口径。日常复盘不需要打开。'),
          groups.map((group) => h('div', { key: group },
            h('p', { className: 'ar-group' }, group),
            h('table', { className: 'ar-table' },
              h('thead', null, h('tr', null,
                h('th', null, '链路'), h('th', null, '条数'), h('th', null, '快照'), h('th', null, '状态'), h('th', null, '操作'))),
              h('tbody', null, chainRows(group))))),
          status.contract
            ? h('div', { style: { marginTop: 14 } },
              h('h3', null, '数据口径'),
              h('p', { className: 'ar-muted' }, `生成于 ${stampText(status.contract.generatedAt)}，合计 ${numberText(status.contract.works)} 条作品 / ${numberText(status.contract.contents)} 个内容。`),
              status.contract.warnings?.length
                ? h('ul', { className: 'ar-list', style: { marginTop: 10 } }, status.contract.warnings.map((warning, index) => h('li', { key: index }, warning)))
                : null)
            : null) : null,
        dialog.request ? h(ConfirmDialog, { dialog }) : null);
    }

    function Reports({ openPackMenu }) {
      const api = useApi();
      const data = useAsync(() => api('status'), []);
      const [kind, setKind] = React.useState('');
      const report = useAsync(() => kind ? api('reportContent', { kind }) : Promise.resolve(null), [api, kind]);
      const history = useAsync(() => api('reportHistory'), []);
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
          history.reload();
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
      if (!data.value.hasData) {
        return h(Frame, { kicker: '报告', title: '报告' }, h(Empty, {
          title: '还没有账号数据',
          copy: '先完成一次采集，报告会自动生成。',
          action: h('button', { type: 'button', className: 'ar-button primary', onClick: () => openPackMenu('home') }, '去开始第一次复盘'),
        }));
      }
      if (!existing.length) {
        return h(Frame, { kicker: '报告', title: '报告' },
          h(Empty, {
            title: '还没有报告',
            copy: '采集完成后报告会自动生成；也可以现在生成一份首次账号体检。',
            action: h('button', { type: 'button', className: 'ar-button primary', disabled: building, onClick: () => void build('first') }, building ? '生成中…' : '生成首次体检'),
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
              h('button', { type: 'button', className: 'ar-button', disabled: building, onClick: () => void build(current.kind) }, building ? '生成中…' : '重新生成'),
              url ? h('a', { className: 'ar-button', href: url, download: current.name }, '下载') : null,
              h('button', { type: 'button', className: 'ar-button', onClick: report.reload }, '重新读取'))),
          buildNote ? h('p', { className: 'ar-note' }, buildNote) : null,
          buildError ? h('p', { className: 'ar-error', role: 'alert' }, buildError) : null,
          buildOutput ? h('details', null, h('summary', { className: 'ar-muted' }, '查看生成日志'), h('pre', { className: 'ar-log' }, buildOutput)) : null,
          report.loading ? h(Loading, { label: '正在打开报告…' }) : null,
          report.error ? h('p', { className: 'ar-error', role: 'alert' }, report.error) : null,
          url ? h('iframe', { className: 'ar-report-frame', src: url, sandbox: 'allow-scripts', title: current.label }) : null),
        h('p', { className: 'ar-note' }, '报告在 iframe 沙箱里运行：图表能动，但访问不到工作台。'),
        history.value?.length ? h('div', { className: 'ar-card' },
          h('h3', null, '历史构建'),
          h('p', { className: 'ar-muted' }, '每次重新生成前会把上一版复制到 报告/历史/，保留最近 12 次。'),
          h('ul', { className: 'ar-list', style: { marginTop: 10 } },
            history.value.slice(0, 6).map((item) => h('li', { key: item.stamp },
              h('span', null, h('b', null, archiveStampText(item.stamp)), h('span', { className: 'ar-muted' }, ` · ${item.files.length} 份`)),
              h('span', { className: 'ar-muted', style: { maxWidth: '52%', textAlign: 'right' } }, item.files.join('、')))))) : null);
    }

    function Topics({ openPackMenu, StudioNext, openStudio, openPacks }) {
      const api = useApi();
      const data = useAsync(() => api('topics').catch((error) => {
        if (/还没有导出/u.test(error?.message || '')) return null;
        throw error;
      }), []);
      const [platform, setPlatform] = React.useState('douyin');
      if (data.loading && data.value === null) return h(Frame, { kicker: '选题', title: '选题' }, h(Loading, { label: '正在读取对标缺口…' }));
      if (data.error) return h(Frame, { kicker: '选题', title: '选题' }, h(ErrorBox, { message: data.error, onRetry: data.reload }));
      const dataValue = data.value;
      if (!dataValue) {
        return h(Frame, { kicker: '选题', title: '选题' },
          h(Empty, {
            title: '还没有对标缺口',
            copy: '先完成一次采集或周更，缺口与证据会一起出现在这里。',
            action: h('button', { type: 'button', className: 'ar-button primary', onClick: () => openPackMenu('home') }, '去开始'),
          }));
      }
      const platforms = Object.keys(dataValue.platforms);
      const currentKey = platforms.includes(platform) ? platform : platforms[0];
      const current = dataValue.platforms[currentKey];
      const gaps = current.gaps || [];
      const handoff = () => {
        const payload = {
          schema: 'lwb.topic-handoff/1',
          source: { pack: 'account-review', report: dataValue.sourceReport, generatedAt: dataValue.generatedAt },
          topics: gaps.map((gap, index) => ({
            id: `${currentKey}-${index + 1}`,
            platform: currentKey,
            theme: gap.题材,
            gapType: gap.类型,
            gap: { coveragePoints: gap['差距百分点'], performanceRatio: gap['表现差倍数'], peerWorks: gap['对标条数'], myWorks: gap['我的条数'], opportunity: gap['机会分'] },
            evidence: (gap['证据'] || []).map((item) => ({ author: item.作者, title: item.标题, metric: item.指标, value: item.值, link: item.链接 })),
          })),
        };
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
        const href = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = href;
        anchor.download = `account-review-${currentKey}-topics.json`;
        anchor.click();
        setTimeout(() => URL.revokeObjectURL(href), 5_000);
      };
      const scoreWord = current.scoreKey === '互动量' ? '互动量' : '穿透倍数';
      return h(Frame, {
        kicker: '选题',
        title: '选题',
        subtitle: `${dataValue.note} 完整选题与内容设计见「对标选题报告」。`,
        actions: h(React.Fragment, null,
          openStudio ? h('button', { type: 'button', className: 'ar-button', onClick: openStudio }, '← 工作室') : null,
          h('button', { type: 'button', className: 'ar-button primary', onClick: handoff }, '下载 handoff JSON'),
          h('button', { type: 'button', className: 'ar-button', onClick: () => openPackMenu('reports') }, '看完整选题报告')),
      },
        h('div', { className: 'ar-tabs' }, platforms.map((key) => h('button', {
          key, type: 'button', className: 'ar-tab', 'aria-selected': key === currentKey ? 'true' : 'false',
          onClick: () => setPlatform(key),
        }, `${dataValue.platforms[key].label}（${dataValue.platforms[key].gaps.length}）`))),
        h('p', { className: 'ar-note' }, `分平台各自算分：${current.label} 的分数指标是「${scoreWord}」。${current.sameMetric ? '' : '两侧量纲不同时只算覆盖缺口，不算表现缺口。'} 跨平台不比绝对值。`),
        gaps.length === 0
          ? h('div', { className: 'ar-card' }, h('p', { className: 'ar-muted' }, '这个平台没有达标的缺口。'))
          : gaps.map((gap, index) => h('div', { className: 'ar-card', key: `${currentKey}-${gap.题材}` },
            h('div', { className: 'ar-head' },
              h('div', null,
                h('h3', null, `${String(index + 1).padStart(2, '0')} ${gap.题材}`),
                h('p', { className: 'ar-muted' },
                  `${gap.类型} · 对标占比 ${gap['对标占比%']}% / 我 ${gap['我的占比%']}% · 差距 ${gap['差距百分点']} 个百分点`)),
              h(StatusTag, { ok: gap.类型 === '覆盖缺口', warn: gap.类型 !== '覆盖缺口' }, gap.类型)),
            h('p', { className: 'ar-muted', style: { marginTop: 8 } },
              `对标 ${numberText(gap['对标条数'])} 条 / ${numberText(gap['对标博主数'])} 位博主 · 我的 ${numberText(gap['我的条数'])} 条` +
              ` · 中位 ${numberText(gap['对标分数中位'])} vs ${numberText(gap['我的分数中位'])}` +
              (gap['表现差倍数'] != null ? ` · 相对差 ${gap['表现差倍数']}×` : '')),
            (gap['证据'] || []).length
              ? h('details', { style: { marginTop: 8 } },
                h('summary', { className: 'ar-muted' }, `证据（${gap['证据'].length} 条）`),
                h('ul', { className: 'ar-list', style: { marginTop: 8 } }, gap['证据'].map((item, i) => h('li', { key: i },
                  h('span', null,
                    h('b', null, item.作者 || '—'),
                    h('span', { className: 'ar-muted' }, ` · ${item.标题}`)),
                  h('span', { className: 'ar-muted', style: { whiteSpace: 'nowrap' } }, `${item.指标} ${numberText(item.值)}`)))))
              : null,
            StudioNext ? h(StudioNext, {
              key: `studio-${index}`,
              item: {
                from: 'account-review', id: `${currentKey}-${index}`, version: dataValue.generatedAt, type: 'idea',
                title: gap.题材, prefer: ['write'], labels: { produce: '用这个缺口制片' },
              },
              label: '用这个缺口继续',
              description: '加入口播待写稿，或创建测评制片项目；只建本地草稿，不上传、不提交。',
              openPacks,
              compact: true,
            }) : null)));
    }

    function Settings() {
      const api = useApi();
      const data = useAsync(() => api('status'), []);
      const [checking, setChecking] = React.useState(false);
      const [dependencies, setDependencies] = React.useState(null);
      const scheduleData = useAsync(() => api('schedule'), []);
      const [schedDraft, setSchedDraft] = React.useState(null);
      const [savingSchedule, setSavingSchedule] = React.useState(false);
      const [scheduleError, setScheduleError] = React.useState('');
      const [scheduleNote, setScheduleNote] = React.useState('');

      React.useEffect(() => {
        if (scheduleData.value && !schedDraft) setSchedDraft({ ...scheduleData.value });
      }, [scheduleData.value, schedDraft]);

      if (data.loading && !data.value) return h(Frame, { kicker: '设置', title: '设置' }, h(Loading));
      if (data.error) return h(Frame, { kicker: '设置', title: '设置' }, h(ErrorBox, { message: data.error, onRetry: data.reload }));
      const status = data.value;
      const deps = dependencies || status.dependencies;
      const draft = schedDraft || { enabled: false, weekday: 1, hour: 8, minute: 0, label: '未启用', nextAt: null };
      const timeValue = `${String(draft.hour ?? 8).padStart(2, '0')}:${String(draft.minute ?? 0).padStart(2, '0')}`;

      const check = async () => {
        setChecking(true);
        try {
          setDependencies(await api('dependencies'));
        } finally {
          setChecking(false);
        }
      };

      const saveSchedule = async () => {
        setSavingSchedule(true); setScheduleError(''); setScheduleNote('');
        try {
          const saved = await api('saveSchedule', {
            enabled: draft.enabled === true,
            weekday: Number(draft.weekday),
            hour: Number(draft.hour),
            minute: Number(draft.minute),
          });
          setSchedDraft(saved);
          setScheduleNote(saved.enabled ? `已保存：${saved.label}，下次 ${stampText(saved.nextAt)}` : '已关闭周更计划。');
        } catch (error) {
          setScheduleError(error?.message || '保存失败。');
        } finally {
          setSavingSchedule(false);
        }
      };

      return h(Frame, {
        kicker: '设置',
        title: '设置',
        subtitle: '依赖检查、周更计划与工作区状态。账号档案与分析口径编辑会在后续接入。',
      },
        h('div', { className: 'ar-card' },
          h('h3', null, '周更计划'),
          h('p', { className: 'ar-muted' }, `当前：${draft.label || '未启用'}${draft.enabled && draft.nextAt ? ` · 下次 ${stampText(draft.nextAt)}` : ''}`),
          h('div', { className: 'ar-form', style: { marginTop: 12 } },
            h('label', { className: 'ar-check' },
              h('input', {
                type: 'checkbox', checked: draft.enabled === true,
                onChange: (event) => setSchedDraft({ ...draft, enabled: event.target.checked }),
              }), '启用'),
            h('select', {
              className: 'ar-input', style: { flex: '0 0 110px' }, value: String(draft.weekday ?? 1),
              onChange: (event) => setSchedDraft({ ...draft, weekday: Number(event.target.value) }),
            }, ['一', '二', '三', '四', '五', '六', '日'].map((name, index) => h('option', { key: name, value: index + 1 }, `周${name}`))),
            h('input', {
              className: 'ar-input', style: { flex: '0 0 120px' }, type: 'time', value: timeValue,
              onChange: (event) => {
                const [hour, minute] = String(event.target.value || '08:00').split(':').map(Number);
                setSchedDraft({ ...draft, hour: hour || 0, minute: minute || 0 });
              },
            }),
            h('button', { type: 'button', className: 'ar-button primary', disabled: savingSchedule, onClick: () => void saveSchedule() },
              savingSchedule ? '保存中…' : '保存计划')),
          scheduleNote ? h('p', { className: 'ar-note', style: { marginTop: 10 } }, scheduleNote) : null,
          scheduleError ? h('p', { className: 'ar-error', style: { marginTop: 10 }, role: 'alert' }, scheduleError) : null,
          h('p', { className: 'ar-muted', style: { marginTop: 10 } }, '到点需要工作台在运行；错过的时刻不补跑。')),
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
          h('p', { className: 'ar-muted' }, status.hasData
            ? `已有账号数据，最近更新 ${stampText(status.updatedAt)}。数据保存在能力包专属工作区，卸载包不会删除。`
            : '还没有账号数据。数据保存在能力包专属工作区，卸载包不会删除。')),
        status.templateUpgrade
          ? h('div', { className: 'ar-card' },
            h('h3', null, '报告模板升级'),
            h('p', { className: 'ar-muted' },
              `最近检查 ${stampText(status.templateUpgrade.checkedAt)}：`
              + `升级 ${status.templateUpgrade.counts?.upgraded ?? 0} · 新增 ${status.templateUpgrade.counts?.added ?? 0}`
              + ` · 已是当前 ${status.templateUpgrade.counts?.current ?? 0} · 冲突 ${status.templateUpgrade.counts?.conflict ?? 0}。`),
            (status.templateUpgrade.conflicts || []).length
              ? h('div', null,
                h('p', { className: 'ar-note', style: { marginTop: 8 } },
                  '以下文件可能被改过：已保留原样、未覆盖。想用新报告模板，请手动合并或备份后改名，再重启工作台。'),
                h('ul', { className: 'ar-list' }, status.templateUpgrade.conflicts.map(item => h('li', { key: item.file }, h('code', null, item.file)))))
              : null,
            status.templateUpgrade.error
              ? h('p', { className: 'ar-error', role: 'alert' }, `模板升级未完成：${status.templateUpgrade.error}`)
              : null)
          : null,
        h('p', { className: 'ar-note' }, 'AI 解读会在后续阶段接入；它只读 facts.json，不重算统计。'));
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
