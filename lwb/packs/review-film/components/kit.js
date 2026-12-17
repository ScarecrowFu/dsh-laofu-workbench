    // EP14 动作语汇：每种动作只表示一件事，全片不混用
    //   撞入 slam   主体信息到场（H0 / H1 / 题目）
    //   滚码 odo    数字在累计
    //   扫入 wipe   被写上（清单、关键词）
    //   荧光笔 mark 被指出
    //   印章 stamp  判定落定
    //   钉标 pin    指给画面里的一个东西看
    const tl = gsap.timeline({ paused: true });
    // ── 时间点（都来自实测配音）：T 句子起点，E 句子终点，W 某个词开口的时刻 ──
    const line = (id) => { if (!C[id]) throw new Error(ID + "：这个场景里没有句子 " + id + "（film.json 里这个场景的 from / to 没包含它）"); return C[id]; };
    const T = (id) => line(id).start, E = (id) => line(id).end;
    const W = (id, text, nth = 0) => {
      const ws = line(id).w, all = ws.map((x) => x[0]).join("").toLowerCase();   // 识别结果的大小写不一定和稿子一致
      let at = -1;
      for (let k = 0; k <= nth; k++) at = all.indexOf(text.toLowerCase(), at + 1);
      if (at < 0) throw new Error(ID + "：" + id + " 里找不到「" + text + "」");
      let n = 0;
      for (const [w, t] of ws) { n += w.length; if (at < n) return t; }
    };
    const F = (id, k) => line(id).start + (line(id).end - line(id).start) * k;      // 句内按比例取时刻（识别不出的词用它）
    // 保险版：词表里找不到就退回句内比例，不让整个场景脚本崩掉。卡词时优先用它
    const Wt = (id, text, k = 0.5, nth = 0) => { try { return W(id, text, nth); } catch (e) { console.warn(e.message); return F(id, k); } };
    const $ = (sel) => document.querySelector(sel);
    const K = {
      // 撞入：从大到小砸到位，0.32s 落定后不动
      slam: (sel, t, o = {}) => tl.fromTo(sel, { opacity: 0, scale: o.from || 1.6 }, { opacity: 1, scale: 1, duration: o.d || 0.32, stagger: o.stagger || 0, ease: "expo.out" }, t),
      // 进场：模糊进来
      in: (sel, t, o = {}) => tl.fromTo(sel, { opacity: 0, filter: "blur(10px)" }, { opacity: 1, filter: "blur(0px)", duration: o.d || 0.2, stagger: o.stagger || 0, ease: "power2.out" }, t),
      // 退场：一气呵成，比进场短
      out: (sel, t, d = 0.16) => tl.to(sel, { opacity: 0, filter: "blur(8px)", duration: d, ease: "power3.in" }, t),
      pop: (sel, t, o = {}) => tl.fromTo(sel, { opacity: 0, scale: 0.4 }, { opacity: 1, scale: o.to || 1, duration: o.d || 0.3, stagger: o.stagger || 0, ease: "back.out(2.2)" }, t),
      // 扫入：从左到右被写上
      wipe: (sel, t, o = {}) => tl.fromTo(sel, { clipPath: "inset(0% 100% 0% 0%)" }, { clipPath: "inset(0% 0% 0% 0%)", duration: o.d || 0.3, stagger: o.stagger || 0, ease: "power3.out" }, t),
      // 荧光笔
      mark: (sel, t, d = 0.3) => tl.to(sel, { scaleX: 1, duration: d, ease: "power3.out" }, t),
      // 滚码：数字从 0 滚到 to
      odo: (sel, to, t, d = 0.9) => tl.fromTo(sel, { "--v": 0 }, { "--v": to, duration: d, ease: "power2.out", snap: { "--v": 1 } }, t),
      // 印章：加速砸下去，落定后画面轻震
      stamp: (sel, t, o = {}) => {
        tl.fromTo(sel, { opacity: 0, scale: o.from || 2.4, rotation: o.rot ?? -7 }, { opacity: 1, scale: 1, rotation: o.rot ?? -7, duration: 0.16, ease: "power3.in" }, t);
        K.shake(o.shake, t + 0.16, o.amp || 10);
      },
      shake: (sel, t, amp = 10) => { if (!sel) return; [[1, -0.6], [-0.8, 0.5], [0.5, -0.3], [0, 0]].forEach(([k, j], i) => tl.set(sel, { x: amp * k, y: amp * j }, t + i * 0.033)); },
      // 钉标：圆点弹出 → 引线描出 → 名词出现
      pin: (sel, t) => {
        tl.fromTo(sel + " .dot", { scale: 0 }, { scale: 1, duration: 0.18, ease: "back.out(2.4)" }, t);
        tl.fromTo(sel + " .ln b", { scaleX: 0 }, { scaleX: 1, duration: 0.22, ease: "power3.out" }, t + 0.1);
        tl.fromTo(sel + " .lb", { opacity: 0 }, { opacity: 1, duration: 0.16, ease: "power2.out" }, t + 0.18);
      },
      // 只在 [t0, t1) 显示。镜头和批注都用它，别让元素在不该出现的时候留在画面上
      gate: (sel, t0, t1) => { if (t0 > 0) { gsap.set(sel, { opacity: 0 }); tl.set(sel, { opacity: 1 }, t0); } tl.set(sel, { opacity: 0 }, t1); },
      autoGate: () => (typeof SHOTS === "undefined" ? [] : SHOTS).forEach((s) => K.gate("#" + s.id, s.start, s.end)),
      // 登记一声音效（不发声）：K.sfx("slam", 时刻)。名字见 assets/sfx，混音由 tools/mix_sfx.py 做
      sfx: (name, t) => { (window.__sfx = window.__sfx || []).push([ID, name, Math.round(t * 1000) / 1000]); },
      // 收尾：暗角 + 颗粒（每 1/15 秒换一个位置），登记时间轴
      finish: () => {
        const root = document.getElementById("root");
        const vig = document.createElement("div"); vig.className = "vig"; vig.setAttribute("data-layout-ignore", ""); root.appendChild(vig);
        const grain = document.createElement("div"); grain.className = "grain"; grain.id = ID + "-grain"; grain.setAttribute("data-layout-ignore", ""); root.appendChild(grain);
        let seed = 20261212;
        const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
        for (let i = 0, n = Math.ceil(C.dur * 15); i <= n; i++) {
          tl.set(grain, { backgroundPosition: Math.floor(rnd() * 1024) + "px " + Math.floor(rnd() * 1024) + "px" }, i / 15);
        }
        tl.set({}, {}, C.dur);
        window.__timelines[ID] = tl;
      },
    };
    if (document.querySelector(".mk i")) gsap.set(".mk i", { scaleX: 0, transformOrigin: "0% 50%" });
