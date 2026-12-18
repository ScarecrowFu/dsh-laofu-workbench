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
    const TITLE_MAX = { youtube: 100, douyin: 30, bilibili: 80, xiaohongshu: 20 };
    const DESC_MAX = { youtube: 5000, douyin: 1000, bilibili: 2000, wechat: 1000, xiaohongshu: 1000 };
    const ACTIVE = new Set(['queued', 'running', 'checkpoint']);
    const STATUS = {
      queued: { label: '排队中', tone: 'muted' },
      running: { label: '正在发', tone: 'live' },
      checkpoint: { label: '续轮中', tone: 'live' },
      succeeded: { label: '已公开', tone: 'ok' },
      submitted: { label: '已提交（未公开）', tone: 'live' },
      reviewing: { label: '平台审核中', tone: 'live' },
      scheduled: { label: '平台已确认排期', tone: 'ok' },
      rehearsed: { label: '预演完成，未提交', tone: 'muted' },
      unverified: { label: '待核实，勿重发', tone: 'warm' },
      failed: { label: '卡住了', tone: 'bad' },
      cancelled: { label: '已取消', tone: 'muted' },
    };

    function charCount(value) { return [...String(value == null ? '' : value)].length; }
    function errorText(cause) { return (cause && cause.message) ? cause.message : String(cause); }
    function fmt(iso) {
      if (!iso) return '';
      try { return new Date(iso).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch { return String(iso); }
    }
    function mb(bytes) { return bytes ? `${Math.round(bytes / 1048576)} MB` : ''; }
    function listToText(list) { return (list || []).join(', '); }
    function textToTags(value) { return String(value || '').split(/[,，、\n]+/u).map((s) => s.trim()).filter(Boolean); }
    function textToHashtags(value) { return String(value || '').split(/[\s,，]+/u).map((s) => s.trim()).filter(Boolean).map((s) => (s.startsWith('#') ? s : `#${s}`)); }

    /** Key-order independent JSON, used to compare the form with its saved baseline. */
    function stableText(value) {
      if (Array.isArray(value)) return '[' + value.map(stableText).join(',') + ']';
      if (value && typeof value === 'object') {
        return '{' + Object.keys(value).sort()
          .filter(key => value[key] !== undefined)
          .map(key => JSON.stringify(key) + ':' + stableText(value[key])).join(',') + '}';
      }
      return JSON.stringify(value === undefined ? null : value);
    }

    /** Everything a creator can change in the publish form. */
    function formSignature(task) {
      if (!task) return '';
      return stableText({
        copy: task.copy || {},
        video: task.video || {},
        covers: task.covers || {},
        platforms: Object.fromEntries(ORDER.map(platform => [platform, task.platforms?.[platform] || {}])),
      });
    }

    /**
     * The frozen writing preferences shown beside one platform draft.
     *
     * The stored snapshot is already whitelisted, but this view drops anything
     * it does not have a local label for instead of rendering raw keys, and
     * caps each value again. These are references, not the platform copy.
     */
    function preferenceRows(snapshot, platform) {
      const fields = { audience: '目标观众', style: '写作风格', tone: '语气', avoid: '避免', notes: '补充说明' };
      const sources = { general: '通用偏好', account: '创作账号', series: '系列设置', platform: '平台设置', instruction: '本次指令', confirmedDraft: '已确认平台稿' };
      const list = snapshot?.platforms?.[platform];
      if (!Array.isArray(list)) return [];
      const seen = new Set();
      return list.slice(0, 12).flatMap((field) => {
        const key = String(field?.key || '');
        const label = fields[key];
        const value = typeof field?.value === 'string' ? field.value.trim().slice(0, 500) : '';
        if (!label || !value || seen.has(key)) return [];
        seen.add(key);
        return [{ key, label, value, source: sources[field?.source] || '来源未说明' }];
      });
    }

    /** Step 5 is readable before adaptation whenever a snapshot has content. */
    function hasPreferenceRows(task, platforms) {
      return (platforms || []).some(platform => preferenceRows(task?.preferences, platform).length > 0);
    }

    /**
     * The host's question when a route change would drop unsaved draft edits.
     * Only local, not-yet-saved form changes count: saved drafts, locked copy,
     * receipts and run records are persisted elsewhere and are not lost.
     */
    function draftLeaveGuardNotice({ dirty = false, title = '' } = {}) {
      if (!dirty) return null;
      const name = String(title || '').trim();
      return {
        title: '发布草稿里还有没保存的修改',
        detail: (name ? `「${name}」的` : '这份草稿的') +
          '平台文字、开关、时间、可见性或封面设置还没保存；离开会丢掉这些修改。已经保存的草稿、锁定专稿、回执和发布记录会保留。',
        hint: '想保留这些修改，请先选择「继续编辑」，点「保存」后再离开。',
        keepLabel: '继续编辑',
        leaveLabel: '放弃未保存的修改并离开',
      };
    }

    /** Register with the host's leave guard and follow the latest page state. */
    function attachDraftLeaveGuard(leaveGuard, stateRef) {
      if (!leaveGuard || typeof leaveGuard.register !== 'function' || !stateRef) return () => {};
      return leaveGuard.register(() => draftLeaveGuardNotice(stateRef.current || {}));
    }

    /**
     * Apply a reuse response without dropping input typed while it was in
     * flight. Reuse only carries wording fields on the chosen platforms; a
     * field the creator changed after the request began keeps the newer local
     * value, while untouched fields take the server's reused text.
     */
    function mergeReusedPlatforms(current, snapshot, server, platforms) {
      const next = { ...current.platforms };
      for (const platform of platforms) {
        const reused = server.platforms?.[platform];
        if (!reused) continue;
        const before = snapshot.platforms?.[platform] || {};
        const after = current.platforms?.[platform] || {};
        const merged = { ...after };
        for (const [key, value] of Object.entries(reused)) {
          if (stableText(after[key]) === stableText(before[key])) merged[key] = value;
        }
        next[platform] = merged;
      }
      return {
        ...current,
        copy: current.copy, video: current.video, covers: current.covers,
        instruction: current.instruction, intake: current.intake,
        sourceAssets: current.sourceAssets, coversDerived: current.coversDerived,
        adapt: current.adapt,
        target: server.target, targetSelection: server.targetSelection,
        targetSupplements: server.targetSupplements,
        platforms: next, revision: server.revision, updatedAt: server.updatedAt,
      };
    }

    /** The last path segment, for a name shown in the UI without its directory. */
    function baseName(path) {
      return String(path || '').split(/[\\/]/u).filter(Boolean).pop() || '';
    }

    /**
     * The desktop's directory chooser, or `null` in a plain web preview.
     *
     * `lwbNativePicker` is the LWB preload's narrow bridge; the DSH picker is
     * the older official bridge already present in the desktop app. Either one
     * only returns a path the user picked. The pack never reads the directory.
     */
    function nativeDirectoryPicker() {
      if (typeof window === 'undefined') return null;
      const bridge = window.lwbNativePicker;
      if (bridge && typeof bridge.pickDirectory === 'function') return () => bridge.pickDirectory();
      const legacy = window.__DSH_DIRECTORY_PICKER__;
      if (legacy && typeof legacy.pick === 'function') return () => legacy.pick();
      return null;
    }

    /** The desktop's file chooser for the two kinds this page accepts, or `null`. */
    function nativeFilePicker() {
      if (typeof window === 'undefined') return null;
      const bridge = window.lwbNativePicker;
      if (bridge && typeof bridge.pickFile === 'function') return kind => bridge.pickFile(kind);
      return null;
    }

    /**
     * A small poster frame from a selected video.
     *
     * The file is read only through the browser's own object URL and drawn to a
     * canvas; failure just leaves the card without an image, which is why this
     * resolves `''` instead of rejecting.
     */
    function videoPoster(file) {
      return new Promise((resolve) => {
        let settled = false;
        const url = URL.createObjectURL(file);
        const video = document.createElement('video');
        const finish = (value) => {
          if (settled) return;
          settled = true;
          video.removeAttribute('src');
          video.load?.();
          URL.revokeObjectURL(url);
          resolve(value);
        };
        const draw = () => {
          try {
            if (!video.videoWidth || !video.videoHeight) { finish(''); return; }
            const width = 320;
            const height = Math.max(1, Math.round(width * video.videoHeight / video.videoWidth));
            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;
            canvas.getContext('2d').drawImage(video, 0, 0, width, height);
            finish(canvas.toDataURL('image/jpeg', 0.72));
          } catch { finish(''); }
        };
        video.muted = true;
        video.playsInline = true;
        video.preload = 'metadata';
        video.onloadedmetadata = () => {
          try {
            const duration = Number(video.duration);
            video.currentTime = Number.isFinite(duration) && duration > 0 ? Math.min(0.5, duration * 0.1) : 0;
          } catch { draw(); }
        };
        video.onseeked = draw;
        video.onerror = () => finish('');
        setTimeout(() => finish(''), 4000);
        video.src = url;
      });
    }

    const css = `
      .lwb-page-capability:has(.ap-root) > .lwb-page-intro { display:none; }
      .ap-root { display:grid; gap:22px; width:100%; max-width:none; margin:0; padding:0 0 40px; color:var(--lwb-ink); font-size:var(--lwb-text-base,14px); }
      .ap-root * { box-sizing:border-box; }

      .ap-intro { display:flex; flex-wrap:wrap; align-items:flex-start; justify-content:space-between; gap:20px; padding-bottom:16px; border-bottom:1px solid var(--lwb-line); }
      .ap-eyebrow { margin:0 0 6px; color:var(--lwb-faint); font-size:var(--lwb-text-xs,12px); font-weight:700; letter-spacing:.14em; text-transform:uppercase; }
      .ap-intro h1 { margin:0; font-size:var(--lwb-text-title,24px); font-weight:650; letter-spacing:-.01em; line-height:1.25; }
      .ap-intro p { max-width:62ch; margin:6px 0 0; color:var(--lwb-muted); font-size:var(--lwb-text-base,14px); line-height:1.6; }
      .ap-intro-actions { display:flex; flex:none; flex-wrap:wrap; gap:8px; }

      .ap-plat { display:inline-grid; width:26px; height:26px; flex:none; place-items:center; border-radius:var(--lwb-radius-sm); font-size:12px; font-weight:700; line-height:1; }
      .ap-plat[data-p="youtube"] { color:var(--lwb-red); background:var(--lwb-red-soft); }
      .ap-plat[data-p="douyin"] { color:var(--lwb-ink); background:var(--lwb-sunken); }
      .ap-plat[data-p="bilibili"] { color:var(--lwb-blue); background:var(--lwb-blue-soft); }
      .ap-plat[data-p="wechat"] { color:var(--lwb-green); background:var(--lwb-green-soft); }
      .ap-plat[data-p="xiaohongshu"] { color:var(--lwb-vermilion); background:var(--lwb-vermilion-soft); }
      .ap-plat[data-p="kuaishou"] { color:var(--lwb-warm); background:var(--lwb-warm-soft); }

      .ap-card { display:flex; flex-wrap:wrap; align-items:center; gap:12px; padding:13px 15px; border:1px solid var(--lwb-line); border-left:3px solid var(--lwb-line-strong); border-radius:var(--lwb-radius-md); background:var(--lwb-surface); box-shadow:var(--lwb-shadow-flat); }
      .ap-card[data-tone="bad"] { border-left-color:var(--lwb-red); }
      .ap-card[data-tone="live"] { border-left-color:var(--lwb-blue); }
      .ap-card[data-tone="ok"] { border-left-color:var(--lwb-green); }
      .ap-card[data-tone="warm"] { border-left-color:var(--lwb-warm); }
      .ap-card.clickable { cursor:pointer; text-align:left; font:inherit; color:inherit; width:100%; }
      .ap-card.clickable:hover { border-color:var(--lwb-line-strong); box-shadow:var(--lwb-shadow-raised); }
      .ap-main { display:grid; min-width:0; flex:1 1 260px; gap:3px; }
      .ap-title { display:flex; min-width:0; align-items:center; gap:8px; }
      .ap-title strong { overflow:hidden; font-size:var(--lwb-text-base,14px); font-weight:600; text-overflow:ellipsis; white-space:nowrap; }
      .ap-sub { color:var(--lwb-muted); font-size:var(--lwb-text-sm,13px); line-height:1.5; }
      .ap-side { display:flex; flex:none; align-items:center; gap:8px; }

      .ap-badge { display:inline-flex; min-height:22px; align-items:center; gap:5px; padding:0 9px; border-radius:999px; font-size:var(--lwb-text-xs,12px); font-weight:600; white-space:nowrap; }
      .ap-badge[data-tone="ok"] { color:var(--lwb-green); background:var(--lwb-green-soft); }
      .ap-badge[data-tone="bad"] { color:var(--lwb-red); background:var(--lwb-red-soft); }
      .ap-badge[data-tone="warm"] { color:var(--lwb-warm); background:var(--lwb-warm-soft); }
      .ap-badge[data-tone="live"] { color:var(--lwb-blue); background:var(--lwb-blue-soft); }
      .ap-badge[data-tone="muted"] { color:var(--lwb-muted); background:var(--lwb-sunken); }

      .ap-empty { display:grid; gap:10px; place-items:center; padding:44px 24px; border:1px dashed var(--lwb-line-strong); border-radius:var(--lwb-radius-md); background:var(--lwb-surface); text-align:center; }
      .ap-empty-glyph { display:grid; width:44px; height:44px; place-items:center; border-radius:var(--lwb-radius-sm); color:var(--lwb-blue); background:var(--lwb-blue-soft); font-size:20px; }
      .ap-empty b { color:var(--lwb-ink); font-size:var(--lwb-text-md,15px); font-weight:650; }
      .ap-empty p { max-width:46ch; margin:0; color:var(--lwb-muted); font-size:var(--lwb-text-sm,13px); line-height:1.65; }

      /* selected media: a glance at what will be published, not a path form */
      .ap-media { display:flex; flex-wrap:wrap; align-items:center; gap:14px; padding:12px; border:1px dashed var(--lwb-line-strong); border-radius:var(--lwb-radius-md); background:var(--lwb-surface); }
      .ap-media[data-drag="true"] { border-color:var(--lwb-blue); background:var(--lwb-blue-soft); }
      .ap-media-thumb { display:grid; width:132px; height:74px; flex:none; place-items:center; overflow:hidden; border-radius:var(--lwb-radius-sm); color:var(--lwb-faint); background:var(--lwb-sunken); font-size:20px; }
      .ap-media-thumb img, .ap-media-thumb video { width:100%; height:100%; object-fit:cover; }
      .ap-media-body { display:grid; min-width:0; flex:1 1 240px; gap:3px; }
      .ap-media-body b { overflow:hidden; color:var(--lwb-ink); font-size:var(--lwb-text-base,14px); font-weight:650; text-overflow:ellipsis; white-space:nowrap; }
      .ap-media-body span { color:var(--lwb-muted); font-size:var(--lwb-text-sm,13px); line-height:1.55; overflow-wrap:anywhere; }

      .ap-cover-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(150px,1fr)); gap:10px; }
      .ap-cover { display:grid; gap:6px; padding:8px; border:1px solid var(--lwb-line); border-radius:var(--lwb-radius-sm); background:var(--lwb-surface); }
      .ap-cover-thumb { display:grid; place-items:center; overflow:hidden; border-radius:6px; color:var(--lwb-faint); background:var(--lwb-sunken); font-size:var(--lwb-text-xs,12px); }
      .ap-cover-thumb img { width:100%; height:100%; object-fit:cover; }
      .ap-cover-meta { display:flex; min-width:0; align-items:baseline; justify-content:space-between; gap:8px; }
      .ap-cover-meta strong { font-size:var(--lwb-text-sm,13px); font-weight:650; }
      .ap-cover-meta span { overflow:hidden; color:var(--lwb-muted); font-size:var(--lwb-text-xs,12px); text-overflow:ellipsis; white-space:nowrap; }

      .ap-picker { display:flex; flex-wrap:wrap; align-items:center; gap:12px; padding:12px; border:1px solid var(--lwb-line); border-radius:var(--lwb-radius-sm); background:var(--lwb-page); }
      .ap-picker-body { display:grid; min-width:0; flex:1 1 260px; gap:2px; }
      .ap-picker-body b { color:var(--lwb-ink); font-size:var(--lwb-text-sm,13px); font-weight:650; }
      .ap-picker-body span { color:var(--lwb-muted); font-size:var(--lwb-text-xs,12px); line-height:1.5; overflow-wrap:anywhere; }

      .ap-advanced { display:grid; gap:8px; padding:10px 12px; border:1px dashed var(--lwb-line-strong); border-radius:var(--lwb-radius-sm); background:var(--lwb-page); }
      .ap-advanced summary { cursor:pointer; color:var(--lwb-muted); font-size:var(--lwb-text-xs,12px); font-weight:600; }
      .ap-advanced[open] summary { margin-bottom:2px; }

      .ap-error { margin:0; padding:10px 12px; border:1px solid var(--lwb-red-line); border-radius:var(--lwb-radius-sm); color:var(--lwb-red); background:var(--lwb-red-soft); font-size:var(--lwb-text-sm,13px); line-height:1.55; overflow-wrap:anywhere; }
      .ap-note { margin:0; padding:10px 12px; border:1px solid var(--lwb-blue-line); border-radius:var(--lwb-radius-sm); color:var(--lwb-blue); background:var(--lwb-blue-soft); font-size:var(--lwb-text-sm,13px); line-height:1.55; overflow-wrap:anywhere; }

      /* one step = one card: the whole form is four cards, read top to bottom */
      .ap-step { display:grid; gap:14px; padding:18px 20px; border:1px solid var(--lwb-line); border-radius:var(--lwb-radius-md); background:var(--lwb-surface); }
      .ap-step-head { display:flex; flex-wrap:wrap; align-items:baseline; justify-content:space-between; gap:8px 14px; }
      .ap-step-head h2 { display:flex; align-items:baseline; gap:9px; margin:0; font-size:var(--lwb-text-md,15px); font-weight:650; }
      .ap-step-no { display:inline-grid; width:20px; height:20px; place-items:center; border-radius:50%; color:var(--lwb-blue); background:var(--lwb-blue-soft); font-size:11px; font-weight:700; }
      .ap-step-head span { color:var(--lwb-faint); font-size:var(--lwb-text-xs,12px); }

      .ap-fields { display:grid; grid-template-columns:repeat(auto-fit,minmax(240px,1fr)); gap:14px 18px; }
      .ap-field { display:grid; min-width:0; gap:5px; }
      .ap-field > label { display:flex; align-items:baseline; justify-content:space-between; gap:8px; color:var(--lwb-muted); font-size:var(--lwb-text-xs,12px); font-weight:600; letter-spacing:.02em; }
      .ap-field .ap-count { color:var(--lwb-faint); font-variant-numeric:tabular-nums; font-weight:500; letter-spacing:0; }
      .ap-field .ap-count[data-over="true"] { color:var(--lwb-red); }
      .ap-field.wide { grid-column:1 / -1; }
      .ap-input, .ap-select, .ap-textarea { width:100%; border:1px solid var(--lwb-line-strong); border-radius:var(--lwb-radius-sm); outline:0; color:var(--lwb-ink); background:var(--lwb-surface); font:inherit; font-size:var(--lwb-text-base,14px); }
      .ap-input, .ap-select { height:36px; padding:0 11px; }
      .ap-textarea { min-height:150px; padding:9px 11px; resize:vertical; line-height:1.6; }
      .ap-input:focus, .ap-select:focus, .ap-textarea:focus { border-color:var(--lwb-blue); box-shadow:0 0 0 3px var(--lwb-blue-soft); }

      /* platform switches: a row per platform, so "which ones" is a glance not a form */
      .ap-plats { display:grid; gap:8px; }
      .ap-plat-row { display:flex; flex-wrap:wrap; align-items:center; gap:12px; padding:10px 12px; border:1px solid var(--lwb-line); border-radius:var(--lwb-radius-sm); background:var(--lwb-surface); cursor:pointer; }
      .ap-plat-row[data-on="false"] { opacity:.55; }
      .ap-plat-row[data-blocked="true"] { border-color:var(--lwb-red-line); background:var(--lwb-red-soft); }
      .ap-cb { width:16px; height:16px; accent-color:var(--lwb-blue); }
      .ap-plat-body { display:grid; min-width:0; flex:1 1 220px; gap:2px; }
      .ap-plat-body strong { font-size:var(--lwb-text-sm,13px); font-weight:650; }
      .ap-plat-body span { color:var(--lwb-muted); font-size:var(--lwb-text-xs,12px); line-height:1.45; }
      .ap-plat-meta { display:flex; flex:none; gap:10px; color:var(--lwb-faint); font-size:var(--lwb-text-xs,12px); font-variant-numeric:tabular-nums; }

      .ap-diff { display:grid; gap:8px; margin:0; padding:0; list-style:none; }
      .ap-diff li { display:flex; gap:10px; align-items:flex-start; padding:9px 11px; border:1px solid var(--lwb-line); border-left:3px solid var(--lwb-blue-line); border-radius:var(--lwb-radius-sm); background:var(--lwb-surface); font-size:var(--lwb-text-sm,13px); line-height:1.55; }
      .ap-diff b { flex:none; font-weight:650; }
      .ap-diff span { color:var(--lwb-muted); }

      .ap-foot { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:12px; padding:14px 18px; border:1px solid var(--lwb-line); border-radius:var(--lwb-radius-md); background:var(--lwb-page); }
      .ap-row { display:flex; flex-wrap:wrap; align-items:center; gap:8px; }
      /* target rows carry account names, buttons and long reasons: let them wrap
         inside a narrow page instead of pushing the note off screen */
      .ap-target-row { align-items:flex-start; }
      .ap-target-row > span, .ap-target-row > strong, .ap-target-row > div { min-width:0; overflow-wrap:anywhere; }
      .ap-muted { color:var(--lwb-muted); font-size:var(--lwb-text-sm,13px); }
      .ap-faint { color:var(--lwb-faint); font-size:var(--lwb-text-xs,12px); }
      .ap-kv { display:grid; grid-template-columns:96px minmax(0,1fr); gap:6px 14px; margin:0; font-size:var(--lwb-text-sm,13px); }
      .ap-kv dt { color:var(--lwb-muted); }
      .ap-kv dd { margin:0; min-width:0; word-break:break-word; }
      .ap-log { margin:0; padding:11px 13px; max-height:300px; overflow:auto; border:1px solid var(--lwb-line); border-radius:var(--lwb-radius-sm); background:var(--lwb-sunken); color:var(--lwb-muted); font-size:var(--lwb-text-xs,12px); line-height:1.75; white-space:pre-wrap; }

      .ap-scrim { position:fixed; z-index:60; inset:0; display:grid; place-items:center; padding:24px; background:rgba(20,34,49,.34); }
      /* the panel must own a stacking order, or the scrim paints over it and eats every click */
      .ap-panel { position:relative; z-index:1; display:grid; width:min(880px,100%); max-height:min(86vh,880px); grid-template-rows:auto minmax(0,1fr) auto; border:1px solid var(--lwb-line-strong); border-radius:var(--lwb-radius-lg); background:var(--lwb-surface); box-shadow:var(--lwb-shadow-float); }
      .ap-panel-head { display:flex; align-items:flex-start; justify-content:space-between; gap:16px; padding:18px 22px 14px; border-bottom:1px solid var(--lwb-line); }
      .ap-panel-head h2 { margin:0; font-size:var(--lwb-text-section,18px); font-weight:650; }
      .ap-panel-head p { margin:5px 0 0; color:var(--lwb-muted); font-size:var(--lwb-text-sm,13px); line-height:1.5; }
      .ap-panel-body { overflow:auto; padding:16px 22px; }
      .ap-panel-foot { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:12px; padding:14px 22px; border-top:1px solid var(--lwb-line); background:var(--lwb-page); }
      .ap-panel-foot small { color:var(--lwb-muted); font-size:var(--lwb-text-xs,12px); }

      @media (max-width: 760px) {
        .ap-intro { gap:12px; }
        .ap-target-row > * { flex:1 1 100%; }
        .ap-target-row > span:first-child { flex:0 0 auto; }
        .ap-target-row .ap-select { width:100%; }
      }
    `;

    /* ---------------------------------------------------------------- data */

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

    function PlatformMark({ platform }) {
      return h('span', { className: 'ap-plat', 'data-p': platform, 'aria-hidden': true }, MARK[platform] || '·');
    }

    function Badge({ tone, children }) {
      return h('span', { className: 'ap-badge', 'data-tone': tone || 'muted' }, children);
    }

    function Intro({ eyebrow, title, hint, actions }) {
      return h('header', { className: 'ap-intro' },
        h('div', { style: { flex: '1 1 320px', minWidth: 0 } },
          h('p', { className: 'ap-eyebrow' }, eyebrow),
          h('h1', null, title),
          hint ? h('p', null, hint) : null),
        actions ? h('div', { className: 'ap-intro-actions' }, actions) : null);
    }

    function Step({ index, title, hint, action, children, testId, adapted }) {
      return h('section', {
        className: 'ap-step',
        ...(testId ? { 'data-test': testId } : {}),
        ...(adapted === undefined ? {} : { 'data-adapted': adapted ? 'true' : 'false' }),
      },
        h('div', { className: 'ap-step-head' },
          h('h2', null, index ? h('span', { className: 'ap-step-no' }, index) : null, title),
          h('div', { className: 'ap-row' }, hint ? h('span', null, hint) : null, action || null)),
        children);
    }

    function Panel({ title, hint, onClose, footer, children }) {
      const panel = ui.useOverlay({ onClose });
      return h('div', { className: 'ap-scrim', onClick: onClose },
        h('div', { className: 'ap-panel', role: 'dialog', 'aria-modal': true, onClick: (event) => event.stopPropagation(), ...panel },
          h('div', { className: 'ap-panel-head' },
            h('div', { style: { flex: 1, minWidth: 0 } }, h('h2', null, title), hint ? h('p', null, hint) : null),
            h('button', { type: 'button', className: 'lwb-plain-button', onClick: onClose }, '关闭')),
          h('div', { className: 'ap-panel-body' }, children),
          footer ? h('div', { className: 'ap-panel-foot' }, footer) : null));
    }

    function runStage(run) { return run.stage ? run.stage.replace(/_/g, ' ') : ''; }
    function runLine(run) {
      if (run.status === 'running' || run.status === 'checkpoint') {
        return `${run.status === 'checkpoint' ? '一轮到点，正在续上' : '正在发'}${run.stage ? ` · ${runStage(run)}` : ''} · 第 ${run.round?.n || 1} 轮`;
      }
      if (run.status === 'failed') return run.failure?.message || `卡在 ${runStage(run) || '发布'} 这步`;
      if (run.status === 'succeeded') return run.result?.url || run.result?.scheduledFor || '已发出';
      return run.failure?.message || run.result?.manageUrl || run.result?.scheduledFor || STATUS[run.status]?.label || run.status;
    }
    function runTone(run) { return STATUS[run.status]?.tone || 'muted'; }

    function issuesFor(issues, platform) {
      return (issues || []).filter((issue) => issue.platform === platform);
    }
    function blockersFor(issues, platform) {
      return issuesFor(issues, platform).filter((issue) => issue.severity === 'blocker');
    }

    /** Per-platform run state for one task. */
    function runsByPlatform(runs) {
      const out = {};
      for (const run of runs || []) if (!out[run.platform]) out[run.platform] = run;
      return out;
    }

    /* ---------------------------------------------------------------- Publish */

    function PublishPage({ openPackMenu, studioItem, onWorkItemChange, leaveGuard }) {
      const overview = useQuery('overview', undefined, '');
      const [openId, setOpenId] = React.useState(studioItem || null);
      const [busy, setBusy] = React.useState(false);
      const [error, setError] = React.useState('');

      const data = overview.value;
      const tasks = data?.tasks || [];
      const openTask = openId ? tasks.find(task => task.id === openId) || null : null;
      const openTaskRuns = openTask ? (data?.runs || []).filter(run => run.taskId === openTask.id) : [];
      const openTaskLive = openTaskRuns.find(run => ACTIVE.has(run.status));
      const openTaskFailed = openTaskRuns.some(run => ['failed', 'unverified'].includes(run.status));
      const openTaskTitle = openTask ? (openTask.copy?.title || openTask.video?.name || '') : '';
      const openTaskStatus = !openTask ? '' : !openTaskRuns.length ? '还没发'
        : openTaskLive ? (STATUS[openTaskLive.status]?.label || '正在发')
          : openTaskFailed ? '需要处理'
            : [...new Set(openTaskRuns.map(run => STATUS[run.status]?.label).filter(Boolean))].join(' / ') || '已提交';
      // The assistant is scoped to the task this page has open. The title is
      // optional until the user names it; the raw task id is never shown as one.
      React.useEffect(() => {
        if (typeof onWorkItemChange !== 'function') return;
        onWorkItemChange(openId ? { id: openId, title: openTaskTitle, status: openTaskStatus } : null);
      }, [onWorkItemChange, openId, openTaskTitle, openTaskStatus]);

      React.useEffect(() => {
        // Follow a running task without making the page feel alive for no reason.
        const timer = setInterval(() => { void overview.reload(); }, 4000);
        return () => clearInterval(timer);
      }, [overview.reload]);

      const create = async () => {
        setBusy(true); setError('');
        try {
          const { task } = await api('createTask');
          await overview.reload();
          setOpenId(task.id);
        } catch (cause) { setError(errorText(cause)); }
        setBusy(false);
      };

      if (openId) {
        return h(TaskView, {
          key: openId,
          taskId: openId,
          data,
          onBack: () => { setOpenId(null); void overview.reload(); },
          onChanged: () => { void overview.reload(); },
          leaveGuard,
        });
      }

      return h('div', { className: 'ap-root' },
        h(Intro, {
          eyebrow: '多平台自动发布',
          title: '发布',
          hint: '一条视频、一份文案、对应画幅的封面，选好平台和时间。剩下的按平台规则来。',
          actions: [
            h('button', { key: 'new', type: 'button', className: 'lwb-primary-button', disabled: busy, onClick: () => void create() }, busy ? '正在建…' : '发布一条视频'),
            h('button', { key: 'r', type: 'button', className: 'lwb-plain-button', onClick: () => void overview.reload() }, '刷新'),
          ],
        }),
        error ? h('p', { className: 'ap-error' }, error) : null,
        overview.error ? h('p', { className: 'ap-error' }, overview.error) : null,
        data && !data.browser?.ego?.available
          ? h('p', { className: 'ap-note' }, '还没有找到 ego lite：可以先把内容填好，发布前需要在这台电脑上装好并登录各平台。')
          : null,

        tasks.length === 0
          ? h('div', { className: 'ap-empty' },
            h('span', { className: 'ap-empty-glyph' }, '发'),
            h('b', null, '还没有发布过'),
            h('p', null, '点「发布一条视频」：选视频、写标题和正文、添加封面，勾平台，点开始。'),
            h('button', { type: 'button', className: 'lwb-primary-button', disabled: busy, onClick: () => void create() }, '发布一条视频'))
          : h('div', { style: { display: 'grid', gap: 8 } }, tasks.map((task) => {
            const runs = (data.runs || []).filter((run) => run.taskId === task.id);
            const byPlatform = runsByPlatform(runs);
            const live = runs.find((run) => ACTIVE.has(run.status));
            const failed = Object.values(byPlatform).find(run => ['failed','unverified'].includes(run.status));
            const tone = live ? 'live' : failed ? 'bad' : runs.some((run) => run.status === 'succeeded') ? 'ok' : undefined;
            const enabled = ORDER.filter((platform) => task.platforms?.[platform]?.enabled !== false);
            const doneCount = enabled.filter((platform) => ['succeeded','submitted','scheduled','reviewing'].includes(byPlatform[platform]?.status)).length;
            const gates = enabled.map(platform => (task.target ? data.targetChecks?.[task.id]?.[platform]?.gate : data.checks?.[platform]?.gate) || null);
            const latestCheck = Math.max(0, ...gates.map(gate => gate?.checkedAt ? Date.parse(gate.checkedAt) : 0));
            const identityLine = enabled.map((platform, index) => {
              const gate = gates[index];
              return NAME[platform] + '：' + (gate?.ok ? (gate.actual || gate.expected) : gate?.label || '未核实');
            }).join(' · ');
            return h('button', {
              key: task.id, type: 'button', className: 'ap-card clickable', 'data-tone': tone,
              onClick: () => setOpenId(task.id),
            },
            h('div', { className: 'ap-main' },
              h('div', { className: 'ap-title' },
                h('strong', null, task.copy?.title || task.video?.name || '未命名发布'),
                live ? h(Badge, { tone: 'live' }, STATUS[live.status].label) : null,
                failed ? h(Badge, { tone: 'bad' }, '需要处理') : null,
                !runs.length ? h(Badge, { tone: 'muted' }, '还没发') : null),
              h('div', { className: 'ap-sub' },
                `${task.video?.name || '没有视频'} · ${enabled.length} 个平台`,
                task.target?.creator?.name ? ` · 创作账号 ${task.target.creator.name}` : '',
                runs.length ? ` · 已提交 ${doneCount}/${enabled.length}` : '',
                ` · 更新 ${fmt(task.updatedAt)}`)),
            h('div', { className: 'ap-faint', style: { lineHeight: 1.5 } },
              '实际账号 · ' + identityLine + (latestCheck ? ' · 最近核实 ' + fmt(new Date(latestCheck).toISOString()) : '')),
            h('span', { style: { display: 'inline-flex', gap: 6 } }, enabled.map((platform) => {
              const run = byPlatform[platform];
              const state = run ? (run.status === 'succeeded' ? 'ok' : run.status === 'failed' ? 'bad' : ACTIVE.has(run.status) ? 'live' : undefined) : undefined;
              return h('span', { key: platform, style: { display: 'inline-flex', alignItems: 'center', gap: 4 } },
                h(PlatformMark, { platform }),
                h('span', { className: 'ap-dot', 'data-s': state, style: { width: 8, height: 8, borderRadius: 3, background: 'var(--lwb-line-strong)' } }));
            })),
            h('span', { className: 'ap-faint' }, '打开 ›'));
          })));
    }

    /* -------------------------------------------------------------- Task view */

    async function importFile(file, onProgress) {
      const { id } = await api('beginMedia', { name: file.name, size: file.size });
      try {
        let offset = 0;
        while (offset < file.size) {
          const data = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result.split(',')[1]);
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(file.slice(offset, offset + 512 * 1024));
          });
          const result = await api('putMedia', { id, offset, data });
          if (!(result.offset > offset)) throw new Error('素材没有写入。');
          offset = result.offset;
          onProgress(Math.round(offset * 100 / file.size));
          if (result.path) return result.path;
        }
        throw new Error('导入尚未完成。');
      } catch (e) {
        await api('putMedia', { id, cancel: true }).catch(() => {});
        throw e;
      }
    }

    function CoverEditor({ image, onApply, onCancel }) {
      const [center, setCenter] = React.useState({ '16:9': 50, '4:3': 50, '3:4': 50 });
      const [selected, setSelected] = React.useState({ '16:9': true, '4:3': true, '3:4': true });
      const canvases = React.useRef({});
      React.useEffect(() => {
        for (const [ratio, pos] of Object.entries(center)) {
          const canvas = canvases.current[ratio];
          const scale = Math.max(canvas.width / image.width, canvas.height / image.height);
          const w = canvas.width / scale, height = canvas.height / scale;
          canvas.getContext('2d').drawImage(image, (image.width - w) * pos / 100, (image.height - height) * pos / 100, w, height, 0, 0, canvas.width, canvas.height);
        }
      }, [image, center]);
      const apply = async () => {
        const files = {};
        for (const [ratio, canvas] of Object.entries(canvases.current)) {
          if (!selected[ratio]) continue;
          const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.94));
          files[ratio] = new File([blob], '封面-' + ratio.replace(':','比') + '.jpg', { type: 'image/jpeg' });
        }
        onApply(files);
      };
      return h(Panel, { title: '检查封面裁切', hint: '移动滑块调整取景，仅替换勾选的画幅。', onClose: onCancel,
        footer: [h('button', { key: 'cancel', className: 'lwb-plain-button', onClick: onCancel }, '取消'),
          h('button', { key: 'save', className: 'lwb-primary-button', disabled: !Object.values(selected).some(Boolean), onClick: apply }, '使用所选封面')] },
        h('div', { className: 'ap-fields' }, Object.entries({ '16:9': 1920, '4:3': 1440, '3:4': 1080 }).map(([ratio, width]) =>
          h('div', { className: 'ap-field', key: ratio },
            h('label', null, h('input', { type: 'checkbox', checked: selected[ratio], onChange: e => setSelected({ ...selected, [ratio]: e.target.checked }) }), ratio),
            h('canvas', { width, height: ratio === '3:4' ? 1440 : 1080, ref: node => { canvases.current[ratio] = node; }, style: { width: '100%', borderRadius: 6 } }),
            h('input', { type: 'range', 'aria-label': ratio + ' 裁切位置', min: 0, max: 100, value: center[ratio], onChange: e => setCenter({ ...center, [ratio]: Number(e.target.value) }) })))));
    }

    function TokenInput({ value, hashtags, onChange, placeholder }) {
      const [raw, setRaw] = React.useState(null);
      return h('input', { className: 'ap-input', placeholder, value: raw ?? listToText(value),
        onBlur: () => setRaw(null), onChange: e => {
          setRaw(e.target.value);
          onChange(hashtags ? textToHashtags(e.target.value) : textToTags(e.target.value));
        } });
    }

    function TaskView({ taskId, data, onBack, onChanged, leaveGuard }) {
      const query = useQuery('task', { id: taskId }, taskId);
      const [draft, setDraft] = React.useState(null);
      const [issues, setIssues] = React.useState([]);
      const [runs, setRuns] = React.useState([]);
      const [saving, setSaving] = React.useState('');
      const [error, setError] = React.useState('');
      const [note, setNote] = React.useState('');
      const [confirm, setConfirm] = React.useState(false);
      const [folder, setFolder] = React.useState('');
      const [showFolder, setShowFolder] = React.useState(false);
      const [folderPicking, setFolderPicking] = React.useState(false);
      const [viewRun, setViewRun] = React.useState(null);
      const [recheckingPending, setRecheckingPending] = React.useState(false);
      const [supplementFor, setSupplementFor] = React.useState(null);
      const [supplementName, setSupplementName] = React.useState('');
      const [localChecks, setLocalChecks] = React.useState({});
      const [reuse, setReuse] = React.useState([]);
      const [reusePick, setReusePick] = React.useState({});
      const [lockConflicts, setLockConflicts] = React.useState([]);
      /* The last saved task is the baseline for "this form has unsaved
         changes". draftRef mirrors the newest local form so a reuse response
         can tell whether it must preserve input typed while in flight. */
      const savedRef = React.useRef(null);
      const draftRef = React.useRef(null);
      const editSeqRef = React.useRef(0);
      const reuseTicketRef = React.useRef(0);
      const coverInput = React.useRef(null);
      const videoInput = React.useRef(null);
      const [editingCover, setEditingCover] = React.useState(null);
      const [movie, setMovie] = React.useState(null);
      const [poster, setPoster] = React.useState('');
      const [coverPreviews, setCoverPreviews] = React.useState({});
      const [dragVideo, setDragVideo] = React.useState(false);
      const [progress, setProgress] = React.useState('');
      const [leaveConfirm, setLeaveConfirm] = React.useState(false);
      const leaveStateRef = React.useRef({ dirty: false, title: '' });
      const previewUrls = React.useRef(new Set());
      const movieUrl = React.useRef(null);
      const coverPreviewUrls = React.useRef({});
      React.useEffect(() => () => {
        for (const url of previewUrls.current) URL.revokeObjectURL(url);
        previewUrls.current.clear();
        coverPreviewUrls.current = {};
        movieUrl.current = null;
      }, []);
      React.useEffect(() => () => editingCover?.close(), [editingCover]);
      /* Object URLs live for the page, not for a render: replacing one revokes
         just that preview, and unmount revokes whatever is left. */
      const rememberPreview = (file) => {
        const url = URL.createObjectURL(file);
        previewUrls.current.add(url);
        return url;
      };
      const forgetPreview = (url) => {
        if (!url) return;
        if (previewUrls.current.delete(url)) URL.revokeObjectURL(url);
      };
      const setVideoPreview = (file) => {
        forgetPreview(movieUrl.current);
        const url = rememberPreview(file);
        movieUrl.current = url;
        setMovie(url);
        setPoster('');
        setDragVideo(false);
        void videoPoster(file).then(setPoster).catch(() => {});
      };
      const clearVideoPreview = () => {
        forgetPreview(movieUrl.current);
        movieUrl.current = null;
        setMovie(null);
        setPoster('');
      };
      const setCoverPreview = (ratio, file) => {
        forgetPreview(coverPreviewUrls.current[ratio]);
        const url = rememberPreview(file);
        coverPreviewUrls.current[ratio] = url;
        setCoverPreviews((current) => ({ ...current, [ratio]: url }));
      };
      const clearCoverPreview = (ratio) => {
        forgetPreview(coverPreviewUrls.current[ratio]);
        delete coverPreviewUrls.current[ratio];
        setCoverPreviews((current) => {
          const next = { ...current };
          delete next[ratio];
          return next;
        });
      };
      const chooseCover = async file => {
        if (!file) return;
        try { setEditingCover(await createImageBitmap(file)); } catch { setError('无法读取图片，请换一张封面。'); }
      };
      const applyFiles = async files => {
        setEditingCover(null); setSaving('media'); setError('');
        const covers = { ...draft.covers };
        try {
          for (const [kind, file] of Object.entries(files)) {
            const path = await importFile(file, value => setProgress('导入 ' + file.name + ' · ' + value + '%'));
            if (kind === 'video') {
              setVideoPreview(file);
              patch({ video: { name: file.name, path, bytes: file.size } });
            } else {
              covers[kind] = path;
              setCoverPreview(kind, file);
            }
          }
          if (!files.video) patch({ covers });
          setNote('已导入本机工作区，原件未改动。');
        } catch (e) { setError(errorText(e)); }
        finally { setSaving(''); setProgress(''); }
      };


      React.useEffect(() => {
        if (query.value) {
          const current = draftRef.current;
          const saved = savedRef.current;
          // A background reload must not replace copy the creator has typed
          // since the last save; the newest server result still becomes the
          // baseline, so the form correctly stays "unsaved".
          const keepLocal = Boolean(current && saved && formSignature(current) !== formSignature(saved));
          savedRef.current = query.value.task;
          if (!keepLocal) {
            draftRef.current = query.value.task;
            setDraft(query.value.task);
            setReusePick({});
          }
          setIssues(query.value.issues || []);
          setRuns(query.value.runs || []);
          setReuse(query.value.reuse || []);
          setLockConflicts(query.value.lockedConflicts || []);
        }
      }, [query.value]);

      React.useEffect(() => {
        const timer = setInterval(() => { if (query.value?.activeBatch || runs.some((run) => ACTIVE.has(run.status))) void query.reload(); }, 3000);
        return () => clearInterval(timer);
      }, [runs, query.reload, query.value?.activeBatch]);

      React.useEffect(() => attachDraftLeaveGuard(leaveGuard, leaveStateRef), [leaveGuard]);
      React.useEffect(() => {
        if (typeof window === 'undefined') return undefined;
        const warn = (event) => {
          if (!leaveStateRef.current?.dirty) return;
          event.preventDefault();
          event.returnValue = '';
        };
        window.addEventListener('beforeunload', warn);
        return () => window.removeEventListener('beforeunload', warn);
      }, []);

      if (query.error) {
        leaveStateRef.current = { dirty: false, title: '' };
        return h('div', { className: 'ap-root' }, h('p', { className: 'ap-error' }, query.error));
      }
      if (!draft) {
        leaveStateRef.current = { dirty: false, title: '' };
        return h('div', { className: 'ap-root' }, h('p', { className: 'ap-muted' }, '读取中…'));
      }
      draftRef.current = draft;
      const savedTask = savedRef.current;
      const formDirty = Boolean(savedTask && formSignature(draft) !== formSignature(savedTask));
      leaveStateRef.current = { dirty: formDirty, title: draft.copy?.title || '' };

      const enabled = ORDER.filter((platform) => draft.platforms?.[platform]?.enabled !== false);
      const byPlatform = runsByPlatform(runs);
      const blocking = (issues || []).filter((issue) => issue.severity === 'blocker' && (!issue.platform || enabled.includes(issue.platform)));
      const live = query.value?.activeBatch || runs.find((run) => ACTIVE.has(run.status));
      const failed = runs.filter((run) => run.status === 'failed');
      const batch = query.value?.batch || null;
      const recheckable = runs.filter((run) => {
        const view = run.receiptView;
        return view?.canVerify === true &&
          ['bilibili', 'douyin', 'kuaishou', 'xiaohongshu', 'wechat', 'youtube'].includes(run.platform) &&
          ['unverified', 'submitted', 'reviewing', 'scheduled'].includes(view.state);
      });
      const hasReceiptIndex = runs.some((run) => ['published', 'scheduled', 'reviewing', 'submitted'].includes(run.receiptView?.state));
      const batchNotice = batch && batch.state !== 'running' && batch.state !== 'completed'
        ? ({ interrupted: '上一批发布在本地服务退出时中断。已完成的回执和待核实的记录都保留了；没有开始的平台不会自动执行，请重新核对后再开始。',
            stopped: '上一批已经停止后续平台。已经提交或待核实的作品不会因此被撤销，请以回执为准。',
            attention: '上一批在某个平台停下，后面的平台没有执行。看完回执并处理原因后，再重新核对剩余平台。' })[batch.state] : null;

      const patch = next => {
        // Any local edit invalidates an old-draft choice: the comparison and
        // the confirmation were made against the saved baseline.
        editSeqRef.current += 1;
        setReusePick({});
        setIssues([]); setNote('');
        const base = draftRef.current || draft;
        const nextDraft = { ...base, ...next, ...(next.copy || next.video ? { adapt: { at: null, notes: {} } } : {}) };
        draftRef.current = nextDraft;
        setDraft(nextDraft);
      };
      const patchPlatform = (platform, next) => {
        const base = draftRef.current || draft;
        patch({ platforms: { ...base.platforms, [platform]: { ...(base.platforms?.[platform] || {}), ...next } } });
      };

      const recheckPending = async () => {
        setRecheckingPending(true); setError(''); setNote('');
        try {
          const result = await api('recheckPending', { taskId: draft.id });
          setNote(`已只读复查 ${result.tried} 条待核实回执${result.failed ? `，${result.failed} 条没有确认` : ''}${result.remaining ? `，还有 ${result.remaining} 条未轮询` : ''}。复查不会上传、填表或提交。`);
          await query.reload(); onChanged?.();
        } catch (cause) { setError(errorText(cause)); }
        setRecheckingPending(false);
      };
      const downloadReceiptIndex = async () => {
        setError(''); setNote('');
        try {
          const index = await api('receiptWorkIndex', { taskId: draft.id });
          if (!index.count) { setNote('还没有可导出的平台回执。'); return; }
          const blob = new Blob([JSON.stringify(index, null, 2)], { type: 'application/json;charset=utf-8' });
          const href = URL.createObjectURL(blob);
          const anchor = document.createElement('a');
          anchor.href = href;
          anchor.download = `lwb-receipt-work-index-${String(draft.id).slice(0, 8)}.json`;
          anchor.click();
          setTimeout(() => URL.revokeObjectURL(href), 5_000);
          setNote(`已导出 ${index.count} 条回执线索（${index.readyForReview} 条带作品 ID 或链接）。这只是对账线索，不会改写账号复盘。`);
        } catch (cause) { setError(errorText(cause)); }
      };

      const save = async () => {
        setSaving('save'); setError('');
        try {
          const result = await api('saveTask', { id: draft.id, task: draft, expectedRevision: draft.revision });
          savedRef.current = result.task; draftRef.current = result.task;
          setDraft(result.task); setIssues(result.issues); setNote('已保存'); onChanged?.();
          if (result.lockedConflicts) setLockConflicts(result.lockedConflicts);
          if (result.reuse) { setReuse(result.reuse); setReusePick({}); }
          return result.task;
        } catch (cause) { setError(errorText(cause)); return null; }
        finally { setSaving(''); }
      };

      /* A platform with several expected accounts must be chosen explicitly.
         The choice lives on the task through its own operation, so a normal
         form save cannot rewrite the frozen target or the chosen account. */
      const chooseTarget = async (platform, expected) => {
        if (!expected || saving) return;
        setSaving('target'); setError(''); setNote('');
        try {
          const saved = await api('saveTask', { id: draft.id, task: draft, expectedRevision: draft.revision });
          savedRef.current = saved.task; draftRef.current = saved.task;
          setDraft(saved.task); setIssues(saved.issues || []);
          const result = await api('selectTarget', {
            id: draft.id, platform, expected, expectedRevision: saved.task.revision,
          });
          savedRef.current = result.task; draftRef.current = result.task;
          setDraft(result.task); setIssues(result.issues || []);
          setNote(`已选择${NAME[platform]}发布账号「${expected}」，请核对当前登录账号。`);
          onChanged?.();
          if (query.reload) await query.reload();
        } catch (cause) { setError(errorText(cause)); }
        setSaving('');
      };

      const checkTarget = async (platform) => {
        setSaving('check:' + platform); setError(''); setNote('');
        try {
          const result = await api('checkIdentity', { platform, taskId: draft.id });
          setLocalChecks((current) => ({
            ...current,
            [platform]: { gate: result.gate, issue: null, candidates: result.candidates || [] },
          }));
          setNote(`${NAME[platform]}：${result.gate?.label || '已读取平台账号'}`);
        } catch (cause) { setError(errorText(cause)); }
        setSaving('');
      };

      /* The dedicated target operations never save the form first: unsaved copy
         must survive, and the revision check reads what is actually stored. */
      const applyTargetResult = (result, platform) => {
        setLocalChecks((current) => {
          if (!platform) return current
          // The server re-resolved this row after the change. Replace any
          // earlier read-back for it: that gate belonged to the other account
          // (or one that no longer exists) and must not claim the new target is
          // verified. The returned issue is the fresh blocker, so a revoked
          // supplement shows its detailed reason without reloading the page.
          return {
            ...current,
            [platform]: {
              gate: null,
              issue: result.target?.issue || null,
              candidates: result.target?.candidates || [],
            },
          }
        })
        const current = draftRef.current || draft;
        const nextDraft = current ? {
          ...result.task,
          copy: current.copy,
          video: current.video,
          covers: current.covers,
          platforms: current.platforms,
          instruction: current.instruction,
          intake: current.intake,
          sourceAssets: current.sourceAssets,
          coversDerived: current.coversDerived,
          adapt: current.adapt,
          target: result.task.target,
          targetSelection: result.task.targetSelection,
          targetSupplements: result.task.targetSupplements,
          revision: result.task.revision,
          updatedAt: result.task.updatedAt,
        } : result.task;
        // The server state is the new saved baseline; locally typed fields the
        // merge above kept still count as unsaved.
        savedRef.current = result.task;
        draftRef.current = nextDraft;
        setDraft(nextDraft);
        setIssues(result.issues || []);
        setConfirm(false);
      };

      const supplementTarget = async (platform, expected) => {
        const name = String(expected || '').trim();
        if (!name || saving) return;
        setSaving('supplement:' + platform); setError(''); setNote('');
        try {
          const result = await api('supplementTarget', {
            id: draft.id, platform, expected: name, expectedRevision: draft.revision,
          });
          applyTargetResult(result, platform);
          setSupplementFor(null); setSupplementName('');
          setNote(`已给这篇草稿补充${NAME[platform]}目标账号「${name}」。只影响本篇，账号页不变；还需要核对实际登录账号后才能提交。`);
          onChanged?.();
        } catch (cause) { setError(errorText(cause)); }
        setSaving('');
      };

      const removeSupplement = async (platform) => {
        if (saving) return;
        setSaving('supplement:' + platform); setError(''); setNote('');
        try {
          const result = await api('removeTargetSupplement', {
            id: draft.id, platform, expectedRevision: draft.revision,
          });
          applyTargetResult(result, platform);
          setSupplementFor(null); setSupplementName('');
          setNote(`已撤销${NAME[platform]}的本篇补充，回到创作账号冻结的目标。`);
          onChanged?.();
        } catch (cause) { setError(errorText(cause)); }
        setSaving('');
      };

      /* Reusing an old platform copy is one explicit choice per platform. The
         detached operation reads the saved task and the old draft revisions.
         A choice is only valid against the saved baseline, so local edits clear
         it and disable the prompt until the creator saves. */
      const toggleReuse = (platform, candidate) => {
        if (saving || live) return;
        if (draft.platforms?.[platform]?.locked) return;
        const entry = (candidate.platforms || []).find(item => item.platform === platform);
        if (!entry?.available || draft.platforms?.[platform]?.enabled === false) return;
        if (formDirty) { setNote('先保存当前修改，再选择旧稿。'); return; }
        setReusePick(current => {
          const next = { ...current };
          if (next[platform]?.sourceTaskId === candidate.sourceTaskId) delete next[platform];
          else {
            next[platform] = {
              sourceTaskId: candidate.sourceTaskId,
              expectedSourceRevision: candidate.sourceRevision,
              sourceVersion: candidate.source.version,
            };
          }
          return next;
        });
      };
      const reuseSelected = async () => {
        if (saving || live) return;
        if (formDirty) { setNote('先保存当前修改，再选择旧稿。'); return; }
        // The button must never carry a platform that was hidden, disabled,
        // locked or whose old draft changed after it was selected.
        const valid = Object.entries(reusePick).filter(([platform, pick]) => {
          if (!pick?.sourceTaskId || !enabled.includes(platform)) return false;
          if (draft.platforms?.[platform]?.locked) return false;
          const candidate = (reuse || []).find(item => item.sourceTaskId === pick.sourceTaskId);
          if (!candidate || candidate.sourceRevision !== pick.expectedSourceRevision) return false;
          return (candidate.platforms || []).some(entry => entry.platform === platform && entry.available);
        });
        if (!valid.length) { setNote('所选平台已经不能沿用旧稿，请重新选择。'); return; }
        if (valid.length !== Object.keys(reusePick || {}).length) {
          setReusePick(Object.fromEntries(valid));
          setNote('已从选择里移除不能再沿用的平台，请重新确认。');
          return;
        }
        const picks = valid;
        setSaving('reuse'); setError(''); setNote('');
        const ticket = ++reuseTicketRef.current;
        const requestDraft = draftRef.current || draft;
        // Snapshot only what the merge needs; later local input is compared
        // field by field instead of being replaced by the server result.
        const snapshot = { revision: requestDraft.revision, platforms: JSON.parse(JSON.stringify(requestDraft.platforms || {})) };
        const editSeq = editSeqRef.current;
        try {
          const result = await api('reuseCopy', {
            id: draft.id, expectedRevision: requestDraft.revision,
            reuse: picks.map(([platform, pick]) => ({
              platform, sourceTaskId: pick.sourceTaskId, expectedSourceRevision: pick.expectedSourceRevision,
            })),
          });
          if (ticket !== reuseTicketRef.current) return;
          const current = draftRef.current || requestDraft;
          if (current.revision !== requestDraft.revision) {
            // Another save or reuse landed while this request was in flight.
            // Keep every local byte and let the refreshed comparison be redone.
            savedRef.current = result.task;
            setReuse(result.reuse || []);
            setLockConflicts(result.lockedConflicts || []);
            setReusePick({});
            setError('本地草稿在沿用完成前已经有了新的保存，这次沿用没有覆盖任何内容。请刷新后重新选择旧稿。');
            await query.reload();
            return;
          }
          const laterEdits = editSeq !== editSeqRef.current;
          const nextDraft = laterEdits
            ? mergeReusedPlatforms(current, snapshot, result.task, picks.map(([platform]) => platform))
            : result.task;
          savedRef.current = result.task;
          draftRef.current = nextDraft;
          setDraft(nextDraft);
          setIssues(result.issues || []);
          setLockConflicts(result.lockedConflicts || []);
          setReuse(result.reuse || []);
          setReusePick({});
          setConfirm(false);
          setNote(laterEdits
            ? '已沿用旧稿文字，同时保留沿用期间你刚输入的修改。请保存并核对；账号、开关、排期、可见性、媒体和授权都没有沿用。'
            : '已按平台沿用旧稿的文字、标签和短标题。账号选择、补充目标、平台开关、排期、可见性、视频、封面和授权都没有沿用；旧基准差异仍保留，提交前还需核对账号并确认发布。');
          onChanged?.();
        } catch (cause) { setError(errorText(cause)); }
        finally { setSaving(''); }
      };

      const adapt = async () => {
        setSaving('adapt'); setError(''); setNote('');
        try {
          const saved = await api('saveTask', { id: draft.id, task: draft, expectedRevision: draft.revision });
          savedRef.current = saved.task; draftRef.current = saved.task;
          setDraft(saved.task); setIssues(saved.issues);
          const result = await api('adaptTask', { id: draft.id });
          savedRef.current = result.task; draftRef.current = result.task;
          setDraft(result.task); setIssues(result.issues); onChanged?.();
          if (result.lockedConflicts) setLockConflicts(result.lockedConflicts);
          if (result.reuse) { setReuse(result.reuse); setReusePick({}); }
          setNote(result.source === 'model' ? '已按平台改好' : '已按规则改好（没有配置模型，或模型没答上来）');
        } catch (cause) { setError(errorText(cause)); }
        setSaving('');
      };

      const fillFolder = async () => {
        setSaving('folder'); setError('');
        try {
          const result = await api('fillFromFolder', { path: folder });
          const platforms = Object.fromEntries(ORDER.map(id => [id, { enabled: draft.platforms[id].enabled, ...result.draft.platforms[id] }]));
          patch({ ...result.draft, platforms });
          setShowFolder(false);
          setNote(result.notes?.length ? `已填充。注意：${result.notes.join(' ')}` : '已从文件夹填充，检查一下再发。');
        } catch (cause) { setError(errorText(cause)); }
        setSaving('');
      };

      const pickFolder = async () => {
        const pick = nativeDirectoryPicker();
        if (!pick) { setError('当前是网页版，不能打开本机文件夹选择器；请在下方填写文件夹绝对路径。'); return; }
        setFolderPicking(true); setError('');
        try {
          const path = await pick();
          if (path) setFolder(String(path));
        } catch (cause) { setError(errorText(cause)); }
        finally { setFolderPicking(false); }
      };

      const pickVideoPath = async () => {
        const pick = nativeFilePicker();
        if (!pick) return;
        try {
          const path = await pick('video');
          if (!path) return;
          clearVideoPreview();
          patch({ video: { name: baseName(path), path: String(path), bytes: 0 } });
        } catch (cause) { setError(errorText(cause)); }
      };

      const pickCoverPath = async (ratio) => {
        const pick = nativeFilePicker();
        if (!pick) return;
        try {
          const path = await pick('image');
          if (!path) return;
          clearCoverPreview(ratio);
          patch({ covers: { ...draft.covers, [ratio]: String(path) } });
        } catch (cause) { setError(errorText(cause)); }
      };

      const preview = async mode => {
        setSaving('preview'); setError('');
        try {
          const saved = await api('saveTask', { id: draft.id, task: draft, expectedRevision: draft.revision });
          savedRef.current = saved.task; draftRef.current = saved.task;
          setDraft(saved.task); setIssues(saved.issues);
          const plan = await api('previewTask', { id: draft.id, revision: saved.task.revision, mode });
          setConfirm(plan);
        } catch (e) { setError(errorText(e)); }
        setSaving('');
      };
      const startTask = async (approval = {}) => {
        setSaving('start'); setError('');
        try {
          await api('startTask', {
            id: draft.id, mode: confirm.mode, digest: confirm.digest, approved: true,
            resume: Object.fromEntries(confirm.items.map(item => [item.id, item.resumeSpace])),
            locks: approval.locks || {}, repost: approval.repost || {},
          });
          await query.reload(); onChanged?.();
        } catch (cause) { setError(errorText(cause)); }
        setConfirm(false); setSaving('');
      };

      /* one time for every platform: six date pickers is homework, not a decision */
      const firstSchedule = draft.platforms?.[enabled[0]]?.schedule || null;
      const sharedWhen = firstSchedule && enabled.every((platform) => {
        const schedule = draft.platforms?.[platform]?.schedule;
        return schedule && schedule.date === firstSchedule.date && schedule.time === firstSchedule.time;
      }) ? firstSchedule : null;
      const setShared = (schedule) => {
        const base = draftRef.current || draft;
        const platforms = { ...base.platforms };
        for (const platform of enabled) platforms[platform] = { ...platforms[platform], schedule, scheduleUnresolved: false };
        patch({ platforms });
      };
      const defaultWhen = () => {
        const date = new Date(Date.now() + 32 * 3600000).toISOString().slice(0, 10);
        return { date, time: '19:30', at: `${date}T19:30`, timezone: 'Asia/Shanghai', utcOffset: '+08:00' };
      };

      const platformRow = (platform) => {
        const cfg = draft.platforms?.[platform] || {};
        const blocked = cfg.enabled && draft.video?.path ? blockersFor(issues, platform) : [];
        const warns = !cfg.enabled || !draft.video?.path ? [] : issuesFor(issues, platform).filter((issue) => issue.severity === 'warn');
        const run = byPlatform[platform];
        const facts = {
          youtube: `标题 ${TITLE_MAX.youtube} 字 · 16:9 封面`,
          douyin: `标题 ${TITLE_MAX.douyin} 字 · 4:3 + 3:4 封面 · 话题 5 个`,
          bilibili: `标题 ${TITLE_MAX.bilibili} 字 · 4:3 封面 · 分区必选 · 标签 10 个`,
          wechat: '没有标题框 · 3:4 + 4:3 封面 · 短标题 10 字',
          xiaohongshu: `标题 ${TITLE_MAX.xiaohongshu} 字 · 3:4 封面`,
          kuaishou: '没有标题框 · 3:4 封面 · 描述合计 500 字 · 话题 4 个',
        }[platform];
        return h('div', {
          key: platform, className: 'ap-plat-row',
          'data-on': cfg.enabled === false ? 'false' : 'true',
          'data-blocked': blocked.length ? 'true' : 'false',
        },
        h('input', {
          className: 'ap-cb', type: 'checkbox', checked: cfg.enabled !== false,
          'aria-label': `发到${NAME[platform]}`,
          onChange: (event) => patchPlatform(platform, { enabled: event.target.checked }),
        }),
        h(PlatformMark, { platform }),
        h('div', { className: 'ap-plat-body' },
          h('strong', null, NAME[platform]),
          h('span', null, blocked.length ? blocked[0].message : facts),
          warns.length && !blocked.length ? h('span', { className: 'ap-faint' }, warns[0].message) : null),
        h('div', { className: 'ap-plat-meta' },
          run ? h(Badge, { tone: runTone(run) }, STATUS[run.status]?.label || run.status) : null,
          h('span', null, cfg.schedule ? cfg.schedule.time : '立即')));
      };

      const folderPicker = nativeDirectoryPicker();
      const filePicker = nativeFilePicker();
      const folderPathField = h('div', { className: 'ap-field' },
        h('label', null, h('span', null, '文件夹绝对路径')),
        h('input', {
          className: 'ap-input', value: folder,
          placeholder: '/Users/…/本期素材', onChange: (event) => setFolder(event.target.value),
        }));

      const folderBlock = showFolder
        ? h('div', { className: 'ap-fields', key: 'folder', style: { display: 'grid', gap: 8 } },
          h('div', { className: 'ap-picker' },
            h('div', { className: 'ap-picker-body' },
              h('b', null, folder ? baseName(folder) : '选择本期文件夹'),
              h('span', null, folder || '里面有成片、封面和 发布资料.md；只读取这些内容，不改原文件夹。')),
            h('div', { className: 'ap-row' },
              folderPicker ? h('button', {
                type: 'button', className: 'lwb-primary-button', disabled: folderPicking,
                onClick: () => void pickFolder(),
              }, folderPicking ? '正在打开…' : folder ? '更换文件夹' : '选择文件夹') : null,
              h('button', {
                type: 'button', className: 'lwb-plain-button',
                disabled: saving === 'folder' || !folder.trim(),
                onClick: () => void fillFolder(),
              }, saving === 'folder' ? '正在读…' : '读取并填充'))),
          folderPicker
            ? h('details', { className: 'ap-advanced' },
              h('summary', null, '高级：填写文件夹路径'),
              folderPathField)
            : h(React.Fragment, null,
              h('p', { className: 'ap-faint' }, '当前是网页版，不能打开本机文件夹选择器；请在下方填写文件夹绝对路径。'),
              folderPathField))
        : null;

      const videoName = draft.video?.name || baseName(draft.video?.path);
      const stepVideo = h(Step, {
        key: 'video', index: '1', title: '视频', hint: videoName ? '已选本机成片' : '拖入或选择一段成片',
        action: h('button', { type: 'button', className: 'lwb-plain-button', onClick: () => setShowFolder((value) => !value) }, showFolder ? '收起' : '从已有文件夹填充'),
      },
      folderBlock,
      h('input', { type: 'file', hidden: true, ref: videoInput, accept: '.mp4,.mov,.webm,.mkv,.m4v', onChange: e => {
        const file = e.target.files[0]; if (file) void applyFiles({ video: file }); e.target.value = '';
      } }),
      h('div', {
        className: 'ap-media', 'data-drag': dragVideo ? 'true' : 'false',
        role: 'button', tabIndex: 0,
        onKeyDown: e => { if ((e.key === 'Enter' || e.key === ' ') && !live && !saving) { e.preventDefault(); videoInput.current?.click(); } },
        onDragEnter: e => { e.preventDefault(); if (!live && !saving) setDragVideo(true); },
        onDragOver: e => e.preventDefault(),
        onDragLeave: () => setDragVideo(false),
        onDrop: e => {
          e.preventDefault(); setDragVideo(false);
          const file = e.dataTransfer.files?.[0];
          if (!live && !saving && file) void applyFiles({ video: file });
        },
        onClick: () => { if (!live && !saving) videoInput.current?.click(); },
      },
      h('div', { className: 'ap-media-thumb' },
        poster ? h('img', { src: poster, alt: '视频缩略图' })
          : movie ? h('video', { src: movie, muted: true, playsInline: true, preload: 'metadata' })
            : h('span', null, '▶')),
      h('div', { className: 'ap-media-body' },
        h('b', null, videoName || '选择或拖入视频'),
        h('span', null, videoName
          ? `${draft.video?.bytes ? mb(draft.video.bytes) + ' · ' : ''}发布时从这个文件读取，原件不改。`
          : '拖到这里，或点一下打开本机文件选择器；会复制到本机工作区。')),
      h('div', { className: 'ap-row' },
        h('button', {
          type: 'button', className: 'lwb-plain-button', disabled: Boolean(live || saving),
          onClick: e => { e.stopPropagation(); videoInput.current?.click(); },
        }, videoName ? '更换视频' : '选择视频'),
        draft.video?.path ? h('button', {
          type: 'button', className: 'lwb-plain-button', disabled: Boolean(live || saving),
          onClick: e => {
            e.stopPropagation();
            clearVideoPreview();
            patch({ video: { name: '', path: '', bytes: 0 } });
          },
        }, '移除') : null)),
      movie ? h('video', { controls: true, src: movie, style: { width: '100%', maxHeight: 280 } }) : null,
      h('details', { className: 'ap-advanced' },
        h('summary', null, '高级：直接填写本机路径'),
        h('div', { className: 'ap-field' },
          h('label', null, h('span', null, '视频文件路径')),
          h('div', { className: 'ap-row' },
            h('input', {
              className: 'ap-input', style: { flex: '1 1 320px' }, value: draft.video?.path || '',
              placeholder: '/Users/你/Movies/这期视频.mp4',
              onChange: (event) => {
                clearVideoPreview();
                const path = event.target.value;
                patch({ video: { ...draft.video, path, name: baseName(path) } });
              },
            }),
            filePicker ? h('button', {
              type: 'button', className: 'lwb-plain-button', disabled: Boolean(live || saving),
              onClick: () => void pickVideoPath(),
            }, '从本机选择') : null),
          h('span', { className: 'ap-faint' }, '支持 mp4 / mov / m4v / mkv / webm。手动填写路径时不会先复制，保存发布方案时再读取。'))));

      const stepCopy = h(Step, { key: 'copy', index: '2', title: '文案', hint: '写一次，六个平台各自适配' },
        h('div', { className: 'ap-fields' },
          h('div', { className: 'ap-field wide' },
            h('label', null,
              h('span', null, '标题'),
              h('span', { className: 'ap-count', 'data-over': charCount(draft.copy.title) > 30 ? 'true' : 'false' }, `${charCount(draft.copy.title)} 字`)),
            h('input', {
              className: 'ap-input', value: draft.copy?.title || '', placeholder: '一句话说清这条视频讲什么',
              onChange: (event) => patch({ copy: { ...draft.copy, title: event.target.value } }),
            })),
          h('div', { className: 'ap-field wide' },
            h('label', null, h('span', null, '正文'), h('span', { className: 'ap-count' }, `${charCount(draft.copy.description)} 字`)),
            h('textarea', {
              className: 'ap-textarea', value: draft.copy?.description || '', placeholder: '正文。可以直接粘贴，空行会保留成段落。',
              onChange: (event) => patch({ copy: { ...draft.copy, description: event.target.value } }),
            })),
          h('div', { className: 'ap-field' },
            h('label', null, h('span', null, '标签（逗号分隔）')),
            h(TokenInput, { value: draft.copy.tags, placeholder: 'AI, 视频, 教程', onChange: tags => patch({ copy: { ...draft.copy, tags } }) })),
          h('div', { className: 'ap-field' },
            h('label', null, '话题（空格分隔）'),
            h(TokenInput, { hashtags: true, value: draft.copy.hashtags, placeholder: '#AI #科技', onChange: hashtags => patch({ copy: { ...draft.copy, hashtags } }) }))));

      const coverRatios = ['16:9', '4:3', '3:4'];
      const stepCovers = h(Step, { key: 'covers', index: '3', title: '封面', hint: '选一张图片调整三种画幅',
        action: h('button', { className: 'lwb-plain-button', type: 'button', onClick: () => coverInput.current?.click() }, '选择图片并裁切') },
        h('input', { hidden: true, type: 'file', accept: 'image/png,image/jpeg,image/webp', ref: coverInput,
          onChange: e => { void chooseCover(e.target.files[0]); e.target.value = ''; } }),
        h('div', { className: 'ap-cover-grid' }, coverRatios.map((ratio) => {
          const path = draft.covers?.[ratio] || '';
          const derived = draft.coversDerived?.[ratio];
          return h('div', { key: ratio, className: 'ap-cover' },
            h('div', { className: 'ap-cover-thumb', style: { aspectRatio: ratio.replace(':', ' / ') } },
              coverPreviews[ratio] ? h('img', { src: coverPreviews[ratio], alt: `${ratio} 封面` })
                : h('span', null, path ? '已选' : '缺')),
            h('div', { className: 'ap-cover-meta' },
              h('strong', null, ratio),
              h('span', null, path ? baseName(path) : '还没有封面')),
            path ? h('button', {
              type: 'button', className: 'lwb-plain-button', disabled: Boolean(saving),
              onClick: () => {
                clearCoverPreview(ratio);
                patch({ covers: { ...draft.covers, [ratio]: '' } });
              },
            }, '移除') : null,
            derived ? h('span', { className: 'ap-faint' },
              `派生自 ${derived.sourceRatio} 封面 · 源 SHA-256 ${String(derived.sourceSha256 || '').slice(0, 12)}…`) : null);
        })),
        h('details', { className: 'ap-advanced' },
          h('summary', null, '高级：分别指定封面路径'),
          h('div', { className: 'ap-fields' }, coverRatios.map((ratio) => {
            const derived = draft.coversDerived?.[ratio];
            return h('div', { key: ratio, className: 'ap-field' },
              h('label', null, h('span', null, ratio)),
              h('div', { className: 'ap-row' },
                h('input', {
                  className: 'ap-input', style: { flex: '1 1 220px' }, value: draft.covers?.[ratio] || '',
                  placeholder: `/Users/…/封面-${ratio.replace(':', '比')}.png`,
                  onChange: (event) => {
                    clearCoverPreview(ratio);
                    patch({ covers: { ...draft.covers, [ratio]: event.target.value } });
                  },
                }),
                filePicker ? h('button', {
                  type: 'button', className: 'lwb-plain-button', disabled: Boolean(saving),
                  onClick: () => void pickCoverPath(ratio),
                }, '从本机选择') : null),
              derived ? h('span', { className: 'ap-faint' },
                `派生自 ${derived.sourceRatio} 封面 · 源 SHA-256 ${String(derived.sourceSha256 || '').slice(0, 12)}…`) : null);
          }))));

      const target = draft.target || null;
      // A local read-back is shown only for the destination this draft now
      // names. Switching, supplementing or revoking a target must never leave
      // the previous account's verified state on the row. An issue-only entry
      // (returned by the target operation itself) has no gate and always shows.
      const expectedOf = (platform) => {
        const supplement = String(draft.targetSupplements?.[platform]?.expected || '').trim();
        if (supplement) return supplement;
        const own = (target?.channels || []).filter(channel => channel.platform === platform);
        if (own.length === 1) return String(own[0].expected || '').trim();
        return String(draft.targetSelection?.[platform] || '').trim();
      };
      const targetChecks = { ...(query.value?.checks || {}) };
      for (const [platform, check] of Object.entries(localChecks)) {
        if (!check) continue;
        if (check.gate && String(check.gate.expected || '').trim() !== expectedOf(platform)) continue;
        targetChecks[platform] = check;
      }
      // Mirror the gateway: a failed pre-submit check is not a delivery, so the
      // correction path stays open. A real upload/rehearsal or live batch closes it.
      const deliveryAttempted = runs.some(run => run.mode === 'rehearsal' || run.possibleSubmission === true ||
        run.receipt || ['submitted', 'succeeded', 'unverified', 'scheduled', 'reviewing', 'rehearsed'].includes(run.status));
      const targetRow = (platform) => {
        if (draft.platforms?.[platform]?.enabled === false) return null;
        const channels = (target?.channels || []).filter(channel => channel.platform === platform);
        const check = targetChecks[platform] || null;
        const selected = draft.targetSelection?.[platform] || '';
        const supplement = draft.targetSupplements?.[platform] || null;
        const canSupplement = Boolean(target) && !channels.length && !deliveryAttempted && !live;
        const issue = supplement ? null : check?.issue || null;
        const gate = check?.gate && (!supplement || check.gate.expected === supplement.expected) ? check.gate : null;
        const editing = supplementFor === platform;
        return h('div', {
          key: 'target-' + platform, className: 'ap-row ap-target-row',
          'data-test': 'publish-target-' + platform, style: { justifyContent: 'space-between', gap: 10 },
        },
          h('span', null, NAME[platform]),
          channels.length > 1
            ? h('select', {
              className: 'ap-select', style: { width: 'auto', minWidth: 140, maxWidth: '100%' }, value: selected,
              'aria-label': `${NAME[platform]}发布账号`,
              disabled: Boolean(saving),
              onChange: event => void chooseTarget(platform, event.target.value),
            },
              h('option', { value: '' }, '请选择发布账号'),
              channels.map(channel => h('option', { key: channel.expected, value: channel.expected }, channel.expected)))
            : channels.length === 1
              ? h('strong', { 'data-test': 'publish-target-account-' + platform }, channels[0].expected)
              : supplement
                ? h('div', { className: 'ap-row' },
                  h('strong', { 'data-test': 'publish-target-account-' + platform }, supplement.expected),
                  h(Badge, { tone: 'ok' }, '本篇补充'))
                : h('span', { className: 'ap-error' }, '创作账号没有登记这个平台的预期账号'),
          channels.length || supplement
            ? h('button', {
              type: 'button', className: 'lwb-plain-button',
              disabled: Boolean(saving || (channels.length > 1 && !selected)),
              onClick: () => void checkTarget(platform),
            }, saving === 'check:' + platform ? '正在读取…' : '核对当前账号')
            : null,
          supplement
            ? h('button', {
              type: 'button', className: 'lwb-plain-button',
              disabled: Boolean(saving || deliveryAttempted || live),
              onClick: () => void removeSupplement(platform),
            }, saving === 'supplement:' + platform ? '正在撤销…' : '撤销补充')
            : canSupplement
              ? h('button', {
                type: 'button', className: 'lwb-plain-button', disabled: Boolean(saving),
                onClick: () => { setSupplementFor(platform); setSupplementName(''); setError(''); },
              }, editing ? '收起' : '补充本次目标')
              : null,
          issue
            ? h('span', { className: 'ap-error', style: { flex: '1 1 240px' } }, check.issue.message)
            : check?.gate && gate === check.gate
              ? h('span', { className: gate.ok ? 'ap-faint' : 'ap-error', style: { flex: '1 1 240px' } }, check.gate.label)
              : supplement
                ? h('span', { className: 'ap-faint', style: { flex: '1 1 240px' } }, '补充后还需要核对当前登录账号。')
                : null,
          !channels.length && !supplement && !canSupplement
            ? h('span', { className: 'ap-faint', style: { flex: '1 1 240px' } },
              live
                ? '这篇草稿正在发布或预演，结束前不能改目标账号。'
                : '这篇草稿已经有发布或预演记录，不能再改目标账号；如需换账号，请新建一篇草稿。')
            : null,
          supplement && (deliveryAttempted || live)
            ? h('span', { className: 'ap-faint', style: { flex: '1 1 240px' } },
              live ? '正在发布，结束前不能撤销补充。' : '这篇草稿已经投递或预演，补充目标不能再撤销。')
            : null,
          editing ? h('div', {
            className: 'ap-note', 'data-test': 'publish-target-supplement-' + platform,
            style: { display: 'grid', gap: 8, flex: '1 1 100%' },
          },
            h('strong', null, `补充${NAME[platform]}本次目标`),
            h('span', null,
              `只对这篇草稿生效：创作账号「${target?.creator?.name || target?.creator?.id || '未命名'}」的冻结目标保持不变，账号页和以后的作品都不受影响。`),
            h('span', null,
              `补充后，预检、提交前核对和平台驱动都会按「${supplementName.trim() || '你填写的账号'}」核对实际登录账号；不会自动探测、上传或提交。撤销补充可以回到冻结目标。`),
            h('div', { className: 'ap-row' },
              h('input', {
                className: 'ap-input', style: { flex: '1 1 220px' }, value: supplementName,
                placeholder: '填写这次要发布到的平台账号名',
                'aria-label': `${NAME[platform]}补充目标账号`,
                onChange: event => setSupplementName(event.target.value),
              }),
              h('button', {
                type: 'button', className: 'lwb-primary-button',
                disabled: Boolean(saving) || !supplementName.trim(),
                onClick: () => void supplementTarget(platform, supplementName),
              }, saving === 'supplement:' + platform ? '正在补充…' : '确认补充'),
              h('button', {
                type: 'button', className: 'lwb-plain-button', disabled: Boolean(saving),
                onClick: () => { setSupplementFor(null); setSupplementName(''); },
              }, '取消')),
            h('span', { className: 'ap-faint' }, '这是一次单独确认；补充后需要重新核对方案，旧确认不会沿用。'))
            : null);
      };
      const targetBlock = target
        ? h('div', { className: 'ap-note', 'data-test': 'publish-target', style: { display: 'grid', gap: 8 } },
          h('div', { className: 'ap-row', style: { justifyContent: 'space-between' } },
            h('strong', null, '创作账号 · ' + (target.creator?.name || target.creator?.id || '未命名')),
            target.source
              ? h('span', { className: 'ap-faint' }, `来源版本 v${target.source.version}`)
              : null),
          h('span', { className: 'ap-faint' },
            '平台预期账号来自这篇作品的创作账号；在这里核对和选择，不会改动账号页，也不会切换当前登录账号。'),
          h('span', { className: 'ap-faint' },
            '缺预期账号的平台可以只给这篇草稿补充本次目标；补充不改账号页，也不会自动上传或提交。'),
          ...enabled.map(targetRow).filter(Boolean))
        : h('p', { className: 'ap-faint', 'data-test': 'publish-target-legacy' },
          '这条旧草稿没有创作账号目标，沿用账号页的预期账号。');

      const reuseText = (value) => Array.isArray(value) ? listToText(value) : String(value || '');
      const reuseRows = (reuse || []).flatMap(candidate => (candidate.platforms || [])
        .filter(entry => enabled.includes(entry.platform))
        .map(entry => ({ candidate, entry })));
      const reusePickable = (platform, candidate) => {
        const entry = (candidate.platforms || []).find(item => item.platform === platform);
        return Boolean(
          !formDirty && entry?.available &&
          reusePick?.[platform]?.sourceTaskId === candidate.sourceTaskId &&
          reusePick?.[platform]?.expectedSourceRevision === candidate.sourceRevision &&
          draft.platforms?.[platform]?.locked !== true &&
          draft.platforms?.[platform]?.enabled !== false);
      };
      const reuseSelectedCount = reuseRows.filter(({ candidate, entry }) => reusePickable(entry.platform, candidate)).length;
      const reuseWorkTitle = draft.copy?.title || '当前草稿';
      const reuseBlock = reuseRows.length
        ? h('div', {
          className: 'ap-note', 'data-test': 'publish-reuse-copy',
          'data-unsaved': formDirty ? 'true' : 'false', style: { display: 'grid', gap: 8 },
        },
          h('strong', null, '沿用同一作品的旧版平台文字'),
          h('span', { className: formDirty ? 'ap-error' : 'ap-faint', 'data-test': 'publish-reuse-unsaved' },
            formDirty
              ? '这篇草稿有还没保存的修改。先保存当前修改，再选择旧稿，避免覆盖你刚改的平台文字、开关或排期。'
              : '只读对照：同一作品、同一创作账号的旧版成片。默认不沿用。只替换所选平台的标题、正文、标签和短标题；账号、平台开关、发布时间、可见性、视频、封面和授权都不变。沿用后仍要核对平台账号和发布设置。'),
          ...reuseRows.map(({ candidate, entry }) => {
            const localLocked = draft.platforms?.[entry.platform]?.locked === true;
            const checked = reusePickable(entry.platform, candidate);
            const unavailableReason = localLocked
              ? '这个平台已经手动改过并锁定，不会覆盖；请先保存并按需解锁，再决定是否沿用旧稿。'
              : entry.reason;
            const available = entry.available && !localLocked && !formDirty;
            return h('details', {
              key: candidate.sourceTaskId + ':' + entry.platform, className: 'ap-step',
              'data-test': 'publish-reuse-copy-' + entry.platform,
            },
              h('summary', { style: { cursor: 'pointer', overflowWrap: 'anywhere' } },
                `${NAME[entry.platform]} · 旧稿 v${candidate.source.version} · ${entry.locked.title || entry.locked.shortTitle || '已锁定文字'}`),
              h('span', { className: 'ap-faint' },
                `作品「${reuseWorkTitle}」 · 旧稿版本 v${candidate.source.version}${candidate.updatedAt ? ' · 更新 ' + fmt(candidate.updatedAt) : ''}`),
              ...entry.changes.map(change => h('div', {
                key: change.field, 'data-test': 'publish-reuse-change-' + change.field,
                style: { display: 'grid', gap: 2 },
              },
                h('div', { className: 'ap-row', style: { justifyContent: 'space-between' } },
                  h('strong', null, change.label),
                  change.changed ? h('span', { className: 'ap-error' }, '与当前平台稿不同') : h('span', { className: 'ap-faint' }, '与当前一致')),
                h('div', { className: 'ap-faint', style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, '旧稿：' + reuseText(change.after)),
                h('div', { className: 'ap-faint', style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, '当前：' + reuseText(change.before)))),
              h('label', { className: 'ap-row' },
                h('input', {
                  type: 'checkbox', checked, disabled: !available || Boolean(saving || live),
                  onChange: () => toggleReuse(entry.platform, candidate),
                }),
                available
                  ? '沿用这个平台的旧版文字'
                  : (formDirty && entry.available && !localLocked ? '先保存当前修改，再选择旧稿' : (unavailableReason || '不能沿用'))),
              !available
                ? h('span', { className: formDirty && entry.available && !localLocked ? 'ap-faint' : 'ap-error' },
                  formDirty && entry.available && !localLocked ? '先保存当前修改，再选择旧稿。' : (unavailableReason || '不能沿用'))
                : null);
          }),
          h('div', { className: 'ap-row' },
            h('button', {
              type: 'button', className: 'lwb-primary-button',
              disabled: !reuseSelectedCount || Boolean(saving || live || formDirty),
              onClick: () => void reuseSelected(),
            }, saving === 'reuse' ? '正在沿用…' : `确认沿用所选平台（${reuseSelectedCount}）`),
            h('span', { className: 'ap-faint' }, '这是一次单独确认；不会上传、提交或改写旧稿。沿用后仍需核对平台账号和发布设置。')))
        : null;

      const stepPlatforms = h(Step, {
        key: 'platforms', index: '4', title: '平台与时间', hint: target ? '目标来自创作账号' : `${enabled.length} 个平台`,
        action: h('button', { type: 'button', className: 'lwb-primary-button', disabled: saving === 'adapt', onClick: () => void adapt() }, saving === 'adapt' ? '正在适配…' : '按平台适配'),
      },
      targetBlock,
      h('div', { className: 'ap-plats' }, ORDER.map((platform) => platformRow(platform))),
      h('div', { className: 'ap-fields' },
        h('div', { className: 'ap-field wide' },
          h('label', null, h('span', null, '发布时间'), h('span', { className: 'ap-count' }, sharedWhen ? `${sharedWhen.date} ${sharedWhen.time}` : enabled.some(id => draft.platforms[id].schedule) ? '平台分别设置' : '立即')),
          h('div', { className: 'ap-row' },
            h('button', {
              type: 'button', className: sharedWhen ? 'lwb-plain-button' : 'lwb-primary-button',
              onClick: () => setShared(null),
            }, '立即发布'),
            h('button', {
              type: 'button', className: sharedWhen ? 'lwb-primary-button' : 'lwb-plain-button',
              onClick: () => setShared(defaultWhen()),
            }, '定时发布'),
            sharedWhen ? h('input', {
              className: 'ap-input', style: { width: 150 }, type: 'date', value: sharedWhen.date,
              onChange: (event) => setShared({ ...sharedWhen, date: event.target.value, at: `${event.target.value}T${sharedWhen.time}` }),
            }) : null,
            sharedWhen ? h('input', {
              className: 'ap-input', style: { width: 110 }, type: 'time', value: sharedWhen.time,
              onChange: (event) => setShared({ ...sharedWhen, time: event.target.value, at: `${sharedWhen.date}T${event.target.value}` }),
            }) : null),
          h('span', { className: 'ap-faint' }, '一次设好，套用到所有勾选的平台；各平台窗口不同，越界会被拦下。'))),
      h('details', { className: 'ap-plats' },
        h('summary', { className: 'ap-faint', style: { cursor: 'pointer' } }, '各平台单独设时间'),
        h('div', { className: 'ap-fields', style: { marginTop: 8 } }, ORDER.filter((platform) => draft.platforms?.[platform]?.enabled !== false).map((platform) => {
          const schedule = draft.platforms?.[platform]?.schedule || null;
          const setSchedule = (date, time) => {
            patchPlatform(platform, { schedule: date || time ? { at: `${date}T${time}`, date, time, timezone: 'Asia/Shanghai', utcOffset: '+08:00' } : null, scheduleUnresolved: false });
          };
          return h('div', { key: `at-${platform}`, className: 'ap-field' },
            h('label', null, h('span', null, `${NAME[platform]} 时间`), h('span', { className: 'ap-count' }, schedule ? '定时' : '立即')),
            h('div', { className: 'ap-row' },
              h('input', {
                className: 'ap-input', style: { width: 150 }, type: 'date', value: schedule?.date || '',
                onChange: (event) => setSchedule(event.target.value, schedule?.time || '19:30'),
              }),
              h('input', {
                className: 'ap-input', style: { width: 110 }, type: 'time', value: schedule?.time || '',
                onChange: (event) => setSchedule(schedule?.date || '', event.target.value),
              })));
        }))));

      /* The final-copy section is readable before re-adaptation whenever there
         is something truthful to show: a locked platform copy or an old draft
         to compare. It never stands in for adaptation — the footer still asks
         for "按平台适配" and confirmation still requires a fresh plan. */
      const adapted = Boolean(draft.adapt?.at);
      const hasLockedCopy = enabled.some(platform => draft.platforms?.[platform]?.locked === true);
      const hasPreferences = hasPreferenceRows(draft, enabled);
      const showFinalCopy = enabled.length > 0 && (adapted || hasLockedCopy || reuseRows.length > 0 || hasPreferences);
      /* The frozen writing preferences belong to the platform draft they were
         resolved for. They are shown here as references only: they never claim
         the copy was changed, and they do not stand in for the platform copy,
         the account, the schedule or any confirmation. */
      const preferenceBlock = (platform) => {
        const rows = preferenceRows(draft.preferences, platform);
        if (!rows.length) {
          // A draft may enable a platform the work target never named. Say so
          // instead of borrowing another platform's preferences or silently
          // showing nothing.
          if (!draft.preferences || !Object.keys(draft.preferences.platforms || {}).length) return null;
          return h('p', {
            className: 'ap-faint', 'data-test': 'publish-preferences-empty-' + platform, style: { marginTop: 8 },
          }, '这个平台没有随稿偏好快照：作品目标里没有这个平台，或当时没有可用的偏好；不会按其他平台推断。');
        }
        const series = String(draft.preferences?.series || '').trim();
        const account = String(draft.preferences?.account?.name || '').trim();
        return h('div', {
          className: 'ap-note', 'data-test': 'publish-preferences-' + platform,
          style: { display: 'grid', gap: 6, marginTop: 8 },
        },
          h('strong', null, '随稿冻结的写稿偏好（仅供参考）'),
          h('span', { className: 'ap-faint' },
            '按这篇作品的归属、系列和交接时的设置解析，每项标出来源；没有依据的内容不会补写。'),
          h('span', { className: 'ap-faint', 'data-test': 'publish-preferences-context-' + platform },
            `本次按${NAME[platform]}解析` + (series ? ` · 系列「${series}」` : ' · 系列未设置') +
            (account ? ` · 创作账号「${account}」` : '')),
          ...rows.map(row => h('div', {
            key: row.key, className: 'ap-row', style: { justifyContent: 'space-between', gap: 10 },
          },
            h('span', null, row.label),
            h('span', { className: 'ap-faint', style: { textAlign: 'right', overflowWrap: 'anywhere' } },
              `${row.value} · 来源：${row.source}`))),
          h('span', { className: 'ap-faint' },
            '这些偏好不是平台专稿，也不代表本稿已经改过：这次实际发到哪个平台和账号、什么时间，仍以本页的开关、账号、排期和「已锁定」文字为准。'));
      };
      const stepDiff = showFinalCopy
        ? h(Step, {
          key: 'diff', index: '5',
          title: adapted ? '平台最终稿'
            : hasLockedCopy ? '已锁定专稿与旧稿对照'
              : hasPreferences ? '随稿写稿偏好与平台文字' : '旧版平台文字对照',
          hint: adapted ? '手动改过的专稿会锁定，重新适配时保留'
            : hasPreferences ? '还没适配：偏好仅供写稿参考，不代表已改动本稿'
              : '还没重新适配：这里不表示已按当前底稿完成适配',
          testId: 'publish-final-copy', adapted,
        },
          !adapted && h('p', { className: 'ap-note', 'data-test': 'publish-final-copy-stale' },
            '还没重新适配：下面可能显示随稿偏好、已锁定的平台专稿和旧稿对照，不代表已按当前底稿生成最终稿。可以先查看、沿用旧稿或解锁，准备好后再点「按平台适配」并核对发布方案。'),
          hasPreferences && h('p', { className: 'ap-note', 'data-test': 'publish-preferences-note' },
            '写稿偏好按平台显示在下面，是交接时冻结的参考，不是授权：不会改变账号、排期、可见性、视频、封面、锁定专稿或确认，也不会发给模型。'),
          reuseBlock,
          enabled.map(platform => {
            const cfg = draft.platforms[platform];
            const details = {
              youtube: { playlist: '播放列表' }, bilibili: { zone: '分区', season: '合集', goods: '商品' },
              wechat: { shortTitle: '短标题', album: '合集', linkCourse: '课程' },
              kuaishou: { collection: '合集', declaration: '作者声明' },
            }[platform] || { collection: '合集' };
            const input = (key, label, value, multiline = false) => h('label', { key, className: 'ap-field' }, label,
              h(multiline ? 'textarea' : 'input', { className: multiline ? 'ap-textarea' : 'ap-input', value: value || '',
                onChange: e => patchPlatform(platform, { [key]: e.target.value, locked: true }) }));
            const tags = platform === 'bilibili' ? 'tags' : 'hashtags';
            const conflict = lockConflicts.find(item => item.platform === platform) || null;
            const preferenceCount = preferenceRows(draft.preferences, platform).length;
            return h('details', { className: 'ap-step', key: platform },
              h('summary', { style: { cursor: 'pointer' } }, NAME[platform] + ' · ' + (cfg.title || cfg.shortTitle || draft.copy.title) + (cfg.locked ? ' · 已锁定' : '') + (conflict ? ' · 旧基准有差异' : '') + (preferenceCount ? ` · 写稿偏好 ${preferenceCount} 项` : '')),
              preferenceBlock(platform),
              h('p', { className: 'ap-faint' }, draft.adapt?.notes?.[platform]?.join(' · ')),
              conflict ? h('p', { className: 'ap-error' }, `${conflict.summary}发布前需要明确核对保留这份专稿，或解锁后重新适配；普通保存和只改一个字段都不会清除这个差异。`) : null,
              TITLE_MAX[platform] && input('title', '标题', cfg.title),
              input('description', '正文', cfg.description, true),
              platform !== 'youtube' && h('label', { className: 'ap-field' }, tags === 'tags' ? '标签' : '话题',
                h(TokenInput, { value: cfg[tags], hashtags: tags === 'hashtags', onChange: value => patchPlatform(platform, { [tags]: value, locked: true }) })),
              h('div', { className: 'ap-fields' }, Object.entries(details).map(([key,label]) => input(key,label,cfg[key]))),
              ['wechat','xiaohongshu'].includes(platform) && h('label', { className: 'ap-row' },
                h('input', { type: 'checkbox', checked: Boolean(cfg.declareOriginal), onChange: e => patchPlatform(platform, { declareOriginal: e.target.checked }) }),
                '我拥有原创权利，同意对应平台的原创声明条款'),
              cfg.locked && h('button', { type: 'button', className: 'lwb-plain-button', onClick: () => patchPlatform(platform, { locked: false }) }, '解锁，下次适配使用基础文案'));
          })) : null;

      const stepRuns = (live || runs.length > 0)
        ? h(Step, {
          key: 'runs', index: null, title: '这次发布', hint: live ? '正在发，别关工作台' : '每个平台请以实际回执为准',
          action: (recheckable.length || hasReceiptIndex) ? h('div', { className: 'ap-row' },
            hasReceiptIndex ? h('button', { type: 'button', className: 'lwb-plain-button', onClick: () => void downloadReceiptIndex() }, '导出回执台账') : null,
            recheckable.length ? h('button', { type: 'button', className: 'lwb-plain-button', disabled: recheckingPending, onClick: () => void recheckPending() },
              recheckingPending ? '正在复查…' : `复查待核实（${recheckable.length}）`) : null) : null,
        },
          h('div', { style: { display: 'grid', gap: 8 } }, runs.map((run) => h('div', { key: run.id, className: 'ap-card', 'data-tone': runTone(run) },
            h(PlatformMark, { platform: run.platform }),
            h('div', { className: 'ap-main' },
              h('div', { className: 'ap-title' },
                h('strong', null, NAME[run.platform]),
                h(Badge, { tone: runTone(run) }, STATUS[run.status]?.label || run.status)),
              h('div', { className: 'ap-sub' }, runLine(run))),
            h('div', { className: 'ap-side' },
              h('button', { type: 'button', className: 'lwb-plain-button', onClick: () => setViewRun(run.id) }, '查看回执'),
              ACTIVE.has(run.status) ? h('button', {
                type: 'button', className: 'lwb-plain-button',
                onClick: async () => { await api('cancelTask', { id: draft.id }).catch(() => {}); await query.reload(); },
              }, '停止整批') : null)))))
        : null;

      const footer = h('div', { className: 'ap-foot', key: 'foot' },
        h('div', { className: 'ap-muted' },
          draft.video?.path && blocking.length ? `${blocking.length} 项没解决` : `${enabled.length} 个平台已选择`,
          draft.adapt?.at ? ` · 适配于 ${fmt(draft.adapt.at)}` : ' · 还没适配'),
        h('div', { className: 'ap-row' },
          h('button', { type: 'button', className: 'lwb-plain-button', disabled: Boolean(saving), onClick: () => void save() }, '保存'),
          enabled.length > 0 && enabled.every(id => !['youtube','douyin'].includes(id)) &&
            h('button', { type: 'button', className: 'lwb-plain-button', disabled: Boolean(saving || live || !draft.adapt?.at), onClick: () => void preview('rehearsal') }, '上传预演'),
          h('button', {
            type: 'button', className: 'lwb-primary-button',
            disabled: Boolean(saving || live) || enabled.length === 0,
            onClick: () => draft.adapt?.at ? void preview('now') : void adapt(),
          }, live ? '执行中…' : draft.adapt?.at ? '核对发布方案' : '按平台适配')));

      return h('div', { className: 'ap-root' },
        h(Intro, {
          eyebrow: '多平台自动发布',
          title: draft.copy?.title || '发布一条视频',
          hint: draft.video?.name
            ? `${draft.video.name}${draft.video.bytes ? ` · ${mb(draft.video.bytes)}` : ''} · 更新 ${fmt(draft.updatedAt)}`
            : '还没有选视频',
          actions: [
            h('button', { key: 'back', type: 'button', className: 'lwb-plain-button', onClick: () => {
              if (formDirty) { setLeaveConfirm(true); return; }
              onBack();
            } }, '返回列表'),
            h('button', { key: 'save', type: 'button', className: 'lwb-plain-button', disabled: Boolean(saving), onClick: () => void save() }, saving === 'save' ? '保存中…' : '保存'),
          ],
        }),
        error ? h('p', { className: 'ap-error' }, error) : null,
        note ? h('p', { className: 'ap-note' }, note) : null,
        draft.video?.path && blocking.length ? h('p', { className: 'ap-error' }, `还有 ${blocking.length} 项没解决，最快的一个：${blocking[0].message}`) : null,
        draft.instruction && h('p', { className: 'ap-note' }, '原始要求 · ' + draft.instruction + '。请逐项核对平台和时间，未识别的要求需手动设置。'),
        batchNotice ? h('p', { className: 'ap-error', role: 'status' }, batchNotice) : null,
        (draft.intake?.unresolved || []).length ? h('div', { className: 'ap-error', role: 'status' },
          h('strong', null, '这条指令还有没确定的地方：'),
          h('ul', { style: { margin: '6px 0 0', paddingLeft: 20 } },
            draft.intake.unresolved.map((item, index) => h('li', { key: index }, item.message)))) : null,
        (draft.intake?.notes || []).length ? h('p', { className: 'ap-faint' }, '解析说明 · ' + draft.intake.notes.join(' · ')) : null,
        h('fieldset', { disabled: Boolean(saving || live), style: { display: 'grid', gap: 16, minWidth: 0, margin: 0, padding: 0, border: 0 } },
          stepVideo, stepCopy, stepCovers, stepPlatforms, stepDiff),
        editingCover && h(CoverEditor, { image: editingCover, onApply: applyFiles, onCancel: () => setEditingCover(null) }),
        progress && h('p', { className: 'ap-note', role: 'status' }, progress),
        stepRuns,
        footer,
        confirm ? h(ConfirmPanel, { draft, plan: confirm, busy: Boolean(saving), onClose: () => setConfirm(false), onStart: (approval) => void startTask(approval) }) : null,
        viewRun ? h(RunPanel, { runId: viewRun, onClose: () => setViewRun(null), onChanged: () => { void query.reload(); } }) : null,
        leaveConfirm ? h(Panel, {
          title: '还有没保存的修改',
          hint: '返回列表会丢掉这些修改',
          onClose: () => setLeaveConfirm(false),
          footer: [
            h('button', { key: 'stay', type: 'button', className: 'lwb-primary-button', onClick: () => setLeaveConfirm(false) }, '继续编辑'),
            h('button', {
              key: 'leave', type: 'button', className: 'lwb-plain-button', 'data-test': 'publish-leave-confirm',
              onClick: () => { setLeaveConfirm(false); onBack(); },
            }, '放弃修改并返回列表'),
          ],
        },
          h('p', { className: 'ap-note' }, '平台文字、开关、时间、可见性或封面设置还没保存。返回列表会丢掉这些修改；已经保存的草稿、锁定专稿、回执和发布记录会保留。'),
          h('p', { className: 'ap-faint' }, '想保留这些修改，点「继续编辑」，再点「保存」。')) : null);
    }
    function ConfirmPanel({ draft, plan, busy, onClose, onStart }) {
      const [approved, setApproved] = React.useState(false);
      const [repostAck, setRepostAck] = React.useState({});
      const [lockAck, setLockAck] = React.useState({});
      const [reason, setReason] = React.useState('');
      const rehearsal = plan.mode === 'rehearsal';
      const identityBlocked = plan.items.some(item => !item.identity?.ok);
      const verifyBlocked = plan.items.some(item => (item.prior || []).some(prior => prior.requiresVerification));
      const needsRepost = plan.items.filter(item => (item.prior || []).some(prior => prior.blocks && !prior.requiresVerification));
      const allRepost = needsRepost.every(item => repostAck[item.id]);
      const allLock = plan.items.every(item => !item.lockedConflict || lockAck[item.id]);
      const ready = approved && !identityBlocked && !verifyBlocked && allLock &&
        (needsRepost.length === 0 || (allRepost && Boolean(reason.trim())));
      const submit = () => {
        const locks = Object.fromEntries(plan.items.filter(item => item.lockedConflict && lockAck[item.id])
          .map(item => [item.id, item.lockedConflict.digest]));
        const repost = Object.fromEntries(plan.items.filter(item => repostAck[item.id])
          .map(item => [item.id, {
            confirmed: true, reason: reason.trim() || '确认再发一次',
            priorRunIds: (item.prior || []).filter(prior => prior.blocks).map(prior => prior.runId),
          }]));
        onStart({ locks, repost });
      };
      const short = (value) => {
        const text = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
        return text.length > 100 ? text.slice(0, 100) + '…' : (text || '—');
      };
      return h(Panel, {
        title: rehearsal ? '核对预演内容' : '核对实际发布方案',
        hint: draft.video.path,
        onClose,
        footer: [
          h('div', { key: 'h', style: { flex: '1 1 320px', display: 'grid', gap: 6 } },
            needsRepost.length > 0 ? h('input', {
              className: 'ap-input', value: reason, maxLength: 200,
              placeholder: '为什么还要再发一次？（必填，例如：修正版重发）',
              'aria-label': '再发一次的原因', onChange: e => setReason(e.target.value),
            }) : null,
            h('label', { className: 'ap-row' },
              h('input', { type: 'checkbox', checked: approved, disabled: identityBlocked || verifyBlocked, onChange: e => setApproved(e.target.checked) }),
              rehearsal ? '我已核对以上实际账号、平台稿、时间和封面，同意上传预演（不会提交）' :
                '我已核对以上实际账号、平台稿、时间和封面，同意按以上方案提交')),
          h('button', { key: 'go', type: 'button', className: 'lwb-primary-button', disabled: busy || !ready, onClick: submit },
            rehearsal ? '确认上传预演' : '确认提交 ' + plan.items.length + ' 个平台'),
        ],
      },
      identityBlocked ? h('p', { className: 'ap-error' },
        plan.target
          ? '有平台的发布账号还没核实，或当前登录账号与作品目标不一致。请关闭本页，在「平台与时间」里选择/核对这篇作品的发布账号，再回来重新核对方案。浏览器身份不能代替平台账号。'
          : '有平台账号还没核实：请关闭本页，到「账号」填写预期账号并点「核对当前账号」，再回来重新核对方案。浏览器身份不能代替平台账号。') : null,
      verifyBlocked ? h('p', { className: 'ap-error' },
        '有以前进入提交阶段但还没核实的记录。请先在下方「这次发布」打开回执，核实并更新，不要直接重发。') : null,
      h('p', { className: 'ap-note' }, '目标时间不是平台排期，提交成功也不等于已经公开。提交后以平台回读或人工核实的回执为准。预演也会真实上传，可能产生草稿。'),
      plan.target ? h('p', { className: 'ap-note', 'data-test': 'confirm-target' },
        `创作账号：${plan.target.creator?.name || plan.target.creator?.id || '未命名'}。下面每个平台只使用这份作品冻住的目标账号；未核实或与所选不符时不能提交。`) : null,
      plan.target && Object.keys(plan.target.supplements || {}).length
        ? h('p', { className: 'ap-note', 'data-test': 'confirm-target-supplements' },
          '本篇补充目标：' + Object.entries(plan.target.supplements)
            .map(([platform, entry]) => `${NAME[platform]}「${entry.expected}」`).join('、') +
          '。只对这篇草稿生效，账号页没有被改写；提交前仍会按这些账号核对。') : null,
      plan.items.map(item => {
        const { id, config, title, profile, body, visibility, covers, resumeSpace, identity, plannedFor, target } = item;
        return h('article', { className: 'ap-step', key: id },
          h('strong', null, [NAME[id], '浏览器身份 ' + profile, visibility, resumeSpace && '继续原上传窗口'].filter(Boolean).join(' · ')),
          target?.expected ? h('span', { className: 'ap-faint', 'data-test': 'confirm-target-account-' + id }, '作品目标账号：' + target.expected + (target.supplemented ? '（本篇补充）' : '')) : null,
          h('div', { className: 'ap-row' },
            h(Badge, { tone: identity?.ok ? 'ok' : 'bad' }, identity?.label || '账号尚未核实'),
            identity?.ok ? h('span', { className: 'ap-faint' }, '实际账号：' + (identity.actual || identity.expected || '—') +
              (identity.checkedAt ? ' · 检测于 ' + fmt(identity.checkedAt) : '')) : null),
          !identity?.ok ? h('p', { className: 'ap-error' }, identity?.reason || '平台账号尚未核实，不能提交。') : null,
          identity?.ok ? h('div', { className: 'ap-faint' }, '核实依据：' + (identity.evidence === 'manual' ? '人工在平台页核对' : '平台页面读回') +
            (identity.checkedAt ? ' · ' + fmt(identity.checkedAt) : '')) : null,
          h('div', { className: 'ap-muted' }, plannedFor
            ? '目标时间 ' + plannedFor.replace('T', ' ') + ' · ' + (config.schedule?.timezone || '本机时区') + '（未确认前不是平台排期）'
            : '立即提交（以平台回读为准）'),
          (item.prior || []).map(prior => h('div', { key: prior.runId, className: 'ap-note' },
            h('p', { style: { margin: '0 0 6px' } }, prior.reason),
            prior.overrideable ? h('label', { className: 'ap-row' },
              h('input', { type: 'checkbox', checked: Boolean(repostAck[id]), onChange: e => setRepostAck({ ...repostAck, [id]: e.target.checked }) }),
              '已知晓这条旧记录，本次仍然要再发一次') : null)),
          item.lockedConflict ? h('div', { className: 'ap-error' },
            h('p', { style: { margin: '0 0 6px' } }, item.lockedConflict.summary),
            item.lockedConflict.changed.map(change => h('div', { key: change.field, className: 'ap-faint' },
              change.label + '：' + short(change.before) + ' → ' + short(change.after))),
            h('label', { className: 'ap-row' },
              h('input', { type: 'checkbox', checked: Boolean(lockAck[id]), onChange: e => setLockAck({ ...lockAck, [id]: e.target.checked }) }),
              '我已看过差异，保留这个平台的锁定专稿')) : null,
          id !== 'wechat' && h('b', null, title),
          h('div', { style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, body),
          h('span', null, (id === 'bilibili' ? config.tags : id === 'youtube' ? [] : config.hashtags)?.join(' ')),
          h('div', { className: 'ap-muted' }, [config.channelUrl, config.playlist, config.zone, config.season, config.collection, config.album, config.shortTitle,
            config.goods && '商品 ' + (config.goods.name || config.goods), config.linkCourse && '课程 ' + config.linkCourse,
            config.declaration, config.declareOriginal && '同意原创条款并声明原创', id === 'youtube' && '非儿童内容'].filter(Boolean).join(' · ')),
          ...covers.map(([path]) => h('small', { key: path, style: { overflowWrap: 'anywhere' } }, path)));
      }));
    }

    /* --------------------------------------------------------------- Run view */

    function RunPanel({ runId, onClose, onChanged }) {
      const query = useQuery('run', { id: runId }, runId);
      const [error, setError] = React.useState('');
      const [editing, setEditing] = React.useState(false);
      const [savingReceipt, setSavingReceipt] = React.useState(false);
      const [rechecking, setRechecking] = React.useState(false);
      const [form, setForm] = React.useState({ state: 'published', note: '', url: '', workId: '', scheduledFor: '', confirmed: false });
      const view = query.value;
      const run = view?.run;
      if (query.error) return h(Panel, { title: '发布进程', onClose }, h('p', { className: 'ap-error' }, query.error));
      if (!run) return h(Panel, { title: '发布进程', onClose }, h('p', { className: 'ap-muted' }, '读取中…'));
      const receipt = run.receiptView || run.receipt || null;
      const extras = receipt?.extras || run.extras || [];
      const identity = run.authorization?.identity || null;
      const manageUrl = receipt?.manageUrl || receipt?.url || run.result?.manageUrl || run.result?.url || null;
      const title = `${NAME[run.platform]} · ${receipt?.label || STATUS[run.status]?.label || run.status}`;
      const tone = receipt?.tone || runTone(run);
      const detail = receipt?.detail || run.failure?.message || runLine(run);
      const canEditReceipt = !ACTIVE.has(run.status) && Boolean(receipt);
      const canRecheck = !ACTIVE.has(run.status) && ['bilibili', 'douyin', 'kuaishou', 'xiaohongshu', 'wechat', 'youtube'].includes(run.platform) && receipt?.canVerify === true &&
        ['unverified', 'submitted', 'reviewing', 'scheduled'].includes(receipt?.state);
      const setField = (key, value) => setForm({ ...form, [key]: value });
      const saveReceipt = async () => {
        setSavingReceipt(true); setError('');
        try {
          const payload = {
            runId: run.id, state: form.state, note: form.note.trim(),
            ...(form.url.trim() ? { url: form.url.trim() } : {}),
            ...(form.workId.trim() ? { workId: form.workId.trim() } : {}),
            ...(form.scheduledFor.trim() ? { scheduledFor: form.scheduledFor.trim() } : {}),
            ...(form.state === 'not_found' ? { confirmed: form.confirmed === true } : {}),
          };
          await api('recordReceipt', payload);
          setEditing(false); setForm({ ...form, note: '', url: '', workId: '', scheduledFor: '', confirmed: false });
          await query.reload(); onChanged?.();
        } catch (cause) { setError(errorText(cause)); }
        setSavingReceipt(false);
      };
      const recheckReceipt = async () => {
        setRechecking(true); setError('');
        try {
          await api('recheckReceipt', { runId: run.id });
          await query.reload(); onChanged?.();
        } catch (cause) { setError(errorText(cause)); }
        setRechecking(false);
      };
      const lines = (view.log || []).map((event) => {
        if (event.type === 'stage') return `STAGE ${event.name}`;
        if (event.type === 'failed') return `FAILED_AT ${event.message}`;
        if (event.type === 'done') return `DONE ${JSON.stringify(event.data)}`;
        if (event.type === 'space') return `SPACE ${event.spaceId}`;
        return event.text || event.message || JSON.stringify(event);
      });
      const receiptEditor = editing ? h('div', { className: 'ap-step' },
        h('h3', { style: { margin: 0, fontSize: 15 } }, '更新平台回执'),
        h('p', { className: 'ap-faint', style: { margin: 0 } }, '这里填的是你在平台创作者后台实际看到的状态；它不会重新提交作品。文字和截图仍保留在原始回执里。'),
        h('div', { className: 'ap-fields' },
          h('div', { className: 'ap-field wide' },
            h('label', null, '平台实际状态'),
            h('select', { className: 'ap-select', value: form.state, onChange: e => setField('state', e.target.value) },
              h('option', { value: 'published' }, '已公开 / 已发布'),
              h('option', { value: 'reviewing' }, '审核中'),
              h('option', { value: 'scheduled' }, '平台显示具体排期时间'),
              h('option', { value: 'submitted' }, '已提交，但未公开（私享 / 仅自己可见）'),
              h('option', { value: 'not_found' }, '平台找不到这条作品'))),
          h('div', { className: 'ap-field wide' },
            h('label', null, '作品链接（可选）'),
            h('input', { className: 'ap-input', value: form.url, placeholder: 'https://…', onChange: e => setField('url', e.target.value) })),
          h('div', { className: 'ap-field' },
            h('label', null, '平台作品 ID / 编号（可选）'),
            h('input', { className: 'ap-input', value: form.workId, onChange: e => setField('workId', e.target.value) })),
          form.state === 'scheduled' ? h('div', { className: 'ap-field' },
            h('label', null, '平台显示的具体排期时间（必填）'),
            h('input', { className: 'ap-input', value: form.scheduledFor, placeholder: '例如 2026-12-18 19:45', onChange: e => setField('scheduledFor', e.target.value) })) : null,
          h('div', { className: 'ap-field wide' },
            h('label', null, form.state === 'not_found' ? '核实说明（必填）' : '核实说明（可选）'),
            h('textarea', { className: 'ap-textarea', style: { minHeight: 80 }, value: form.note,
              placeholder: form.state === 'not_found' ? '例如：已查看作品管理、定时列表和全部稿件，没有这条记录' : '你在平台后台看到的内容',
              onChange: e => setField('note', e.target.value) })),
          form.state === 'not_found' ? h('label', { className: 'ap-row', style: { gridColumn: '1 / -1' } },
            h('input', { type: 'checkbox', checked: form.confirmed, onChange: e => setField('confirmed', e.target.checked) }),
            '我已再次核对平台记录，确认这条作品没有发布；之后才会允许重新安排') : null),
        h('div', { className: 'ap-row' },
          h('button', { type: 'button', className: 'lwb-primary-button', disabled: savingReceipt || !form.note.trim() || (form.state === 'not_found' && !form.confirmed), onClick: () => void saveReceipt() },
            savingReceipt ? '正在保存回执…' : '保存回执'),
          h('button', { type: 'button', className: 'lwb-plain-button', disabled: savingReceipt, onClick: () => setEditing(false) }, '取消'))) : null;
      return h(Panel, {
        title,
        hint: detail,
        onClose,
        footer: [
          h('small', { key: 's' }, `第 ${run.round?.n || 0} 轮${run.round?.spaceId ? ` · 浏览器空间 ${run.round.spaceId}` : ''}`),
          h('div', { key: 'a', className: 'ap-row' },
            canRecheck ? h('button', { type: 'button', className: 'lwb-plain-button', disabled: rechecking, onClick: () => void recheckReceipt() },
              rechecking ? '正在查平台…' : '重新查平台') : null,
            canEditReceipt ? h('button', { type: 'button', className: 'lwb-plain-button', onClick: () => setEditing(!editing) }, editing ? '收起回执' : '更新回执') : null,
            h('button', { type: 'button', className: 'lwb-plain-button', onClick: onClose }, '关闭')),
        ],
      },
      error ? h('p', { className: 'ap-error' }, error) : null,
      h('div', { className: 'ap-row', style: { marginBottom: 10 } },
        h(Badge, { tone }, receipt?.label || STATUS[run.status]?.label || run.status),
        receipt?.sourceLabel ? h('span', { className: 'ap-faint' }, receipt.sourceLabel) : null,
        receipt?.observedAt ? h('span', { className: 'ap-faint' }, '检测于 ' + fmt(receipt.observedAt)) : null,
        manageUrl ? h('a', { className: 'lwb-plain-button', href: manageUrl, target: '_blank', rel: 'noreferrer' }, '去平台核实') : null),
      detail ? h('p', { className: receipt?.tone === 'warm' || receipt?.tone === 'bad' ? 'ap-note' : 'ap-muted' }, detail) : null,
      run.lastVerify ? h('p', { className: run.lastVerify.ok ? 'ap-faint' : 'ap-note' },
        '上次只读复查：' + fmt(run.lastVerify.at) + (run.lastVerify.message ? ' · ' + run.lastVerify.message : '')) : null,
      canRecheck ? h('p', { className: 'ap-faint', style: { margin: 0 } }, '「重新查平台」只读打开平台的作品管理列表核对，不会上传或提交；结果会自动更新回执。') : null,
      receipt?.targetPassedUnverified ? h('p', { className: 'ap-error' }, '目标时间已经过了，但还没有平台确认公开的证据。请点「去平台核实」或更新回执；确认前不要重发。') : null,
      receipt?.needsVerification && receipt?.state === 'submitted' ? h('p', { className: 'ap-faint' }, '平台只确认已提交，没有确认公开。') : null,
      identity ? h('p', { className: 'ap-faint' }, '提交账号：' + (identity.actual || identity.expected || '—') + (identity.checkedAt ? ' · 核对于 ' + fmt(identity.checkedAt) : '')) : null,
      extras.some(extra => extra.requested) ? h('div', { className: 'ap-step', style: { padding: '14px 16px' } },
        h('strong', null, '附加项（与主作品分开报告）'),
        h('p', { className: 'ap-faint', style: { margin: 0 } }, '附加项缺失时只去平台补挂，不要重新投稿整条作品。'),
        extras.filter(extra => extra.requested).map(extra => h('div', { key: extra.key, className: 'ap-row' },
          h(Badge, { tone: extra.state === 'ok' ? 'ok' : extra.state === 'missing' ? 'bad' : 'warm' },
            extra.label + ' · ' + ({ ok: '已生效', missing: '缺失', unknown: '未核实', not_requested: '未要求' })[extra.state] || extra.state),
          h('span', { className: 'ap-faint', style: { flex: '1 1 240px' } }, extra.detail || ''),
          extra.canSupplement === true && manageUrl ? h('a', { className: 'lwb-plain-button', href: manageUrl, target: '_blank', rel: 'noreferrer' }, '去平台补挂') : null))) : null,
      receiptEditor,
      h('dl', { className: 'ap-kv', style: { marginBottom: 14 } },
        h('dt', null, '阶段'), h('dd', null, runStage(run) || '—'),
        h('dt', null, '开始'), h('dd', null, fmt(run.startedAt || run.createdAt)),
        run.failure ? h('dt', null, '原因') : null, run.failure ? h('dd', null, run.failure.message) : null,
        receipt?.scheduledFor ? h('dt', null, '平台排期') : null, receipt?.scheduledFor ? h('dd', null, receipt.scheduledFor) : null,
        receipt?.targetScheduledFor ? h('dt', null, '目标时间') : null, receipt?.targetScheduledFor ? h('dd', null, receipt.targetScheduledFor + '（目标时间不是平台证据）') : null,
        (run.result?.url || run.result?.manageUrl) ? h('dt', null, '链接') : null,
        (run.result?.url || run.result?.manageUrl) ? h('dd', null, h('a', { href: run.result.url || run.result.manageUrl, target: '_blank', rel: 'noreferrer' }, run.result.url || run.result.manageUrl)) : null),
      lines.length ? h('pre', { className: 'ap-log' }, lines.join('\n')) : h('p', { className: 'ap-muted' }, '还没有日志。'));
    }

    /* -------------------------------------------------------------- Accounts */

    function AccountsPage() {
      const accountsQuery = useQuery('accounts', undefined, '');
      const status = useQuery('browserStatus', undefined, '');
      const schedulerQuery = useQuery('recheckSchedulerStatus', undefined, '');
      const [draft, setDraft] = React.useState(null);
      const [checks, setChecks] = React.useState({});
      const [probing, setProbing] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      const [error, setError] = React.useState('');
      const [saved, setSaved] = React.useState('');

      React.useEffect(() => {
        if (accountsQuery.value?.accounts) setDraft(accountsQuery.value.accounts);
        if (accountsQuery.value?.checks) setChecks(accountsQuery.value.checks);
      }, [accountsQuery.value]);

      React.useEffect(() => {
        if (!schedulerQuery.value?.enabled) return undefined;
        const timer = setInterval(() => { if (!document.hidden) void schedulerQuery.reload(); }, 20_000);
        return () => clearInterval(timer);
      }, [schedulerQuery.value?.enabled, schedulerQuery.reload]);

      if (accountsQuery.error) return h('div', { className: 'ap-root' }, h('p', { className: 'ap-error' }, accountsQuery.error));
      if (!draft) return h('div', { className: 'ap-root' }, h('p', { className: 'ap-muted' }, '读取中…'));

      const ego = status.value?.ego || null;
      const profiles = ego?.profiles || [];
      const setProfile = (platform, value) => setDraft({ ...draft, profiles: { ...draft.profiles, [platform]: value } });
      const setExpected = (platform, value) => setDraft({ ...draft, identities: { ...(draft.identities || {}), [platform]: { ...(draft.identities?.[platform] || {}), expected: value } } });
      const setDefault = (platform, key, value) => setDraft({ ...draft, defaults: { ...draft.defaults, [platform]: { ...(draft.defaults?.[platform] || {}), [key]: value } } });
      const setList = (key, value) => setDraft({ ...draft, lists: { ...draft.lists, [key]: textToTags(value) } });
      const saveDraft = async (quiet = false) => {
        if (!quiet) { setBusy(true); setError(''); }
        try {
          const result = await api('saveAccounts', { accounts: draft });
          if (result.accounts) setDraft(result.accounts);
          if (result.checks) setChecks(result.checks);
          setSaved('已保存');
          return true;
        } catch (cause) { setError(errorText(cause)); return false; }
        finally { if (!quiet) setBusy(false); }
      };
      const save = async () => {
        setBusy(true);
        const ok = await saveDraft(true);
        if (ok) {
          await accountsQuery.reload();
          await schedulerQuery.reload();
        }
        setBusy(false);
      };
      const checkOne = async (platform) => {
        setProbing(platform); setError(''); setSaved('');
        try {
          // A check must test the expectation currently shown, not an unsaved draft.
          const savedOk = await saveDraft(true);
          if (!savedOk) return;
          const result = await api('checkIdentity', { platform });
          setChecks((current) => ({ ...current, [platform]: { gate: result.gate, candidates: result.candidates || [] } }));
          const next = await accountsQuery.reload();
          if (next?.checks) setChecks(next.checks);
          setSaved(result.gate?.ok ? '账号已核实' : (result.gate?.reason || '账号还不能核实'));
        } catch (cause) { setError(errorText(cause)); }
        finally { setProbing(''); }
      };

      const field = (label, value, onChange, options = {}) => h('div', { key: label, className: 'ap-field' },
        h('label', null, h('span', null, label)),
        h('input', { className: 'ap-input', value: value || '', maxLength: options.max, placeholder: options.placeholder, onChange: (event) => onChange(event.target.value) }));

      const perPlatform = (platform) => {
        const check = checks?.[platform] || {};
        const gate = check.gate || null;
        const tone = gate?.ok ? 'ok' : ['mismatch', 'login_required'].includes(gate?.status) ? 'bad' : 'warm';
        const rows = [
          h('div', { key: 'profile', className: 'ap-field' },
            h('label', null, h('span', null, '用哪个身份')),
            h('select', { className: 'ap-select', value: draft.profiles?.[platform] || '', onChange: (event) => setProfile(platform, event.target.value) },
              h('option', { value: '' }, '默认身份'),
              profiles.map((profile) => h('option', { key: profile.id, value: profile.id }, profile.name || profile.id)))),
          h('div', { key: 'expected', className: 'ap-field', style: { gridColumn: '1 / -1' } },
            h('label', null, h('span', null, '预期平台账号（发布前核对用）')),
            h('div', { className: 'ap-row' },
              h('input', { className: 'ap-input', style: { flex: '1 1 240px' }, value: draft.identities?.[platform]?.expected || '',
                maxLength: 120, placeholder: '平台后台显示的昵称或频道名，例如：老傅聊AI',
                onChange: (event) => setExpected(platform, event.target.value) }),
              h('button', { type: 'button', className: 'lwb-plain-button', disabled: busy || probing === platform, onClick: () => void checkOne(platform) },
                probing === platform ? '正在读取平台账号…' : '核对当前账号')),
            h('div', { className: 'ap-row' },
              h(Badge, { tone }, gate ? gate.label : '尚未核实账号'),
              gate?.reason && !gate.ok ? h('span', { className: 'ap-faint' }, gate.reason) : null),
            h('span', { className: 'ap-faint' }, '浏览器身份只决定用哪个窗口；这里记的是平台页面实际登录的账号。每次提交前会再读一次，不一致就停下。'),
            !gate?.ok && (check.candidates || []).length > 0 && h('div', { className: 'ap-row' },
              h('span', { className: 'ap-faint' }, '页面候选：'),
              check.candidates.slice(0, 6).map((candidate) => h('button', { key: candidate, type: 'button', className: 'lwb-plain-button', onClick: () => setExpected(platform, candidate) }, candidate))))];
        if (platform === 'youtube') {
          rows.push(field('默认播放列表', draft.defaults?.youtube?.playlist, (value) => setDefault('youtube', 'playlist', value)));
          rows.push(field('频道地址', draft.defaults?.youtube?.channelUrl, (value) => setDefault('youtube', 'channelUrl', value), { placeholder: 'https://studio.youtube.com/channel/UC…' }));
        }
        if (platform === 'douyin') rows.push(field('默认合集', draft.defaults?.douyin?.collection, (value) => setDefault('douyin', 'collection', value)));
        if (platform === 'bilibili') {
          rows.push(field('默认分区', draft.defaults?.bilibili?.zone, (value) => setDefault('bilibili', 'zone', value), { placeholder: '人工智能' }));
          rows.push(field('默认合集', draft.defaults?.bilibili?.season, (value) => setDefault('bilibili', 'season', value)));
          rows.push(field('默认带货商品', draft.defaults?.bilibili?.goods, (value) => setDefault('bilibili', 'goods', value)));
        }
        if (platform === 'wechat') {
          rows.push(field('默认合集', draft.defaults?.wechat?.album, (value) => setDefault('wechat', 'album', value)));
          rows.push(field('默认课程', draft.defaults?.wechat?.linkCourse, (value) => setDefault('wechat', 'linkCourse', value)));
          rows.push(field('默认短标题', draft.defaults?.wechat?.shortTitle, (value) => setDefault('wechat', 'shortTitle', value), { max: 10 }));
        }
        if (platform === 'xiaohongshu') rows.push(field('默认合集', draft.defaults?.xiaohongshu?.collection, (value) => setDefault('xiaohongshu', 'collection', value)));
        if (platform === 'kuaishou') {
          rows.push(field('默认合集', draft.defaults?.kuaishou?.collection, (value) => setDefault('kuaishou', 'collection', value)));
          rows.push(field('作者声明', draft.defaults?.kuaishou?.declaration, (value) => setDefault('kuaishou', 'declaration', value)));
        }
        return h('div', { key: platform, className: 'ap-step', style: { padding: '14px 16px' } },
          h('div', { className: 'ap-row' },
            h(PlatformMark, { platform }),
            h('strong', null, NAME[platform]),
            h('span', { className: 'ap-faint' }, '在这个平台的创作者后台登录一次即可；这里不保存密码，也不碰 cookie。')),
          h('div', { className: 'ap-fields' }, rows));
      };

      return h('div', { className: 'ap-root' },
        h(Intro, {
          eyebrow: '多平台自动发布',
          title: '账号',
          hint: '每个平台用哪个身份、发布时默认进哪个合集 / 分区 / 课程。设一次，之后每次发布自动带上。',
          actions: h('button', { type: 'button', className: 'lwb-plain-button', onClick: () => { void status.reload(); void accountsQuery.reload(); } }, '重新检测'),
        }),
        error ? h('p', { className: 'ap-error' }, error) : null,
        status.error ? h('p', { className: 'ap-error' }, status.error) : null,

        h('div', { className: 'ap-step', style: { padding: '16px 18px' } },
          h('div', { className: 'ap-row' },
            h('h2', { style: { margin: 0, fontSize: 15, fontWeight: 650 } }, '浏览器'),
            ego?.available ? h(Badge, { tone: 'ok' }, '已找到 ego lite') : h(Badge, { tone: 'bad' }, status.value ? '没找到 ego lite' : '检测中')),
          !status.value
            ? h('p', { className: 'ap-muted', style: { margin: 0 } }, '正在检测本机的 ego lite…')
            : ego?.available
              ? h('p', { className: 'ap-muted', style: { margin: 0 } }, `发布走的就是你在 ego lite 里登录的浏览器（${ego.command || 'ego-browser'}）。这台电脑上的身份：${profiles.map((profile) => profile.name || profile.id).join(' / ') || '默认'}。`)
              : h('div', null,
                h('p', { className: 'ap-muted', style: { margin: '0 0 8px' } }, `还没有找到 ego lite${status.value?.ego?.error ? `：${status.value.ego.error}` : ''}。装好并完成首次引导（可以从 Chrome 导入登录数据）后才能发布。`),
                h('a', { className: 'lwb-primary-button', href: 'https://lite.ego.app/', target: '_blank', rel: 'noreferrer' }, '去下载 ego lite'))),

        h('div', { style: { display: 'grid', gap: 8 } }, ORDER.map((platform) => perPlatform(platform))),

        h('div', { className: 'ap-step', style: { padding: '16px 18px' } },
          h('div', null,
            h('h2', { style: { margin: 0, fontSize: 15, fontWeight: 650 } }, '下拉里能选什么'),
            h('p', { className: 'ap-faint', style: { margin: '4px 0 0' } }, '名字必须和平台下拉一字不差，所以只填你自己账号里有的，逗号分隔。')),
          h('div', { className: 'ap-fields' },
            field('YouTube 播放列表', listToText(draft.lists?.playlists), (value) => setList('playlists', value)),
            field('抖音合集', listToText(draft.lists?.douyinCollections), (value) => setList('douyinCollections', value)),
            field('B站 合集', listToText(draft.lists?.bilibiliSeasons), (value) => setList('bilibiliSeasons', value)),
            field('视频号合集', listToText(draft.lists?.wechatAlbums), (value) => setList('wechatAlbums', value)),
            field('小红书合集', listToText(draft.lists?.xhsCollections), (value) => setList('xhsCollections', value)),
            field('快手合集', listToText(draft.lists?.ksCollections), (value) => setList('ksCollections', value)),
            field('视频号课程', listToText(draft.lists?.wechatCourses), (value) => setList('wechatCourses', value)))),

        h('div', { className: 'ap-step', style: { padding: '16px 18px' } },
          h('h2', { style: { margin: 0, fontSize: 15, fontWeight: 650 } }, '后台只读复查（可选）'),
          h('label', { className: 'ap-row', style: { marginTop: 8 } },
            h('input', {
              type: 'checkbox', checked: draft.prefs?.autoRecheck === true,
              onChange: (event) => setDraft({ ...draft, prefs: { ...(draft.prefs || {}), autoRecheck: event.target.checked } }),
            }),
            '开启自动只读复查（默认关闭）'),
          h('p', { className: 'ap-faint', style: { margin: 0 } },
            '开启后，工作台运行期间大约每 5 分钟复查最多 2 条到期的待核实 / 已提交 / 审核中 / 已排期回执（B站、抖音、快手、小红书）；排期回执只在平台目标时间过后才查。只读内容管理页，不上传、不提交、不新建 run；发布进行中或有平台正在复查时会跳过。需要保持工作台运行。'),
          schedulerQuery.error
            ? h('p', { className: 'ap-error', style: { margin: '8px 0 0' } }, schedulerQuery.error)
            : schedulerQuery.value
              ? h('p', { className: 'ap-faint', style: { margin: '8px 0 0', marginTop: 8 } },
                !schedulerQuery.value.enabled ? '自动复查状态：当前关闭。'
                  : schedulerQuery.value.lastResult
                    ? `自动复查状态：已开启 · 上次 ${fmt(schedulerQuery.value.lastResult.at)} 检查 ${schedulerQuery.value.lastResult.checked.length} 条（成功 ${schedulerQuery.value.lastResult.checked.filter(item => item.ok).length}）。`
                    : '自动复查状态：已开启，等待首次自动复查（约 45 秒后；需保存开关）。')
              : null),

        h('div', { className: 'ap-row' },
          h('button', { type: 'button', className: 'lwb-primary-button', disabled: busy, onClick: () => void save() }, busy ? '正在保存…' : '保存'),
          saved ? h(Badge, { tone: 'ok' }, saved) : null));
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
        pages: { publish: PublishPage, accounts: AccountsPage },
      }), 'auto-publish: register capability pages');
    }

    exports.inject = ['lwbPackClient'];
    exports.apply = apply;
    return module.exports;
  },
});
