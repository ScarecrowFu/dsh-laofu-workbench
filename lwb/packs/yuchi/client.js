window.__ModuleLoader__.load({
  id: '@scitiger-ai/lwb-yuchi',
  factory: (require) => {
    // DSH evaluates this factory in the browser without global CommonJS exports.
    var module = { exports: {} };
    var exports = module.exports;
    const React = require('react');
    const { ui } = require('@scitiger-ai/lwb-dsh-bundle');
    const h = React.createElement;

    /* ---------------------------------------------------------- voice trail */

    /**
     * Which fish owns a Session, and the last line she meant to be heard.
     *
     * Both live outside React on purpose. The voice bar renders inside the host's
     * conversation, which is a different tree from the tank — props cannot travel
     * there — so the tank publishes what it learned into these two maps and the
     * bar reads them. `version` is the subscription, and it matters: the bar
     * mounts when a turn closes, while the line arrives on the next poll a few
     * seconds later. Without it the bar would mount empty and stay empty.
     */
    const sessionOwner = new Map();
    const voiceTrail = {
      rows: new Map(),
      version: 0,
      listeners: new Set(),
      /**
       * Publish a line and where its audio stands.
       *
       * @returns `true` only when this is news. The tank now asks about the same
       * line twice a second while it is being made, so a same-line-same-state
       * write must not bump the version: every subscriber would re-render for
       * nothing, and the drawer would re-decide whether to play it.
       */
      put(fishId, row) {
        const previous = this.rows.get(fishId);
        if (previous && previous.seq === row.seq && previous.state === row.state && previous.text === row.text) return false;
        this.rows.set(fishId, row);
        this.version += 1;
        for (const listener of this.listeners) listener();
        return true;
      },
      get(fishId) { return this.rows.get(fishId) || null; },
      subscribe(listener) {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
      },
      getSnapshot() { return this.version; },
    };
    /* True once the host accepted our turn-tail entry. The drawer reads it to
       stop auto-playing: one line must have one player, never two. */
    let voiceTailReady = false;

    /**
     * The tank is a small game scene, not a form: water, light, weeds, and up to
     * six fish that act out their state instead of printing it. The official
     * conversation is still embedded as-is, inside a drawer — the pack draws the
     * world around it and never reimplements it.
     *
     * Everything here is prefixed `yc-`, and the scene owns its own palette, so
     * nothing leaks into the workbench chrome.
     */
    const css = `
      .lwb-page-capability:has(.yc-page) > .lwb-page-intro{display:none}
      /* Fill the window: the tank is a scene, not a card, and a short memory page
         should not leave the bottom of the window bare. */
      /* The host keeps the page mounted inside an unnamed wrapper div, so the
         chain has to pass through it; written to also work without one. */
      .lwb-page-capability:has(.yc-tank,.yc-sub-page){display:flex;flex-direction:column;padding-bottom:20px}
      .lwb-page-capability > :has(> .yc-tank,> .yc-sub-page){flex:1 0 auto;display:flex;flex-direction:column}
      .lwb-page-capability :is(.yc-tank,.yc-sub-page){flex:1 0 auto}
      .yc-tank{display:flex;flex-direction:column}
      .yc-page{--yc-accent:#378add;--yc-accent-soft:#e6f1fb;--yc-warn:#ba7517;--yc-warn-soft:#faeeda;--yc-ok:#639922;--yc-danger:#c0392b;--yc-danger-fill:#c0392b;--yc-danger-soft:#fdf4f3;--yc-danger-line:#efc9c6;--yc-danger-strong:#b23b36;--yc-danger-body:#8a4f4a;--yc-danger-hint:#7a6558;display:grid;gap:0;min-width:0;color:var(--lwb-ink);font-size:var(--lwb-text-base,14px);line-height:1.55}
      body[data-ds-dark-theme] .yc-page{--yc-accent:#85b7eb;--yc-accent-soft:#173a5e;--yc-warn:#f0b45b;--yc-warn-soft:#3e3024;--yc-ok:#97c459;--yc-danger:#ff8f84;--yc-danger-fill:#b8352f;--yc-danger-soft:#472527;--yc-danger-line:#764747;--yc-danger-strong:#ffb3aa;--yc-danger-body:#e9a09a;--yc-danger-hint:#c79b93}
      /* The host squares every corner into a superellipse; the faces, eggs, rings and
         bubbles here are drawn as true circles, so the pack takes plain corners back. */
      .yc-page,.yc-page *,.yc-page *::before,.yc-page *::after{corner-shape:round}
      .yc-page *{box-sizing:border-box}
      .yc-page h1,.yc-page h2,.yc-page h3,.yc-page p,.yc-page ul{margin:0}
      .yc-page ul{padding:0;list-style:none}
      .yc-top{display:flex;align-items:flex-end;justify-content:space-between;gap:14px;padding:0 0 12px;border-bottom:1px solid var(--lwb-line)}
      .yc-kicker{display:flex;align-items:center;gap:6px;margin-bottom:4px;color:var(--yc-accent);font-size:11px;font-weight:800;letter-spacing:.12em}
      .yc-kicker i{width:6px;height:6px;border-radius:50%;background:currentColor}
      .yc-top h1{font-size:var(--lwb-text-heading,20px);line-height:1.3}
      .yc-top p{margin-top:3px;color:var(--lwb-muted);font-size:var(--lwb-text-sm,13px)}
      .yc-chip{display:inline-flex;align-items:center;gap:4px;min-height:20px;padding:2px 8px;border-radius:999px;background:var(--yc-accent-soft);color:var(--yc-accent);font-size:11px;font-weight:700;white-space:nowrap}
      .yc-chip[data-tone="warn"]{background:var(--yc-warn-soft);color:var(--yc-warn)}
      .yc-chip[data-tone="plain"]{background:var(--lwb-page);color:var(--lwb-muted)}
      .yc-button{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:32px;border:1px solid var(--lwb-line);border-radius:8px;padding:5px 12px;background:var(--lwb-surface);color:var(--lwb-ink);font:inherit;font-size:13px;font-weight:600;cursor:pointer;white-space:nowrap}
      .yc-button:hover{border-color:var(--yc-accent);color:var(--yc-accent)}
      .yc-button.primary{border-color:var(--yc-accent);background:var(--yc-accent);color:#fff}
      .yc-button.primary:hover{filter:brightness(.94);color:#fff}
      .yc-button.danger{border-color:var(--yc-danger-fill);background:var(--yc-danger-fill);color:#fff}
      .yc-button:disabled{opacity:.5;cursor:not-allowed}
      .yc-input,.yc-select,.yc-textarea{width:100%;min-width:0;min-height:34px;border:1px solid var(--lwb-line);border-radius:8px;padding:6px 10px;background:var(--lwb-surface);color:var(--lwb-ink);font:inherit;font-size:13px;outline:0}
      .yc-textarea{min-height:220px;resize:vertical;line-height:1.7;font-family:var(--lwb-font-mono,ui-monospace,monospace)}
      .yc-input:focus,.yc-select:focus,.yc-textarea:focus{border-color:var(--yc-accent);box-shadow:0 0 0 3px var(--yc-accent-soft)}
      .yc-field{display:flex;flex-direction:column;gap:5px;min-width:0}
      .yc-field>span{font-size:12px;color:var(--lwb-muted)}
      .yc-card{position:relative;border:1px solid color-mix(in srgb,var(--yc-accent) 16%,var(--lwb-line));border-radius:16px;padding:16px 18px;background:var(--lwb-surface);display:flex;flex-direction:column;gap:12px;min-width:0;box-shadow:0 8px 22px -18px rgba(10,50,90,.45)}
      .yc-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
      .yc-sub{font-size:12px;color:var(--lwb-muted)}
      .yc-error{color:var(--yc-danger);font-size:13px}
      /* A blocking reason the user can act on: loud enough to be seen before the press. */
      .yc-alert{display:flex;flex-direction:column;gap:3px;border:1px solid var(--yc-danger-line);border-left:3px solid var(--yc-danger);border-radius:8px;padding:9px 11px;background:var(--yc-danger-soft)}
      .yc-alert b{font-size:13px;color:var(--yc-danger-strong)}
      .yc-alert span{font-size:12px;line-height:1.6;color:var(--yc-danger-body)}
      .yc-alert .yc-alert-hint{color:var(--yc-danger-hint)}
      .yc-notice{font-size:12px;color:var(--yc-ok)}

      /* ------------------------------------------------------------ fish switcher */
      .yc-switcher{display:flex;gap:8px;flex-wrap:wrap}
      .yc-switch{display:inline-flex;align-items:center;gap:8px;border:1px solid var(--lwb-line);border-radius:999px;padding:3px 12px 3px 3px;background:var(--lwb-surface);color:var(--lwb-ink);font:inherit;font-size:13px;font-weight:600;cursor:pointer}
      .yc-switch[data-active="true"]{border-color:var(--yc-tone);box-shadow:0 0 0 3px color-mix(in srgb,var(--yc-tone) 22%,transparent)}
      .yc-switch .yc-face{width:28px;height:28px}

      /* ------------------------------------------------------------ sub pages */
      /* Memory and settings live in the same water as the tank: her palette at the top,
         her colour as the accent all the way down. */
      .yc-sub-page{--yc-accent:var(--yc-tone);--yc-accent-soft:color-mix(in srgb,var(--yc-tone) 14%,var(--lwb-surface,#fff));gap:16px;grid-template-rows:auto 1fr}
      .yc-hero{--yc-w1:#bff0f2;--yc-w2:#6fd0e0;--yc-w3:#2fa3c8;--yc-w4:#1b7aa8;position:relative;display:flex;flex-direction:column;gap:12px;padding:16px;border-radius:22px;overflow:hidden;isolation:isolate;background:linear-gradient(180deg,var(--yc-w1) 0%,var(--yc-w2) 45%,var(--yc-w3) 100%);box-shadow:0 14px 34px -20px rgba(10,50,90,.55)}
      .yc-hero-bubbles i{position:absolute;bottom:-14px;width:9px;height:9px;border-radius:50%;border:1.5px solid rgba(255,255,255,.75);animation:yc-bubble 7s linear infinite}
      .yc-hero-bubbles i:nth-child(even){width:6px;height:6px;animation-duration:9s}
      @keyframes yc-bubble{0%{transform:translateY(0);opacity:0}10%{opacity:1}100%{transform:translateY(-220px);opacity:0}}
      .yc-hero .yc-switcher{position:relative;z-index:1;justify-content:flex-end}
      .yc-hero .yc-switch{border-color:transparent;background:rgba(255,255,255,.66);color:#12324d;backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px)}
      .yc-hero .yc-switch:hover{background:rgba(255,255,255,.85)}
      .yc-hero .yc-switch[data-active="true"]{background:#fff}
      .yc-hero-body{position:relative;z-index:1;display:flex;align-items:center;gap:16px 20px;flex-wrap:wrap;padding:14px 18px;border-radius:18px;background:rgba(255,255,255,.76);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);box-shadow:0 6px 20px rgba(0,40,80,.12)}
      body[data-ds-dark-theme] .yc-hero-body{background:rgba(16,28,42,.74)}
      .yc-hero-body>.yc-face{width:78px;height:78px;box-shadow:0 0 0 3px #fff,0 0 0 6px var(--yc-tone)}
      .yc-hero-id{flex:1 1 240px;min-width:0}
      .yc-hero-id small{display:block;font-size:11px;font-weight:800;letter-spacing:.14em;color:var(--yc-tone)}
      .yc-hero-id h1{margin:2px 0 6px;font-size:22px;font-weight:900;line-height:1.25}
      .yc-hero-id>p{margin-top:7px;font-size:12px;color:var(--lwb-muted)}
      .yc-hero-meters{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr) minmax(0,1.5fr);gap:10px;flex:0 1 480px;min-width:0}
      .yc-card-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}
      .yc-card-head h2{display:flex;align-items:center;gap:8px;font-size:15px;font-weight:900}
      .yc-card-head h2 i{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:9px;background:var(--yc-accent-soft);font-style:normal;font-size:14px}
      .yc-card-head p{margin-top:4px;font-size:12px;color:var(--lwb-muted);line-height:1.6}
      .yc-status{flex:0 0 auto;max-width:50%;font-size:12px;font-weight:700;color:var(--lwb-muted);text-align:right}
      .yc-status[data-tone="ok"]{color:var(--yc-ok)}
      .yc-status[data-tone="dirty"]{color:var(--yc-warn)}
      .yc-status[data-tone="error"]{color:var(--yc-danger);font-weight:600}
      .yc-card .yc-confirm,.yc-card .yc-letter{margin:0}
      .yc-confirm[data-tone="plain"]{border-color:color-mix(in srgb,var(--yc-tone) 40%,var(--lwb-line));background:var(--yc-accent-soft)}
      .yc-button[data-armed="true"]{border-color:var(--yc-danger);color:var(--yc-danger)}
      .yc-check{display:flex;align-items:flex-start;gap:8px;font-size:12.5px;line-height:1.5;cursor:pointer}
      .yc-check input{margin:2px 0 0;accent-color:var(--yc-tone)}
      .yc-text{min-height:84px;resize:vertical;font-family:inherit;line-height:1.65}

      .yc-columns{display:grid;grid-template-columns:minmax(0,1.4fr) minmax(0,1fr);gap:16px;align-items:stretch}
      .yc-card[data-grow="true"]{flex:1 1 auto}
      .yc-card[data-grow="true"]>.yc-note{flex:1 1 auto}
      @media (max-width:900px){.yc-columns{grid-template-columns:minmax(0,1fr)}}
      .yc-stack{display:flex;flex-direction:column;gap:16px;min-width:0}
      .yc-usage{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
      .yc-bar{display:flex;flex-direction:column;gap:5px;font-size:11.5px;color:var(--lwb-muted)}
      .yc-bar>span{display:flex;justify-content:space-between;gap:8px}
      .yc-bar>span b{color:var(--lwb-ink);font-weight:700}
      .yc-bar>i{height:6px;border-radius:99px;background:var(--lwb-page);overflow:hidden}
      .yc-bar>i>b{display:block;width:calc(var(--yc-p,0) * 100%);height:100%;border-radius:inherit;background:var(--yc-tone);transition:width .3s}
      .yc-bar[data-tone="warn"]>i>b{background:var(--yc-warn)}
      .yc-bar[data-tone="warn"]>span b{color:var(--yc-warn)}
      .yc-note{min-height:280px;padding:4px 12px;font-family:inherit;font-size:13.5px;line-height:28px;background-color:color-mix(in srgb,var(--yc-tone) 3%,var(--lwb-surface));background-image:repeating-linear-gradient(transparent 0 27px,color-mix(in srgb,var(--yc-tone) 16%,transparent) 27px 28px);background-position:0 4px;background-attachment:local}
      .yc-timeline{position:relative;display:flex;flex-direction:column;gap:14px;margin:0;padding:2px 0 2px 26px;list-style:none}
      .yc-timeline::before{content:"";position:absolute;left:10px;top:8px;bottom:8px;width:2px;border-radius:2px;background:color-mix(in srgb,var(--yc-tone) 30%,var(--lwb-line))}
      .yc-moment{position:relative;font-size:13px;line-height:1.55}
      .yc-moment>i{position:absolute;left:-26px;top:-1px;display:flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:50%;background:var(--lwb-surface);box-shadow:0 0 0 2px var(--yc-tone);font-style:normal;font-size:11px}
      .yc-moment small{display:block;font-size:11px;color:var(--lwb-muted)}
      .yc-moment q{display:block;margin-top:4px;padding:6px 10px;border-radius:10px;background:var(--yc-accent-soft);font-size:12.5px;quotes:"「" "」"}
      .yc-days{display:flex;flex-direction:column;gap:8px}
      .yc-day{border:1px solid var(--lwb-line);border-radius:12px;background:var(--lwb-surface);overflow:hidden;transition:border-color .2s}
      .yc-day[data-open="true"]{border-color:color-mix(in srgb,var(--yc-tone) 45%,var(--lwb-line))}
      .yc-day-head{display:flex;align-items:center;gap:8px;width:100%;padding:10px 12px;border:0;background:transparent;color:var(--lwb-ink);font:inherit;text-align:left;cursor:pointer}
      .yc-day-head:hover{background:var(--lwb-page)}
      .yc-day-head::before{content:"";flex:0 0 auto;width:7px;height:7px;margin:0 3px 0 1px;border-right:2px solid var(--yc-tone);border-bottom:2px solid var(--yc-tone);transform:rotate(-45deg);transition:transform .2s}
      .yc-day[data-open="true"] .yc-day-head::before{transform:rotate(45deg) translate(-2px,-1px)}
      .yc-day-head b{flex:1;font-size:13px}
      .yc-day-head span{font-size:11.5px;color:var(--lwb-muted)}
      .yc-day-body{display:flex;flex-direction:column;gap:10px;padding:0 14px 12px}
      .yc-day-lines{display:flex;flex-direction:column;gap:6px;font-size:13px;line-height:1.65}
      .yc-page .yc-day-lines li{position:relative;padding-left:14px}
      .yc-day-lines li::before{content:"";position:absolute;left:2px;top:.68em;width:5px;height:5px;border-radius:50%;background:var(--yc-tone)}

      .yc-settings{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,1fr);gap:16px;align-items:start}
      @media (max-width:1100px){.yc-settings{grid-template-columns:minmax(0,1fr)}}
      .yc-fields{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}
      @media (max-width:720px){.yc-fields,.yc-sub-page .yc-eggs{grid-template-columns:minmax(0,1fr)}}
      .yc-choice{display:flex;flex-direction:column;align-items:flex-start;gap:6px}
      .yc-choice>span{font-size:12px;color:var(--lwb-muted)}
      .yc-segment{display:inline-flex;flex-wrap:wrap;gap:4px;padding:4px;border-radius:12px;background:var(--lwb-page)}
      .yc-segment button{border:0;border-radius:9px;padding:6px 13px;background:transparent;color:var(--lwb-muted);font:inherit;font-size:13px;font-weight:700;cursor:pointer}
      .yc-segment button:hover{color:var(--lwb-ink)}
      .yc-segment button[data-active="true"]{background:var(--lwb-surface);color:var(--yc-tone);box-shadow:0 1px 4px rgba(0,30,60,.14)}
      .yc-segment button:disabled{cursor:not-allowed;opacity:.6}
      .yc-toggle{display:inline-flex;align-items:center;gap:8px;font-size:13px;cursor:pointer}
      .yc-toggle input{position:relative;width:38px;height:22px;margin:0;border-radius:99px;background:var(--lwb-line);appearance:none;-webkit-appearance:none;cursor:pointer;transition:background .2s}
      .yc-toggle input::after{content:"";position:absolute;left:3px;top:3px;width:16px;height:16px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.25);transition:transform .2s}
      .yc-toggle input:checked{background:var(--yc-tone)}
      .yc-toggle input:checked::after{transform:translateX(16px)}
      .yc-hour{width:auto;min-width:92px}
      .yc-result{padding:9px 12px;border-radius:10px;background:var(--yc-accent-soft);font-size:13px;line-height:1.6}
      .yc-voice-remove{border:0;background:transparent;padding:3px 4px;color:var(--lwb-muted);font:inherit;font-size:12px;cursor:pointer}
      .yc-voice-remove:hover,.yc-voice-remove[data-armed="true"]{color:var(--yc-danger)}
      .yc-sub-page .lwb-service-card{margin:0}

      /* -------------------------------------------------------------- avatars */
      .yc-face{position:relative;display:inline-block;vertical-align:middle;flex:0 0 auto;width:52px;height:52px;border-radius:50%;overflow:hidden;background:radial-gradient(circle at 50% 30%,#fff,color-mix(in srgb,var(--yc-tone,#38b6e8) 35%,#fff));box-shadow:0 0 0 2px #fff,0 0 0 4px var(--yc-tone,#38b6e8)}
      .yc-face img{position:absolute;left:50%;top:2%;width:240%;max-width:none;transform:translateX(-50%);display:block;pointer-events:none}

      /* ------------------------------------------------------------- aquarium */
      .yc-aquarium{--yc-w1:#bff0f2;--yc-w2:#6fd0e0;--yc-w3:#2fa3c8;--yc-w4:#1b7aa8;position:relative;flex:1 0 560px;min-height:560px;border-radius:22px;overflow:hidden;isolation:isolate;user-select:none;-webkit-user-select:none;background:linear-gradient(180deg,var(--yc-w1) 0%,var(--yc-w2) 30%,var(--yc-w3) 68%,var(--yc-w4) 100%);transition:background 2s;box-shadow:0 18px 40px -18px rgba(10,50,90,.45)}
      .yc-aquarium[data-period="dawn"],.yc-hero[data-period="dawn"]{--yc-w1:#ffe1c2;--yc-w2:#9fd9e2;--yc-w3:#4aa2c8;--yc-w4:#2a6f9c}
      .yc-aquarium[data-period="dusk"],.yc-hero[data-period="dusk"]{--yc-w1:#ffc2a0;--yc-w2:#d6a3c4;--yc-w3:#5f7fb8;--yc-w4:#2d4a80}
      .yc-aquarium[data-period="night"],.yc-hero[data-period="night"]{--yc-w1:#2c5788;--yc-w2:#1d4272;--yc-w3:#132f58;--yc-w4:#0b1f3f}
      .yc-layer{position:absolute;inset:0;pointer-events:none}
      .yc-rays{overflow:hidden;mix-blend-mode:screen}
      .yc-rays i{position:absolute;top:-10%;width:13%;height:85%;background:linear-gradient(180deg,rgba(255,255,255,.55),rgba(255,255,255,0));transform:skewX(-18deg);filter:blur(6px);animation:yc-ray 9s ease-in-out infinite;opacity:.35}
      .yc-rays i:nth-child(1){left:8%;animation-delay:-2s}
      .yc-rays i:nth-child(2){left:30%;width:8%;animation-delay:-5s}
      .yc-rays i:nth-child(3){left:52%;width:16%;animation-delay:-1s}
      .yc-rays i:nth-child(4){left:78%;width:9%;animation-delay:-7s}
      .yc-aquarium[data-period="night"] .yc-rays,.yc-hero[data-period="night"] .yc-rays{display:none}
      @keyframes yc-ray{0%,100%{opacity:.18}50%{opacity:.5}}
      .yc-surface{position:absolute;left:0;right:0;top:0;height:30px;background:linear-gradient(180deg,rgba(255,255,255,.55),rgba(255,255,255,0));pointer-events:none}
      .yc-surface::after{content:"";position:absolute;left:0;right:0;top:8px;height:14px;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='120' height='14' viewBox='0 0 120 14'%3E%3Cpath d='M0 7 Q15 0 30 7 T60 7 T90 7 T120 7' fill='none' stroke='white' stroke-opacity='.55' stroke-width='2'/%3E%3C/svg%3E");background-repeat:repeat-x;animation:yc-wave 6s linear infinite}
      @keyframes yc-wave{to{background-position-x:120px}}
      .yc-particles{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}
      .yc-floor{position:absolute;left:0;right:0;bottom:0;height:17%;pointer-events:none}
      .yc-floor svg{position:absolute;inset:0;width:100%;height:100%}
      .yc-weeds{position:absolute;bottom:4%;pointer-events:none}
      .yc-weeds svg{display:block;width:100%;height:100%;overflow:visible}
      .yc-blade{transform-box:fill-box;transform-origin:50% 100%;animation:yc-sway 5s ease-in-out infinite}
      @keyframes yc-sway{0%,100%{transform:rotate(-4deg)}50%{transform:rotate(5deg)}}
      .yc-weeds[data-far="true"]{filter:blur(1.5px);opacity:.55}
      .yc-prop{position:absolute;pointer-events:none}
      .yc-glass{position:absolute;inset:0;pointer-events:none;border-radius:inherit;box-shadow:inset 0 0 0 1px rgba(255,255,255,.35),inset 0 0 90px rgba(0,30,70,.28);background:linear-gradient(115deg,rgba(255,255,255,.16) 0%,rgba(255,255,255,0) 22%,rgba(255,255,255,0) 70%,rgba(255,255,255,.08) 100%)}
      .yc-lights-off{position:absolute;inset:0;pointer-events:none;background:radial-gradient(circle at 84% 10%,rgba(255,250,215,.28),rgba(255,250,215,0) 18%),rgba(4,12,30,.45);transition:opacity 2s}
      .yc-fx{position:absolute;inset:0;pointer-events:none;overflow:hidden;z-index:1200}
      .yc-pellet{position:absolute;left:0;top:0;width:9px;height:9px;margin:-4.5px 0 0 -4.5px;border-radius:50%;background:radial-gradient(circle at 35% 35%,#ffe7a8,#e38b2c 70%);box-shadow:0 1px 2px rgba(80,40,0,.35)}
      .yc-ripple{position:absolute;width:16px;height:16px;margin:-8px 0 0 -8px;border-radius:50%;border:2px solid rgba(255,255,255,.85);animation:yc-ripple .9s ease-out forwards}
      @keyframes yc-ripple{to{transform:scale(7);opacity:0}}
      .yc-float{position:absolute;transform:translate(-50%,-50%);font-weight:800;font-size:15px;color:#fff;text-shadow:0 1px 3px rgba(0,40,80,.6);white-space:nowrap;animation:yc-float 1.6s ease-out forwards}
      .yc-float[data-kind="heart"]{font-size:20px}
      @keyframes yc-float{0%{opacity:0;transform:translate(-50%,-30%) scale(.7)}15%{opacity:1;transform:translate(-50%,-60%) scale(1.1)}100%{opacity:0;transform:translate(-50%,-260%) scale(1)}}

      /* ---------------------------------------------------------------- actors */
      .yc-actors{position:absolute;inset:0}
      .yc-actor{position:absolute;left:0;top:0;cursor:pointer;will-change:transform;transition:opacity .6s,filter .6s}
      .yc-actor-body{position:absolute;inset:0;will-change:transform}
      .yc-actor-sprite{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;pointer-events:none;filter:drop-shadow(0 0 1.5px rgba(255,255,255,.95)) drop-shadow(0 0 6px rgba(255,255,255,.45)) drop-shadow(0 10px 12px rgba(0,35,70,.28));animation:yc-bob var(--yc-bob,3.4s) ease-in-out infinite;animation-delay:var(--yc-delay,0s);transform-origin:50% 70%}
      @keyframes yc-bob{0%,100%{transform:translateY(0) rotate(-1.6deg)}50%{transform:translateY(-8px) rotate(1.6deg)}}
      .yc-actor[data-mode="play"]{--yc-bob:1.7s}
      .yc-actor[data-mode="sleep"]{--yc-bob:6s}
      .yc-actor[data-mode="sleep"] .yc-actor-sprite{filter:drop-shadow(0 0 1.5px rgba(255,255,255,.8)) brightness(.9) saturate(.85)}
      .yc-actor[data-mode="knock"] .yc-actor-body{animation:yc-knock 2.6s ease-in-out infinite}
      @keyframes yc-knock{0%,62%,100%{scale:1}68%{scale:1.06}74%{scale:1}80%{scale:1.06}86%{scale:1}}
      .yc-actor[data-dim="true"]{opacity:.5;filter:saturate(.55)}
      .yc-actor[data-selected="true"] .yc-actor-sprite{filter:drop-shadow(0 0 2px #fff) drop-shadow(0 0 14px rgba(255,255,255,.85)) drop-shadow(0 10px 12px rgba(0,35,70,.3))}
      .yc-actor-hop .yc-actor-sprite{animation:yc-hop .65s ease-out}
      /* 姿势层：有对应动作图时盖住表情层；吃东西那一下换成吃的动作。没有动作图就始终是表情层。 */
      .yc-actor-sprite[data-layer]{transition:opacity .25s}
      .yc-actor-sprite[data-layer="pose"],.yc-actor-sprite[data-layer="bite"]{opacity:0}
      .yc-actor-body[data-posed="true"]>.yc-actor-sprite[data-layer="face"]{opacity:0}
      .yc-actor-body[data-posed="true"]>.yc-actor-sprite[data-layer="pose"]{opacity:1}
      .yc-actor[data-eating="true"] .yc-actor-body[data-bite="true"]>.yc-actor-sprite{opacity:0}
      .yc-actor[data-eating="true"] .yc-actor-body[data-bite="true"]>.yc-actor-sprite[data-layer="bite"]{opacity:1}
      .yc-puff{position:absolute;width:9px;height:9px;margin:-4.5px 0 0 -4.5px;border-radius:50%;border:1.5px solid rgba(255,255,255,.85);background:radial-gradient(circle at 35% 30%,rgba(255,255,255,.9),rgba(255,255,255,.12) 60%);animation:yc-puff 2.6s ease-out forwards}
      .yc-puff[data-kind="trail"]{width:5px;height:5px;margin:-2.5px 0 0 -2.5px;animation-duration:1.3s}
      @keyframes yc-puff{0%{opacity:0;transform:translate(0,0) scale(.4)}12%{opacity:1}100%{opacity:0;transform:translate(6px,-90px) scale(1.15)}}
      /* 打开抽屉时 Q 版退场，正常比例的她站到抽屉旁边。 */
      .yc-aquarium[data-closeup="true"] .yc-actor[data-selected="true"]{opacity:0;pointer-events:none}
      /* 她站在抽屉旁时，切换栏让到左下角，不挡她。 */
      .yc-aquarium[data-closeup="true"] .yc-dock{left:16px;transform:none}
      .yc-closeup{position:absolute;bottom:0;right:calc(var(--yc-drawer,0px) - 18px);height:min(84%,700px);aspect-ratio:480/860;z-index:1150;pointer-events:none;animation:yc-closeup-in .45s cubic-bezier(.2,.8,.2,1)}
      .yc-closeup img{width:100%;height:100%;object-fit:contain;object-position:50% 100%;transform-origin:50% 100%;filter:drop-shadow(0 0 2px rgba(255,255,255,.9)) drop-shadow(0 16px 24px rgba(0,30,60,.35));animation:yc-breathe 4.8s ease-in-out infinite}
      @keyframes yc-closeup-in{from{opacity:0;transform:translateX(36px)}to{opacity:1;transform:none}}
      @keyframes yc-breathe{0%,100%{transform:scale(1,1)}50%{transform:scale(1.006,1.012)}}
      .yc-prop[data-earned]{animation:yc-fade .8s ease-out}
      .yc-prop-chest{filter:drop-shadow(0 0 10px rgba(255,220,120,.75))}
      @keyframes yc-hop{0%{transform:translateY(0) scale(1)}35%{transform:translateY(-26px) scale(1.06,.96)}70%{transform:translateY(4px) scale(.97,1.03)}100%{transform:translateY(0) scale(1)}}
      .yc-actor-tag{position:absolute;left:50%;top:-4px;transform:translate(-50%,-100%);display:flex;align-items:center;gap:5px;padding:2px 9px 2px 4px;border-radius:999px;background:rgba(255,255,255,.88);color:#123049;font-size:12px;font-weight:800;white-space:nowrap;box-shadow:0 3px 10px rgba(0,40,80,.18);opacity:.92;transition:transform .2s,opacity .2s;pointer-events:none}
      .yc-actor-tag i{width:16px;height:16px;border-radius:50%;background:var(--yc-tone);display:inline-flex;align-items:center;justify-content:center;color:#fff;font-style:normal;font-size:9px;font-weight:900}
      .yc-actor:hover .yc-actor-tag{opacity:1;transform:translate(-50%,-108%) scale(1.06)}
      .yc-actor-bubble{position:absolute;right:2%;top:6%;min-width:34px;height:34px;padding:0 8px;border-radius:17px 17px 17px 4px;background:#fff;display:flex;align-items:center;justify-content:center;font-size:17px;font-weight:800;color:#2d4b66;box-shadow:0 4px 12px rgba(0,40,80,.22);animation:yc-pop .35s ease-out;pointer-events:none}
      .yc-actor-bubble[data-kind="letter"]{pointer-events:auto;cursor:pointer;animation:yc-letter 1.3s ease-in-out infinite;background:#fff7e6}
      @keyframes yc-letter{0%,100%{transform:translateY(0) rotate(-6deg)}50%{transform:translateY(-6px) rotate(6deg)}}
      @keyframes yc-pop{from{transform:scale(.3);opacity:0}to{transform:scale(1);opacity:1}}
      .yc-zzz{position:absolute;right:16%;top:4%;pointer-events:none;color:#fff;font-weight:900;text-shadow:0 1px 4px rgba(0,30,60,.5)}
      .yc-zzz b{position:absolute;animation:yc-zzz 3s ease-in infinite;opacity:0}
      .yc-zzz b:nth-child(2){animation-delay:1s;font-size:14px}
      .yc-zzz b:nth-child(3){animation-delay:2s;font-size:18px}
      @keyframes yc-zzz{0%{opacity:0;transform:translate(0,0)}20%{opacity:1}100%{opacity:0;transform:translate(22px,-46px)}}

      /* ------------------------------------------------------------------- HUD */
      .yc-hud{position:absolute;left:14px;right:14px;top:12px;display:flex;justify-content:space-between;align-items:flex-start;gap:10px;z-index:1500;pointer-events:none}
      .yc-hud>div{display:flex;gap:8px;flex-wrap:wrap;pointer-events:auto}
      .yc-pill{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 12px;border-radius:999px;background:rgba(255,255,255,.78);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);color:#12324d;font-size:12.5px;font-weight:800;box-shadow:0 4px 14px rgba(0,40,80,.14);white-space:nowrap}
      .yc-pill b{font-weight:900}
      button.yc-pill{border:0;font:inherit;font-size:12.5px;font-weight:800;cursor:pointer}
      button.yc-pill:hover{background:#fff}
      button.yc-pill[data-primary="true"]{background:#ffb547;color:#4a2a00}
      button.yc-pill[data-primary="true"]:hover{background:#ffc366}
      button.yc-pill:disabled{opacity:.55;cursor:not-allowed}

      /* ------------------------------------------------------------------ dock */
      .yc-dock{position:absolute;left:calc((100% - var(--yc-drawer,0px)) / 2);bottom:12px;transform:translateX(-50%);transition:left .35s;display:flex;gap:6px;padding:8px 10px;border-radius:22px;background:rgba(255,255,255,.62);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);box-shadow:0 10px 30px rgba(0,40,80,.22);z-index:1500;max-width:calc(100% - var(--yc-drawer,0px) - 24px);overflow-x:auto}
      .yc-slot{position:relative;display:flex;flex-direction:column;align-items:center;gap:3px;width:72px;padding:4px 2px 3px;border:0;border-radius:14px;background:transparent;font:inherit;color:#12324d;cursor:pointer}
      .yc-slot:hover{background:rgba(255,255,255,.7)}
      .yc-slot[data-active="true"]{background:#fff;box-shadow:0 2px 10px rgba(0,40,80,.12)}
      .yc-slot>span{max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11.5px;font-weight:800}
      .yc-slot>small{font-size:10px;color:#4c6a85;font-weight:700}
      .yc-ring{position:relative;display:block;width:54px;height:54px;border-radius:50%;padding:4px;background:conic-gradient(var(--yc-tone) calc(var(--yc-p,0) * 1turn),rgba(18,50,77,.12) 0)}
      .yc-ring .yc-face{width:46px;height:46px;box-shadow:0 0 0 2px #fff}
      .yc-slot-empty .yc-ring{width:54px;height:54px}
      .yc-slot-badge{position:absolute;right:8px;top:0;font-size:15px;animation:yc-letter 1.3s ease-in-out infinite}
      .yc-slot-empty .yc-ring{background:none;border:2px dashed rgba(18,50,77,.35);display:flex;align-items:center;justify-content:center;font-size:22px;color:rgba(18,50,77,.55);font-weight:400}

      /* ---------------------------------------------------------------- drawer */
      .yc-drawer{position:absolute;top:12px;right:12px;bottom:12px;width:var(--yc-drawer-w,min(460px,46%));display:flex;flex-direction:column;border-radius:20px;background:var(--lwb-surface,#fff);color:var(--lwb-ink);box-shadow:0 20px 50px rgba(0,30,60,.35);z-index:2000;overflow:hidden;animation:yc-drawer .35s cubic-bezier(.2,.9,.3,1.1)}
      @keyframes yc-drawer{from{transform:translateX(40px);opacity:0}to{transform:none;opacity:1}}
      .yc-aquarium[data-compact="true"] .yc-drawer{left:12px;width:auto}
      .yc-drawer-head{display:flex;align-items:center;gap:12px;padding:14px 14px 10px;background:linear-gradient(180deg,color-mix(in srgb,var(--yc-tone) 16%,transparent),transparent)}
      .yc-drawer-head h2{font-size:17px;font-weight:900;line-height:1.2}
      .yc-drawer-head .yc-row{gap:5px;margin-top:4px}
      .yc-drawer-title{flex:1;min-width:0}
      .yc-icon{width:30px;height:30px;border:0;border-radius:50%;background:var(--lwb-page);color:var(--lwb-muted);font:inherit;font-size:16px;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}
      .yc-icon:hover{color:var(--lwb-ink);background:var(--lwb-line)}
      .yc-menu{position:absolute;right:52px;top:52px;display:flex;flex-direction:column;min-width:150px;padding:6px;border:1px solid var(--lwb-line);border-radius:12px;background:var(--lwb-surface);box-shadow:0 10px 30px rgba(0,30,60,.2);z-index:5}
      .yc-menu button{border:0;border-radius:8px;padding:8px 10px;background:transparent;color:var(--lwb-ink);font:inherit;font-size:13px;text-align:left;cursor:pointer}
      .yc-menu button:hover{background:var(--lwb-page)}
      .yc-menu button[data-danger="true"]{color:var(--yc-danger)}
      .yc-growth{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr) minmax(0,1.5fr);gap:6px;padding:4px 14px 8px}
      .yc-meter{display:flex;align-items:center;gap:7px;min-width:0}
      .yc-meter svg{flex:0 0 auto}
      .yc-meter b{display:block;font-size:12px;font-weight:800;line-height:1.2}
      .yc-meter span{display:block;font-size:11px;color:var(--lwb-muted);white-space:nowrap}
      .yc-meter[data-weak="true"] b{color:var(--yc-warn)}
      /* 喂饭是一笔账，不是进度：不画环，用一道竖线和两个成长环隔开。 */
      .yc-feed{display:flex;flex-direction:column;justify-content:center;gap:1px;min-width:0;padding-left:10px;border-left:1px solid var(--lwb-line);cursor:help}
      .yc-feed b{font-size:12px;font-weight:800;line-height:1.2}
      .yc-feed span{font-size:11px;line-height:1.35;color:var(--lwb-ink)}
      .yc-feed small{font-size:10.5px;line-height:1.35;color:var(--lwb-muted)}
      .yc-tip{padding:7px 10px;border-radius:10px;background:var(--yc-warn-soft);color:var(--yc-warn);font-size:12px;line-height:1.5}
      .yc-tip[data-tone="ok"]{background:var(--yc-accent-soft);color:var(--yc-accent)}
      .yc-drawer .yc-tip{margin:0 14px 8px}
      .yc-unlock{display:block;margin-top:4px;opacity:.9}
      .yc-letter{margin:0 14px 10px;padding:10px 12px;border-radius:12px;background:#fff7e6;border:1px solid #ffd99a;color:#4a3410;font-size:13px;line-height:1.6;animation:yc-pop .3s ease-out}
      body[data-ds-dark-theme] .yc-letter{background:#3e3024;border-color:#6b5230;color:#f6e3c4}
      .yc-letter b{display:block;margin-bottom:2px;font-size:11px;color:#b9770e}
      .yc-confirm{margin:0 14px 10px;padding:12px;border-radius:12px;border:1px solid var(--yc-danger-line);background:color-mix(in srgb,var(--yc-danger) 8%,var(--lwb-surface));font-size:13px;line-height:1.6;display:flex;flex-direction:column;gap:10px}
      .yc-details{margin:0 14px 8px;font-size:12px;color:var(--lwb-muted)}
      .yc-details summary{cursor:pointer;font-weight:700}
      .yc-details p{margin-top:6px;white-space:pre-wrap;line-height:1.6;max-height:140px;overflow:auto}
      .yc-chat{flex:1;min-height:0;display:flex;flex-direction:column;border-top:1px solid var(--lwb-line);overflow:hidden}
      .yc-voice-note{display:flex;align-items:center;gap:9px;margin:0 14px 8px;padding:7px 10px;border-radius:999px;font-size:12px;background:color-mix(in srgb,var(--yc-tone) 10%,var(--lwb-surface));color:var(--lwb-ink)}
      .yc-voice-note[data-tone="warn"]{background:color-mix(in srgb,var(--yc-danger) 8%,var(--lwb-surface));color:var(--yc-danger-strong)}
      /* 抽屉顶上那条语音的重播键。声音列表里的「试听」是另一个东西
         （.yc-voice-play），两者曾经共用一个类名，靠后那条把这条挤掉了。 */
      .yc-voice-replay{border:1px solid var(--lwb-line);border-radius:999px;padding:3px 10px;background:var(--lwb-surface);color:inherit;font:inherit;font-weight:700;cursor:pointer}
      .yc-voice-replay:disabled{cursor:default;opacity:.7}
      /* 会话里那条语音条。它渲染在宿主的 turnTail 槽位里，不在 .yc-page 之内，
         所以这里的变量都要自带兜底，不能指望 --lwb-* 被继承进来。 */
      .yc-vtail{display:flex;align-items:center;gap:8px;flex:0 0 auto;margin:6px 0 2px;font-size:12px}
      .yc-vtail-bar{display:flex;align-items:center;gap:9px;height:34px;padding:0 13px 0 10px;border:1px solid var(--lwb-line,#e3e8ee);border-radius:17px;background:var(--lwb-surface,#fff);color:var(--lwb-ink,#1d2733);font:inherit;cursor:pointer;transition:width .18s ease,border-color .14s ease}
      .yc-vtail-bar:hover{border-color:var(--yc-accent)}
      .yc-vtail-bar:focus-visible{outline:2px solid var(--yc-accent);outline-offset:2px}
      .yc-vtail-bar[data-busy="true"]{cursor:progress}
      .yc-vtail-bar[data-making="true"]{cursor:default;color:#5f6672;border-style:dashed}
      .yc-vtail-bar[data-making="true"]:hover{border-color:var(--lwb-line,#e3e8ee)}
      /* Six dots, while the sentence is being made into audio. It takes the place
         of the play triangle; 3px dots at a 1.5px gap read as a dashed line, so
         they are 4px with a 3px gap and the slot is 40px — the bar has the room,
         and the width is still the one the sentence earned. */
      .yc-vtail-dots{display:flex;flex:none;align-items:center;justify-content:center;gap:3px;width:40px;height:18px}
      .yc-vtail-dots i{display:block;width:4px;height:4px;border-radius:50%;background:var(--yc-accent);animation:yc-vtail-dot 1.05s ease-in-out infinite}
      .yc-vtail-dots i:nth-child(2){animation-delay:.1s}
      .yc-vtail-dots i:nth-child(3){animation-delay:.2s}
      .yc-vtail-dots i:nth-child(4){animation-delay:.3s}
      .yc-vtail-dots i:nth-child(5){animation-delay:.4s}
      .yc-vtail-dots i:nth-child(6){animation-delay:.5s}
      @keyframes yc-vtail-dot{0%,100%{opacity:.22;transform:translateY(0) scale(.85)}50%{opacity:1;transform:translateY(-2px) scale(1)}}
      .yc-vtail-icon{display:grid;width:18px;height:18px;flex:none;place-items:center;border-radius:50%;background:var(--yc-accent);color:#fff;font-size:9px;line-height:1}
      .yc-vtail-wave{display:flex;flex:none;align-items:center;gap:2px;height:14px}
      .yc-vtail-wave i{display:block;width:2.5px;height:100%;border-radius:1.5px;background:#7fb0ea;transform:scaleY(.55);transform-origin:center}
      .yc-vtail-wave i:nth-child(2){transform:scaleY(1)}
      .yc-vtail-wave i:nth-child(3){transform:scaleY(.72)}
      @keyframes yc-vtail-pulse{0%,100%{transform:scaleY(.35)}50%{transform:scaleY(1)}}
      .yc-vtail-bar[data-playing="true"] .yc-vtail-wave i{animation:yc-vtail-pulse .9s ease-in-out infinite}
      .yc-vtail-bar[data-playing="true"] .yc-vtail-wave i:nth-child(2){animation-delay:.15s}
      .yc-vtail-bar[data-playing="true"] .yc-vtail-wave i:nth-child(3){animation-delay:.3s}
      @media (prefers-reduced-motion: reduce){.yc-vtail-bar[data-playing="true"] .yc-vtail-wave i{animation:none}}
      @media (prefers-reduced-motion: reduce){.yc-vtail-dots i{animation:none;opacity:.55}
        .yc-vtail-dots i:nth-child(n+4){opacity:.35}}
      .yc-vtail-time{margin-left:auto;font-variant-numeric:tabular-nums;font-weight:700;letter-spacing:.02em}
      .yc-vtail-note{color:var(--yc-danger-strong);font-size:11.5px}
      body[data-ds-dark-theme] .yc-vtail-bar{border-color:#3a4a5c;background:#23313f;color:#e7eef6}
      body[data-ds-dark-theme] .yc-vtail-wave i{background:#6fa2d8}
      .yc-chat>*{flex:1;min-height:0}
      .yc-chat-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;color:var(--lwb-muted);font-size:13px;padding:20px;text-align:center}
      .yc-speak{display:flex;align-items:center;gap:8px;margin-top:8px;flex-wrap:wrap}

      /* ------------------------------------------------------------ overlays */
      .yc-overlay{position:absolute;inset:0;z-index:3000;display:flex;align-items:center;justify-content:center;padding:20px;background:rgba(6,30,60,.32);backdrop-filter:blur(5px);-webkit-backdrop-filter:blur(5px);animation:yc-fade .3s ease-out}
      @keyframes yc-fade{from{opacity:0}to{opacity:1}}
      .yc-empty-tank{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);z-index:1600;display:flex;flex-direction:column;align-items:center;gap:8px;padding:22px 26px;border-radius:20px;background:rgba(255,255,255,.82);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);box-shadow:0 10px 30px rgba(0,40,80,.2);color:#12324d;text-align:center}
      .yc-empty-tank b{font-size:17px;font-weight:900}
      .yc-empty-tank span{font-size:13px;color:#24506e}
      .yc-sheet{width:min(920px,100%);max-height:100%;overflow:auto;border-radius:22px;background:var(--lwb-surface,#fff);color:var(--lwb-ink);box-shadow:0 30px 70px rgba(0,20,50,.4);animation:yc-rise .4s cubic-bezier(.2,.9,.3,1.1)}
      @keyframes yc-rise{from{transform:translateY(24px) scale(.98);opacity:0}to{transform:none;opacity:1}}
      .yc-sheet-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:18px 22px 6px}
      .yc-sheet-head h2{font-size:19px;font-weight:900}
      .yc-archive{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:12px;padding:12px 22px 22px}
      .yc-archive-card{display:flex;align-items:center;gap:12px;padding:12px;border:1px solid var(--lwb-line);border-radius:14px}
      .yc-archive-card .yc-face{filter:saturate(.6)}
      .yc-archive-card div{flex:1;min-width:0}
      .yc-archive-card b{display:block;font-size:14px}
      .yc-archive-card div span{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}

      /* --------------------------------------------------------------- hatchery */
      .yc-hatch{display:grid;grid-template-columns:320px minmax(0,1fr);min-height:520px}
      @media (max-width:860px){.yc-hatch{grid-template-columns:minmax(0,1fr)}}
      .yc-hatch-stage{position:relative;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;padding:28px 18px;background:radial-gradient(circle at 50% 42%,color-mix(in srgb,var(--yc-tone) 30%,#fff) 0,color-mix(in srgb,var(--yc-tone) 12%,#eaf6fb) 46%,#d7eef7 100%);overflow:hidden;transition:background .6s}
      .yc-egg-shadow{width:170px;height:24px;margin-top:-30px;border-radius:50%;background:radial-gradient(rgba(0,50,90,.24),transparent 70%)}
      .yc-hatch-form{display:flex;flex-direction:column;gap:14px;padding:22px 24px 24px;min-width:0}
      .yc-hatch-form h2{font-size:20px;font-weight:900}
      .yc-hatch-form>p{color:var(--lwb-muted);font-size:13px;margin-top:-8px}
      .yc-eggs{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
      .yc-egg-pick{display:flex;align-items:center;gap:10px;border:1px solid var(--lwb-line);border-radius:12px;padding:9px 10px;background:var(--lwb-surface);color:var(--lwb-ink);text-align:left;cursor:pointer;font:inherit;min-width:0}
      .yc-egg-pick i{flex:0 0 auto;width:24px;height:30px;border-radius:50% 50% 46% 46%/60% 60% 40% 40%;background:radial-gradient(circle at 35% 28%,#fff 0 12%,transparent 34%),radial-gradient(circle at 66% 66%,rgba(255,255,255,.55) 0 10%,transparent 12%),var(--yc-tone);box-shadow:inset -3px -4px 0 rgba(0,0,0,.08)}
      .yc-egg-pick b{display:block;font-size:13.5px}
      .yc-egg-pick span{display:block;font-size:11.5px;color:var(--lwb-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .yc-egg-pick>div{min-width:0}
      .yc-egg-pick[data-active="true"]{border-color:var(--yc-tone);box-shadow:0 0 0 3px color-mix(in srgb,var(--yc-tone) 25%,transparent)}
      .yc-egg-pick:disabled{opacity:.45;cursor:not-allowed}
      .yc-egg{position:relative;width:164px;height:222px;z-index:1}
      .yc-egg-half{position:absolute;inset:0;border-radius:50% 50% 50% 50%/64% 64% 36% 36%;background:radial-gradient(circle at 34% 24%,rgba(255,255,255,.95) 0 8%,rgba(255,255,255,0) 26%),radial-gradient(circle at 68% 38%,rgba(255,255,255,.6) 0 7%,transparent 8%),radial-gradient(circle at 30% 62%,rgba(255,255,255,.5) 0 9%,transparent 10%),radial-gradient(circle at 72% 76%,rgba(255,255,255,.55) 0 6%,transparent 7%),linear-gradient(160deg,color-mix(in srgb,var(--yc-tone) 55%,#fff),var(--yc-tone));box-shadow:inset -14px -18px 0 rgba(0,0,0,.07),inset 6px 8px 0 rgba(255,255,255,.25);z-index:2;transition:transform .9s cubic-bezier(.3,1.4,.5,1),opacity .9s}
      .yc-egg-top{clip-path:polygon(0 0,100% 0,100% 50%,88% 44%,76% 53%,63% 43%,50% 54%,37% 43%,24% 53%,12% 44%,0 51%)}
      .yc-egg-bottom{clip-path:polygon(0 51%,12% 44%,24% 53%,37% 43%,50% 54%,63% 43%,76% 53%,88% 44%,100% 50%,100% 100%,0 100%)}
      .yc-egg-baby{position:absolute;left:50%;bottom:-6%;width:150%;max-width:none;transform:translateX(-50%) scale(.4);opacity:0;z-index:1;transition:transform .8s cubic-bezier(.3,1.6,.5,1) .25s,opacity .3s .2s;pointer-events:none;filter:drop-shadow(0 8px 12px rgba(0,40,80,.25))}
      .yc-egg[data-phase="idle"]{animation:yc-egg-idle 4s ease-in-out infinite;transform-origin:50% 90%}
      .yc-egg[data-phase="wobble"]{animation:yc-egg-wobble 1.1s ease-in-out infinite;transform-origin:50% 92%}
      .yc-egg[data-phase="hatched"] .yc-egg-top{transform:translate(-70px,-150px) rotate(-38deg);opacity:0}
      .yc-egg[data-phase="hatched"] .yc-egg-bottom{transform:translateY(60px) scale(.9);opacity:0;transition-delay:.15s}
      .yc-egg[data-phase="hatched"] .yc-egg-baby{transform:translateX(-50%) scale(1);opacity:1}
      @keyframes yc-egg-idle{0%,100%{transform:rotate(-2deg)}50%{transform:rotate(2deg)}}
      @keyframes yc-egg-wobble{0%,100%{transform:rotate(0)}15%{transform:rotate(-9deg)}30%{transform:rotate(8deg)}45%{transform:rotate(-5deg)}60%{transform:rotate(3deg)}75%{transform:rotate(0)}}
      .yc-flash{position:absolute;left:50%;top:44%;width:40px;height:40px;margin:-20px;border-radius:50%;background:radial-gradient(#fff,rgba(255,255,255,0) 70%);animation:yc-flash 1.1s ease-out forwards;pointer-events:none;z-index:3}
      @keyframes yc-flash{0%{transform:scale(.2);opacity:1}100%{transform:scale(14);opacity:0}}
      .yc-sparkle{position:absolute;color:#fff;font-size:18px;text-shadow:0 0 8px #fff;animation:yc-sparkle 1.6s ease-out forwards;pointer-events:none;z-index:3}
      @keyframes yc-sparkle{0%{opacity:0;transform:scale(.3)}30%{opacity:1;transform:scale(1.2)}100%{opacity:0;transform:translateY(-40px) scale(.8)}}
      .yc-hatch-caption{position:relative;z-index:2;min-height:44px;max-width:270px;text-align:center;font-size:13px;color:#24506e;font-weight:700}
      .yc-firstline{position:relative;z-index:2;max-width:280px;padding:12px 16px;border-radius:16px 16px 16px 4px;background:#fff;color:#16324a;font-size:15px;line-height:1.7;box-shadow:0 8px 20px rgba(0,40,80,.18)}
      .yc-firstline::after{content:"▍";animation:yc-caret 1s steps(1) infinite;color:var(--yc-tone)}
      .yc-firstline[data-done="true"]::after{content:""}
      @keyframes yc-caret{50%{opacity:0}}
      .yc-voices{display:grid;gap:7px}
      .yc-voice{display:flex;align-items:center;gap:8px;border:1px solid var(--lwb-line);border-radius:10px;padding:7px 10px;background:var(--lwb-surface)}
      .yc-voice[data-active="true"]{border-color:var(--yc-tone,var(--yc-accent));box-shadow:0 0 0 3px color-mix(in srgb,var(--yc-tone,var(--yc-accent)) 22%,transparent)}
      .yc-voice-pick{flex:1;display:flex;align-items:baseline;gap:8px;border:0;background:transparent;padding:0;font:inherit;color:var(--lwb-ink);text-align:left;cursor:pointer;min-width:0}
      .yc-voice-pick b{font-size:13.5px;font-weight:600}
      .yc-voice-pick em{font-style:normal;font-size:10.5px;letter-spacing:.06em;padding:1px 5px;border-radius:3px;background:var(--lwb-page);color:var(--lwb-muted);white-space:nowrap}
      .yc-voice-play{border:1px solid var(--lwb-line);border-radius:6px;padding:3px 9px;background:var(--lwb-surface);color:var(--lwb-muted);font:inherit;font-size:12px;cursor:pointer;white-space:nowrap}
      .yc-voice-play:hover{border-color:var(--yc-accent);color:var(--yc-accent)}
      .yc-upload{display:inline-flex;align-items:center;gap:6px;border:1px dashed var(--lwb-line);border-radius:8px;padding:5px 10px;font-size:12px;color:var(--lwb-muted);cursor:pointer}
      .yc-upload:hover{border-color:var(--yc-accent);color:var(--yc-accent)}
      .yc-upload input{display:none}

      /* ------------------------------------------------------------------ work */
      /* Jobs read like a to-do list on the left and a workbench on the right: the
         sentence she was given, the rope left, and what she actually did. */
      .yc-work{display:grid;grid-template-columns:300px minmax(0,1fr);gap:16px;align-items:start}
      @media (max-width:960px){.yc-work{grid-template-columns:minmax(0,1fr)}}
      .yc-jobs{display:flex;flex-direction:column;gap:6px}
      .yc-job{display:flex;flex-direction:column;gap:4px;width:100%;min-width:0;border:1px solid var(--lwb-line);border-radius:12px;padding:9px 11px;background:var(--lwb-surface);color:var(--lwb-ink);font:inherit;text-align:left;cursor:pointer}
      .yc-job:hover{border-color:color-mix(in srgb,var(--yc-tone) 45%,var(--lwb-line))}
      .yc-job[data-active="true"]{border-color:var(--yc-tone);box-shadow:0 0 0 3px color-mix(in srgb,var(--yc-tone) 20%,transparent)}
      .yc-job b{display:block;font-size:13px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .yc-job>span{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:11px;color:var(--lwb-muted)}
      .yc-job-new{border:1px dashed var(--lwb-line);border-radius:12px;padding:9px;background:transparent;color:var(--lwb-muted);font:inherit;font-size:12.5px;cursor:pointer}
      .yc-job-new:hover{border-color:var(--yc-tone);color:var(--yc-tone)}
      .yc-chip[data-tone="ok"]{background:color-mix(in srgb,var(--yc-ok) 15%,transparent);color:var(--yc-ok)}
      .yc-chip[data-tone="danger"]{background:color-mix(in srgb,var(--yc-danger) 13%,transparent);color:var(--yc-danger)}
      .yc-brief{display:flex;flex-direction:column;gap:10px}
      .yc-brief q{display:block;margin:0;padding:10px 12px;border-radius:12px;background:var(--yc-accent-soft);font-size:13.5px;line-height:1.68;white-space:pre-wrap;quotes:"「" "」"}
      .yc-brief q[data-folded="true"]{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;white-space:normal}
      .yc-meters{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}
      .yc-sliders{display:grid;gap:12px}
      .yc-slider{display:grid;grid-template-columns:58px minmax(0,1fr) 84px;gap:10px;align-items:center;font-size:12px;color:var(--lwb-muted)}
      .yc-when{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px;align-items:end}
      .yc-when>.yc-sub{grid-column:1/-1;margin:0}
      /* 周几是一排 30px 的小方块。名字必须跟日记的 .yc-day 分开：两个都叫
         .yc-day 时，这一条（更靠后）会把记忆页那一天的盒子压成 30px，把日记
         正文整块裁掉——同一份样式表里，后定义的赢。 */
      .yc-weekdays{display:flex;gap:4px;flex-wrap:wrap}
      .yc-weekday{min-width:32px;height:30px;border:1px solid var(--lwb-line);border-radius:8px;background:var(--lwb-surface);color:var(--lwb-ink);font:inherit;font-size:12px;cursor:pointer}
      .yc-weekday[data-active="true"]{border-color:var(--yc-tone);background:color-mix(in srgb,var(--yc-tone) 16%,transparent);font-weight:800}
      .yc-task-log{height:60vh;min-height:360px;margin-top:10px;border:1px solid var(--lwb-line);border-radius:12px;overflow:hidden;display:flex;flex-direction:column}
      .yc-record{display:flex;flex-direction:column;gap:8px}
      .yc-ledger{margin:0;padding:10px 12px;border:1px solid var(--lwb-line);border-radius:10px;background:var(--lwb-surface);color:var(--lwb-ink);font:inherit;font-size:12px;line-height:1.7;white-space:pre-wrap;word-break:break-word;max-height:200px;overflow:auto}
      .yc-notes{min-height:150px;font:inherit;font-size:12.5px;line-height:1.6;resize:vertical}
      /* 一件活的详情：最近一次整块展示，以前的每次一行，记录与过程默认收起。
         报告不在列表里展开，而是在 .yc-viewer 里占满窗口：列表本身不再自带滚动，
         只有页面一层滚动条。正文用默认墨色，成败只由状态标签表示。 */
      .yc-link{align-self:flex-start;border:0;background:transparent;padding:0;color:var(--yc-accent);font:inherit;font-size:12px;font-weight:700;cursor:pointer}
      .yc-latest{display:flex;flex-direction:column;gap:10px;padding:14px 16px;border:1px solid var(--lwb-line);border-radius:14px;background:var(--lwb-page)}
      .yc-latest[data-status="failed"]{border-color:color-mix(in srgb,var(--yc-danger) 40%,var(--lwb-line))}
      .yc-latest-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
      .yc-latest-head b{font-size:13px;font-weight:900}
      .yc-latest-text{margin:0;font-size:13.5px;line-height:1.7;white-space:pre-wrap;word-break:break-word;color:var(--lwb-ink)}
      .yc-outputs{display:flex;flex-direction:column;gap:6px}
      .yc-output{display:grid;grid-template-columns:auto minmax(0,max-content) minmax(0,1fr) auto;align-items:center;gap:8px;width:100%;padding:8px 10px;border:1px solid var(--lwb-line);border-radius:10px;background:var(--lwb-surface);color:var(--lwb-ink);text-align:left;cursor:pointer;font:inherit}
      .yc-output:hover{border-color:var(--yc-tone)}
      .yc-output i{font-style:normal}
      .yc-output b{font-size:12.5px;font-weight:800;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .yc-output small{color:var(--lwb-muted);font-size:11.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .yc-output-go{padding:3px 10px;border-radius:999px;background:var(--yc-accent);color:#fff;font-size:12px;font-weight:700;white-space:nowrap}
      .yc-film{display:flex;flex-direction:column;align-items:center;gap:14px;padding:24px}
      .yc-film img{max-width:min(360px,100%);max-height:56vh;border-radius:14px;border:1px solid var(--lwb-line);box-shadow:0 18px 40px rgba(16,24,39,.12)}
      .yc-film p{margin:0;max-width:520px;text-align:center;font-size:13px;line-height:1.7;color:var(--lwb-muted)}
      .yc-films{display:flex;flex-direction:column;gap:6px}
      .yc-film-item{display:flex;flex-direction:column;gap:2px;padding:8px 10px;border:1px solid var(--lwb-line);border-radius:10px;background:var(--lwb-surface)}
      .yc-film-item b{font-size:12.5px;font-weight:800;color:var(--lwb-ink)}
      .yc-film-item small{color:var(--lwb-muted);font-size:11.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .yc-history{display:flex;flex-direction:column}
      .yc-history h3{margin:0 0 6px;font-size:13px;font-weight:900}
      .yc-history-item{border-top:1px solid var(--lwb-line)}
      .yc-history-row{display:grid;grid-template-columns:88px 34px auto minmax(0,1fr) auto 12px;align-items:center;gap:10px;width:100%;padding:8px 4px;border:0;background:transparent;color:var(--lwb-muted);font:inherit;font-size:12.5px;text-align:left;cursor:pointer;white-space:nowrap}
      .yc-history-row:hover{background:var(--lwb-page)}
      .yc-history-row i{font-style:normal}
      .yc-history-when{color:var(--lwb-ink);font-variant-numeric:tabular-nums}
      .yc-history-body{display:flex;flex-direction:column;gap:8px;padding:2px 4px 12px}
      .yc-history-body p{margin:0;font-size:13px;line-height:1.65;white-space:pre-wrap;word-break:break-word;color:var(--lwb-ink)}
      .yc-fold{display:flex;flex-direction:column;gap:10px;padding-top:12px;border-top:1px solid var(--lwb-line)}
      .yc-fold-head{display:flex;align-items:baseline;gap:8px;border:0;background:transparent;padding:0;color:var(--lwb-ink);font:inherit;font-size:13px;text-align:left;cursor:pointer}
      .yc-fold-head i{font-style:normal;color:var(--lwb-muted)}
      .yc-fold-head b{font-weight:900}
      .yc-fold-head:hover b{color:var(--yc-accent)}
      .yc-viewer{position:fixed;inset:0;z-index:3000;display:grid;grid-template-rows:auto minmax(0,1fr);padding:20px;background:rgba(6,30,60,.55);animation:yc-fade .2s ease-out}
      .yc-viewer-bar{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:10px 12px;border:1px solid var(--lwb-line);border-bottom:0;border-radius:12px 12px 0 0;background:var(--lwb-surface)}
      .yc-viewer-title{display:flex;flex-direction:column;min-width:0;margin-right:auto}
      .yc-viewer-title b{font-size:14px;font-weight:800;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .yc-viewer-title small{font-size:11.5px;color:var(--lwb-muted)}
      .yc-viewer-frame{width:100%;height:100%;border:1px solid var(--lwb-line);border-radius:0 0 12px 12px;background:#fff}
      .yc-viewer-text{margin:0;overflow:auto;padding:16px 18px;border:1px solid var(--lwb-line);border-radius:0 0 12px 12px;background:var(--lwb-surface);color:var(--lwb-ink);font-size:12.5px;line-height:1.7;white-space:pre-wrap;word-break:break-word}
      .yc-viewer-note{margin:0;padding:24px;border:1px solid var(--lwb-line);border-radius:0 0 12px 12px;background:var(--lwb-surface)}
      @media (max-width:720px){.yc-viewer{padding:0}.yc-viewer-bar{border-radius:0}.yc-viewer-frame,.yc-viewer-text,.yc-viewer-note{border-radius:0}}
      .yc-browser-line{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:9px 12px;border:1px solid var(--lwb-line);border-radius:12px;background:var(--lwb-surface);font-size:12px;color:var(--lwb-muted)}
      .yc-browser-line b{color:var(--lwb-ink);font-weight:700}
      .yc-slider b{font-size:12.5px;color:var(--lwb-ink);text-align:right;white-space:nowrap}
      .yc-slider input{width:100%;margin:0;accent-color:var(--yc-tone)}
      .yc-widen{display:grid;gap:8px;padding:10px 12px;border-radius:12px;background:color-mix(in srgb,var(--yc-warn) 6%,var(--lwb-surface));border:1px dashed #e6c07a}
      .yc-widen .yc-sub{margin:0}
      .yc-hints{display:flex;flex-wrap:wrap;gap:6px}
      .yc-hint{border:1px solid var(--lwb-line);border-radius:999px;padding:4px 10px;background:var(--lwb-surface);color:var(--lwb-muted);font:inherit;font-size:12px;cursor:pointer;text-align:left}
      .yc-hint:hover{border-color:var(--yc-tone);color:var(--yc-tone)}
      .yc-disclosure{display:flex;flex-direction:column;gap:10px}
      .yc-disclosure>button{align-self:flex-start;border:0;background:transparent;padding:0;color:var(--yc-accent);font:inherit;font-size:12px;font-weight:700;cursor:pointer}
      .yc-away{display:inline-flex;align-items:center;gap:4px;color:#1b7aa8;font-weight:800}
      .yc-away::before{content:"";width:5px;height:5px;border-radius:50%;background:currentColor;animation:yc-away 1.6s ease-in-out infinite}
      @keyframes yc-away{0%,100%{opacity:.35}50%{opacity:1}}

      /* ---------------------------------------------------------- celebration */
      .yc-celebrate{position:absolute;inset:0;z-index:2500;display:flex;align-items:center;justify-content:center;pointer-events:auto;cursor:pointer;background:radial-gradient(circle at 50% 45%,rgba(255,240,180,.55),rgba(255,240,180,0) 45%);animation:yc-fade .4s ease-out}
      .yc-celebrate-beam{position:absolute;left:50%;top:-10%;width:220px;height:120%;margin-left:-110px;background:linear-gradient(180deg,rgba(255,250,210,.9),rgba(255,250,210,0));filter:blur(14px);animation:yc-beam 2.4s ease-out infinite}
      @keyframes yc-beam{0%,100%{opacity:.5}50%{opacity:.9}}
      .yc-celebrate-card{position:relative;padding:22px 34px;border-radius:24px;background:rgba(255,255,255,.94);text-align:center;box-shadow:0 20px 60px rgba(120,80,0,.3);animation:yc-rise .5s cubic-bezier(.2,1.4,.4,1)}
      .yc-celebrate-card small{display:block;font-size:12px;font-weight:800;letter-spacing:.2em;color:#c98300}
      .yc-celebrate-unlocks{margin:10px 0 0;padding:0;list-style:none;display:grid;gap:4px;font-size:13px;color:#7a5a10}
      .yc-celebrate-unlocks li::before{content:"✦ ";color:#e0a400}
      .yc-celebrate-card b{display:block;margin:6px 0 4px;font-size:26px;font-weight:900;color:#2a2410}
      .yc-celebrate-card span{font-size:13px;color:#6b5a2e}

      @media (prefers-reduced-motion: reduce){
        .yc-aquarium *,.yc-aquarium *::before,.yc-aquarium *::after,.yc-hero *{animation:none !important;transition:none !important}
      }
    `;

    /* ------------------------------------------------------------- vocabulary */

    const STAGE = { born: '刚出生', familiar: '熟悉', close: '亲近', bonded: '离不开' };
    /** Body size by stage: growing up is something you can see from across the room. */
    const STAGE_SCALE = { born: 0.7, familiar: 0.82, close: 0.92, bonded: 1.02 };
    /*
     * What each stage adds to how she lives in the tank, cumulatively. Growing up
     * used to be a bigger sprite and nothing else; each stage now brings a habit,
     * an effect and a piece of furniture. `unlocks` is what the drawer promises for
     * the next stage, so its wording has to match what the code below does.
     */
    const STAGE_PERKS = [
      { stage: 'familiar', perks: { follow: true, trail: true }, unlocks: ['你的指针靠近时会跟着游', '游快了会拖一串泡泡', '缸里长出一丛珊瑚'] },
      { stage: 'close', perks: { greet: true, brave: true }, unlocks: ['你一打开鱼缸就游到玻璃前迎你', '你敲玻璃时不再躲开，会凑过来看', '缸里多一座小城堡'] },
      { stage: 'bonded', perks: { hearts: true }, unlocks: ['身边时不时冒小爱心', '缸底的宝箱打开了'] },
    ];
    const STAGE_ORDER = ['born', ...STAGE_PERKS.map((item) => item.stage)];
    const stageRank = (stage) => Math.max(0, STAGE_ORDER.indexOf(stage));
    function perksOf(stage) {
      return Object.assign({}, ...STAGE_PERKS.slice(0, stageRank(stage)).map((item) => item.perks));
    }
    const unlocksOf = (stage) => STAGE_PERKS.find((item) => item.stage === stage)?.unlocks || [];
    /** Behaviours that have a Q-version pose of their own; the rest wear the emotion frame. */
    const POSE_OF = { sleep: 'sleep', knock: 'knock', play: 'play' };
    const MOOD = {
      neutral: '平常', happy: '高兴', excited: '兴奋', shy: '害羞', sad: '委屈', lonely: '孤单',
      angry: '炸毛', tired: '困倦', worried: '担心', proud: '得意', curious: '好奇', sulky: '闹别扭',
    };
    const MOOD_ICON = {
      neutral: '', happy: '♪', excited: '✨', shy: '😳', sad: '💧', lonely: '🫧',
      angry: '💢', tired: '💤', worried: '💦', proud: '😤', curious: '❓', sulky: '😒',
    };
    /** `fed` is shown, never a growth signal; see `Feed`. */
    const SIGNAL = { fed: '喂饭', days: '相处', turns: '对话' };
    /** Six personas share one face; the colour is how you tell them apart at a glance. */
    const TONE = {
      pet: '#38b6e8', daughter: '#ff8fb7', roommate: '#2fbf8a',
      sister: '#a07bf5', childhood: '#f5a524', attendant: '#5b7cff',
    };
    const PERSONA_FALLBACK = [
      { id: 'pet', name: '小动物', hint: '黏人、简单，说话短' },
      { id: 'daughter', name: '小孩', hint: '好奇、认生，会闹' },
      { id: 'roommate', name: '室友', hint: '嘴硬、拆台，会管你' },
      { id: 'sister', name: '姐姐', hint: '会安排你，也会管你' },
      { id: 'childhood', name: '青梅竹马', hint: '熟得不用客气' },
      { id: 'attendant', name: '侍从', hint: '周到、克制，记得规矩' },
    ];
    const PERMISSIONS = [
      { key: 'offline', label: '你不在时', options: [['off', '什么都别做'], ['think', '只整理自己的事'], ['speak', '可以留话']] },
    ];
    const MAX_FISH = 6;
    const toneOf = (persona) => TONE[persona] || TONE.pet;

    /* ------------------------------------------------------------------ RPC */

    /*
     * Every failure leaves here as an Error with a sentence in it.
     *
     * A rejection can arrive as a bare object off the wire, and `catch (err)`
     * blocks all over this file do `setError(err.message)` — against `undefined`
     * that renders an empty `<p>`, so a failed click looks exactly like a click
     * that did nothing. The hatch screen spent a release reading as "the button
     * is dead" for this reason.
     */
    const api = async (method, request) => {
      try {
        return await ui.api('yuchi', '鱼池服务请求失败。')(method, request);
      } catch (error) {
        throw new Error(error?.message || '鱼池服务暂时连不上，请稍后重试。');
      }
    };

    function useQuery(method, request, dependency = '') {
      const [value, setValue] = React.useState(null);
      const [error, setError] = React.useState('');
      const live = React.useRef(false);
      const sequence = React.useRef(0);
      /* `extra` rides along with one call only, e.g. `{ fresh: true }` to re-detect. */
      const refresh = React.useCallback((extra) => {
        const ticket = ++sequence.current;
        return api(method, extra && typeof extra === 'object' && !('nativeEvent' in extra) ? { ...request, ...extra } : request)
          .then((next) => { if (live.current && ticket === sequence.current) { setValue(next); setError(''); } })
          .catch((err) => { if (live.current && ticket === sequence.current) setError(err.message); });
      }, [method, dependency]);
      React.useEffect(() => {
        live.current = true;
        refresh();
        return () => { live.current = false; sequence.current++; };
      }, [refresh]);
      return { value, error, refresh, setValue };
    }

    /**
     * Which fish the memory and settings pages are about. Shared across pages in
     * memory, and mirrored to the host so a reload lands on the same fish.
     */
    const focus = { id: null };
    function chooseFish(id) {
      focus.id = id;
      api('select', { fishId: id }).catch(() => {});
    }

    /* -------------------------------------------------------------- helpers */

    /**
     * How long the hatch may wait for a model before the page says so.
     *
     * Her first line is a model turn, and nothing on that path has a deadline of
     * its own — `ask()` sends the prompt and waits for the Session to go idle.
     * A request that never answers leaves the sheet `busy` forever: the egg keeps
     * wobbling, the button reads 正在孵化…, and `requestClose` refuses to close
     * because a birth is "in flight". That is the worst outcome this screen can
     * produce, so it gets a ceiling.
     */
    const BIRTH_TIMEOUT_MS = 120000;

    /**
     * Race a page call against a deadline.
     *
     * The call itself is not cancelled — it may still finish on the host — so the
     * message says the fish may already be in the tank rather than claiming the
     * attempt failed.
     */
    function withTimeout(promise, ms, message) {
      let timer;
      return Promise.race([
        promise,
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); }),
      ]).finally(() => clearTimeout(timer));
    }

    function relative(iso) {
      const time = Date.parse(String(iso || ''));
      if (!Number.isFinite(time)) return '';
      const minutes = Math.round((Date.now() - time) / 60000);
      if (minutes < 1) return '刚刚';
      if (minutes < 60) return `${minutes} 分钟前`;
      const hours = Math.round(minutes / 60);
      if (hours < 24) return `${hours} 小时前`;
      return `${Math.round(hours / 24)} 天前`;
    }

    /** A time still to come, as a person says it: 「今天 21:00」「明天 09:00」「11月3日 21:00」. */
    function upcoming(iso) {
      const date = new Date(String(iso || ''));
      if (!Number.isFinite(date.getTime())) return '';
      const clock = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
      const days = Math.round((new Date(date).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86_400_000);
      if (days === 0) return `今天 ${clock}`;
      if (days === 1) return `明天 ${clock}`;
      return `${date.getMonth() + 1}月${date.getDate()}日 ${clock}`;
    }

    /** A moment already past, as a short stamp: 「10-30 15:17」. */
    function stampOf(iso) {
      const date = new Date(String(iso || ''));
      if (!Number.isFinite(date.getTime())) return '';
      const two = (value) => String(value).padStart(2, '0');
      return `${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`;
    }

    const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
    const wan = (value) => {
      const number = Number(value) || 0;
      return number >= 10000 ? `${(number / 10000).toFixed(number >= 100000 ? 0 : 1)} 万` : String(Math.round(number));
    };
    const bytesText = (value) => {
      const size = Number(value) || 0;
      if (size >= 1024 * 1024) return `${(size / 1024 / 1024).toFixed(1)} MB`;
      if (size >= 1024) return `${Math.round(size / 1024)} KB`;
      return `${size} B`;
    };
    const fileNameOf = (path) => String(path || '').split('/').pop();
    const fileDirOf = (path) => String(path || '').split('/').slice(0, -1).join('/');
    function hashOf(text) {
      let hash = 7;
      for (const char of String(text || '')) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
      return hash;
    }

    /** Same rule as the host's `inQuietHours`: a window may wrap midnight. */
    function inQuietHours(date, window) {
      if (window?.off === true) return false;
      const from = Number(window?.from);
      const to = Number(window?.to);
      if (!Number.isFinite(from) || !Number.isFinite(to) || from === to) return false;
      const hour = date.getHours();
      return from < to ? hour >= from && hour < to : hour >= from || hour < to;
    }

    /** The water follows the user's real clock: that is half of "she lives here". */
    function periodOf(hour) {
      if (hour >= 5 && hour < 8) return 'dawn';
      if (hour >= 8 && hour < 17) return 'day';
      if (hour >= 17 && hour < 19) return 'dusk';
      return 'night';
    }
    const PERIOD = { dawn: ['🌅', '清晨'], day: ['☀️', '白天'], dusk: ['🌇', '傍晚'], night: ['🌙', '夜里'] };

    const store = (key) => {
      try { return globalThis.localStorage?.getItem(key) || ''; } catch { return ''; }
    };
    const remember = (key, value) => {
      try { globalThis.localStorage?.setItem(key, value); } catch { /* private mode: forget it */ }
    };

    /* --------------------------------------------------------------- sprites */

    /* Sprites are data URLs, one round trip per frame. Empty answers are cached too:
       a missing asset must not turn into a request loop. The key carries the persona,
       because 「开心」 on six personas is six different faces. */
    const images = new Map();
    function loadImage(method, key, persona) {
      const cacheKey = `${method}:${persona || ''}:${key || ''}`;
      if (images.has(cacheKey)) return Promise.resolve(images.get(cacheKey));
      return api(method, { key, persona })
        .then((result) => { const url = result?.dataUrl || null; images.set(cacheKey, url); return url; })
        .catch(() => { images.set(cacheKey, null); return null; });
    }

    /**
     * Keeps showing the previous frame until the next one has arrived: no blank flash.
     * `hold: false` is for art that may not exist (a pose): a missing frame must
     * clear the picture, not leave the last pose on screen. No key, no image.
     */
    function useImage(method, key, persona, { hold = true } = {}) {
      const [src, setSrc] = React.useState(() => images.get(`${method}:${persona || ''}:${key || ''}`) || null);
      React.useEffect(() => {
        if (!key) { if (!hold) setSrc(null); return undefined; }
        let live = true;
        if (!hold) setSrc(images.get(`${method}:${persona || ''}:${key}`) || null);
        loadImage(method, key, persona).then((url) => { if (live && (url || !hold)) setSrc(url); });
        return () => { live = false; };
      }, [method, key, persona]);
      return key ? src : null;
    }

    function Face({ persona, emotion }) {
      const src = useImage('chibiSprite', MOOD[emotion] ? emotion : 'neutral', persona);
      return h('span', { className: 'yc-face', style: { '--yc-tone': toneOf(persona) } },
        src ? h('img', { src, alt: '', draggable: false }) : null);
    }

    /* -------------------------------------------------------------- behaviour */

    /** Where in the usable water each behaviour likes to be, as fractions. */
    const ZONES = {
      open: { x: [0.08, 0.92], y: [0.12, 0.8] },
      front: { x: [0.3, 0.7], y: [0.32, 0.62] },
      glass: { x: [0.22, 0.78], y: [0.28, 0.55] },
      floor: { x: [0.1, 0.9], y: [0.97, 1] },
      left: { x: [0.02, 0.16], y: [0.6, 0.95] },
      right: { x: [0.84, 0.98], y: [0.6, 0.95] },
      edgeLeft: { x: [0.02, 0.14], y: [0.2, 0.75] },
      edgeRight: { x: [0.86, 0.98], y: [0.2, 0.75] },
      low: { x: [0.1, 0.9], y: [0.55, 0.95] },
    };

    /**
     * What a fish is doing right now, from what the host knows about it.
     *
     * The host already tracks mood, silence, unanswered notes and quiet hours; this
     * turns them into something you can see from across the room. Pure, so it can be
     * tested without a browser, and so the scene never invents a state the host does
     * not have.
     *
     * @returns {{ mode: string, speed: number, zone: string, bubble: string|null, follow: boolean, emotion: string, letter: boolean }}
     */
    function behaviorOf(fish, { now = Date.now(), quiet = false, letterRead = false, selected = false } = {}) {
      const emotion = MOOD[fish?.mood?.emotion] ? fish.mood.emotion : 'neutral';
      const letter = Boolean(fish?.mood?.lastProactive?.text) && !letterRead;
      const last = Math.max(Date.parse(fish?.relation?.lastTurnAt || '') || 0, Date.parse(fish?.birth?.at || '') || 0);
      const silentDays = last ? (now - last) / 86_400_000 : 0;
      const perks = perksOf(fish?.relation?.stage);
      const base = { mode: 'wander', speed: 1, zone: 'open', bubble: null, follow: perks.follow ? 'near' : false, emotion, letter, perks };
      if (selected) return { ...base, mode: 'attend', speed: 0.7, zone: 'front', bubble: letter ? 'letter' : 'mood' };
      if (quiet || emotion === 'tired') return { ...base, emotion: 'tired', mode: 'sleep', speed: 0.22, zone: 'floor', bubble: letter ? 'letter' : 'zzz' };
      if (letter) return { ...base, mode: 'knock', speed: 0.9, zone: 'glass', bubble: 'letter' };
      if (emotion === 'lonely' || silentDays >= 3) {
        return { ...base, mode: 'hide', speed: 0.35, zone: hashOf(fish?.id) % 2 ? 'left' : 'right', bubble: silentDays >= 7 ? 'sigh' : 'mood' };
      }
      if (emotion === 'sulky' || emotion === 'angry') return { ...base, mode: 'sulk', speed: 0.5, zone: hashOf(fish?.id) % 2 ? 'edgeLeft' : 'edgeRight', bubble: 'mood' };
      if (emotion === 'happy' || emotion === 'excited' || emotion === 'proud') return { ...base, mode: 'play', speed: 1.7, bubble: 'mood' };
      if (emotion === 'curious') return { ...base, mode: 'peek', speed: 1.1, follow: true, bubble: 'mood' };
      if (emotion === 'sad' || emotion === 'worried' || emotion === 'shy') return { ...base, mode: 'drift', speed: 0.5, zone: 'low', bubble: 'mood' };
      return base;
    }

    /* ------------------------------------------------------------ the world */

    /**
     * The motion state of the scene, outside React.
     *
     * Sixty frames a second through `setState` would re-render the whole page; the
     * world instead writes transforms straight onto the fish elements it was handed.
     * React owns *what* is in the tank, the world owns *where* it is.
     */
    function createWorld() {
      const world = {
        actors: new Map(),
        fish: new Map(),
        pellets: [],
        rect: { w: 0, h: 0 },
        drawer: 0,
        dock: 134,
        cursor: { x: 0, y: 0, inside: false },
        lure: null,
        entering: null,
        fx: null,
        usable() {
          return { x0: 0, x1: Math.max(200, this.rect.w - this.drawer), y0: 50, y1: Math.max(120, this.rect.h - this.dock) };
        },
        boxOf(size) {
          const usable = this.usable();
          const mx = size * 0.4;
          const top = size * 0.55;
          const bottom = size * 0.48;
          return {
            x0: usable.x0 + mx, x1: Math.max(usable.x0 + mx + 1, usable.x1 - mx),
            y0: usable.y0 + top, y1: Math.max(usable.y0 + top + 1, usable.y1 - bottom),
          };
        },
        pick(box, zoneKey) {
          const zone = ZONES[zoneKey] || ZONES.open;
          const fx = zone.x[0] + Math.random() * (zone.x[1] - zone.x[0]);
          const fy = zone.y[0] + Math.random() * (zone.y[1] - zone.y[0]);
          return { x: box.x0 + fx * (box.x1 - box.x0), y: box.y0 + fy * (box.y1 - box.y0) };
        },
        spark(x, y, text, kind) {
          if (!this.fx) return;
          const el = document.createElement('div');
          el.className = 'yc-float';
          if (kind) el.dataset.kind = kind;
          el.textContent = text;
          el.style.left = `${x}px`;
          el.style.top = `${y}px`;
          this.fx.append(el);
          setTimeout(() => el.remove(), 1700);
        },
        /** A bubble from her mouth, or a short one off her tail when she swims fast. */
        puff(x, y, kind) {
          if (!this.fx) return;
          const el = document.createElement('i');
          el.className = 'yc-puff';
          if (kind) el.dataset.kind = kind;
          el.style.left = `${x}px`;
          el.style.top = `${y}px`;
          this.fx.append(el);
          setTimeout(() => el.remove(), kind === 'trail' ? 1300 : 2600);
        },
        ripple(x, y) {
          if (!this.fx) return;
          const el = document.createElement('i');
          el.className = 'yc-ripple';
          el.style.left = `${x}px`;
          el.style.top = `${y}px`;
          this.fx.append(el);
          setTimeout(() => el.remove(), 1000);
        },
        /** Food is real: it only falls when a conversation actually burned tokens. */
        feed(fishId, amount, time) {
          const actor = this.actors.get(fishId);
          const info = this.fish.get(fishId);
          if (!actor?.pos || !info || !this.fx) return;
          const count = clamp(Math.round(Math.log10((Number(amount) || 0) + 1) * 2), 3, 9);
          const usable = this.usable();
          for (let index = 0; index < count; index += 1) {
            const el = document.createElement('i');
            el.className = 'yc-pellet';
            this.fx.append(el);
            const x = clamp(actor.pos.x + (Math.random() - 0.5) * info.size * 1.3, usable.x0 + 20, usable.x1 - 20);
            this.pellets.push({ fishId, el, x, y: 22 + Math.random() * 26, vy: 34 + Math.random() * 22, phase: Math.random() * 6, born: time, rest: 0, label: index === 0 ? `+${wan(amount)}` : '' });
          }
          this.ripple(actor.pos.x, 24);
        },
        /** A tap on the glass: the bold ones come to look, the shy ones dart off. */
        poke(x, y, time) {
          this.ripple(x, y);
          for (const [id, actor] of this.actors) {
            const info = this.fish.get(id);
            if (!actor.pos || !info) continue;
            const dx = actor.pos.x - x;
            const dy = actor.pos.y - y;
            const distance = Math.hypot(dx, dy) || 1;
            if (distance > 280) continue;
            const mode = info.behavior.mode;
            if (mode === 'sleep') continue;
            // Close enough and she comes to see what you knocked at, shy or not.
            const brave = info.behavior.perks?.brave && mode !== 'hide';
            if (brave || mode === 'play' || mode === 'peek' || mode === 'wander' || mode === 'attend') {
              actor.target = { x, y: y + info.size * 0.15 };
              actor.retargetAt = time + 2600;
            } else {
              actor.vel.x += (dx / distance) * 320;
              actor.vel.y += (dy / distance) * 200;
            }
          }
        },
      };
      return world;
    }

    /*
     * The body between frames: what makes one picture read as a swimmer.
     *
     * Turning passes through edge-on instead of snapping; swimming squashes and
     * stretches in time with speed; a bite is a quick gulp; a happy fish rolls over
     * now and then. It also times what she gives off — a bubble now and then, a
     * trail when she is fast (from 熟悉), hearts (from 离不开), a wave when an old
     * friend greets you. All of it is transforms and a few short-lived elements.
     */
    function bodyPose(world, actor, behavior, size, cruise, dt, time) {
      const perks = behavior.perks || {};
      actor.face = (actor.face ?? actor.dir) + (actor.dir - (actor.face ?? actor.dir)) * Math.min(1, dt * 7);
      const facing = Math.sign(actor.face || actor.dir) * Math.max(0.12, Math.abs(actor.face));
      const speed = clamp(Math.hypot(actor.vel.x, actor.vel.y) / Math.max(cruise, 1), 0, 1.6);
      actor.kick = (actor.kick || 0) + dt * (3.5 + speed * 7);
      const wobble = Math.sin(actor.kick) * 0.035 * Math.min(1, speed);
      let sx = 1 + wobble;
      let sy = 1 - wobble;
      if (actor.chompAt && time - actor.chompAt < 320) {
        const gulp = Math.sin((Math.PI * (time - actor.chompAt)) / 320) * 0.14;
        sx *= 1 + gulp;
        sy *= 1 - gulp * 0.6;
      }
      let spin = 0;
      if (behavior.mode === 'play') {
        actor.nextSpin ??= time + 2500 + Math.random() * 4000;
        if (time > actor.nextSpin) { actor.spinAt = time; actor.nextSpin = time + 4500 + Math.random() * 6500; }
      }
      if (actor.spinAt && time - actor.spinAt < 750) {
        const turn = (time - actor.spinAt) / 750;
        spin = 360 * (turn < 0.5 ? 2 * turn * turn : 1 - ((-2 * turn + 2) ** 2) / 2) * -actor.dir;
      }
      const eating = actor.eatUntil > time ? 'true' : 'false';
      if (actor.wrap.dataset.eating !== eating) actor.wrap.dataset.eating = eating;

      // The art faces left, so her mouth is on the side she is heading to.
      const mouth = { x: actor.pos.x - actor.dir * size * 0.26, y: actor.pos.y - size * 0.12 };
      if (!actor.leaving && behavior.mode !== 'sleep') {
        actor.nextPuff ??= time + 2000 + Math.random() * 8000;
        if (time > actor.nextPuff) { world.puff(mouth.x, mouth.y); actor.nextPuff = time + 5000 + Math.random() * 9000; }
        // A trail is for a dash, not for cruising: a quiet tank must stay quiet.
        if (perks.trail && speed > 1.15 && time > (actor.nextTrail || 0)) {
          world.puff(actor.pos.x + actor.dir * size * 0.32, actor.pos.y + size * 0.05, 'trail');
          actor.nextTrail = time + 420;
        }
        if (perks.hearts) {
          actor.nextHeart ??= time + 4000 + Math.random() * 8000;
          if (time > actor.nextHeart) { world.spark(actor.pos.x, actor.pos.y - size * 0.45, '♥', 'heart'); actor.nextHeart = time + 9000 + Math.random() * 9000; }
        }
      }
      if (actor.waveAt && time > actor.waveAt) { world.spark(actor.pos.x, actor.pos.y - size * 0.45, '👋'); actor.waveAt = null; }
      return { sx: sx * facing, sy, spin };
    }

    function step(world, dt, time) {
      if (!world.rect.w) return;
      const usable = world.usable();
      const entries = [...world.actors.entries()];
      for (const [id, actor] of entries) {
        const info = world.fish.get(id);
        if (!info || !actor.wrap || !actor.body) continue;
        const { behavior, size } = info;
        const box = world.boxOf(size);
        if (!actor.pos) {
          const entering = world.entering === id;
          actor.pos = entering ? { x: (box.x0 + box.x1) / 2, y: -size } : world.pick(box, behavior.zone);
          actor.vel = { x: 0, y: entering ? 120 : 0 };
          actor.dir = Math.random() < 0.5 ? 1 : -1;
          actor.target = entering ? { x: (box.x0 + box.x1) / 2, y: (box.y0 + box.y1) / 2 } : null;
          actor.retargetAt = time + (entering ? 2500 : 0);
          if (entering) world.entering = null;
          // An old friend comes to the glass when you open the tank, and waves.
          if (!entering && behavior.perks?.greet && behavior.mode !== 'sleep' && behavior.mode !== 'hide') {
            actor.target = world.pick(box, 'glass');
            actor.zone = behavior.zone;
            actor.retargetAt = time + 4200;
            actor.waveAt = time + 1800;
          }
        }
        let target;
        let urgency = behavior.speed;
        const pellet = actor.leaving ? null : world.pellets
          .filter((item) => item.fishId === id)
          .sort((a, b) => Math.hypot(a.x - actor.pos.x, a.y - actor.pos.y) - Math.hypot(b.x - actor.pos.x, b.y - actor.pos.y))[0];
        if (actor.leaving) {
          target = { x: actor.pos.x + 40, y: -size * 1.2 };
          urgency = 2;
        } else if (pellet) {
          target = { x: pellet.x, y: pellet.y + size * 0.2 };
          urgency = Math.max(1.6, behavior.speed);
        } else if (behavior.follow && world.cursor.inside && world.cursor.x < usable.x1
          && (behavior.follow !== 'near' || Math.hypot(world.cursor.x - actor.pos.x, world.cursor.y - actor.pos.y) < size * 1.7)) {
          target = { x: clamp(world.cursor.x, box.x0, box.x1), y: clamp(world.cursor.y + size * 0.25, box.y0, box.y1) };
        } else {
          const outside = actor.target && (actor.target.x > box.x1 + 1 || actor.target.x < box.x0 - 1
            || actor.target.y > box.y1 + 1 || actor.target.y < box.y0 - 1);
          if (!actor.target || outside || actor.zone !== behavior.zone || time > actor.retargetAt
            || Math.hypot(actor.target.x - actor.pos.x, actor.target.y - actor.pos.y) < size * 0.12) {
            actor.target = world.pick(box, behavior.zone);
            actor.zone = behavior.zone;
            actor.retargetAt = time + (2600 + Math.random() * 5200) / Math.max(0.4, behavior.speed);
          }
          target = { x: clamp(actor.target.x, box.x0, box.x1), y: clamp(actor.target.y, box.y0, box.y1) };
        }
        const cruise = urgency * clamp(world.rect.w * 0.05, 36, 90);
        const dx = target.x - actor.pos.x;
        const dy = target.y - actor.pos.y;
        const distance = Math.hypot(dx, dy);
        const arrive = Math.min(1, distance / (size * 0.9));
        let ax = distance > 1 ? (dx / distance) * cruise * arrive : 0;
        let ay = distance > 1 ? (dy / distance) * cruise * arrive * 0.8 : 0;
        // Personal space: fish nudge each other apart instead of stacking.
        for (const [otherId, other] of entries) {
          if (otherId === id || !other.pos) continue;
          const ox = actor.pos.x - other.pos.x;
          const oy = actor.pos.y - other.pos.y;
          const gap = Math.hypot(ox, oy) || 1;
          const room = size * 0.55;
          if (gap < room) { ax += (ox / gap) * (room - gap) * 2.2; ay += (oy / gap) * (room - gap) * 1.2; }
        }
        const ease = Math.min(1, dt * 2.2);
        actor.vel.x += (ax - actor.vel.x) * ease;
        actor.vel.y += (ay - actor.vel.y) * ease;
        actor.pos.x += actor.vel.x * dt;
        actor.pos.y += actor.vel.y * dt;
        if (!actor.leaving) {
          actor.pos.x = clamp(actor.pos.x, box.x0, box.x1);
          if (actor.pos.y > box.y1) actor.pos.y = box.y1;
          if (actor.pos.y < box.y0 && actor.vel.y <= 0) actor.pos.y = box.y0;
        }
        // The art faces left with the tail on the right, so swimming right flips it.
        if (behavior.mode === 'sulk') actor.dir = actor.pos.x > (usable.x0 + usable.x1) / 2 ? -1 : 1;
        else if (Math.abs(actor.vel.x) > 8) actor.dir = actor.vel.x > 0 ? -1 : 1;
        const tilt = clamp((actor.vel.y / Math.max(cruise, 1)) * 9, -9, 9) * -actor.dir;
        const pose = bodyPose(world, actor, behavior, size, cruise, dt, time);
        actor.wrap.style.transform = `translate3d(${(actor.pos.x - size / 2).toFixed(1)}px,${(actor.pos.y - size / 2).toFixed(1)}px,0)`;
        actor.wrap.style.zIndex = String(100 + Math.round(actor.pos.y) + (info.selected ? 1000 : 0));
        actor.body.style.transform = `scale(${pose.sx.toFixed(3)},${pose.sy.toFixed(3)}) rotate(${(tilt + pose.spin).toFixed(2)}deg)`;
        if (actor.leaving) actor.wrap.style.opacity = String(clamp((actor.pos.y + size) / (usable.y1 * 0.6), 0, 1));
      }
      // Pellets sink, sway, rest on the sand for a while, and get eaten.
      const floor = usable.y1 - 8;
      for (let index = world.pellets.length - 1; index >= 0; index -= 1) {
        const pellet = world.pellets[index];
        if (pellet.y < floor) {
          pellet.y = Math.min(floor, pellet.y + pellet.vy * dt);
          pellet.x += Math.sin(time / 380 + pellet.phase) * 10 * dt;
        } else {
          pellet.rest += dt;
        }
        const actor = world.actors.get(pellet.fishId);
        const info = world.fish.get(pellet.fishId);
        let gone = pellet.rest > 14 || !actor;
        if (actor?.pos && info) {
          const mouth = { x: actor.pos.x, y: actor.pos.y - info.size * 0.15 };
          if (Math.hypot(mouth.x - pellet.x, mouth.y - pellet.y) < info.size * 0.24) {
            gone = true;
            actor.chompAt = time;
            actor.eatUntil = time + 700;
            if (pellet.label) world.spark(pellet.x, pellet.y - 10, pellet.label);
          }
        }
        if (gone) {
          pellet.el.remove();
          world.pellets.splice(index, 1);
          continue;
        }
        pellet.el.style.transform = `translate(${pellet.x.toFixed(1)}px,${pellet.y.toFixed(1)}px)`;
        pellet.el.style.opacity = pellet.rest > 10 ? String(clamp(1 - (pellet.rest - 10) / 4, 0, 1)) : '1';
      }
    }

    /* ------------------------------------------------------------- scenery */

    function Particles({ period }) {
      const ref = React.useRef(null);
      const periodRef = React.useRef(period);
      periodRef.current = period;
      React.useEffect(() => {
        const canvas = ref.current;
        if (!canvas || typeof requestAnimationFrame !== 'function') return undefined;
        const context = canvas.getContext('2d');
        if (!context) return undefined;
        let width = 0;
        let height = 0;
        const ratio = Math.min(2, window.devicePixelRatio || 1);
        const resize = () => {
          const box = canvas.getBoundingClientRect();
          width = box.width; height = box.height;
          canvas.width = Math.round(width * ratio); canvas.height = Math.round(height * ratio);
          context.setTransform(ratio, 0, 0, ratio, 0, 0);
        };
        resize();
        const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null;
        observer?.observe(canvas);
        const still = Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
        const vents = [0.14, 0.47, 0.86];
        const bubbles = [];
        const motes = Array.from({ length: 50 }, () => ({
          x: Math.random(), y: Math.random(), r: 0.6 + Math.random() * 1.7, s: 5 + Math.random() * 9, a: 0.1 + Math.random() * 0.3, p: Math.random() * 6,
        }));
        let last = performance.now();
        let frame = 0;
        let spawnAt = 0;
        const draw = (time) => {
          if (!still) frame = requestAnimationFrame(draw);
          const dt = Math.min(0.05, (time - last) / 1000);
          last = time;
          if (document.hidden || !width) return;
          context.clearRect(0, 0, width, height);
          const night = periodRef.current === 'night';
          context.fillStyle = night ? '#bfe3ff' : '#ffffff';
          for (const mote of motes) {
            mote.y -= (mote.s * dt) / height;
            mote.x += Math.sin(time / 3000 + mote.p) * dt * 0.004;
            if (mote.y < 0) { mote.y = 1; mote.x = Math.random(); }
            context.globalAlpha = mote.a * (night ? 0.7 : 1);
            context.beginPath(); context.arc(mote.x * width, mote.y * height, mote.r, 0, 7); context.fill();
          }
          if (time > spawnAt) {
            const vent = vents[Math.floor(Math.random() * vents.length)];
            const burst = 1 + Math.floor(Math.random() * 3);
            for (let index = 0; index < burst; index += 1) {
              bubbles.push({ x: vent * width + (Math.random() - 0.5) * 18, y: height * 0.9 - index * 9, r: 2 + Math.random() * 5, vy: 30 + Math.random() * 40, p: Math.random() * 6 });
            }
            spawnAt = time + 380 + Math.random() * 900;
          }
          context.lineWidth = 1.2;
          for (let index = bubbles.length - 1; index >= 0; index -= 1) {
            const bubble = bubbles[index];
            bubble.y -= bubble.vy * dt;
            bubble.vy += 8 * dt;
            if (bubble.y < 26) { bubbles.splice(index, 1); continue; }
            const x = bubble.x + Math.sin(time / 420 + bubble.p) * 3.5;
            context.globalAlpha = 0.6;
            context.strokeStyle = '#ffffff';
            context.beginPath(); context.arc(x, bubble.y, bubble.r, 0, 7); context.stroke();
            context.globalAlpha = 0.8;
            context.beginPath(); context.arc(x - bubble.r * 0.35, bubble.y - bubble.r * 0.35, bubble.r * 0.28, 0, 7); context.fill();
          }
          context.globalAlpha = 1;
        };
        frame = requestAnimationFrame(draw);
        return () => { cancelAnimationFrame(frame); observer?.disconnect(); };
      }, []);
      return h('canvas', { ref, className: 'yc-particles', 'aria-hidden': 'true' });
    }

    const WEEDS = [
      { left: '2%', width: 96, height: 230, color: '#1f7d58', tip: '#7fd9a0', blades: 4, far: false },
      { left: '17%', width: 72, height: 160, color: '#2a9467', tip: '#a6e8b4', blades: 3, far: false },
      { left: '31%', width: 64, height: 260, color: '#1b5e4c', tip: '#4fae86', blades: 3, far: true },
      { left: '58%', width: 84, height: 300, color: '#1b5e4c', tip: '#4fae86', blades: 4, far: true },
      { left: '73%', width: 72, height: 190, color: '#2a9467', tip: '#b7ecb0', blades: 3, far: false },
      { left: '88%', width: 104, height: 250, color: '#1f7d58', tip: '#86dca3', blades: 5, far: false },
    ];

    function Weed({ weed, index }) {
      const blades = [];
      const id = `yc-weed-${index}`;
      for (let blade = 0; blade < weed.blades; blade += 1) {
        const x = 12 + (blade * 76) / Math.max(1, weed.blades - 1);
        const height = 120 + (hashOf(`${index}-${blade}`) % 80);
        const bend = (blade % 2 ? 1 : -1) * (12 + ((blade * 7) % 14));
        const half = 7 + (blade % 2) * 2;
        const top = 200 - height;
        blades.push(h('path', {
          key: blade, className: 'yc-blade',
          d: `M${x - half} 200 C ${x - half + bend} ${200 - height * 0.35}, ${x - half * 0.4 - bend} ${200 - height * 0.68}, ${x + bend * 0.6} ${top} `
            + `C ${x + half * 0.4 - bend} ${200 - height * 0.66}, ${x + half + bend} ${200 - height * 0.33}, ${x + half} 200 Z`,
          fill: `url(#${id})`,
          style: { animationDelay: `${-((index * 1.3 + blade * 0.7) % 5)}s`, animationDuration: `${4.2 + (blade % 3) * 0.8}s` },
        }));
      }
      return h('div', { className: 'yc-weeds', 'data-far': weed.far ? 'true' : undefined, style: { left: weed.left, width: `${weed.width}px`, height: `${weed.height}px` } },
        h('svg', { viewBox: '0 0 100 200', preserveAspectRatio: 'none' },
          h('defs', null,
            h('linearGradient', { id, x1: 0, y1: 1, x2: 0, y2: 0 },
              h('stop', { offset: '0%', stopColor: weed.color }),
              h('stop', { offset: '100%', stopColor: weed.tip }))),
          blades));
    }

    function Floor() {
      return h('div', { className: 'yc-floor' },
        h('svg', { viewBox: '0 0 1000 120', preserveAspectRatio: 'none' },
          h('defs', null,
            h('linearGradient', { id: 'yc-sand', x1: 0, y1: 0, x2: 0, y2: 1 },
              h('stop', { offset: '0%', stopColor: '#f3dfb4' }),
              h('stop', { offset: '100%', stopColor: '#d2ae78' }))),
          h('path', { d: 'M0 46 Q 90 18 210 38 T 460 34 T 700 28 T 1000 40 V120 H0 Z', fill: 'url(#yc-sand)' }),
          h('path', { d: 'M0 70 Q 160 54 330 66 T 680 62 T 1000 70', fill: 'none', stroke: '#c79f69', strokeOpacity: 0.35, strokeWidth: 3 }),
          h('ellipse', { cx: 140, cy: 92, rx: 16, ry: 5, fill: '#b98f5c', opacity: 0.45 }),
          h('ellipse', { cx: 520, cy: 100, rx: 22, ry: 6, fill: '#b98f5c', opacity: 0.35 }),
          h('ellipse', { cx: 860, cy: 88, rx: 12, ry: 4, fill: '#b98f5c', opacity: 0.45 })));
    }

    /** Rocks, a starfish and a shell from the start; the rest is earned (see `STAGE_PERKS`). */
    function Props({ stage }) {
      const rank = stageRank(stage);
      return [
        rank >= 1 ? h('svg', { key: 'coral', className: 'yc-prop', 'data-earned': 'familiar', viewBox: '0 0 90 110', style: { left: '27%', bottom: '4%', width: '78px', height: '96px' } },
          h('path', { d: 'M45 108 C 44 80, 40 64, 30 50 C 22 38, 18 26, 22 12 M44 76 C 52 60, 62 52, 66 34 C 68 24, 66 16, 62 8 M42 62 C 34 58, 22 60, 12 52 M58 50 C 66 50, 76 46, 82 38',
            stroke: '#ff8f8f', strokeWidth: 9, strokeLinecap: 'round', fill: 'none' }),
          h('path', { d: 'M45 108 C 44 80, 40 64, 30 50 M44 76 C 52 60, 62 52, 66 34', stroke: '#ffb4a8', strokeWidth: 3, strokeLinecap: 'round', fill: 'none' })) : null,
        rank >= 2 ? h('svg', { key: 'castle', className: 'yc-prop', 'data-earned': 'close', viewBox: '0 0 120 120', style: { right: '25%', bottom: '5%', width: '104px', height: '104px' } },
          h('path', { d: 'M14 118 V54 H26 V44 H36 V54 H46 V30 L60 12 L74 30 V54 H84 V44 H94 V54 H106 V118 Z', fill: '#c7b39a' }),
          h('path', { d: 'M48 118 V88 C 48 78, 72 78, 72 88 V118 Z', fill: '#5a4a3a' }),
          h('rect', { x: 55, y: 38, width: 10, height: 14, rx: 5, fill: '#5a4a3a' }),
          h('path', { d: 'M60 12 V2 L72 6 L60 9', fill: '#ff7a6b', stroke: '#c7b39a', strokeWidth: 1.5 })) : null,
        rank >= 3 ? h('svg', { key: 'chest', className: 'yc-prop yc-prop-chest', 'data-earned': 'bonded', viewBox: '0 0 80 64', style: { left: '50%', bottom: '3.5%', width: '70px', height: '56px' } },
          h('path', { d: 'M6 30 H74 V60 H6 Z', fill: '#9a6a3a', stroke: '#6e4a26', strokeWidth: 2 }),
          h('path', { d: 'M6 30 L12 6 H68 L74 30', fill: '#b07c45', stroke: '#6e4a26', strokeWidth: 2 }),
          h('circle', { cx: 28, cy: 30, r: 6, fill: '#ffd76a' }), h('circle', { cx: 42, cy: 28, r: 7, fill: '#ffe48f' }), h('circle', { cx: 54, cy: 31, r: 5, fill: '#ffd76a' }),
          h('rect', { x: 36, y: 38, width: 8, height: 10, rx: 2, fill: '#ffd76a' })) : null,
        h('svg', { key: 'rock-left', className: 'yc-prop', viewBox: '0 0 220 120', style: { left: '6%', bottom: '5%', width: '200px', height: '110px' } },
          h('path', { d: 'M10 118 C 0 70, 40 30, 90 40 C 120 10, 180 20, 195 60 C 220 80, 215 110, 205 118 Z', fill: '#6f8797' }),
          h('path', { d: 'M40 70 C 60 50, 90 50, 100 58', stroke: '#8fa6b4', strokeWidth: 5, fill: 'none', strokeLinecap: 'round' }),
          h('path', { d: 'M120 118 C 120 90, 150 80, 170 90 C 190 96, 200 110, 200 118 Z', fill: '#5a7180' })),
        h('svg', { key: 'rock-right', className: 'yc-prop', viewBox: '0 0 160 100', style: { right: '9%', bottom: '6%', width: '150px', height: '95px' } },
          h('path', { d: 'M6 98 C 4 60, 40 34, 80 40 C 120 30, 156 60, 152 98 Z', fill: '#7b93a2' }),
          h('path', { d: 'M40 62 C 58 50, 80 50, 92 54', stroke: '#9ab0bd', strokeWidth: 4, fill: 'none', strokeLinecap: 'round' })),
        h('svg', { key: 'star', className: 'yc-prop', viewBox: '0 0 40 40', style: { left: '44%', bottom: '4.5%', width: '34px', height: '34px', transform: 'rotate(-12deg)' } },
          h('path', { d: 'M20 2 L25 15 L38 15 L27 23 L31 37 L20 29 L9 37 L13 23 L2 15 L15 15 Z', fill: '#ff8a65', stroke: '#e86c47', strokeWidth: 1.5, strokeLinejoin: 'round' })),
        h('svg', { key: 'shell', className: 'yc-prop', viewBox: '0 0 40 30', style: { left: '64%', bottom: '3.5%', width: '30px', height: '24px' } },
          h('path', { d: 'M20 4 C 34 4, 38 20, 36 26 L4 26 C 2 20, 6 4, 20 4 Z', fill: '#ffe1d0', stroke: '#e9b49b', strokeWidth: 1.5 }),
          h('path', { d: 'M20 6 V26 M12 8 L10 26 M28 8 L30 26', stroke: '#e9b49b', strokeWidth: 1.2 })),
      ];
    }

    /* --------------------------------------------------------------- actors */

    function Bubble({ behavior, onLetter }) {
      if (behavior.bubble === 'zzz') return h('div', { className: 'yc-zzz' }, h('b', null, 'z'), h('b', null, 'z'), h('b', null, 'Z'));
      if (behavior.bubble === 'letter') {
        return h('div', {
          className: 'yc-actor-bubble', 'data-kind': 'letter', title: '它给你留了一句话',
          onClick: (event) => { event.stopPropagation(); onLetter(); },
        }, '💌');
      }
      if (behavior.bubble === 'sigh') return h('div', { className: 'yc-actor-bubble' }, '…');
      if (behavior.bubble === 'mood' && MOOD_ICON[behavior.emotion]) return h('div', { className: 'yc-actor-bubble', key: behavior.emotion }, MOOD_ICON[behavior.emotion]);
      return null;
    }

    /**
     * One fish in the water. It renders what the fish *is* (face, name, bubble) and
     * registers its elements with the world, which decides where it *is*.
     */
    function Actor({ fish, behavior, size, selected, dim, world, onPick, onLetter }) {
      const wrap = React.useRef(null);
      const body = React.useRef(null);
      const persona = fish.profile?.template;
      const src = useImage('chibiSprite', behavior.emotion, persona);
      // A pose replaces the face only where one exists; a persona without its
      // poses keeps swimming on the emotion frame alone.
      const posed = useImage('chibiAction', POSE_OF[behavior.mode] || '', persona, { hold: false });
      const bite = useImage('chibiAction', 'eat', persona, { hold: false });
      React.useEffect(() => {
        if (!wrap.current || !body.current) return undefined;
        const actor = world.actors.get(fish.id) || {};
        world.actors.set(fish.id, Object.assign(actor, { wrap: wrap.current, body: body.current }));
        return undefined;
      }, [fish.id]);
      const seed = hashOf(fish.id);
      return h('div', {
        ref: wrap,
        className: 'yc-actor',
        'data-fish': fish.id,
        'data-mode': behavior.mode,
        'data-selected': selected ? 'true' : undefined,
        'data-dim': dim ? 'true' : undefined,
        style: { width: `${size}px`, height: `${size}px`, '--yc-tone': toneOf(persona), '--yc-delay': `${-(seed % 3000) / 1000}s` },
        onClick: (event) => {
          event?.stopPropagation();
          const sprite = body.current;
          if (sprite) {
            sprite.classList.remove('yc-actor-hop');
            void sprite.offsetWidth;
            sprite.classList.add('yc-actor-hop');
          }
          onPick(fish.id, event);
        },
      },
        h('div', { ref: body, className: 'yc-actor-body', 'data-posed': posed ? 'true' : undefined, 'data-bite': bite ? 'true' : undefined },
          src ? h('img', { className: 'yc-actor-sprite', 'data-layer': 'face', src, alt: fish.profile?.name || '', draggable: false }) : null,
          posed ? h('img', { className: 'yc-actor-sprite', 'data-layer': 'pose', src: posed, alt: '', draggable: false }) : null,
          bite ? h('img', { className: 'yc-actor-sprite', 'data-layer': 'bite', src: bite, alt: '', draggable: false }) : null),
        h('div', { className: 'yc-actor-tag' }, h('i', null, (STAGE[fish.relation?.stage] || '').slice(0, 1)), fish.profile?.name || '还没起名'),
        h(Bubble, { behavior, onLetter: () => onLetter(fish.id) }));
    }

    /*
     * Her, up close. Opening her drawer is talking face to face, so the Q version
     * steps out of the water and the full-size figure stands beside the drawer in
     * the face of her current mood: twelve frames per persona shipped with the
     * pack and nothing showed them. Hidden when the drawer covers the tank.
     */
    function Closeup({ fish }) {
      const persona = fish.profile?.template;
      const emotion = MOOD[fish.mood?.emotion] ? fish.mood.emotion : 'neutral';
      const src = useImage('sprite', emotion, persona);
      if (!src) return null;
      return h('div', { className: 'yc-closeup', 'aria-hidden': 'true' },
        h('img', { key: fish.id, src, alt: '', draggable: false }));
    }

    /* ---------------------------------------------------------------- drawer */

    function Meter({ label, value, ratio, weak, tone }) {
      const percent = clamp(Number(ratio) || 0, 0, 1);
      const circumference = 2 * Math.PI * 15;
      return h('div', { className: 'yc-meter', 'data-weak': weak ? 'true' : undefined },
        h('svg', { width: 38, height: 38, viewBox: '0 0 38 38', 'aria-hidden': 'true' },
          h('circle', { cx: 19, cy: 19, r: 15, fill: 'none', stroke: 'var(--lwb-line)', strokeWidth: 4 }),
          h('circle', {
            cx: 19, cy: 19, r: 15, fill: 'none', stroke: weak ? 'var(--yc-warn)' : tone, strokeWidth: 4, strokeLinecap: 'round',
            strokeDasharray: `${(circumference * percent).toFixed(1)} ${circumference.toFixed(1)}`, transform: 'rotate(-90 19 19)',
          })),
        h('div', { style: { minWidth: 0 } }, h('b', null, `${label} ${Math.round(percent * 100)}%`), h('span', null, value)));
    }

    /**
     * Growth is two rings — days together and turns spoken — each with its target,
     * so "9 天" also says how far there is to go. Feeding sits beside them as a
     * figure, not a ring: it is what she costs, and it never holds her back.
     */
    function Growth({ fish, tone }) {
      const progress = fish.progress || {};
      const relation = fish.relation || {};
      const gate = progress.next ? progress.gate : null;
      const weak = (key) => Boolean(progress.next) && progress.weakest === key;
      const days = Number(relation.activeDays) || 0;
      const turns = Number(relation.turns) || 0;
      return h(React.Fragment, null,
        h(Meter, { label: SIGNAL.days, value: gate ? `${days} / ${gate.days} 天` : `${days} 天`, ratio: progress.ratios?.days, weak: weak('days'), tone }),
        h(Meter, { label: SIGNAL.turns, value: gate ? `${turns} / ${gate.turns} 轮` : `${turns} 轮`, ratio: progress.ratios?.turns, weak: weak('turns'), tone }),
        h(Feed, { fish }));
    }

    /** Today's local date, the key the feeding ledger is written under. */
    function todayKey() {
      const now = new Date();
      return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    }

    /** What she has eaten: today, in all, and split between talking and working. */
    function Feed({ fish }) {
      const chat = Number(fish.relation?.fed) || 0;
      const work = Number(fish.feeding?.work) || 0;
      const day = fish.feeding?.days?.[todayKey()] || {};
      const today = (Number(day.chat) || 0) + (Number(day.work) || 0);
      return h('div', { className: 'yc-feed', title: '它吃掉的就是 token：聊天、干活都算。这里只记账，不影响长大。' },
        h('b', null, `🍤 ${SIGNAL.fed}`),
        h('span', null, `今天 ${wan(today)} · 共 ${wan(chat + work)} token`),
        h('small', null, `聊天 ${wan(chat)} · 干活 ${wan(work)}`));
    }

    /**
     * Read her line out loud. Failure is the common case (not logged in, out of
     * points, out of quota), so the reason is shown next to the button in words.
     */
    function Speak({ fishId, text, emotion, label }) {
      const [busy, setBusy] = React.useState(false);
      const [playing, setPlaying] = React.useState(false);
      const [notice, setNotice] = React.useState('');
      const audio = React.useRef(null);
      React.useEffect(() => () => {
        const player = audio.current;
        if (player) { player.onended = null; player.pause(); }
      }, []);
      const play = async () => {
        if (busy) return;
        setBusy(true); setNotice('');
        try {
          const result = await api('speak', { fishId, text, emotion });
          if (!result?.ok) { setNotice(result?.reason || '念不出来。'); return; }
          const player = audio.current || new Audio();
          audio.current = player;
          player.onended = () => setPlaying(false);
          player.src = result.dataUrl;
          setPlaying(true);
          await player.play().catch(() => setPlaying(false));
        } catch (error) {
          setNotice(error.message || '念不出来。');
        } finally {
          setBusy(false);
        }
      };
      return h('div', { className: 'yc-speak' },
        h('button', { type: 'button', className: 'yc-button', onClick: play, disabled: busy },
          busy ? '正在念…' : playing ? '再念一遍' : (label || '🔊 听它念')),
        notice ? h('span', { className: 'yc-sub' }, notice) : null);
    }

    /** Chinese speech runs at roughly four characters a second; close enough to size a bar. */
    function estimateSeconds(text) {
      const length = typeof text === 'string' ? text.replace(/\s+/gu, '').length : 0;
      return Math.max(2, Math.round(length / 4.2));
    }

    /** `0:08`, the way a chat app writes it. */
    function clockText(seconds) {
      const value = Math.max(0, Math.round(Number(seconds) || 0));
      return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
    }

    /**
     * Her spoken line, as a voice message under the turn that said it.
     *
     * The conversation belongs to the host, so the only place a pack may put
     * something inside it is a slot the host offers. `conversation.chat.turnTail`
     * is that slot: it renders once per completed turn, exactly where a chat app
     * puts the audio. `seq` is what makes the bar belong to *that* reply — a tail
     * whose sequence does not match renders nothing at all, because a player that
     * replays whatever she said last is worse than no player.
     *
     * Nothing here auto-plays. A click is the user saying "now", which also sidesteps
     * the browser's autoplay gate — the old banner had to apologise for that.
     */
    function VoiceTail({ sessionId, seq }) {
      /* A throw here is silent and permanent: the slot registry retires a
         crashing entry from its cell, so the bar would never come back and
         nothing on screen would say why. Swallow it, but say so out loud —
         a bar this quiet should at least leave a trace in the console. */
      try {
        return renderTail({ sessionId, seq });
      } catch (error) {
        if (typeof console !== 'undefined') console.warn('[yuchi] voice tail failed', error);
        return null;
      }
    }

    function renderTail({ sessionId, seq }) {
      const [, bump] = React.useState(0);
      const [busy, setBusy] = React.useState(false);
      const [playing, setPlaying] = React.useState(false);
      const [notice, setNotice] = React.useState('');
      const [seconds, setSeconds] = React.useState(0);
      const audio = React.useRef(null);
      const loadedFor = React.useRef('');

      React.useEffect(() => voiceTrail.subscribe(() => bump((value) => value + 1)), []);

      const fishId = sessionOwner.get(sessionId) || '';
      const said = fishId ? voiceTrail.get(fishId) : null;
      const mine = said && Number(seq) > 0 && said.seq === Number(seq) ? said : null;

      /* A speech line drawn inside the conversation is proof that the host
         honours the tail slot. The drawer only trusts this after it happened:
         claiming the slot early, on a host that never renders it, would leave a
         line with no player at all.
         Set during render rather than in an effect, because the drawer decides
         in *its* effect whether to play its banner; every render in a commit
         finishes before any effect in that commit starts, so this way the
         banner already knows and cannot say the line a second time. */
      if (mine) voiceTailReady = true;

      /* A bar that scrolls out of view must not keep talking. */
      React.useEffect(() => {
        const player = audio.current;
        if (player) { player.onended = null; player.onloadedmetadata = null; player.pause(); }
      }, []);

      const play = React.useCallback(async () => {
        /* The audio is made when the turn closes, not here: a bar that cannot be
           pressed until it is ready is the difference between a voice message and
           a button that starts a job. */
        if (!mine || busy || mine.state === 'pending') return;
        const player = audio.current || new Audio();
        audio.current = player;
        if (playing) { player.pause(); setPlaying(false); return; }
        /* Already paid for this sentence: replaying is local and free. */
        if (loadedFor.current === mine.text && player.src) {
          player.currentTime = 0;
          setPlaying(true);
          await player.play().catch(() => setPlaying(false));
          return;
        }
        setBusy(true); setNotice('');
        try {
          const result = await api('speak', { fishId, text: mine.text, emotion: mine.emotion });
          if (!result?.ok) { setNotice(result?.reason || '念不出来。'); return; }
          player.onloadedmetadata = () => {
            if (Number.isFinite(player.duration) && player.duration > 0) setSeconds(Math.round(player.duration));
          };
          player.onended = () => setPlaying(false);
          player.src = result.dataUrl;
          loadedFor.current = mine.text;
          setPlaying(true);
          await player.play().catch(() => { setPlaying(false); setNotice('浏览器拦了自动播放，点一下。'); });
        } catch (error) {
          setNotice(error?.message || '念不出来。');
        } finally {
          setBusy(false);
        }
      }, [busy, fishId, mine?.text, mine?.emotion, mine?.state, playing]);

      if (!mine) return null;
      /* Six dots while the audio is being made. The bar is already the right size
         — it is sized from the sentence, not from the audio — so it turns into a
         playable one in place instead of jumping. */
      const making = mine.state === 'pending';
      const length = seconds || estimateSeconds(mine.text);
      /* A WeChat voice bar grows with its duration — that is how you read a long
         one without playing it. 214px is where a 15-second line stops growing. */
      const width = Math.min(214, Math.max(104, 96 + length * 8));
      const label = making ? '正在生成语音' : busy ? '正在准备语音' : playing ? '暂停语音' : `播放语音，约 ${clockText(length)}`;
      return h('div', { className: 'yc-vtail' },
        h('button', {
          type: 'button', className: 'yc-vtail-bar', onClick: play,
          'data-playing': playing ? 'true' : undefined,
          'data-busy': busy ? 'true' : undefined,
          'data-making': making ? 'true' : undefined,
          disabled: making,
          style: { width: `${width}px` },
          title: label, 'aria-label': label,
        },
          making
            ? h('span', { className: 'yc-vtail-dots', 'aria-hidden': 'true' },
              [0, 1, 2, 3, 4, 5].map((dot) => h('i', { key: dot })))
            : h('span', { className: 'yc-vtail-icon', 'aria-hidden': 'true' }, playing ? '❙❙' : '▶'),
          h('span', { className: 'yc-vtail-wave', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')),
          h('span', { className: 'yc-vtail-time' }, making ? '生成中' : busy ? '···' : clockText(length))),
        notice ? h('span', { className: 'yc-vtail-note' }, notice) : null);
    }

    function Drawer({ fish, letterRead, onReadLetter, onClose, onRelease, renderConversation, openPackMenu, spoken }) {
      const [detail, setDetail] = React.useState(null);
      const [menu, setMenu] = React.useState(false);
      const [confirm, setConfirm] = React.useState(false);
      const [busy, setBusy] = React.useState(false);
      const [rebuilding, setRebuilding] = React.useState(false);
      const [error, setError] = React.useState('');
      const fishId = fish.id;
      const load = React.useCallback(() => {
        setError('');
        return api('state', { fishId }).then(setDetail).catch((err) => setError(err.message));
      }, [fishId]);
      React.useEffect(() => { setDetail(null); setMenu(false); setConfirm(false); load(); }, [load]);

      const persona = fish.profile?.template;
      const tone = toneOf(persona);
      const progress = fish.progress || {};
      const relation = fish.relation || {};
      const weakest = progress.weakest;
      const proactive = fish.mood?.lastProactive;
      const sessionId = detail?.state?.sessionId || fish.sessionId;
      /* A line she wanted heard rather than read. The page is the only side that
         can play sound, so this is where the wish becomes audio. Failures are
         shown in words, whatever they were: not logged in, out of points, a
         service that refused the job. */
      const [heard, setHeard] = React.useState(null);
      /* Seeded with whatever was already queued when she was opened: a line
         spoken before the drawer existed should not fire on open. */
      const heardAt = React.useRef(spoken?.at || '');
      const audioRef = React.useRef(null);
      const playVoice = React.useCallback(async (text, emotion) => {
        if (!text) return;
        setHeard({ text, busy: true, reason: '' });
        try {
          const result = await api('speak', { fishId, text, emotion });
          if (!result?.ok) { setHeard({ text, busy: false, reason: result?.reason || '念不出来。' }); return; }
          const player = audioRef.current || new Audio();
          audioRef.current = player;
          player.src = result.dataUrl;
          player.onended = () => setHeard({ text, busy: false, reason: '' });
          await player.play().catch(() => setHeard({ text, busy: false, reason: '自动播放被拦了，点一下。' }));
          setHeard({ text, busy: false, reason: '' });
        } catch (err) {
          setHeard({ text, busy: false, reason: err.message || '念不出来。' });
        }
      }, [fishId]);
      React.useEffect(() => () => {
        const player = audioRef.current;
        if (player) { player.onended = null; player.pause(); }
      }, []);
      React.useEffect(() => {
        setHeard(null);
        heardAt.current = spoken?.at || '';
      }, [fishId]);
      React.useEffect(() => {
        if (!spoken?.text || !spoken.at || heardAt.current === spoken.at) return;
        /* The banner is the only player on a host without the tail slot, so it
           obeys the same rule as the bar: nothing to play while the audio is
           still being made. Clearing the watermark instead of setting it means
           the line is picked up the moment it turns `ready` — and it is never
           synthesized a second time here, because the preparation already did. */
        if (spoken.state === 'pending') { heardAt.current = ''; return; }
        heardAt.current = spoken.at;
        /* Once the host accepted the turn-tail entry, the line has a player under
           the sentence that said it. Auto-playing here as well would say it twice,
           from two places — so the banner only keeps the job on hosts without
           that slot. */
        if (voiceTailReady) return;
        playVoice(spoken.text, fish.mood?.emotion);
      }, [spoken?.at, spoken?.state]);
      /* A conversation from the tool-less build cannot be opened at all — its
         preset no longer resolves — so the only honest offer is a new one.
         Memory, diary, card and growth are on disk and stay put. */
      const rebuild = async () => {
        setRebuilding(true); setError('');
        try { setDetail(await api('rebuildSession', { fishId })); }
        catch (err) { setError(err.message || '没开成。'); }
        finally { setRebuilding(false); }
      };
      const release = async () => {
        setBusy(true); setError('');
        try { await onRelease(fishId); } catch (err) { setError(err.message); setBusy(false); }
      };
      return h('aside', { className: 'yc-drawer', style: { '--yc-tone': tone }, onClick: (event) => event.stopPropagation() },
        h('header', { className: 'yc-drawer-head' },
          h(Face, { persona, emotion: fish.mood?.emotion }),
          h('div', { className: 'yc-drawer-title' },
            h('h2', null, fish.profile?.name || '还没起名'),
            h('div', { className: 'yc-row' },
              h('span', { className: 'yc-chip', style: { background: `color-mix(in srgb, ${tone} 16%, transparent)`, color: tone } }, STAGE[relation.stage] || relation.stage),
              h('span', { className: 'yc-chip', 'data-tone': 'plain' }, MOOD[fish.mood?.emotion] || MOOD.neutral),
              h('span', { className: 'yc-sub' }, relation.lastTurnAt ? `上次说话 ${relative(relation.lastTurnAt)}` : '还没说过话'))),
          h('button', { type: 'button', className: 'yc-icon', title: '更多', onClick: () => setMenu(!menu) }, '⋯'),
          h('button', { type: 'button', className: 'yc-icon', title: '收起', onClick: onClose }, '×')),
        menu ? h('div', { className: 'yc-menu' },
          openPackMenu ? h('button', { type: 'button', onClick: () => { chooseFish(fishId); openPackMenu('memory'); } }, '📖 翻它的记忆') : null,
          openPackMenu ? h('button', { type: 'button', onClick: () => { chooseFish(fishId); openPackMenu('settings'); } }, '⚙️ 它的设置') : null,
          h('button', { type: 'button', 'data-danger': 'true', onClick: () => { setMenu(false); setConfirm(true); } }, '🌊 放生')) : null,
        confirm ? h('div', { className: 'yc-confirm' },
          h('div', null, h('b', null, `放生「${fish.profile?.name || '它'}」？`), h('br'),
            '它会游去别的水域。你们的记忆、日记和对话都会留着，随时可以在「放生的鱼」里把它接回来。'),
          error ? h('p', { className: 'yc-error' }, error) : null,
          h('div', { className: 'yc-row' },
            h('button', { type: 'button', className: 'yc-button danger', disabled: busy, onClick: release }, busy ? '它在游走…' : '放生'),
            h('button', { type: 'button', className: 'yc-button', disabled: busy, onClick: () => setConfirm(false) }, '算了'))) : null,
        h('div', { className: 'yc-growth' }, h(Growth, { fish, tone })),
        progress.next
          ? h('p', { className: 'yc-tip' }, `卡在「${SIGNAL[weakest] || weakest}」。相处的天数和说过的话都够了，它才会长大。鱼食是它用掉的 token，只记账，不影响长大。`,
            unlocksOf(progress.next).length ? h('span', { className: 'yc-unlock' }, `长到「${STAGE[progress.next]}」后：${unlocksOf(progress.next).join('；')}。`) : null)
          : h('p', { className: 'yc-tip', 'data-tone': 'ok' }, '已经长到最大了。'),
        proactive?.text && !letterRead ? h('div', { className: 'yc-letter' },
          h('b', null, `💌 它 ${relative(proactive.at)} 留了一句`),
          proactive.text,
          h('div', { className: 'yc-row', style: { marginTop: '6px' } },
            h(Speak, { fishId, text: proactive.text, emotion: fish.mood?.emotion }),
            h('button', { type: 'button', className: 'yc-button', style: { marginTop: '8px' }, onClick: onReadLetter }, '知道了'))) : null,
        detail?.card?.data?.personality ? h('details', { className: 'yc-details' },
          h('summary', null, '它的性格与小愿望'), h('p', null, detail.card.data.personality)) : null,
        heard ? h('div', { className: 'yc-voice-note', 'data-tone': heard.reason ? 'warn' : 'ok' },
          h('button', {
            type: 'button', className: 'yc-voice-replay', disabled: heard.busy,
            onClick: () => playVoice(heard.text, fish.mood?.emotion),
          }, heard.busy ? '正在合成…' : heard.reason ? '↻ 再试一次' : '🔊 再听一遍'),
          h('span', null, heard.reason || '这条是用说的')) : null,
        h('div', { className: 'yc-chat' },
          detail?.needsSessionUpgrade
            ? h('div', { className: 'yc-chat-empty' },
              h('p', null, '这条鱼的会话是旧版本建的，只能聊天。'),
              h('p', { className: 'yc-sub' }, '开一条新会话就能查资料、动手做事。记忆、日记、人设和成长都留着，只有聊天记录从新的一条开始。'),
              h('button', { type: 'button', className: 'yc-button primary', disabled: rebuilding, onClick: rebuild },
                rebuilding ? '正在开新会话…' : '开一条新会话'))
            : error && !confirm
              ? h('div', { className: 'yc-chat-empty' }, h('p', { className: 'yc-error' }, error), h('button', { className: 'yc-button', onClick: load }, '重新连接'))
              : detail?.sessionError
                ? h('div', { className: 'yc-chat-empty' }, h('p', { className: 'yc-error' }, detail.sessionError), h('button', { className: 'yc-button', onClick: load }, '重新连接'))
                : detail && sessionId && renderConversation
                  ? renderConversation({ sessionId })
                  : h('div', { className: 'yc-chat-empty' }, '它正游过来…')));
    }

    /* ------------------------------------------------------------------ dock */

    function Dock({ fishes, selected, unread, onPick, onAdopt }) {
      const empty = Math.max(0, MAX_FISH - fishes.length);
      return h('nav', { className: 'yc-dock', onClick: (event) => event.stopPropagation() },
        fishes.map((fish) => h('button', {
          key: fish.id, type: 'button', className: 'yc-slot', 'data-active': selected === fish.id ? 'true' : undefined,
          title: `${fish.profile?.name}：${STAGE[fish.relation?.stage] || ''}，成长 ${Math.round((fish.progress?.stageProgress || 0) * 100)}%`,
          onClick: () => onPick(fish.id),
          style: { '--yc-tone': toneOf(fish.profile?.template) },
        },
          h('span', { className: 'yc-ring', style: { '--yc-p': fish.progress?.next ? clamp(Number(fish.progress?.stageProgress) || 0, 0, 1) : 1 } },
            h(Face, { persona: fish.profile?.template, emotion: fish.mood?.emotion })),
          unread.has(fish.id) ? h('i', { className: 'yc-slot-badge' }, '💌') : null,
          h('span', null, fish.profile?.name || '还没起名'),
          h('small', null, fish.away ? h('span', { className: 'yc-away' }, '在外面') : STAGE[fish.relation?.stage] || ''))),
        empty ? h('button', { type: 'button', className: 'yc-slot yc-slot-empty', onClick: onAdopt, title: '领养一条新的鱼' },
          h('span', { className: 'yc-ring' }, '+'), h('span', null, '领养'), h('small', null, `还能住 ${empty} 条`)) : null);
    }

    /* -------------------------------------------------------------- hatchery */

    const readFileAsDataUrl = (file) => new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('这个文件读不出来。'));
      reader.readAsDataURL(file);
    });

    /** One recording at a time: starting another, or leaving the page, stops the first. */
    function usePreview(onError) {
      const [playing, setPlaying] = React.useState('');
      const audio = React.useRef(null);
      const stop = React.useCallback(() => {
        if (audio.current) { audio.current.pause(); audio.current = null; }
        setPlaying('');
      }, []);
      React.useEffect(() => stop, [stop]);
      const toggle = async (id) => {
        const again = playing === id;
        stop();
        if (again) return;
        setPlaying(id);
        try {
          const result = await api('voicePreview', { voiceId: id });
          const player = new Audio(result.dataUrl);
          audio.current = player;
          player.onended = () => setPlaying('');
          await player.play();
        } catch (err) { setPlaying(''); onError(err.message); }
      };
      return { playing, toggle, stop };
    }

    function VoiceList({ voices, selected, preview, onPick, onRemove, disabled }) {
      return h('div', { className: 'yc-voices' }, voices.map((voice) =>
        h('div', { key: voice.id, className: 'yc-voice', 'data-active': selected === voice.id ? 'true' : undefined },
          h('button', { type: 'button', className: 'yc-voice-pick', disabled, onClick: () => onPick(voice.id) },
            h('b', null, voice.label),
            h('em', null, voice.exclusive ? '专属' : voice.custom ? '我的' : '共享')),
          h('button', { type: 'button', className: 'yc-voice-play', onClick: () => preview.toggle(voice.id) }, preview.playing === voice.id ? '停止' : '试听'),
          onRemove && voice.custom
            ? h(TwoStep, { className: 'yc-voice-remove', label: '删除', armedLabel: '确定删除', disabled, onConfirm: () => onRemove(voice.id) })
            : null)));
    }

    /* 校验（WAV / 时长 / 响度 / 去重）全在宿主做，这里只把文件读成 base64。 */
    async function uploadVoice(file) {
      /*
       * 先按体积拦一次。参考音频要整段变成 base64 走进 RPC，几十 MB 的文件会在
       * 传输层失败，届时用户看到的是一句与音频无关的报错。
       */
      const mb = Number(file?.size || 0) / (1024 * 1024);
      if (mb > 12) throw new Error(`这段音频有 ${mb.toFixed(1)} MB，超过 12 MB。参考音频最多用 20 秒，剪一段再传就行。`);
      const data = await readFileAsDataUrl(file);
      const label = String(file.name || '').replace(/\.[^.]+$/u, '').slice(0, 40) || '我的音色';
      const result = await api('saveCustomVoice', { label, data });
      /*
       * `already`: 同一段录音再传一次会落到同一个 id，不说清楚就像什么都没发生。
       * `trimmed` / `droppedSilence`: 超过 20 秒的录音由宿主裁好，页面要交代裁了多少。
       */
      return {
        voice: result?.voice || null,
        already: result?.already === true,
        trimmed: result?.trimmed === true,
        droppedSilence: Number(result?.droppedSilence) || 0,
        gainApplied: Boolean(result?.gainApplied),
        catalog: await api('voices'),
      };
    }

    function VoiceUpload({ busy, disabled, onFile }) {
      return h('div', { className: 'yc-row' },
        h('label', { className: 'yc-upload' },
          h('span', null, busy ? '正在处理…' : '上传自己的参考音频'),
          h('input', { type: 'file', accept: 'audio/wav,audio/x-wav,audio/*', disabled,
            onChange: (event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) onFile(file); } })),
        h('span', { className: 'yc-sub' }, 'WAV，至少 8 秒；超过 20 秒会自动裁到 20 秒。只能上传你本人的声音，或已取得说话人同意的录音。'));
    }

    /** Prints the first line one character at a time: she is saying it, not loading it. */
    function Typewriter({ text }) {
      const [count, setCount] = React.useState(0);
      React.useEffect(() => {
        setCount(0);
        const timer = setInterval(() => setCount((value) => {
          if (value >= text.length) { clearInterval(timer); return value; }
          return value + 1;
        }), 70);
        return () => clearInterval(timer);
      }, [text]);
      return h('div', { className: 'yc-firstline', 'data-done': count >= text.length ? 'true' : undefined }, text.slice(0, count));
    }

    /**
     * A sheet over the tank that always has a way out.
     *
     * A click on the dimmed water or Esc closes it, the same as its ×. Clicks
     * inside the sheet never reach the tank, which would otherwise poke a fish
     * or close her drawer behind the sheet.
     */
    /** Esc closes whatever layer is on top. */
    function useEscape(onClose) {
      React.useEffect(() => {
        const listener = (event) => { if (event.key === 'Escape') onClose(); };
        globalThis.addEventListener?.('keydown', listener);
        return () => globalThis.removeEventListener?.('keydown', listener);
      }, [onClose]);
    }

    function Overlay({ onClose, children }) {
      useEscape(onClose);
      return h('div', {
        className: 'yc-overlay',
        onClick: (event) => { event.stopPropagation(); if (event.target === event.currentTarget) onClose(); },
      }, children);
    }

    /**
     * Adoption as a hatching: pick an egg, name what is inside, and watch it open.
     *
     * The model call that writes her first line takes a few seconds; the egg wobbles
     * for exactly that long, so the wait *is* the ritual rather than a spinner.
     */
    function Hatchery({ taken, onClose, onBorn }) {
      const [personas, setPersonas] = React.useState(PERSONA_FALLBACK);
      const [catalog, setCatalog] = React.useState(null);
      const firstFree = (list) => (list.find((item) => !taken.has(item.id)) || list[0]).id;
      const [template, setTemplate] = React.useState(() => firstFree(PERSONA_FALLBACK));
      const [voiceId, setVoiceId] = React.useState('');
      const [name, setName] = React.useState('');
      const [callUser, setCallUser] = React.useState('');
      const [description, setDescription] = React.useState('');
      const [phase, setPhase] = React.useState('idle');
      const [born, setBorn] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const [error, setError] = React.useState('');
      const [notice, setNotice] = React.useState('');
      /* 刚上传的那条音色钉在列表最前面：自定义音色本来排在最后，传完看不到等于没传。 */
      const [freshId, setFreshId] = React.useState('');
      /* 上传/删除的失败要出现在按钮旁边，而不是整张表单底部。 */
      const [voiceError, setVoiceError] = React.useState('');
      /* null until the host answers; an unanswered probe must never block a birth. */
      const [readiness, setReadiness] = React.useState(null);
      const preview = usePreview(setError);
      const baby = useImage('chibiSprite', phase === 'hatched' ? 'happy' : 'neutral', template);
      const tone = toneOf(template);

      React.useEffect(() => {
        let live = true;
        api('personas').then((result) => {
          if (live && Array.isArray(result?.list) && result.list.length) {
            setPersonas(result.list);
            if (taken.has(template)) setTemplate(firstFree(result.list));
          }
        }).catch(() => {});
        api('voices').then((result) => { if (live) setCatalog(result); }).catch(() => {});
        /*
         * Asked before anyone presses 孵化, not after it fails.
         *
         * A fresh install signed in to LWB has no scene task model chosen, and the
         * birth dies inside the ritual — where the only place to say why is a line
         * at the bottom of a long form. The page says it while the user is still
         * picking an egg. A failed probe is left as `null` on purpose: not knowing
         * is not a refusal, and `birth` reports the real reason.
         */
        api('readiness').then((result) => { if (live) setReadiness(result || null); }).catch(() => {});
        return () => { live = false; };
      }, []);

      /*
       * 换人设就换默认音色：第一个听感应该是"这条鱼的声音"。
       * 但音色目录也会因为上传参考音频而刷新——那一刻刚选中的东西不能被覆盖回默认，
       * 否则「传好了」只体现在列表里，孵出来的鱼用的还是原来那条嗓子。
       */
      const voiceTemplate = React.useRef('');
      React.useEffect(() => {
        if (!catalog) return;
        const list = catalog.byPersona?.[template] || [];
        const preferred = catalog.defaultOf?.[template];
        const switched = voiceTemplate.current !== template;
        voiceTemplate.current = template;
        setVoiceId((current) => {
          if (!switched && list.some((item) => item.id === current)) return current;
          return list.some((item) => item.id === preferred) ? preferred : (list[0]?.id || '');
        });
        if (switched) { setFreshId(''); preview.stop() }
      }, [template, catalog]);

      /*
       * 传进来的那条排最前，其余保持原顺序。
       *
       * 自定义音色在目录里是追加在五条内置音色之后的，一页放不下时新传的那条
       * 正好落在看不见的位置——用户刚上传完看到列表没变，只会以为没传上去。
       */
      const candidates = React.useMemo(() => {
        const list = catalog?.byPersona?.[template] || [];
        if (!freshId) return list;
        const fresh = list.find((item) => item.id === freshId);
        return fresh ? [fresh, ...list.filter((item) => item.id !== freshId)] : list;
      }, [catalog, template, freshId]);

      const upload = async (file) => {
        setBusy(true); setError(''); setNotice(''); setVoiceError('');
        try {
          const result = await uploadVoice(file);
          setCatalog(result.catalog);
          setVoiceId(result.voice?.id || '');
          setFreshId(result.voice?.id || '');
          const name = result.voice?.label ? `「${result.voice.label}」` : '这段录音';
          const kept = Number(result.voice?.seconds) ? `${Math.round(result.voice.seconds)} 秒` : '';
          const gain = result.gainApplied ? '音量也统一调过一遍，' : '';
          if (result.already) {
            setNotice(`这段录音已经在里面了，就是${name}；已经换成它。`);
          } else if (result.trimmed) {
            const silence = result.droppedSilence >= 0.1 ? `（顺手去掉了开头 ${result.droppedSilence} 秒静音）` : '';
            setNotice(`${name}有 ${result.voice?.sourceSeconds} 秒，已经裁到 ${kept}${silence}，${gain}现在就是它说话的声音。`);
          } else {
            setNotice(`已经加上${name}${kept ? `（${kept}）` : ''}，${gain}现在就是它说话的声音。`);
          }
        } catch (err) { setVoiceError(err.message); } finally { setBusy(false); }
      };

      /* 领养页也要能删：上传在这里做，删除却只在设置页有，等于让人没法反悔。 */
      const removeVoice = async (id) => {
        setBusy(true); setError(''); setNotice(''); setVoiceError('');
        try {
          await api('removeCustomVoice', { voiceId: id });
          setCatalog(await api('voices'));
          if (freshId === id) setFreshId('');
        } catch (err) { setVoiceError(err.message); } finally { setBusy(false); }
      };
      const submit = async () => {
        if (!name.trim()) { setError('先给它起个名字。'); return; }
        /*
         * Refused here rather than inside `birth`, where the same failure would
         * arrive after a wobble and read as a mystery. The banner above the form
         * says the same thing before the press; this keeps the button honest.
         */
        if (readiness && readiness.ready === false) {
          setError('还没有可以用的模型，蛋孵不出来。去「设置 → 场景任务模型」选一个。');
          return;
        }
        setBusy(true); setError(''); setPhase('wobble');
        try {
          const result = await withTimeout(
            api('birth', { name, callUser, description, template, voiceId }),
            BIRTH_TIMEOUT_MS,
            '等了太久都没有回应。它可能已经在缸里了，回去看一眼；没有的话再点一次。',
          );
          setBorn(result);
          setPhase('hatched');
        } catch (err) {
          /* Never silent: an empty line under the button is what "no reaction" looks like. */
          setError(err?.message || '孵化失败了，没有拿到失败原因。请再点一次。');
          setPhase('idle');
        } finally { setBusy(false); }
      };

      const chosen = personas.find((item) => item.id === template) || PERSONA_FALLBACK[0];
      /* Never a trap: closing mid-hatch would orphan the birth call, so only that
         moment ignores it; once she is out, closing is the same as putting her in. */
      const requestClose = React.useCallback(() => {
        if (busy) return;
        if (phase === 'hatched' && born) onBorn(born.fishId);
        else onClose();
      }, [busy, phase, born, onBorn, onClose]);
      const stage = h('div', { className: 'yc-hatch-stage', style: { '--yc-tone': tone } },
        h('div', { className: 'yc-egg', 'data-phase': phase },
          baby ? h('img', { className: 'yc-egg-baby', src: baby, alt: '', draggable: false }) : null,
          h('div', { className: 'yc-egg-half yc-egg-top' }),
          h('div', { className: 'yc-egg-half yc-egg-bottom' })),
        h('div', { className: 'yc-egg-shadow' }),
        phase === 'hatched' ? [
          h('i', { key: 'flash', className: 'yc-flash' }),
          ...['16%,30%', '78%,26%', '24%,62%', '74%,58%', '50%,14%'].map((spot, index) => {
            const [left, top] = spot.split(',');
            return h('i', { key: `s${index}`, className: 'yc-sparkle', style: { left, top, animationDelay: `${0.2 + index * 0.12}s` } }, '✦');
          }),
        ] : null,
        phase === 'hatched' && born?.firstLine
          ? h(Typewriter, { text: born.firstLine })
          : h('p', { className: 'yc-hatch-caption' },
            phase === 'wobble' ? '壳里有动静了……它在想第一句话。' : `一颗「${chosen.name}」的蛋。${chosen.hint || ''}`));

      if (phase === 'hatched' && born) {
        return h(Overlay, { onClose: requestClose }, h('div', { className: 'yc-sheet' },
          h('div', { className: 'yc-hatch', style: { '--yc-tone': tone } },
            stage,
            h('div', { className: 'yc-hatch-form', style: { justifyContent: 'center' } },
              h('p', { className: 'yc-kicker', style: { color: tone } }, h('i'), '孵出来了'),
              h('h2', null, `${born.name || name} 睁开眼了`),
              h('p', null, '这是它对你说的第一句话。它会记住今天。'),
              h(Speak, { fishId: born.fishId, text: born.firstLine, emotion: 'happy', label: '🔊 听它说' }),
              h('div', { className: 'yc-row' },
                h('button', { type: 'button', className: 'yc-button primary', onClick: () => onBorn(born.fishId) }, '放进鱼缸 🫧'))))));
      }

      return h(Overlay, { onClose: requestClose }, h('div', { className: 'yc-sheet' },
        h('div', { className: 'yc-hatch', style: { '--yc-tone': tone } },
          stage,
          h('div', { className: 'yc-hatch-form' },
            h('div', { className: 'yc-row', style: { justifyContent: 'space-between' } },
              h('h2', null, taken.size ? '再孵一条鱼' : '领养你的第一条鱼'),
              h('button', { type: 'button', className: 'yc-icon', title: '关闭（Esc）', onClick: requestClose, disabled: busy }, '×')),
            h('p', null, `一个缸最多住 ${MAX_FISH} 条，每种性格一条。一分钟之内就能孵出来。`),
            /* Said before the press, not after it: this is the one failure that
               otherwise happens inside the ritual, behind a 13px line. */
            readiness && readiness.ready === false
              ? h('div', { className: 'yc-alert' },
                h('b', null, '还没有可以用的模型'),
                h('span', null, readiness.reason || '它要先有一句话才能出生。'),
                h('span', { className: 'yc-alert-hint' }, '去「设置 → 场景任务模型」选一个，回来再孵这颗蛋；登录 LWB 账号后可以直接用 deepseek-v4.1-flash。'))
              : readiness?.ready === true
                /* Named, not assumed: a default that nobody can see is the same
                   problem one step later. */
                ? h('p', { className: 'yc-sub' }, `它的第一句话会用 ${readiness.provider} · ${readiness.model} 来写。`)
                : null,
            h('div', { className: 'yc-field' },
              h('span', null, '选一颗蛋'),
              h('div', { className: 'yc-eggs' }, personas.map((item) => h('button', {
                key: item.id, type: 'button', className: 'yc-egg-pick',
                'data-active': template === item.id ? 'true' : undefined,
                disabled: busy || taken.has(item.id),
                style: { '--yc-tone': toneOf(item.id) },
                onClick: () => setTemplate(item.id),
              }, h('i'), h('div', null, h('b', null, item.name), h('span', null, taken.has(item.id) ? '已经在缸里了' : item.hint)))))),
            h('div', { className: 'yc-row', style: { alignItems: 'flex-start' } },
              h('label', { className: 'yc-field', style: { flex: 1 } }, h('span', null, '叫什么名字'),
                h('input', { className: 'yc-input', value: name, maxLength: 40, placeholder: '大肥鱼', disabled: busy, onChange: (event) => setName(event.target.value) })),
              h('label', { className: 'yc-field', style: { flex: 1 } }, h('span', null, '它怎么叫你'),
                h('input', { className: 'yc-input', value: callUser, maxLength: 40, placeholder: '主人 / 喂 / 你的名字', disabled: busy, onChange: (event) => setCallUser(event.target.value) }))),
            h('label', { className: 'yc-field' }, h('span', null, '你希望它是什么样的（可以不填）'),
              h('textarea', { className: 'yc-input', style: { minHeight: '64px', fontFamily: 'inherit' }, value: description, maxLength: 600, disabled: busy, placeholder: '例如：嘴很硬，但其实很怕被丢下。', onChange: (event) => setDescription(event.target.value) })),
            h('div', { className: 'yc-field', style: { '--yc-tone': tone } },
              h('span', null, '它的声音'),
              candidates.length
                ? h(VoiceList, { voices: candidates, selected: voiceId, preview, onPick: setVoiceId, onRemove: removeVoice, disabled: busy })
                : h('p', { className: 'yc-sub' }, '这颗蛋还没装声音，先用默认的。'),
              h('div', { style: { marginTop: '6px' } }, h(VoiceUpload, { busy: busy && phase === 'idle', disabled: busy, onFile: upload })),
              voiceError ? h('p', { className: 'yc-error' }, voiceError) : null,
              notice ? h('p', { className: 'yc-notice' }, notice) : null),
            error ? h('p', { className: 'yc-error' }, error) : null,
            h('div', { className: 'yc-row' },
              h('button', { type: 'button', className: 'yc-button primary', disabled: busy || taken.has(template), onClick: submit },
                phase === 'wobble' ? '正在孵化…' : '🥚 孵化它'))))));
    }

    /* --------------------------------------------------------------- archive */

    function Archive({ count, onClose, onRestore }) {
      const query = useQuery('archived');
      const [busy, setBusy] = React.useState('');
      const [error, setError] = React.useState('');
      const list = query.value?.list || [];
      const restore = async (id) => {
        setBusy(id); setError('');
        try { await onRestore(id); } catch (err) { setError(err.message); setBusy(''); }
      };
      return h('div', { className: 'yc-sheet', style: { width: 'min(760px,100%)' } },
        h('div', { className: 'yc-sheet-head' },
          h('div', null, h('h2', null, '放生的鱼'), h('p', { className: 'yc-sub' }, '它们都还记得你。接回来以后，记忆、日记和对话原样都在。')),
          h('button', { type: 'button', className: 'yc-icon', onClick: onClose }, '×')),
        error ? h('p', { className: 'yc-error', style: { padding: '0 22px' } }, error) : null,
        query.value && !list.length ? h('p', { className: 'yc-sub', style: { padding: '12px 22px 24px' } }, '还没有放生过任何一条。') : null,
        h('div', { className: 'yc-archive' }, list.map((fish) => h('div', { key: fish.id, className: 'yc-archive-card' },
          h(Face, { persona: fish.profile?.template, emotion: 'lonely' }),
          h('div', null,
            h('b', null, fish.profile?.name || '没有名字'),
            h('span', { className: 'yc-sub' }, `${STAGE[fish.relation?.stage] || ''} · ${fish.releasedAt ? `${relative(fish.releasedAt)}放生` : '已放生'}`)),
          h('button', { type: 'button', className: 'yc-button', disabled: Boolean(busy) || count >= MAX_FISH, title: count >= MAX_FISH ? '鱼缸满了' : '', onClick: () => restore(fish.id) }, busy === fish.id ? '游回来…' : '接回来')))));
    }

    /* ------------------------------------------------------------------ tank */

    function readLetters(fishes) {
      const read = new Set();
      for (const fish of fishes) {
        const at = fish.mood?.lastProactive?.at;
        if (at && store(`yuchi:letter:${fish.id}`) === at) read.add(fish.id);
      }
      return read;
    }

    function Tank(props) {
      const { renderConversation, openPackMenu } = props;
      const [pond, setPond] = React.useState(null);
      const [error, setError] = React.useState('');
      const [open, setOpen] = React.useState(null);
      const [sheet, setSheet] = React.useState(null);
      const [celebrate, setCelebrate] = React.useState(null);
      /* The last line she wanted spoken, for the drawer that is open on her. */
      const [spoken, setSpoken] = React.useState(null);
      const [now, setNow] = React.useState(() => new Date());
      const [rect, setRect] = React.useState({ w: 0, h: 0 });
      const [, setReadTick] = React.useState(0);
      /* A released fish stays on screen while it swims off; the host has already let it go. */
      const [leaving, setLeaving] = React.useState([]);
      const scene = React.useRef(null);
      const fx = React.useRef(null);
      const worldRef = React.useRef(null);
      if (!worldRef.current) worldRef.current = createWorld();
      const world = worldRef.current;

      const load = React.useCallback(() => api('pondView')
        .then((view) => { setPond(view); setError(''); return view; })
        .catch((err) => { setError(err.message); return null; }), []);
      React.useEffect(() => { load(); }, [load]);

      /* A turn tail is handed a Session id and nothing else, so the page has to
         publish which fish owns which Session before any bar can find its line. */
      React.useEffect(() => {
        sessionOwner.clear();
        for (const fish of pond?.fish || []) {
          if (fish.sessionId) sessionOwner.set(fish.sessionId, fish.id);
        }
      }, [pond]);

      /* Real clock: the water changes colour with the hour, and quiet hours turn the lights off. */
      React.useEffect(() => {
        const timer = setInterval(() => setNow(new Date()), 30_000);
        return () => clearInterval(timer);
      }, []);

      /* Growth arrives through the official conversation, which never passes through
         this pack, so the page asks every few seconds what changed. */
      const hasFish = Boolean(pond?.fish?.length);
      React.useEffect(() => {
        if (!hasFish) return undefined;
        const timer = setInterval(async () => {
          if (globalThis.document?.hidden) return;
          try {
            const { events, pond: next } = await api('syncPond');
            setPond(next);
            const time = typeof performance === 'object' ? performance.now() : Date.now();
            for (const [id, event] of Object.entries(events || {})) {
              if (event.deltaFed > 0) world.feed(id, event.deltaFed, time);
              /* She asked for this one to be heard, not read. The page is the
                 only side that can play audio, so the poll is how the wish
                 arrives — and it carries the turn the line belongs to, so the
                 bar under that sentence is where it will be played from.
                 `at` comes from the host, not from the clock here: the same line
                 is reported on every poll, and a fresh timestamp each time would
                 make the drawer treat it as a new one. */
              if (event.voice) {
                const row = {
                  text: event.voice,
                  seq: Number(event.voiceSeq) || 0,
                  emotion: event.emotion || '',
                  at: event.voiceAt || '',
                  state: event.voiceState || 'ready',
                  reason: event.voiceReason || '',
                };
                if (voiceTrail.put(id, row)) setSpoken({ id, ...row });
              }
              if (event.promoted) {
                const fish = next.fish.find((item) => item.id === id);
                setCelebrate({ id, name: fish?.profile?.name || '它', stage: event.stage || fish?.relation?.stage });
              }
            }
          } catch { /* a failed poll is not worth a banner */ }
        }, 5000);
        return () => clearInterval(timer);
      }, [hasFish]);

      /* How the spoken line's audio is getting on, on a much shorter clock.
         Five seconds is fine for growth rings; it is not fine for this — the bar
         mounts the moment the turn closes and would sit there empty, and once it
         does appear the dots have to give way as soon as the audio lands. The
         answer is a handful of fields in memory, so asking every second costs
         nothing next to reading five conversations. */
      React.useEffect(() => {
        /* Only while a conversation is on screen: the bar lives in the drawer's
           turn tail, so with the drawer shut there is nothing on the page to
           update and the question can wait until it opens. */
        if (!hasFish || !open) return undefined;
        const timer = setInterval(async () => {
          if (globalThis.document?.hidden) return;
          try {
            const lines = await api('voiceSignal');
            for (const [id, audio] of Object.entries(lines || {})) {
              const row = {
                text: audio.text,
                seq: Number(audio.seq) || 0,
                emotion: audio.emotion || '',
                at: audio.at || '',
                state: audio.state || 'ready',
                reason: audio.reason || '',
              };
              if (voiceTrail.put(id, row)) setSpoken({ id, ...row });
            }
          } catch { /* the five-second poll still carries the same fields */ }
        }, 1200);
        return () => clearInterval(timer);
      }, [hasFish, open]);

      /* Scene size drives fish size, and the drawer narrows the water they may use. */
      React.useEffect(() => {
        const element = scene.current;
        if (!element || typeof ResizeObserver !== 'function') return undefined;
        const observer = new ResizeObserver(() => {
          const box = element.getBoundingClientRect();
          world.rect = { w: box.width, h: box.height };
          setRect({ w: box.width, h: box.height });
        });
        observer.observe(element);
        return () => observer.disconnect();
      }, [pond ? 'ready' : 'loading']);

      React.useEffect(() => {
        world.fx = fx.current;
        if (typeof requestAnimationFrame !== 'function' || !scene.current) return undefined;
        let frame = 0;
        let last = performance.now();
        const loop = (time) => {
          frame = requestAnimationFrame(loop);
          const dt = Math.min(0.05, (time - last) / 1000);
          last = time;
          if (document.hidden) return;
          step(world, dt, time);
        };
        frame = requestAnimationFrame(loop);
        return () => cancelAnimationFrame(frame);
      }, [pond ? 'ready' : 'loading']);

      React.useEffect(() => {
        if (!celebrate) return undefined;
        const timer = setTimeout(() => setCelebrate(null), 5200);
        return () => clearTimeout(timer);
      }, [celebrate]);

      if (error && !pond) {
        return h('div', { className: 'yc-page' },
          h('p', { className: 'yc-error' }, error),
          h('div', null, h('button', { className: 'yc-button', onClick: load }, '重新连接')));
      }

      const fishes = pond?.fish || [];
      const swimmers = [...fishes, ...leaving.filter((fish) => !fishes.some((item) => item.id === fish.id))];
      const quiet = inQuietHours(now, pond?.quietHours);
      const period = periodOf(now.getHours());
      const read = readLetters(fishes);
      const unread = new Set(fishes.filter((fish) => fish.mood?.lastProactive?.text && !read.has(fish.id)).map((fish) => fish.id));
      const openFish = fishes.find((fish) => fish.id === open) || null;
      /* One number for both the drawer and the water it hides, so neither can drift from the other.
         Below 640px the drawer simply covers the tank. */
      const compact = rect.w > 0 && rect.w < 640;
      const drawerWidth = Math.round(Math.min(460, Math.max(340, rect.w * 0.46)));
      world.drawer = openFish && !compact ? drawerWidth + 24 : 0;
      const baseSize = clamp(rect.h * 0.25, 110, 220);
      const behaviors = new Map();
      for (const fish of swimmers) {
        const behavior = behaviorOf(fish, { now: now.getTime(), quiet, letterRead: read.has(fish.id), selected: fish.id === open });
        const size = Math.round(baseSize * (STAGE_SCALE[fish.relation?.stage] || 0.8));
        behaviors.set(fish.id, behavior);
        world.fish.set(fish.id, { behavior, size, selected: fish.id === open });
      }
      for (const id of [...world.actors.keys()]) if (!behaviors.has(id)) { world.actors.delete(id); world.fish.delete(id); }

      const markRead = (id) => {
        const fish = fishes.find((item) => item.id === id);
        if (fish?.mood?.lastProactive?.at) remember(`yuchi:letter:${id}`, fish.mood.lastProactive.at);
        setReadTick((value) => value + 1);
      };
      const pick = (id) => {
        setOpen(id);
        chooseFish(id);
        const actor = world.actors.get(id);
        if (actor?.pos) world.spark(actor.pos.x, actor.pos.y - (world.fish.get(id)?.size || 120) * 0.45, '♥', 'heart');
      };
      const release = async (id) => {
        const fish = fishes.find((item) => item.id === id);
        await api('release', { fishId: id });
        const actor = world.actors.get(id);
        if (actor) actor.leaving = true;
        if (fish) setLeaving((list) => [...list, fish]);
        setOpen(null);
        load();
        setTimeout(() => setLeaving((list) => list.filter((item) => item.id !== id)), 1800);
      };
      const restore = async (id) => {
        await api('restore', { fishId: id });
        world.entering = id;
        setSheet(null);
        await load();
        setOpen(id);
      };
      const born = async (id) => {
        world.entering = id;
        setSheet(null);
        await load();
        setOpen(id);
        chooseFish(id);
      };
      const firstBorn = fishes.reduce((oldest, fish) => {
        const at = Date.parse(fish.birth?.at || '');
        return Number.isFinite(at) && at < oldest ? at : oldest;
      }, Infinity);
      const days = Number.isFinite(firstBorn) ? Math.max(1, Math.ceil((now.getTime() - firstBorn) / 86_400_000)) : 0;
      const taken = new Set(fishes.map((fish) => fish.profile?.template));
      const adopting = Boolean(pond) && sheet === 'hatch';
      const closeSheet = React.useCallback(() => setSheet(null), []);
      const [icon, label] = PERIOD[period];
      const clock = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

      return h('div', { className: 'yc-page yc-tank' },
        h('section', {
          ref: scene,
          className: 'yc-aquarium',
          'data-period': period,
          'data-compact': compact ? 'true' : undefined,
          'data-closeup': openFish && !compact ? 'true' : undefined,
          style: { '--yc-drawer': `${world.drawer}px`, '--yc-drawer-w': `${drawerWidth}px` },
          'aria-label': '鱼缸',
          onPointerMove: (event) => {
            const box = scene.current?.getBoundingClientRect();
            if (box) world.cursor = { x: event.clientX - box.left, y: event.clientY - box.top, inside: true };
          },
          onPointerLeave: () => { world.cursor = { ...world.cursor, inside: false }; },
          onClick: (event) => {
            const box = scene.current?.getBoundingClientRect();
            if (!box) return;
            if (open) { setOpen(null); return; }
            world.poke(event.clientX - box.left, event.clientY - box.top, performance.now());
          },
        },
          h('div', { className: 'yc-layer yc-rays' }, h('i'), h('i'), h('i'), h('i')),
          h('div', { className: 'yc-surface' }),
          WEEDS.filter((weed) => weed.far).map((weed, index) => h(Weed, { key: `far-${index}`, weed, index })),
          h(Particles, { period }),
          h(Floor),
          h(Props, { stage: STAGE_ORDER[Math.max(0, ...fishes.map((fish) => stageRank(fish.relation?.stage)))] }),
          h('div', { className: 'yc-actors' }, swimmers.map((fish) => h(Actor, {
            key: fish.id, fish, world,
            behavior: behaviors.get(fish.id),
            size: world.fish.get(fish.id).size,
            selected: fish.id === open,
            dim: Boolean(open) && fish.id !== open,
            onPick: pick,
            onLetter: (id) => pick(id),
          }))),
          WEEDS.filter((weed) => !weed.far).map((weed, index) => h(Weed, { key: `near-${index}`, weed, index: index + 10 })),
          openFish && !compact ? h(Closeup, { key: `closeup-${openFish.id}`, fish: openFish }) : null,
          h('div', { ref: fx, className: 'yc-fx' }),
          quiet ? h('div', { className: 'yc-lights-off' }) : null,
          h('div', { className: 'yc-glass' }),
          h('div', { className: 'yc-hud', onClick: (event) => event.stopPropagation() },
            h('div', null,
              h('span', { className: 'yc-pill' }, icon, ' ', label, ' ', h('b', null, clock)),
              quiet ? h('span', { className: 'yc-pill' }, '🌙 免打扰，它们在睡') : null,
              days ? h('span', { className: 'yc-pill' }, `鱼池第 ${days} 天`) : null),
            h('div', null,
              h('span', { className: 'yc-pill' }, `🐟 ${fishes.length}/${MAX_FISH}`),
              h('button', { type: 'button', className: 'yc-pill', onClick: () => setSheet('archive') }, '🌊 放生的鱼'),
              pond ? h('button', {
                type: 'button', className: 'yc-pill', 'data-primary': 'true',
                disabled: fishes.length >= MAX_FISH, title: fishes.length >= MAX_FISH ? '鱼缸满了' : '',
                onClick: () => setSheet('hatch'),
              }, '🥚 领养') : null)),
          fishes.length ? h(Dock, { fishes, selected: open, unread, onPick: pick, onAdopt: () => setSheet('hatch') }) : null,
          openFish ? h(Drawer, {
            key: openFish.id,
            fish: openFish,
            spoken: spoken && spoken.id === openFish.id ? spoken : null,
            letterRead: read.has(openFish.id),
            onReadLetter: () => markRead(openFish.id),
            onClose: () => setOpen(null),
            onRelease: release,
            renderConversation,
            openPackMenu,
          }) : null,
          celebrate ? h('div', { className: 'yc-celebrate', onClick: (event) => { event.stopPropagation(); setCelebrate(null); } },
            h('div', { className: 'yc-celebrate-beam' }),
            h('div', { className: 'yc-celebrate-card' },
              h('small', null, '长大了'),
              h('b', null, `${celebrate.name} · ${STAGE[celebrate.stage] || celebrate.stage}`),
              h('span', null, '它比昨天更认得你了。'),
              unlocksOf(celebrate.stage).length ? h('ul', { className: 'yc-celebrate-unlocks' }, unlocksOf(celebrate.stage).map((line) => h('li', { key: line }, line))) : null)) : null,
          !pond ? h('div', { className: 'yc-overlay', style: { background: 'transparent', backdropFilter: 'none' } }, h('span', { className: 'yc-pill' }, '正在往缸里放水…')) : null,
          /* An empty pond is a state of the tank, not a modal: the user may be
             here to look at released fish, and a sheet they cannot dismiss is a
             trap whenever the list is briefly empty. */
          pond && !fishes.length && !sheet ? h('div', { className: 'yc-empty-tank', onClick: (event) => event.stopPropagation() },
            h('b', null, '缸里还没有鱼'),
            h('span', null, '孵一颗蛋，或者把放生的鱼接回来。'),
            h('div', { className: 'yc-row' },
              h('button', { type: 'button', className: 'yc-button primary', onClick: () => setSheet('hatch') }, '🥚 领养一条'),
              h('button', { type: 'button', className: 'yc-button', onClick: () => setSheet('archive') }, '🌊 放生的鱼'))) : null,
          adopting ? h(Hatchery, { taken, onClose: closeSheet, onBorn: born }) : null,
          sheet === 'archive' ? h(Overlay, { onClose: closeSheet },
            h(Archive, { count: fishes.length, onClose: closeSheet, onRestore: restore })) : null));
    }

    /* ------------------------------------------------------- memory, settings */

    /** The fish the page is about: the one last chosen anywhere, else the pond's selection. */
    /* ------------------------------------------------------------ sub pages */

    const PERSONA_NAME = Object.fromEntries(PERSONA_FALLBACK.map((item) => [item.id, item.name]));
    const WEEKDAY = '日一二三四五六';
    const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
    const pad2 = (value) => String(value).padStart(2, '0');
    const kb = (bytes) => `${(bytes / 1024).toFixed(1)} KB`;
    const confirmed = (text) => (typeof globalThis.confirm === 'function' ? globalThis.confirm(text) : true);

    /** `2026-10-28` → 「今天 · 10月28日 周二」: the diary reads like a calendar. */
    function dayLabel(key) {
      const [year, month, day] = String(key).split('-').map(Number);
      const date = new Date(year, month - 1, day);
      const now = new Date();
      const diff = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - date) / 86400000);
      const base = `${year === now.getFullYear() ? '' : `${year}年`}${month}月${day}日 周${WEEKDAY[date.getDay()]}`;
      return diff === 0 ? `今天 · ${base}` : diff === 1 ? `昨天 · ${base}` : base;
    }

    function dateOf(iso) {
      const date = new Date(String(iso || ''));
      return Number.isFinite(date.getTime()) ? `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日` : '';
    }

    function daysSince(iso) {
      const time = Date.parse(String(iso || ''));
      return Number.isFinite(time) ? Math.max(1, Math.floor((Date.now() - time) / 86400000) + 1) : null;
    }

    /** Counted the way the host's `memoryUsage` counts a save, so the bar and the save agree. */
    function usageOf(text, limits) {
      const body = text || '';
      const lines = body ? body.split('\n').filter((line) => line.trim()).length : 0;
      const bytes = new TextEncoder().encode(body && !body.endsWith('\n') ? `${body}\n` : body).length;
      return { lines, bytes, over: lines > limits.lines || bytes > limits.bytes };
    }

    const safeName = (name) => String(name || '角色卡').replace(/[\\/:*?"<>|]+/gu, '_').slice(0, 60);
    function download(name, blob) {
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = name;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    const bytesToBase64 = (bytes) => {
      let binary = '';
      for (const byte of bytes) binary += String.fromCharCode(byte);
      return btoa(binary);
    };
    const base64ToBytes = (text) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
    /** Her portrait re-encoded as PNG (base64), for the card image; null when the art is missing. */
    async function portraitPng(persona) {
      const { dataUrl } = await api('portrait', { persona });
      if (!dataUrl) return null;
      const img = new Image();
      img.src = dataUrl;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      canvas.getContext('2d').drawImage(img, 0, 0);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
      return blob ? bytesToBase64(new Uint8Array(await blob.arrayBuffer())) : null;
    }
    function pickFile(accept, onFile) {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = accept;
      input.onchange = () => { const file = input.files?.[0]; if (file) onFile(file); };
      input.click();
    }

    /**
     * An edit in progress over a value the host owns. Until the user types, the draft
     * *is* the source, so a refresh after saving needs no syncing back.
     */
    function useDraft(source) {
      const [draft, setDraft] = React.useState(null);
      const value = draft === null ? source : draft;
      const dirty = draft !== null && JSON.stringify(draft) !== JSON.stringify(source);
      return { value, dirty, set: setDraft, reset: () => setDraft(null) };
    }

    /** One section's own busy / error / done line: a result is shown where it was asked for. */
    function useAction() {
      const [state, setState] = React.useState({ busy: '', error: '', notice: '' });
      const run = async (key, action, done = '') => {
        setState({ busy: key, error: '', notice: '' });
        try {
          const result = await action();
          setState({ busy: '', error: '', notice: (typeof done === 'function' ? done(result) : done) || '' });
          return result;
        } catch (err) {
          setState({ busy: '', error: err?.message || '没做成。', notice: '' });
          return undefined;
        }
      };
      const fail = (message) => setState({ busy: '', error: message, notice: '' });
      return { ...state, run, fail };
    }

    /** Unsaved edits on the page, by key, so switching fish can ask first. */
    function useUnsaved(registry, key, dirty) {
      React.useEffect(() => {
        if (dirty) registry.current.add(key); else registry.current.delete(key);
        return () => { registry.current.delete(key); };
      }, [registry, key, dirty]);
    }

    function Status({ action, dirty }) {
      if (action.error) return h('span', { className: 'yc-status', 'data-tone': 'error', role: 'status' }, action.error);
      if (action.busy) return h('span', { className: 'yc-status' }, '处理中…');
      if (dirty) return h('span', { className: 'yc-status', 'data-tone': 'dirty' }, '● 还没保存');
      if (action.notice) return h('span', { className: 'yc-status', 'data-tone': 'ok', role: 'status' }, action.notice);
      return null;
    }

    function Card({ icon, title, hint, status, grow, children }) {
      return h('section', { className: 'yc-card', 'data-grow': grow ? 'true' : undefined },
        h('div', { className: 'yc-card-head' },
          h('div', null, h('h2', null, h('i', { 'aria-hidden': 'true' }, icon), title), hint ? h('p', null, hint) : null),
          status || null),
        children);
    }

    function Segment({ label, value, options, onChange, disabled }) {
      return h('div', { className: 'yc-segment', role: 'radiogroup', 'aria-label': label },
        options.map(([key, text]) => h('button', {
          key, type: 'button', role: 'radio', 'aria-checked': value === key,
          'data-active': value === key ? 'true' : undefined, disabled,
          onClick: () => { if (value !== key) onChange(key); },
        }, text)));
    }

    /** A destructive button that asks by changing its own label, then forgets after a moment. */
    function TwoStep({ className = 'yc-button', label, armedLabel, onConfirm, disabled }) {
      const [armed, setArmed] = React.useState(false);
      React.useEffect(() => {
        if (!armed) return undefined;
        const timer = setTimeout(() => setArmed(false), 3000);
        return () => clearTimeout(timer);
      }, [armed]);
      return h('button', {
        type: 'button', className, disabled, 'data-armed': armed ? 'true' : undefined,
        onClick: () => { if (!armed) { setArmed(true); return; } setArmed(false); onConfirm(); },
      }, armed ? armedLabel : label);
    }

    /**
     * Which fish the page is about. Shared with the tank through `focus`; switching
     * away from unsaved edits asks first, because each fish's edits are its own.
     */
    function usePondFocus() {
      const pond = useQuery('pondView');
      const [id, setId] = React.useState(null);
      const unsaved = React.useRef(new Set());
      const fishes = pond.value?.fish || [];
      const wanted = id || focus.id || pond.value?.selected;
      const fishId = fishes.some((fish) => fish.id === wanted) ? wanted : fishes[0]?.id || null;
      const choose = (next) => {
        if (next === fishId) return;
        if (unsaved.current.size && !confirmed('有改动还没保存，换一条鱼会丢掉它们。确定要换吗？')) return;
        setId(next);
        chooseFish(next);
      };
      return { pond, fishes, fishId, choose, unsaved };
    }

    function Switcher({ fishes, fishId, onChoose }) {
      if (fishes.length < 2) return null;
      return h('div', { className: 'yc-switcher' }, fishes.map((fish) => h('button', {
        key: fish.id, type: 'button', className: 'yc-switch',
        'data-active': fish.id === fishId ? 'true' : undefined,
        style: { '--yc-tone': toneOf(fish.profile?.template) },
        onClick: () => onChoose(fish.id),
      }, h(Face, { persona: fish.profile?.template, emotion: fish.mood?.emotion }), fish.profile?.name || '还没起名')));
    }

    function NoFish({ title, openPackMenu }) {
      return h('div', { className: 'yc-page' },
        h(Top, { kicker: '鱼池', title }),
        h('div', { className: 'yc-card', style: { marginTop: '14px', alignItems: 'flex-start' } },
          h('p', null, '鱼缸里还没有鱼。先去孵一条。'),
          openPackMenu ? h('button', { type: 'button', className: 'yc-button primary', onClick: () => openPackMenu('tank') }, '去鱼缸') : null));
    }

    function Top({ kicker, title, subtitle, actions }) {
      return h('header', { className: 'yc-top' },
        h('div', null,
          h('p', { className: 'yc-kicker' }, h('i'), kicker),
          h('h1', null, title),
          subtitle ? h('p', null, subtitle) : null),
        actions ? h('div', { className: 'yc-row' }, actions) : null);
    }

    /** A slice of her water at the top of the page: who this is, how she is, how far she has grown. */
    function FishHero({ fish, fishes, onChoose, kicker, title }) {
      const persona = fish.profile?.template;
      const relation = fish.relation || {};
      const emotion = MOOD[fish.mood?.emotion] ? fish.mood.emotion : 'neutral';
      const age = daysSince(fish.birth?.at || fish.createdAt);
      return h('header', { className: 'yc-hero', 'data-period': periodOf(new Date().getHours()) },
        h('div', { className: 'yc-layer yc-rays' }, h('i'), h('i'), h('i'), h('i')),
        h('div', { className: 'yc-surface' }),
        h('div', { className: 'yc-layer yc-hero-bubbles' },
          [8, 23, 41, 63, 77, 92].map((left, index) => h('i', { key: left, style: { left: `${left}%`, animationDelay: `${-index * 1.3}s` } }))),
        h(Switcher, { fishes, fishId: fish.id, onChoose }),
        h('div', { className: 'yc-hero-body' },
          h(Face, { persona, emotion }),
          h('div', { className: 'yc-hero-id' },
            h('small', null, `鱼池 · ${kicker}`),
            h('h1', null, title),
            h('div', { className: 'yc-row' },
              h('span', { className: 'yc-chip' }, STAGE[relation.stage] || STAGE.born),
              h('span', { className: 'yc-chip', 'data-tone': 'plain' }, `${MOOD_ICON[emotion] ? `${MOOD_ICON[emotion]} ` : ''}${MOOD[emotion]}`),
              h('span', { className: 'yc-chip', 'data-tone': 'plain' }, PERSONA_NAME[persona] || persona || '')),
            h('p', null, [age ? `来鱼缸第 ${age} 天` : '', relation.lastTurnAt ? `上次说话 ${relative(relation.lastTurnAt)}` : '还没说过话'].filter(Boolean).join(' · '))),
          h('div', { className: 'yc-hero-meters' }, h(Growth, { fish, tone: toneOf(persona) }))));
    }

    /** The frame both sub pages share; `children` gets the fish once there is one. */
    function SubPage({ menu, title, openPackMenu, children }) {
      const { pond, fishes, fishId, choose, unsaved } = usePondFocus();
      if (pond.error) return h('div', { className: 'yc-page' }, h(Top, { kicker: '鱼池', title: menu }), h('p', { className: 'yc-error' }, pond.error));
      if (!pond.value) return h('div', { className: 'yc-page' }, h(Top, { kicker: '鱼池', title: menu }), h('p', { className: 'yc-sub' }, '正在读取…'));
      if (!fishId) return h(NoFish, { title: menu, openPackMenu });
      const fish = fishes.find((item) => item.id === fishId);
      return h('div', { className: 'yc-page yc-sub-page', style: { '--yc-tone': toneOf(fish.profile?.template) } },
        h(FishHero, { fish, fishes, onChoose: choose, kicker: menu, title: title(fish.profile?.name || '它') }),
        children({ fish, fishId, pondView: pond.value, refreshPond: pond.refresh, unsaved }));
    }

    /* ---------------------------------------------------------------- memory */

    const DAYS_PAGE = 14;
    const MERGE_RESULT = {
      merged: '✓ 整理好了，长期记忆已更新',
      'no-conversation': '上次整理之后还没聊过新的，没什么可整理的。',
      empty: '它整理了一遍，但没写出东西，原记忆没动。',
    };

    function Memory(props) {
      return h(SubPage, { menu: '记忆', title: (name) => `${name}的记忆`, openPackMenu: props.openPackMenu },
        ({ fishId, unsaved }) => h(MemoryBody, { key: fishId, fishId, unsaved }));
    }

    function MemoryBody({ fishId, unsaved }) {
      const memory = useQuery('memory', { fishId }, fishId);
      const note = useDraft(memory.value?.text ?? '');
      const action = useAction();
      const [visible, setVisible] = React.useState(DAYS_PAGE);
      useUnsaved(unsaved, 'memory', note.dirty);
      if (memory.error) return h('p', { className: 'yc-error' }, memory.error);
      if (!memory.value) return h('p', { className: 'yc-sub' }, '正在翻它的本子…');

      const { limits, dates, milestones, lastProactive, lastMergedAt } = memory.value;
      const usage = usageOf(note.value, limits);
      const busy = Boolean(action.busy);
      const save = () => action.run('save', async () => {
        await api('saveMemory', { fishId, text: note.value });
        await memory.refresh();
        note.reset();
      }, '✓ 记住了');
      const merge = () => {
        if (note.dirty && !confirmed('它整理出来的结果会替换掉你还没保存的改动。继续吗？')) return;
        action.run('merge', async () => {
          const result = await api('mergeMemory', { fishId });
          await memory.refresh();
          if (result.merged) note.reset();
          return result;
        }, (result) => MERGE_RESULT[result.merged ? 'merged' : result.reason] || '');
      };
      const saveButton = h('button', {
        key: 'save', type: 'button', className: usage.over ? 'yc-button' : 'yc-button primary',
        disabled: busy || !note.dirty || usage.over, title: usage.over ? '超出上限了，先让它整理一遍' : undefined, onClick: save,
      }, action.busy === 'save' ? '保存中…' : '保存');
      const mergeButton = h('button', { key: 'merge', type: 'button', className: usage.over ? 'yc-button primary' : 'yc-button', disabled: busy, onClick: merge },
        action.busy === 'merge' ? '它在整理…' : '让它自己整理一遍');

      // The note is what she reads every turn, so it gets the big column; the
      // diary and the milestones are read, rarely written, and share the other.
      return h('div', { className: 'yc-columns' },
        h('div', { className: 'yc-stack' },
          h(Card, {
            icon: '📝', title: '它记得的你', grow: true,
            hint: '每一轮对话它都会读这里。一行一件事，可以直接改。',
            status: h(Status, { action, dirty: note.dirty }),
          },
            h('div', { className: 'yc-usage' },
              h(Bar, { label: '条数', value: usage.lines, max: limits.lines }),
              h(Bar, { label: '大小', value: usage.bytes, max: limits.bytes, format: kb })),
            h('textarea', {
              className: 'yc-textarea yc-note', 'aria-label': '长期记忆', value: note.value,
              placeholder: '- 他习惯在深夜工作\n- 他讨厌被问「在吗」',
              onChange: (event) => note.set(event.target.value),
            }),
            usage.over ? h('p', { className: 'yc-tip', style: { margin: 0 } }, '写满了。让它把旧的合并整理一遍，或者删掉几条再保存。') : null,
            h('div', { className: 'yc-row' },
              usage.over ? [mergeButton, saveButton] : [saveButton, mergeButton],
              note.dirty ? h('button', { type: 'button', className: 'yc-button', disabled: busy, onClick: note.reset }, '放弃改动') : null),
            h('p', { className: 'yc-sub' }, `${lastMergedAt ? `上次整理是 ${relative(lastMergedAt)}` : '还没整理过'}。聊得多了、对话快要被压缩时，它会先把新聊的整理进来。`))),
        h('div', { className: 'yc-stack' },
          h(Card, { icon: '📔', title: '它的日记', grow: true, hint: dates.length ? `写了 ${dates.length} 天。点开一天就能改，清空保存就是删掉这一天。` : '它会在你不在的时候自己写。' },
            dates.length
              ? h('div', { className: 'yc-days' }, dates.slice(0, visible).map((date, index) =>
                h(DiaryDay, { key: date, fishId, date, initiallyOpen: index === 0, onRemoved: memory.refresh, unsaved })))
              : h('p', { className: 'yc-sub' }, '还没有日记。'),
            dates.length > visible
              ? h('button', { type: 'button', className: 'yc-button', onClick: () => setVisible(visible + DAYS_PAGE) }, `再往前翻 ${Math.min(DAYS_PAGE, dates.length - visible)} 天`)
              : null),
          h(Card, { icon: '🫧', title: '一起走过的', hint: '真实发生过的事，按时间倒着排。' },
            h(Moments, { milestones, lastProactive }))));
    }

    function Bar({ label, value, max, format = String }) {
      const ratio = max ? value / max : 0;
      return h('div', { className: 'yc-bar', 'data-tone': ratio > 0.9 ? 'warn' : undefined },
        h('span', null, label, h('b', null, `${format(value)} / ${format(max)}`)),
        h('i', null, h('b', { style: { '--yc-p': clamp(ratio, 0, 1) } })));
    }

    const MOMENT = {
      born: (item) => ['🥚', item.detail ? `出生了，名字叫${item.detail}` : '出生了'],
      'first-turn': () => ['💬', '第一次和你说话'],
      'first-proactive': () => ['💌', '第一次自己给你留话'],
      persona: (item) => ['🎭', `换成了「${PERSONA_NAME[item.detail] || item.detail}」的样子`],
    };
    function momentOf(item) {
      if (item.key.startsWith('stage:')) return ['⭐', `长到了「${STAGE[item.detail || item.key.slice(6)] || item.detail}」`];
      return (MOMENT[item.key] || (() => ['·', item.key]))(item);
    }

    function Moments({ milestones, lastProactive }) {
      const list = [...(milestones || [])].reverse();
      return h(React.Fragment, null,
        lastProactive?.text ? h('div', { className: 'yc-letter' }, h('b', null, `💌 最近一次留话 · ${relative(lastProactive.at)}`), lastProactive.text) : null,
        list.length
          ? h('ol', { className: 'yc-timeline' }, list.map((item, index) => {
            const [icon, text] = momentOf(item);
            return h('li', { key: `${item.key}-${item.at || index}`, className: 'yc-moment' },
              h('i', { 'aria-hidden': 'true' }, icon), text,
              item.key === 'first-proactive' && item.detail ? h('q', null, item.detail) : null,
              h('small', null, item.at ? dateOf(item.at) : '更早以前'));
          }))
          : h('p', { className: 'yc-sub' }, '还没有。'));
    }

    function DiaryDay({ fishId, date, initiallyOpen, onRemoved, unsaved }) {
      const [open, setOpen] = React.useState(initiallyOpen);
      const [text, setText] = React.useState(null);
      const [failed, setFailed] = React.useState('');
      const [editing, setEditing] = React.useState(false);
      const draft = useDraft(text ?? '');
      const action = useAction();
      useUnsaved(unsaved, `diary:${date}`, editing && draft.dirty);
      React.useEffect(() => {
        if (!open || text !== null) return undefined;
        let live = true;
        api('readDiary', { fishId, date })
          .then((result) => { if (live) setText(result.text || ''); })
          .catch((err) => { if (live) setFailed(err.message); });
        return () => { live = false; };
      }, [open, text, fishId, date]);

      const lines = (text || '').split('\n').map((line) => line.trim()).filter(Boolean);
      const cancel = () => { draft.reset(); setEditing(false); };
      const save = () => action.run('save', async () => {
        const result = await api('saveDiary', { fishId, date, text: draft.value });
        setText(result.text);
        draft.reset();
        setEditing(false);
        if (!result.text) await onRemoved();
      }, '✓ 改好了');

      let body = null;
      if (text === null) body = h('p', { className: failed ? 'yc-error' : 'yc-sub' }, failed || '正在翻…');
      else if (editing) {
        body = h(React.Fragment, null,
          h('textarea', { className: 'yc-textarea yc-note', style: { minHeight: '160px' }, 'aria-label': `${date} 的日记`, value: draft.value, onChange: (event) => draft.set(event.target.value) }),
          h('div', { className: 'yc-row' },
            h('button', { type: 'button', className: 'yc-button primary', disabled: Boolean(action.busy) || !draft.dirty, onClick: save }, action.busy ? '保存中…' : '保存这一天'),
            h('button', { type: 'button', className: 'yc-button', disabled: Boolean(action.busy), onClick: cancel }, '算了'),
            h(Status, { action, dirty: draft.dirty })));
      } else {
        body = h(React.Fragment, null,
          lines.length
            ? h('ul', { className: 'yc-day-lines' }, lines.map((line, index) => h('li', { key: index }, line.replace(/^[-*·]\s*/u, ''))))
            : h('p', { className: 'yc-sub' }, '这天什么都没写。'),
          h('div', { className: 'yc-row' },
            h('button', { type: 'button', className: 'yc-button', onClick: () => { draft.set(text); setEditing(true); } }, '✎ 改这一天'),
            h(Status, { action })));
      }
      return h('div', { className: 'yc-day', 'data-open': open ? 'true' : undefined },
        h('button', { type: 'button', className: 'yc-day-head', 'aria-expanded': open, onClick: () => setOpen(!open) },
          h('b', null, dayLabel(date)),
          text !== null ? h('span', null, `${lines.length} 条`) : null),
        open ? h('div', { className: 'yc-day-body' }, body) : null);
    }

    /* -------------------------------------------------------------- settings */

    const VOICE_MODES = [['self', '它自己决定'], ['always', '每条都发'], ['never', '只发文字']];
    const OFFLINE = PERMISSIONS.find((item) => item.key === 'offline').options;
    const OFFLINE_HINT = {
      off: '它不会自己动，只在你来的时候回应。',
      think: '它会自己写日记、整理记忆，但不会主动找你。',
      speak: '有话想说时，它会游到玻璃前留一句。连着 3 句没人回，它就不再开口。',
    };
    const BEATS = [10, 30, 60, 120, 240];
    const beatLabel = (minutes) => (minutes < 60 || minutes % 60 ? `${minutes} 分钟` : `${minutes / 60} 小时`);

    function Settings(props) {
      return h(SubPage, { menu: '设置', title: (name) => `${name}的设置`, openPackMenu: props.openPackMenu },
        ({ fishId, pondView, refreshPond, unsaved }) => h(SettingsBody, { key: fishId, fishId, pondView, refreshPond, unsaved, lwbAccount: props.lwbAccount }));
    }

    function SettingsBody({ fishId, pondView, refreshPond, unsaved, lwbAccount }) {
      const state = useQuery('state', { fishId }, fishId);
      if (state.error) return h('p', { className: 'yc-error' }, state.error);
      if (!state.value) return h('p', { className: 'yc-sub' }, '正在读取…');
      const refresh = async () => { await state.refresh(); await refreshPond(); };
      const taken = new Set(pondView.fish.filter((item) => item.id !== fishId).map((item) => item.profile?.template));
      // Her own things on the left: who she is, her card, what she does alone.
      // What she can use and what the pond shares on the right. The voice list
      // is the tallest card, so it sits opposite the persona to keep the
      // columns level.
      return h('div', { className: 'yc-settings' },
        h('div', { className: 'yc-stack' },
          h(WhoSection, { fishId, detail: state.value, taken, refresh, unsaved }),
          h(CardSection, { fishId, detail: state.value, refresh }),
          h(AwaySection, { fishId, detail: state.value, refresh }),
          h(ChannelSection, { fishId, detail: state.value, refresh })),
        h('div', { className: 'yc-stack' },
          h(AbilitySection, { fishId, detail: state.value, refresh }),
          h(VoiceSection, { fishId, detail: state.value, refresh }),
          h(PondSection, { pondView, refreshPond }),
          h(AccountSection, { lwbAccount })));
    }

    function WhoSection({ fishId, detail, taken, refresh, unsaved }) {
      const { state: inner, card } = detail;
      const profile = useDraft({
        name: inner.profile.name || card?.data?.name || '',
        callUser: inner.profile.callUser || '',
        callSelf: inner.profile.callSelf || '',
        description: card?.data?.description || '',
        personality: card?.data?.personality || '',
      });
      const action = useAction();
      const [pending, setPending] = React.useState(null);
      const [resetPersonality, setResetPersonality] = React.useState(false);
      useUnsaved(unsaved, 'profile', profile.dirty);
      const template = inner.profile.template;
      const busy = Boolean(action.busy);
      const edit = (key) => (event) => profile.set({ ...profile.value, [key]: event.target.value });
      const field = (label, key, placeholder) => h('label', { className: 'yc-field' }, h('span', null, label),
        h('input', { className: 'yc-input', value: profile.value[key], maxLength: 40, placeholder, onChange: edit(key) }));
      const save = () => action.run('profile', async () => {
        await api('saveProfile', { fishId, ...profile.value });
        await refresh();
        profile.reset();
      }, '✓ 已保存，下一句话就按新的来');
      const cancelPersona = () => { setPending(null); setResetPersonality(false); };
      const changePersona = () => {
        const target = pending;
        action.run('persona', async () => {
          await api('changePersona', { fishId, template: target, resetPersonality });
          cancelPersona();
          await refresh();
        }, `✓ 换成了「${PERSONA_NAME[target]}」`);
      };

      return h(Card, {
        icon: '🐟', title: '它是谁', hint: '人格决定它的样子和说话方式；名字、称呼和性格改完保存，下一句话就按新的来。',
        status: h(Status, { action, dirty: profile.dirty }),
      },
        h('div', { className: 'yc-field' },
          h('span', null, profile.dirty ? '人格（先保存或放弃下面的改动，再换人格）' : '人格'),
          h('div', { className: 'yc-eggs' }, PERSONA_FALLBACK.map((item) => h('button', {
            key: item.id, type: 'button', className: 'yc-egg-pick',
            'data-active': (pending || template) === item.id ? 'true' : undefined,
            disabled: busy || profile.dirty || taken.has(item.id),
            style: { '--yc-tone': toneOf(item.id) },
            onClick: () => (item.id === template ? cancelPersona() : setPending(item.id)),
          }, h('i'), h('div', null, h('b', null, item.name),
            h('span', null, item.id === template ? '现在的样子' : taken.has(item.id) ? '缸里已经有了' : item.hint)))))),
        pending ? h('div', { className: 'yc-confirm', 'data-tone': 'plain' },
          h('div', null, h('b', null, `换成「${PERSONA_NAME[pending]}」？`), h('br'),
            '它的样子、说话方式会跟着换；如果它用的是原人格的专属声音，也会换成新人格的。记忆、日记、成长和对话都会留着。'),
          h('label', { className: 'yc-check' },
            h('input', { type: 'checkbox', checked: resetPersonality, onChange: (event) => setResetPersonality(event.target.checked) }),
            '同时换成新人格默认的性格、喜好与小愿望（会覆盖下面那一栏）'),
          h('div', { className: 'yc-row' },
            h('button', { type: 'button', className: 'yc-button primary', disabled: busy, onClick: changePersona }, action.busy === 'persona' ? '正在换…' : '换'),
            h('button', { type: 'button', className: 'yc-button', disabled: busy, onClick: cancelPersona }, '算了'))) : null,
        h('div', { className: 'yc-fields' },
          field('名字', 'name', '大肥鱼'),
          field('它怎么叫你', 'callUser', '主人'),
          field('它怎么自称', 'callSelf', '本鱼')),
        h('label', { className: 'yc-field' }, h('span', null, '设定'),
          h('textarea', { className: 'yc-input yc-text', maxLength: 2000, value: profile.value.description, onChange: edit('description') })),
        h('label', { className: 'yc-field' }, h('span', null, '性格、喜好与小愿望'),
          h('textarea', { className: 'yc-input yc-text', style: { minHeight: '120px' }, maxLength: 600, value: profile.value.personality, onChange: edit('personality') })),
        h('div', { className: 'yc-row' },
          h('button', { type: 'button', className: 'yc-button primary', disabled: busy || !profile.dirty, onClick: save }, action.busy === 'profile' ? '保存中…' : '保存人设'),
          profile.dirty ? h('button', { type: 'button', className: 'yc-button', disabled: busy, onClick: profile.reset }, '放弃改动') : null));
    }

    function speechLine(status) {
      if (!status) return '查不到语音服务的状态。';
      if (!status.available) return `语音暂时用不了：${String(status.reason || '原因未知').replace(/[。.！!]+$/u, '')}。文字聊天不受影响。`;
      // 音色走的是「随请求带参考录音」，自己上传的那条也真的会用上，所以这里不再
      // 需要「只用于试听」这种免责声明。`voiceMode === 'service'` 才是真要看一眼的
      // 情况：那条音色既没登记也没有可用录音，现在听到的是系统默认嗓子。
      // 也不再报「今天还能念几条」：额度就是账户积分，由语音服务自己扣，
      // 页面上编不出一个准数；编出来反而变成一种会到期的承诺。
      const fallback = status.voiceMode === 'service' && status.packVoiceId ? ' · 这条音色的录音没找着，暂用系统声音' : '';
      return `语音服务就绪 · 想让她用说的，说一句「念给我听」就行${fallback}`;
    }

    /**
     * A conversation older than tool access cannot gain tools, only be replaced.
     *
     * Memory, diary, card and growth are on disk, so the honest offer is a new
     * conversation rather than a silent one — losing the chat log without saying
     * so would look like her forgetting the relationship.
     */
    function AbilitySection({ fishId, detail, refresh }) {
      const action = useAction();
      if (!detail.needsSessionUpgrade) return null;
      const busy = Boolean(action.busy);
      const rebuild = () => action.run('session', async () => {
        await api('rebuildSession', { fishId });
        await refresh();
      }, '✓ 新会话已开，它可以动手了');
      return h(Card, {
        icon: '🛠️', title: '它能做什么',
        hint: '这条鱼的对话建立时只能聊天。开一条新会话后，它能查资料、读写文件、执行命令；记忆、日记、成长和人设都留着，只有聊天记录从新的一条开始。',
        status: h(Status, { action }),
      },
        h('p', { className: 'yc-sub' }, '旧对话的记录留在磁盘上，不会被删掉。'),
        h('div', { className: 'yc-row' },
          h('button', { type: 'button', className: 'yc-button primary', disabled: busy, onClick: rebuild },
            action.busy === 'session' ? '正在开新会话…' : '开一条新会话')));
    }

    function VoiceSection({ fishId, detail, refresh }) {
      const template = detail.state.profile.template;
      const [catalog, setCatalog] = React.useState(null);
      const [status, setStatus] = React.useState(null);
      /* 和领养页同一条规矩：刚上传的那条钉在最前面，传完一眼能看到。 */
      const [freshId, setFreshId] = React.useState('');
      const action = useAction();
      const preview = usePreview(action.fail);
      const loadCatalog = React.useCallback(() => api('voices', { fishId }).then(setCatalog).catch(() => setCatalog({ byPersona: {} })), [fishId]);
      const loadStatus = React.useCallback(() => api('speechStatus', { fishId }).then(setStatus).catch(() => setStatus(null)), [fishId]);
      React.useEffect(() => { loadCatalog(); loadStatus(); }, [loadCatalog, loadStatus, template]);
      React.useEffect(() => { setFreshId('') }, [template]);

      const listed = catalog?.byPersona?.[template] || [];
      const fresh = freshId ? listed.find((voice) => voice.id === freshId) : null;
      const voices = fresh ? [fresh, ...listed.filter((voice) => voice.id !== freshId)] : listed;
      const selected = detail.state.voice?.voiceId || catalog?.defaultOf?.[template] || '';
      const busy = Boolean(action.busy);
      const after = async () => { await refresh(); await loadStatus(); };
      const pick = (id) => action.run('voice', async () => { await api('saveSettings', { fishId, voiceId: id }); await after(); },
        `✓ 换成了「${voices.find((voice) => voice.id === id)?.label || id}」`);
      const remove = (id) => action.run('remove', async () => { await api('removeCustomVoice', { voiceId: id }); if (freshId === id) setFreshId(''); await loadCatalog(); await after(); }, '✓ 删掉了');
      /*
       * 上传即换：这一页的规矩是「选择即生效」，上传完还要再点一下才生效，
       * 用户会以为没传上去——上一版就是这么被误读的。
       */
      const upload = (file) => action.run('upload', async () => {
        const result = await uploadVoice(file);
        setCatalog(result.catalog);
        if (result.voice?.id) {
          setFreshId(result.voice.id);
          await api('saveSettings', { fishId, voiceId: result.voice.id });
          await after();
        }
        return result;
      }, (result) => {
        const label = result?.voice?.label ? `「${result.voice.label}」` : '这条音色';
        if (result?.already) return `✓ 这段录音本来就在列表里（${label}），已换成它`;
        if (result?.trimmed) return `✓ ${label}原来是 ${result.voice?.sourceSeconds} 秒，已裁到 ${Math.round(result.voice?.seconds || 0)} 秒并换成它`;
        return result?.gainApplied ? `✓ 已加上${label}，音量调过一遍，已换成它` : `✓ 已加上${label}，已换成它`;
      });
      const setMode = (mode) => action.run('mode', async () => { await api('saveSettings', { fishId, voiceMode: mode }); await after(); }, '✓ 已保存');

      return h(Card, { icon: '🔊', title: '它的声音', hint: '点一下就换，试听不花钱。', status: h(Status, { action }) },
        catalog === null
          ? h('p', { className: 'yc-sub' }, '正在读取音色…')
          : voices.length
            ? h(VoiceList, { voices, selected, preview, onPick: pick, onRemove: remove, disabled: busy })
            : h('p', { className: 'yc-sub' }, '这个人格还没装声音，先用服务默认的。'),
        h(VoiceUpload, { busy: action.busy === 'upload', disabled: busy, onFile: upload }),
        h('div', { className: 'yc-choice' }, h('span', null, '什么时候发语音'),
          h(Segment, { label: '什么时候发语音', value: detail.state.voice?.mode || 'self', options: VOICE_MODES, onChange: setMode, disabled: busy })),
        h('p', { className: 'yc-sub' }, speechLine(status)),
        h('p', { className: 'yc-sub' }, '这一档对鱼缸和飞书一样管用：选「每条都发」时手机里每条回答都跟一条语音条，选「只发文字」就只有字。'));
    }

    function heartbeatText(result) {
      if (result?.skipped === 'disabled') return '你设了「什么都别做」，它没有动。';
      if (result?.skipped === 'not-born') return '它还没出生。';
      if (result?.skipped) return '它现在在睡觉。';
      const parts = [];
      if (result?.diary?.length) parts.push(`写了 ${result.diary.length} 条日记`);
      if (result?.merged) parts.push('顺手整理了一遍长期记忆');
      const head = parts.length ? `它看了一眼，${parts.join('，')}` : '它看了一眼';
      return result?.spoken ? `${head}，还留了一句：「${result.spoken}」` : `${head}，没说话。`;
    }

    function AwaySection({ fishId, detail, refresh }) {
      const action = useAction();
      const [result, setResult] = React.useState('');
      const offline = detail.state.permissions?.offline || 'think';
      const busy = Boolean(action.busy);
      const choose = (next) => action.run('offline', async () => { await api('savePermissions', { fishId, offline: next }); await refresh(); }, '✓ 已保存');
      const peek = () => action.run('beat', async () => {
        setResult('');
        const outcome = await api('heartbeat', { fishId, force: true });
        await refresh();
        setResult(heartbeatText(outcome));
      });
      return h(Card, {
        icon: '🌙', title: '你不在的时候',
        hint: '它能和你说话、记事、在鱼缸里留话，也能用工作台的工具查资料、读写它自己工作区里的文件、执行命令。工作台服务退出后它就停下。',
        status: h(Status, { action }),
      },
        h(Segment, { label: '你不在时', value: offline, options: OFFLINE, onChange: choose, disabled: busy }),
        h('p', { className: 'yc-sub' }, OFFLINE_HINT[offline]),
        h('div', { className: 'yc-row' },
          h('button', { type: 'button', className: 'yc-button', disabled: busy, onClick: peek }, action.busy === 'beat' ? '它正在看…' : '👀 现在让它看一眼'),
          h('span', { className: 'yc-sub' }, '会调用一次模型。')),
        result ? h('p', { className: 'yc-result', role: 'status' }, result) : null);
    }

    function PondSection({ pondView, refreshPond }) {
      const action = useAction();
      const minutes = pondView.heartbeatMinutes || 30;
      const quiet = pondView.quietHours || { from: 23, to: 8 };
      const busy = Boolean(action.busy);
      const save = (patch) => action.run('pond', async () => { await api('saveSettings', patch); await refreshPond(); }, '✓ 已保存');
      const hours = (from, to, off) => ({ from, to, ...(off ? { off: true } : {}) });
      const beats = (BEATS.includes(minutes) ? BEATS : [...BEATS, minutes].sort((a, b) => a - b)).map((value) => [value, beatLabel(value)]);
      const hourSelect = (key, label) => h('select', {
        className: 'yc-select yc-hour', 'aria-label': label, value: quiet[key], disabled: busy || quiet.off,
        onChange: (event) => save({ quietHours: hours(key === 'from' ? Number(event.target.value) : quiet.from, key === 'to' ? Number(event.target.value) : quiet.to, quiet.off) }),
      }, HOURS.map((hour) => h('option', { key: hour, value: hour }, `${pad2(hour)}:00`)));
      return h(Card, { icon: '🪸', title: '整个鱼缸', hint: '所有鱼共用。每次醒来只轮到一条，鱼再多，后台花费也不会翻倍。', status: h(Status, { action }) },
        h('div', { className: 'yc-choice' }, h('span', null, '多久醒一次'),
          h(Segment, { label: '多久醒一次', value: minutes, options: beats, onChange: (value) => save({ heartbeatMinutes: value }), disabled: busy })),
        h('div', { className: 'yc-choice' }, h('span', null, '免打扰'),
          h('div', { className: 'yc-row' },
            h('label', { className: 'yc-toggle' },
              h('input', { type: 'checkbox', checked: !quiet.off, disabled: busy, onChange: (event) => save({ quietHours: hours(quiet.from, quiet.to, !event.target.checked) }) }),
              quiet.off ? '关着' : '开着'),
            hourSelect('from', '免打扰开始'), h('span', { className: 'yc-sub' }, '到'), hourSelect('to', '免打扰结束'))),
        h('p', { className: 'yc-sub' }, quiet.off ? '整夜都醒着，空闲时钟照常走。' : '这段时间鱼缸关灯，鱼沉到缸底睡觉，也不会自己醒来。'));
    }

    const CHANNEL_STATE = { idle: '没开', connecting: '正在连', connected: '已连接', failed: '连不上' };

    /**
     * 渠道：把她接到手机上。
     *
     * 一个渠道一张卡，卡片长什么样由注册表决定（字段、密文字段、引导步骤），
     * 所以再来一家不用动这个文件。这里刻意不做成「填完就完」的表单：飞书那侧
     * 有五步（机器人能力、长连接、事件订阅、权限、发布版本），任何一步没做，
     * 症状都只是「连上了但没反应」。所以界面把失败拆成两种可分辨的状态：
     * 连不上（凭据或网络）、没人跟她说过话（机器人不能主动开会话，必须由用户
     * 先发一条）。用户看到的是下一步该做什么，而不是一句「失败」。
     */
    function ChannelSection({ fishId, detail, refresh }) {
      const registry = useQuery('channelList', {}, 'channels');
      if (!registry.value) return null;
      return h(React.Fragment, null,
        (registry.value || []).map((entry) => h(ChannelCard, {
          key: entry.key, entry, fishId, detail, refresh,
          channels: detail.state.channels || {},
        })));
    }

    function ChannelCard({ entry, fishId, detail, refresh, channels }) {
      const action = useAction();
      const slice = channels[entry.key] || {};
      const [status, setStatus] = React.useState(null);
      const [values, setValues] = React.useState(() => Object.fromEntries(entry.fields.map((field) => [field.name, slice[field.name] || ''])));
      const [secrets, setSecrets] = React.useState({});
      const [said, setSaid] = React.useState('');
      const busy = Boolean(action.busy);
      const connected = status?.state === 'connected';
      // 宿主不认这个渠道时后端不会给它建适配器，所以连状态都不去问——
      // 问了也只会换回一句错误，还会让卡片闪成「连不上」。
      const available = entry.available !== false;
      const primary = entry.fields[0]?.name;

      const load = React.useCallback(() => {
        if (!available) return () => {};
        let alive = true;
        api('channelStatus', { fishId, channel: entry.key })
          .then((value) => { if (alive) setStatus(value); })
          .catch(() => { /* 状态读不到时保持上一份，比闪成空白好 */ });
        return () => { alive = false; };
      }, [fishId, entry.key, available]);
      React.useEffect(load, [load]);

      // 卡片留着、置灰、写明原因，而不是藏掉。藏掉会被读成「这个产品没有
      // 这个渠道」，而用户真正的下一步（升级工作台）恰好是猜不到的那个。
      if (!available) {
        return h(Card, {
          icon: '💬', title: entry.label,
          hint: '这个工作台版本还没带上它，所以现在接不了。',
        }, h('p', { className: 'yc-sub' }, entry.reason || ''));
      }

      // 「最后一次」只用来判断它在不在，精确到分钟就够；秒级时间戳反而要用户自己换算。
      const when = (iso) => {
        const ms = Date.now() - Date.parse(iso || '');
        if (!Number.isFinite(ms)) return '';
        const minutes = Math.round(ms / 60_000);
        return minutes < 1 ? '刚刚' : minutes < 60 ? `${minutes} 分钟前` : `${Math.round(minutes / 60)} 小时前`;
      };

      const connect = () => action.run(`channel-${entry.key}`, async () => {
        await api('channelSave', { fishId, channel: entry.key, fields: values, secrets });
        setSecrets({});
        setStatus(await api('channelStart', { fishId, channel: entry.key }));
      }, '✓ 连上了');

      const stop = () => action.run(`channel-${entry.key}-off`, async () => {
        setStatus(await api('channelStop', { fishId, channel: entry.key }));
      }, '✓ 已断开');

      const say = () => action.run(`channel-${entry.key}-say`, async () => {
        setSaid('');
        await api('channelSay', { fishId, channel: entry.key, text: '' });
        setSaid('发出去了一条，看看手机。');
        await refresh();
      });

      // 三句话，三种下一步：连不上要改凭据，连上了没人说话要用户先开口，
      // 没连要填表。都说成「失败」等于把用户丢回原点。
      const firstSecret = entry.secrets[0];
      const line = !status
        ? '正在读状态…'
        : status.state === 'failed'
          ? `连不上：${status.lastError || '检查填的东西对不对'}`
          : connected
            ? (status.bound
              ? `已连接，会说给最近跟它说过话的人${status.lastAt ? `（最后一次 ${when(status.lastAt)}）` : ''}。`
              : `已连接。现在去${entry.label}里给它发一句话——机器人不能主动开会话，得你先开口。`)
            : '还没连。填上下面这些再点按钮。';

      return h(Card, {
        icon: '💬', title: entry.label,
        hint: '连上以后，你在手机上跟她说话，回答会回到手机；她主动想说话时也会发到这里。'
          + (entry.supports.audio ? '要出声时，文字后面还会跟一条语音条——发不发，看「它的声音」里那档设置。' : '这个渠道只发文字，没有语音条。'),
        status: h(Status, { action }),
      },
        h('div', { className: 'yc-fields' },
          entry.fields.map((field) => h('label', { key: field.name, className: 'yc-field' }, h('span', null, field.label),
            h('input', {
              className: 'yc-input', value: values[field.name] || '', placeholder: field.placeholder || '', disabled: busy,
              onChange: (event) => setValues({ ...values, [field.name]: event.target.value }),
            }))),
          entry.secrets.map((secret) => h('label', { key: secret.purpose, className: 'yc-field' }, h('span', null, secret.label),
            h('input', {
              className: 'yc-input', type: 'password', value: secrets[secret.purpose] || '', disabled: busy,
              placeholder: status?.hasSecret ? '已保存，留空就不改' : (secret.placeholder || ''),
              onChange: (event) => setSecrets({ ...secrets, [secret.purpose]: event.target.value }),
            })))),
        h('p', { className: 'yc-sub' }, line),
        status?.lastVoiceError ? h('p', { className: 'yc-sub' }, `最近一次没发成语音：${status.lastVoiceError}`) : null,
        h('div', { className: 'yc-row' },
          h('button', {
            type: 'button', className: 'yc-button', disabled: busy || !(values[primary] || '').trim(), onClick: connect,
          }, action.busy === `channel-${entry.key}` ? '正在连…' : connected ? '重新连接' : '保存并连接'),
          connected ? h('button', { type: 'button', className: 'yc-button', disabled: busy || !status.bound, onClick: say }, action.busy === `channel-${entry.key}-say` ? '正在发…' : '💬 发一条试试') : null,
          connected ? h('button', { type: 'button', className: 'yc-button', disabled: busy, onClick: stop }, '断开') : null),
        said ? h('p', { className: 'yc-result', role: 'status' }, said) : null,
        h('p', { className: 'yc-sub' }, `${entry.label}那边要开：${entry.setup.join('、')}。${entry.setupNote}`));
    }

    function AccountSection({ lwbAccount }) {
      return h(Card, { icon: '🪙', title: '账号与花费', hint: '鱼食按它实际用掉的 token 记，聊天和干活分开算，和长大无关。不管用积分、API Key 还是 DeepSeek 账号付费都一样。' },
        lwbAccount?.ServiceCard
          ? h(lwbAccount.ServiceCard, { service: 'tts', description: '语音由 LWB 提供，按实际用量扣除账号积分。' })
          : h('p', { className: 'yc-sub' }, 'LWB 账号服务暂不可用。语音需要登录 LWB 账号，文字聊天不受影响。'),
        h('p', { className: 'yc-sub' }, '和它说话用的模型，在工作台的「场景任务模型」里配置。'));
    }

    function CardSection({ fishId, detail, refresh }) {
      const action = useAction();
      const [pending, setPending] = React.useState(null);
      const name = detail.card?.data?.name || '它';
      const busy = Boolean(action.busy);
      const exportAs = (format) => action.run(`export-${format}`, async () => {
        const image = format === 'png' ? await portraitPng(detail.state?.profile?.template) : null;
        const result = await api('exportCard', { fishId, format, ...(image ? { image } : {}) });
        const base = safeName(result.name);
        if (format === 'png') download(`${base}.png`, new Blob([base64ToBytes(result.png)], { type: 'image/png' }));
        else download(`${base}.json`, new Blob([result.json], { type: 'application/json' }));
      }, '✓ 已下载');
      // PNG 卡在浏览器里不解析：卡片格式的读写只有一份实现，在 host 侧。
      const choose = () => pickFile('.json,.png', (file) => action.run('read', async () => {
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (/\.png$/iu.test(file.name)) { setPending({ label: file.name, request: { png: bytesToBase64(bytes) } }); return; }
        const json = new TextDecoder().decode(bytes);
        let parsed = null;
        try { parsed = JSON.parse(json); } catch { throw new Error('这个文件不是有效的 JSON 角色卡。'); }
        setPending({ label: parsed?.data?.name || parsed?.name || file.name, request: { json } });
      }));
      const apply = () => action.run('import', async () => {
        await api('importCard', { fishId, ...pending.request });
        setPending(null);
        await refresh();
      }, '✓ 角色卡已导入');
      return h(Card, { icon: '🪪', title: '角色卡', hint: '标准 Character Card V3。导出能带去别处，别处做的卡也能导进来。', status: h(Status, { action }) },
        h('div', { className: 'yc-row' },
          h('button', { type: 'button', className: 'yc-button', disabled: busy, onClick: () => exportAs('png') }, '导出 PNG 卡'),
          h('button', { type: 'button', className: 'yc-button', disabled: busy, onClick: () => exportAs('json') }, '导出 JSON'),
          h('button', { type: 'button', className: 'yc-button', disabled: busy, onClick: choose }, '导入角色卡…')),
        pending ? h('div', { className: 'yc-confirm' },
          h('div', null, h('b', null, `用「${pending.label}」覆盖${name}的人设？`), h('br'),
            '名字、设定和性格会换成卡里的。记忆、日记、成长和对话不受影响。'),
          h('div', { className: 'yc-row' },
            h('button', { type: 'button', className: 'yc-button danger', disabled: busy, onClick: apply }, action.busy === 'import' ? '导入中…' : '覆盖'),
            h('button', { type: 'button', className: 'yc-button', disabled: busy, onClick: () => setPending(null) }, '算了'))) : null);
    }

    /* -------------------------------------------------------------------- work */

    /*
     * Her tasks. A task is what the user wants done, in their own words, plus when:
     * now, once at a time, or on a schedule. There is no budget to set — a run is
     * an ordinary conversation of hers and ends when she is done, like a chat
     * does. What the page offers is the schedule, the runs, and a stop button.
     */
    const TRIGGER_LABEL = {
      now: '马上做一次', at: '某个时间做一次', every: '每隔一段时间', daily: '每天', weekly: '每周', cron: 'cron 表达式',
    };
    const RUN_STATE = {
      running: ['正在做', ''],
      done: ['做完了', 'ok'],
      failed: ['没做成', 'danger'],
      cancelled: ['你让它停了', 'plain'],
      interrupted: ['中途断了', 'warn'],
    };
    const TASK_HINTS = [
      { prompt: '每天看一眼我的 B 站账号，新评论挑值得回的回一下，拿不准的列给我', when: { kind: 'daily', time: '21:00' } },
      { prompt: '去 B 站搜「机械键盘」，把播放量最高的三条标题和链接记下来', when: { kind: 'now' } },
      { prompt: '每隔两小时看一下这个商品现在多少钱，比上次便宜就告诉我', when: { kind: 'every', every_minutes: 120 } },
    ];
    const WEEK = ['一', '二', '三', '四', '五', '六', '日'];

    function describeWhen(trigger) {
      const clock = (value) => String(value || '').slice(0, 5);
      switch (trigger?.kind) {
        case 'at': return `${String(trigger.at).replace('T', ' ').slice(0, 16)} 做一次`;
        case 'every': return trigger.every_minutes % 60 === 0 ? `每 ${trigger.every_minutes / 60} 小时` : `每 ${trigger.every_minutes} 分钟`;
        case 'daily': return `每天 ${clock(trigger.time)}`;
        case 'weekly': return `每周${(trigger.weekdays || []).map((day) => WEEK[day - 1]).join('、')} ${clock(trigger.time)}`;
        case 'cron': return `cron「${trigger.expression}」`;
        default: return '马上做一次';
      }
    }

    /** What the board row says about a task right now. */
    function taskChip(task) {
      const last = task.runs?.[task.runs.length - 1];
      if (last?.status === 'running') return ['正在做', ''];
      if (task.state === 'paused') return ['暂停了', 'warn'];
      if (task.state === 'done') return ['做完了', 'ok'];
      if (task.trigger?.kind === 'now') return last ? RUN_STATE[last.status] || ['做过', 'plain'] : ['还没做', 'plain'];
      return task.nextAt ? [`下次 ${upcoming(task.nextAt)}`, 'plain'] : ['等着', 'plain'];
    }

    const EGO_SITE = 'https://lite.ego.app/';

    /*
     * Which browser she uses. Web work is most of what she is sent to do, and a
     * browser with nobody signed in turns every such task into a login wall, so
     * the route is stated up front with the one thing to do about it.
     */
    function BrowserCard({ fishId, name }) {
      const query = useQuery('browserStatus', { fishId }, fishId);
      const action = useAction();
      const [url, setUrl] = React.useState('https://www.bilibili.com/');
      const [open, setOpen] = React.useState(false);
      const view = query.value;
      if (query.error) return h(Card, { icon: '🌐', title: `${name}用的浏览器` }, h('p', { className: 'yc-error' }, query.error));
      if (!view) return h('p', { className: 'yc-sub' }, '正在看这台电脑上有哪些浏览器…');
      /*
       * Which browser she uses is set once and then only read, so a working route
       * is one line under her task list; the card opens when it is being changed.
       * No usable browser stays a full card: that one needs doing.
       */
      const chosen = view.route.kind === 'ego' ? view.ego?.profiles?.find((item) => item.id === view.route.profile?.id) || view.route.profile : null;
      const line = view.route.kind === 'ego' ? `ego lite · ${chosen?.name || chosen?.id || '默认'}${chosen?.isDefault ? '（默认）' : ''}`
        : view.route.kind === 'chrome' ? `${view.route.name} · 她自己的 profile` : '';
      if (line && !open) {
        return h('div', { className: 'yc-browser-line' },
          h('span', null, '🌐 浏览器：', h('b', null, line)),
          h('button', { type: 'button', className: 'yc-link', onClick: () => setOpen(true) }, '更改'));
      }
      const status = h('div', { className: 'yc-row' }, h(Status, { action }),
        line ? h('button', { type: 'button', className: 'yc-link', onClick: () => setOpen(false) }, '收起') : null);
      const recheck = () => action.run('check', () => query.refresh({ fresh: true }), '✓ 重新看过了');
      const install = h('a', { className: 'yc-button primary', href: EGO_SITE, target: '_blank', rel: 'noreferrer' }, '下载 ego lite');
      const again = h('button', { type: 'button', className: 'yc-button', disabled: Boolean(action.busy), onClick: recheck }, action.busy === 'check' ? '检测中…' : '我装好了，重新检测');
      const { route } = view;

      if (route.kind === 'ego') {
        const choose = (event) => action.run('save', async () => { await api('browserSave', { fishId, egoProfile: event.target.value }); await query.refresh(); }, '✓ 换好了');
        return h(Card, { icon: '🌐', title: `${name}用你的 ego lite`, status,
          hint: '她直接用你在 ego lite 里已经登录的网站，几件活可以同时做。' },
          h('div', { className: 'yc-row', style: { alignItems: 'flex-end' } },
            h('label', { className: 'yc-field', style: { flex: '0 1 280px' } }, h('span', null, '用哪个 profile'),
              h('select', { className: 'yc-select', 'aria-label': '用哪个 profile', value: route.profile?.id || '', disabled: Boolean(action.busy), onChange: choose },
                view.ego.profiles.map((item) => h('option', { key: item.id, value: item.id }, `${item.name || item.id}${item.isDefault ? '（默认）' : ''}`)))),
            again),
          h('p', { className: 'yc-sub' }, '想让不同的鱼用不同的账号：先在 ego lite 里新建一个 profile 并登录那个账号，再回这里给她选上。'));
      }

      if (route.kind === 'chrome') {
        const open = () => action.run('open', () => api('browserOpen', { fishId, url }), '✓ 打开了，在那个窗口里登录就行');
        return h(Card, { icon: '🌐', title: `${name}用 ${route.name} 里她自己的 profile`, status,
          hint: '这个 profile 只给她用，和你平时的浏览器分开。网站要你在里面登录一次，之后一直有效。' },
          h('div', { className: 'yc-row', style: { alignItems: 'flex-end' } },
            h('label', { className: 'yc-field', style: { flex: '1 1 260px' } }, h('span', null, '要登录的网站'),
              h('input', { className: 'yc-input', 'aria-label': '要登录的网站', value: url, onChange: (event) => setUrl(event.target.value) })),
            h('button', { type: 'button', className: 'yc-button primary', disabled: Boolean(action.busy), onClick: open }, action.busy === 'open' ? '打开中…' : '打开她的浏览器')),
          h('div', { className: 'yc-tip' },
            h('b', null, '更省事：装 ego lite。'),
            ' 装好以后她直接用你已经登录的网站，不用再登录一遍，几件活也能同时做。',
            h('div', { className: 'yc-row', style: { marginTop: '8px' } }, install, again)));
      }

      return h(Card, { icon: '🌐', title: '这台电脑上没有她能用的浏览器', status,
        hint: '要她去网站上做事，需要 ego lite，或者 Chrome / Edge。' },
        h('p', { className: 'yc-error', style: { margin: 0 } }, '现在派给她的网页活会做不了。'),
        h('div', { className: 'yc-row' }, install, again),
        h('p', { className: 'yc-sub' }, '推荐 ego lite：装好并完成首次引导（可以从 Chrome 导入登录数据）后，她就能用你已经登录的网站。'));
    }

    function Work(props) {
      return h(SubPage, { menu: '工作', title: (name) => `${name}手上的活`, openPackMenu: props.openPackMenu },
        ({ fishId, fish }) => h(WorkBody, { key: fishId, fishId, name: fish.profile?.name || '它', renderConversation: props.renderConversation }));
    }

    function WorkBody({ fishId, name, renderConversation }) {
      const board = useQuery('taskList', { fishId }, fishId);
      const [picked, setPicked] = React.useState(null);
      const [writing, setWriting] = React.useState(false);
      const tasks = board.value?.tasks || [];
      const taskId = picked && tasks.some((task) => task.id === picked) ? picked : tasks[0]?.id || null;

      /* A run in flight is the only thing on the board that moves on its own. */
      const busy = tasks.some((task) => task.runs?.[task.runs.length - 1]?.status === 'running');
      React.useEffect(() => {
        if (!busy) return undefined;
        const timer = setInterval(() => { if (!globalThis.document?.hidden) board.refresh(); }, 2000);
        return () => clearInterval(timer);
      }, [busy]);

      if (board.error) return h('p', { className: 'yc-error' }, board.error);
      if (!board.value) return h('p', { className: 'yc-sub' }, '正在看它手上有哪些活…');

      const showForm = writing || !taskId;
      const reload = () => board.refresh();

      return h('div', { className: 'yc-work' },
        h('div', { className: 'yc-stack' },
          h(Card, { icon: '🧾', title: '手上的活', hint: tasks.length ? '点一条看它的安排和每次做的结果。' : '还没有。写一句话，它就去做。' },
            tasks.length
              ? h('div', { className: 'yc-jobs' }, tasks.map((task) => {
                const [label, tone] = taskChip(task);
                return h('button', {
                  key: task.id, type: 'button', className: 'yc-job',
                  'data-active': !showForm && task.id === taskId ? 'true' : undefined,
                  onClick: () => { setWriting(false); setPicked(task.id); },
                },
                  h('b', null, task.title || task.prompt),
                  h('span', null,
                    h('i', { className: 'yc-chip', 'data-tone': tone, style: { fontStyle: 'normal' } }, label),
                    describeWhen(task.trigger)));
              }))
              : h('p', { className: 'yc-sub' }, '它现在闲在缸里。'),
            h('button', { type: 'button', className: 'yc-job-new', onClick: () => { setWriting(true); setPicked(null); } }, '＋ 派一件新活'),
            h('p', { className: 'yc-sub' }, '活是它自己做的：能查资料、读写文件、跑命令、开浏览器。做完它会在鱼缸里跟你说结果，绑了飞书也会发到飞书。也可以直接在对话里跟它说「以后每天……」。')),
          h(BrowserCard, { key: `browser-${fishId}`, fishId, name }),
          h(FilmsCard, { key: `films-${fishId}`, fishId })),
        h('div', { className: 'yc-stack' },
          showForm
            ? h(TaskForm, { key: 'new', fishId, zone: board.value.zone, onDone: async (task) => { setWriting(false); setPicked(task.id); await reload(); } })
            : h(TaskDetail, { key: taskId, fishId, task: tasks.find((item) => item.id === taskId), zone: board.value.zone, onChanged: reload, renderConversation })));
    }

    /*
     * What she has made, newest first.
     *
     * A film made in the conversation has no run to hang it on, so without this
     * it exists only as a file the owner has to know the path of. This is the
     * index: what it is called, how far along it is, and where the finished one
     * went. No player — the host serves no URL for a workspace file.
     */
    function FilmsCard({ fishId }) {
      const list = useQuery('videoList', { fishId }, fishId);
      const films = list.value?.videos || [];
      if (!films.length) return null;
      return h(Card, { icon: '🎬', title: '做过的片子', hint: '成片在工作区里，这里只看进度和位置。' },
        list.value?.ready === false && list.value?.reason ? h('p', { className: 'yc-sub' }, list.value.reason) : null,
        h('div', { className: 'yc-films' }, films.slice(0, 8).map((film) => h('div', { key: film.id, className: 'yc-film-item' },
          h('b', null, film.title || '没起名'),
          h('small', null, [
            film.status === 'done' ? `${Math.round(Number(film.durationSeconds) || 0)} 秒` : film.stage,
            film.status === 'done' ? film.output : '',
          ].filter(Boolean).join(' · '))))));
    }

    /** The "when" half of the form; flat fields, the same shape the engine takes. */
    function WhenPicker({ when, onChange, disabled, zone }) {
      const set = (patch) => onChange({ ...when, ...patch });
      const days = new Set(when.weekdays || []);
      return h('div', { className: 'yc-when' },
        h('label', { className: 'yc-field' }, h('span', null, '什么时候做'),
          h('select', { className: 'yc-select', 'aria-label': '什么时候做', value: when.kind, disabled, onChange: (event) => set({ kind: event.target.value }) },
            Object.entries(TRIGGER_LABEL).map(([value, label]) => h('option', { key: value, value }, label)))),
        when.kind === 'at' ? h('label', { className: 'yc-field' }, h('span', null, '哪天几点'),
          h('input', { className: 'yc-input', type: 'datetime-local', 'aria-label': '哪天几点', value: when.at || '', disabled, onChange: (event) => set({ at: event.target.value }) })) : null,
        when.kind === 'every' ? h('label', { className: 'yc-field' }, h('span', null, '每隔几分钟'),
          h('input', { className: 'yc-input', type: 'number', min: 1, 'aria-label': '每隔几分钟', value: when.every_minutes ?? 60, disabled, onChange: (event) => set({ every_minutes: Number(event.target.value) }) })) : null,
        when.kind === 'daily' || when.kind === 'weekly' ? h('label', { className: 'yc-field' }, h('span', null, '几点'),
          h('input', { className: 'yc-input', type: 'time', 'aria-label': '几点', value: String(when.time || '21:00').slice(0, 5), disabled, onChange: (event) => set({ time: event.target.value }) })) : null,
        when.kind === 'weekly' ? h('div', { className: 'yc-field' }, h('span', null, '周几'),
          h('div', { className: 'yc-weekdays' }, WEEK.map((label, index) => h('button', {
            key: label, type: 'button', className: 'yc-weekday', disabled, 'data-active': days.has(index + 1) ? 'true' : undefined,
            onClick: () => { const next = new Set(days); if (next.has(index + 1)) next.delete(index + 1); else next.add(index + 1); set({ weekdays: [...next].sort() }); },
          }, label)))) : null,
        when.kind === 'cron' ? h('label', { className: 'yc-field' }, h('span', null, 'cron（分 时 日 月 周）'),
          h('input', { className: 'yc-input', 'aria-label': 'cron', value: when.cron || '', placeholder: '0 21 * * 1-5', disabled, onChange: (event) => set({ cron: event.target.value }) })) : null,
        when.kind !== 'now' ? h('p', { className: 'yc-sub' }, `按工作台所在时区（${zone || '本机'}）算。工作台关着的时候到点的那次，下次打开时会补做最近的一次。`) : null);
    }

    /** `datetime-local` gives `2026-11-01T21:00`; the engine takes `2026-11-01 21:00`. */
    function triggerOf(when) {
      const trigger = { kind: when.kind };
      if (when.kind === 'at') trigger.at = String(when.at || '').replace('T', ' ');
      if (when.kind === 'every') trigger.every_minutes = Number(when.every_minutes ?? 60);
      if (when.kind === 'daily' || when.kind === 'weekly') trigger.time = String(when.time || '21:00').slice(0, 5);
      if (when.kind === 'weekly') trigger.weekdays = when.weekdays || [];
      if (when.kind === 'cron') trigger.cron = when.cron || '';
      return trigger;
    }

    function TaskForm({ fishId, zone, task, onDone, onCancel }) {
      const action = useAction();
      const [prompt, setPrompt] = React.useState(task?.prompt || '');
      const [title, setTitle] = React.useState(task?.title || '');
      const [when, setWhen] = React.useState(() => {
        const trigger = task?.trigger || { kind: 'now' };
        return { ...trigger, at: trigger.at ? String(trigger.at).replace(' ', 'T').slice(0, 16) : undefined, cron: trigger.expression || trigger.cron };
      });
      const busy = Boolean(action.busy);
      const submit = () => action.run('save', async () => {
        const saved = task
          ? await api('taskUpdate', { fishId, taskId: task.id, title, prompt, trigger: triggerOf(when) })
          : await api('taskCreate', { fishId, title, prompt, trigger: triggerOf(when) });
        await onDone(saved);
      });
      return h(Card, {
        icon: '📝', title: task ? '改一下这件活' : '派一件活给它',
        hint: '用平常话说要它做什么、做到什么程度。它用自己的工具去做，做完自己跟你说。',
        status: h(Status, { action }),
      },
        h('div', { className: 'yc-brief' },
          h('label', { className: 'yc-field' },
            h('span', null, '要它做什么'),
            h('textarea', {
              className: 'yc-textarea yc-text', 'aria-label': '要它做什么', value: prompt,
              placeholder: '例如：每天看一眼我的 B 站账号，新评论挑值得回的回一下，拿不准的列给我',
              onChange: (event) => setPrompt(event.target.value),
            })),
          task ? null : h('div', { className: 'yc-hints' }, TASK_HINTS.map((hint) => h('button', {
            key: hint.prompt, type: 'button', className: 'yc-hint', disabled: busy, onClick: () => { setPrompt(hint.prompt); setWhen(hint.when); },
          }, hint.prompt))),
          h('label', { className: 'yc-field' }, h('span', null, '叫它什么（可以不填）'),
            h('input', { className: 'yc-input', 'aria-label': '任务名', value: title, maxLength: 120, placeholder: '回 B 站评论', onChange: (event) => setTitle(event.target.value) })),
          h(WhenPicker, { when, onChange: setWhen, disabled: busy, zone }),
          h('div', { className: 'yc-row' },
            h('button', { type: 'button', className: 'yc-button primary', disabled: busy || !prompt.trim(), onClick: submit },
              action.busy === 'save' ? '交给它…' : task ? '保存' : when.kind === 'now' ? '让它去做' : '排上日程'),
            onCancel ? h('button', { type: 'button', className: 'yc-button', disabled: busy, onClick: onCancel }, '算了') : null)));
    }

    const isPage = (path) => /\.html?$/i.test(String(path || ''));
    /* A film is the one output the page cannot show: no URL for a workspace
       file, and twenty megabytes through the RPC is not a preview. It gets its
       own row and its own card, with the poster frame the renderer already made. */
    const isFilm = (path) => /\.(?:mp4|webm|mov)$/i.test(String(path || ''));

    /*
     * What a run left behind: one row per file, read in the viewer.
     *
     * A report used to unfold inside the run list, which scrolled on its own
     * inside the page: the report got the width of a run row, a third of the
     * screen and a third scrollbar. A row now only says what the file is.
     */
    function Outputs({ outputs, onOpen }) {
      if (!outputs?.length) return null;
      const facts = (output) => [
        fileDirOf(output.path),
        bytesText(output.bytes),
        output.seconds ? `${output.seconds} 秒` : '',
      ].filter(Boolean).join(' · ');
      return h('div', { className: 'yc-outputs' },
        outputs.map((output) => h('button', {
          key: output.path, type: 'button', className: 'yc-output', title: output.path, onClick: () => onOpen(output.path),
        },
          h('i', { 'aria-hidden': 'true' }, isFilm(output.path) ? '🎬' : isPage(output.path) ? '📊' : '📄'),
          h('b', null, fileNameOf(output.path)),
          h('small', null, facts(output)),
          h('span', { className: 'yc-output-go' }, isFilm(output.path) ? '看成片' : isPage(output.path) ? '查看报告' : '查看'))));
    }

    /*
     * One produced file at a time, the size of the window.
     *
     * `items` is every file the task's runs made, newest first, so 「更早」 walks
     * back through the days. The file is read when it is shown — the host serves
     * no URL for a workspace file — and a report is drawn in a sandboxed frame: its
     * script runs, but without an origin it cannot reach the app. That is also why
     * there is no "open in a new window": a blob URL made here would carry the
     * app's origin, which is exactly what the sandbox withholds. 下载 hands over
     * the same bytes instead.
     */
    function OutputViewer({ fishId, taskId, items, index, onIndex, onClose }) {
      const item = items[index];
      const [file, setFile] = React.useState(null);
      useEscape(onClose);
      React.useEffect(() => {
        let live = true;
        setFile(null);
        api('taskOutput', { fishId, taskId, path: item.path }).then(
          (value) => { if (live) setFile(value); },
          (error) => { if (live) setFile({ path: item.path, error: error?.message || '打不开这个文件。' }); });
        return () => { live = false; };
      }, [item.path]);
      const page = isPage(item.path);
      const readable = typeof file?.text === 'string';
      const save = () => download(fileNameOf(item.path), new Blob([file.text], { type: page ? 'text/html;charset=utf-8' : 'text/plain;charset=utf-8' }));
      const body = () => {
        if (!file) return h('p', { className: 'yc-viewer-note yc-sub' }, '打开中…');
        if (file.error) return h('p', { className: 'yc-viewer-note yc-error' }, file.error);
        if (file.tooLarge) return h('p', { className: 'yc-viewer-note yc-sub' }, `这个文件 ${bytesText(file.bytes)}，太大了，不在页面里打开。它在工作区的 ${item.path}。`);
        if (file.video) {
          const name = file.title ? `「${file.title}」` : '这段片子';
          const shape = file.orientation === 'landscape' ? '横屏 1920×1080' : '竖屏 1080×1920';
          return h('div', { className: 'yc-film' },
            file.poster ? h('img', { src: file.poster, alt: `${name}的第一帧` }) : null,
            h('p', null, `${name}${file.seconds ? `，${file.seconds} 秒` : ''}，${shape}。页面里不放视频播放器，成片在工作区的 ${item.path}，用播放器打开就能看。`));
        }
        if (file.binary) return h('p', { className: 'yc-viewer-note yc-sub' }, `这是图片、PDF 之类的文件，页面里不展示。它在工作区的 ${item.path}。`);
        if (page) return h('iframe', { className: 'yc-viewer-frame', sandbox: 'allow-scripts allow-popups', srcDoc: file.text, title: fileNameOf(item.path) });
        return h('pre', { className: 'yc-viewer-text' }, file.text);
      };
      return h('div', { className: 'yc-viewer', role: 'dialog', 'aria-modal': 'true', 'aria-label': fileNameOf(item.path) },
        h('div', { className: 'yc-viewer-bar' },
          h('div', { className: 'yc-viewer-title' },
            h('b', null, fileNameOf(item.path)),
            h('small', null, [item.runAt ? `${stampOf(item.runAt)} 那次做的` : '', fileDirOf(item.path), bytesText(item.bytes)].filter(Boolean).join(' · '))),
          items.length > 1 ? h('div', { className: 'yc-row' },
            h('button', { type: 'button', className: 'yc-button', disabled: index >= items.length - 1, onClick: () => onIndex(index + 1) }, '‹ 更早'),
            h('span', { className: 'yc-sub' }, `${index + 1} / ${items.length}`),
            h('button', { type: 'button', className: 'yc-button', disabled: index <= 0, onClick: () => onIndex(index - 1) }, '更新 ›')) : null,
          h('button', { type: 'button', className: 'yc-button', disabled: !readable, onClick: save }, '下载'),
          h('button', { type: 'button', className: 'yc-button primary', onClick: onClose }, '关闭')),
        body());
    }

    function RunChip({ run }) {
      const [label, tone] = RUN_STATE[run.status] || [run.status, 'plain'];
      return h('i', { className: 'yc-chip', 'data-tone': tone, style: { fontStyle: 'normal' } }, label);
    }

    const runVia = (run) => run.trigger === 'schedule' ? '定时' : '手动';

    /** A section that stays shut until asked: the record and the raw process. */
    function Fold({ open, onToggle, title, hint, children }) {
      return h('div', { className: 'yc-fold' },
        h('button', { type: 'button', className: 'yc-fold-head', 'aria-expanded': open ? 'true' : 'false', onClick: onToggle },
          h('i', { 'aria-hidden': 'true' }, open ? '▾' : '▸'), h('b', null, title), hint ? h('span', { className: 'yc-sub' }, hint) : null),
        open ? children : null);
    }

    /*
     * What the task remembers after its conversation is gone.
     *
     * Two files, two owners. The ledger (`runs.md`) is written by the system and
     * read-only here; the note (`notes.md`) is hers, and the owner may correct it —
     * it is the file the next run reads verbatim, so editing it is editing what she
     * will know when she starts.
     */
    function TaskRecord({ fishId, taskId, lastRun }) {
      const action = useAction();
      /*
       * The record changes when a run ends, not when the task is picked. Keying
       * the query on `taskId` alone left the panel showing the ledger as it
       * looked when the page opened: the board polls while a run is in flight,
       * so the run list went up to date and the count in the heading followed,
       * while the ledger under it still said "还没跑过" and the note kept the
       * text from before she rewrote it. Both ends of the last run go into the
       * dependency — `running` first, `endedAt` when it lands.
       */
      const stamp = `${taskId}:${lastRun?.id || ''}:${lastRun?.endedAt || lastRun?.status || ''}`;
      const record = useQuery('taskRecord', { fishId, taskId }, stamp);
      const [draft, setDraft] = React.useState(null);
      const saved = record.value?.notes ?? '';
      const notes = draft === null ? saved : draft;
      const ledger = [...(record.value?.runs || [])].reverse().slice(0, 10);
      const save = () => action.run('notes', async () => {
        await api('taskNotesSave', { fishId, taskId, text: notes });
        setDraft(null);
        await record.refresh();
      }, '✓ 记下了');

      return h('div', { className: 'yc-record' },
        record.error ? h('p', { className: 'yc-error', style: { margin: 0 } }, record.error) : null,
        h('p', { className: 'yc-sub', style: { margin: 0 } },
          lastRun?.notesTouched === false
            ? '上一次它没有更新笔记 —— 下一轮开跑时会比这次少一点上下文。'
            : '下一轮开跑时，流水的最后几条和这份笔记会一起给它。'),
        ledger.length
          ? h('pre', { className: 'yc-ledger', 'aria-label': '运行流水' }, ledger.join('\n'))
          : h('p', { className: 'yc-sub', style: { margin: 0 } }, '还没跑过，所以还没有流水。'),
        h('label', { className: 'yc-field' }, h('span', null, '它的工作笔记'),
          h('textarea', {
            className: 'yc-input yc-notes', rows: 8, 'aria-label': '它的工作笔记', value: notes,
            disabled: Boolean(action.busy), onChange: (event) => setDraft(event.target.value),
          })),
        h('div', { className: 'yc-row' },
          h('button', { type: 'button', className: 'yc-button', disabled: Boolean(action.busy) || draft === null || draft === saved, onClick: save },
            action.busy === 'notes' ? '记下…' : '保存笔记'),
          h(Status, { action })));
    }

    /*
     * One task: what it is, how its last run went, and everything before that.
     *
     * The last run is what the owner comes for, so it is the one shown whole, with
     * its files one click from the viewer. Older runs are a row each and open in
     * place. The record and the raw process are hers and the system's, read when
     * something needs explaining, so they start folded.
     */
    function TaskDetail({ fishId, task, zone, onChanged, renderConversation }) {
      const action = useAction();
      const [editing, setEditing] = React.useState(false);
      const [watching, setWatching] = React.useState(false);
      const [briefOpen, setBriefOpen] = React.useState(false);
      const [recordOpen, setRecordOpen] = React.useState(false);
      const [openRun, setOpenRun] = React.useState(null);
      // By path, not position: a run landing while the viewer is open must not
      // swap the file under the owner's eyes.
      const [viewing, setViewing] = React.useState(null);
      if (!task) return h('p', { className: 'yc-sub' }, '找不到这件活了。');
      if (editing) return h(TaskForm, { key: `edit-${task.id}`, fishId, zone, task, onDone: async () => { setEditing(false); await onChanged(); }, onCancel: () => setEditing(false) });

      const runs = [...(task.runs || [])].reverse();
      const [latest, ...earlier] = runs;
      const running = latest?.status === 'running';
      const scheduled = task.trigger?.kind !== 'now';
      const busy = Boolean(action.busy);
      const runNow = () => action.run('run', async () => { await api('taskRun', { fishId, taskId: task.id }); await onChanged(); }, '✓ 它去做了');
      const stop = () => action.run('stop', async () => { await api('taskStop', { fishId, taskId: task.id }); await onChanged(); }, '✓ 叫停了');
      const pause = () => action.run('pause', async () => { await api('taskUpdate', { fishId, taskId: task.id, paused: task.state !== 'paused' }); await onChanged(); }, task.state === 'paused' ? '✓ 恢复了' : '✓ 先停下定时');
      const remove = () => action.run('remove', async () => { await api('taskDelete', { fishId, taskId: task.id }); await onChanged(); }, '✓ 删掉了');
      const [label, tone] = taskChip(task);
      // Deleting takes the record with it, so the confirmation says how much goes.
      const recordCount = Number(task.recordRuns) || 0;
      // Two lines hold a usual brief whole; only a longer one folds behind 看全文.
      const longBrief = String(task.prompt || '').length > 120 || String(task.prompt || '').split('\n').length > 2;

      // A file a later run rewrote is one file on disk: it is listed once, by the
      // newest run that made it, since that is the content the viewer will read.
      const files = [];
      const seen = new Set();
      for (const run of runs) {
        for (const output of run.outputs || []) {
          if (!seen.has(output.path)) { seen.add(output.path); files.push({ ...output, runAt: run.at }); }
        }
      }
      const shown = files.findIndex((file) => file.path === viewing);

      return h(Card, {
        icon: running ? '🏃' : '🧾', title: task.title || task.prompt, grow: true,
        hint: [describeWhen(task.trigger), scheduled && task.state === 'active' && task.nextAt ? `下次 ${upcoming(task.nextAt)}` : ''].filter(Boolean).join(' · '),
        status: h('div', { className: 'yc-row' }, h('i', { className: 'yc-chip', 'data-tone': tone, style: { fontStyle: 'normal' } }, label), h(Status, { action })),
      },
        h('div', { className: 'yc-brief' },
          h('q', { 'data-folded': longBrief && !briefOpen ? 'true' : undefined }, task.prompt),
          longBrief ? h('button', { type: 'button', className: 'yc-link', onClick: () => setBriefOpen(!briefOpen) }, briefOpen ? '收起' : '看全文') : null),
        h('div', { className: 'yc-row' },
          running
            ? h('button', { type: 'button', className: 'yc-button danger', disabled: busy, onClick: stop }, action.busy === 'stop' ? '叫停…' : '叫它停')
            : h('button', { type: 'button', className: 'yc-button primary', disabled: busy, onClick: runNow }, action.busy === 'run' ? '它去了…' : '马上做一次'),
          scheduled ? h('button', { type: 'button', className: 'yc-button', disabled: busy, onClick: pause }, task.state === 'paused' ? '恢复定时' : '暂停定时') : null,
          h('button', { type: 'button', className: 'yc-button', disabled: busy || running, onClick: () => setEditing(true) }, '改一下'),
          h(TwoStep, { label: '删掉这件活', armedLabel: recordCount ? `确定删？连同 ${recordCount} 条记录一起没` : '确定删？以后不再做', onConfirm: remove, disabled: busy })),

        latest
          ? h('section', { className: 'yc-latest', 'data-status': latest.status },
            h('div', { className: 'yc-latest-head' },
              h('b', null, '最近一次'), h(RunChip, { run: latest }),
              h('span', { className: 'yc-sub' }, [relative(latest.at), runVia(latest), latest.tokens ? `${wan(latest.tokens)} token` : ''].filter(Boolean).join(' · '))),
            h('p', { className: 'yc-latest-text' }, running ? '它正在做，做完会在这里和鱼缸里告诉你。' : latest.summary || '它这次没留下话。'),
            running ? null : h(Outputs, { outputs: latest.outputs, onOpen: setViewing }))
          : h('p', { className: 'yc-sub' }, scheduled ? '还没到时间。等不及可以点「马上做一次」。' : '还没动静。'),

        earlier.length ? h('div', { className: 'yc-history' },
          h('h3', null, `以前的 ${earlier.length} 次`),
          earlier.map((run) => {
            const expanded = openRun === run.id;
            const made = run.outputs?.length || 0;
            return h('div', { key: run.id, className: 'yc-history-item' },
              h('button', { type: 'button', className: 'yc-history-row', 'aria-expanded': expanded ? 'true' : 'false', onClick: () => setOpenRun(expanded ? null : run.id) },
                h('span', { className: 'yc-history-when' }, stampOf(run.at)),
                h('span', null, runVia(run)),
                h(RunChip, { run }),
                h('span', null, run.tokens ? `${wan(run.tokens)} token` : ''),
                h('span', null, made ? `📄 ${made}` : ''),
                h('i', { 'aria-hidden': 'true' }, expanded ? '▾' : '▸')),
              expanded ? h('div', { className: 'yc-history-body' },
                h('p', null, run.summary || '它这次没留下话。'),
                h(Outputs, { outputs: run.outputs, onOpen: setViewing })) : null);
          })) : null,

        h(Fold, {
          open: recordOpen, onToggle: () => setRecordOpen(!recordOpen), title: '它的工作记录',
          hint: [recordCount ? `流水 ${recordCount} 条` : '', '笔记下一轮会读'].filter(Boolean).join(' · '),
        }, h(TaskRecord, { key: `record-${task.id}`, fishId, taskId: task.id, lastRun: task.runs?.at(-1) })),

        renderConversation && task.sessionId ? h(Fold, { open: watching, onToggle: () => setWatching(!watching), title: '看它是怎么做的', hint: '这一次干活的原始过程' },
          // The read-only sentence is ours to write: this is one run's process, and
          // the place to change it is the task above — not 竞技台, whose wording the
          // host used to hand to every pack that embedded a read-only Session.
          h('div', { className: 'yc-task-log' }, renderConversation({
            sessionId: task.sessionId, readOnly: true,
            notice: '这是它这一次干活的原始过程，只读。要它改做法，回上面改这件活，或者点「马上做一次」让它重做。',
          }))) : null,

        shown >= 0 ? h(OutputViewer, {
          fishId, taskId: task.id, items: files, index: shown,
          onIndex: (index) => setViewing(files[index].path), onClose: () => setViewing(null),
        }) : null);
    }

    function apply(ctx) {
      ctx.effect(() => {
        const style = document.createElement('style');
        style.dataset.plugin = '@scitiger-ai/lwb-yuchi';
        style.textContent = css;
        document.head.append(style);
        return () => style.remove();
      }, 'yuchi: styles');
      ctx.effect(() => ctx.lwbPackClient.register({
        packId: 'yuchi',
        pages: { tank: Tank, work: Work, memory: Memory, settings: Settings },
      }), 'yuchi: register capability pages');

      /* Her spoken lines belong under the turn that produced them.
       *
       * The conversation is the host's, not ours, so the host decides where a
       * pack may add something inside it. `conversation.chat.turnTail` is the
       * list slot it offers for exactly this — the official plan cards and file
       * deliveries sit there too. `inject` waits for the declaration, so asking
       * before the chat has mounted is fine.
       *
       * Every failure here is silent and must stay silent: a host without this
       * seam keeps the drawer's banner, which is the product we shipped before. */
      try {
        const slots = ctx.get?.('slots') ?? ctx.slots;
        if (slots?.inject && slots?.register) {
          slots.inject('conversation.chat.turnTail', () => slots.register({
            name: 'conversation.chat.turnTail',
            id: '@scitiger-ai/lwb-yuchi/voice-tail',
            order: 120,
          }, VoiceTail));
        }
      } catch (error) {
        /* older hosts: the banner still plays the line */
      }
    }

    exports.inject = ['lwbPackClient'];
    exports.apply = apply;
    /** Pure pieces, for tests; the host only reads `inject` and `apply`. */
    exports.internals = { behaviorOf, periodOf, inQuietHours, ZONES, perksOf, unlocksOf, STAGE_PERKS, estimateSeconds, clockText };
    return module.exports;
  },
});
