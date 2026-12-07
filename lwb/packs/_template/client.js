window.__ModuleLoader__.load({
  id: '@your-scope/lwb-my-pack',
  factory: (require) => {
    // DSH evaluates this factory in the browser without global CommonJS exports.
    var module = { exports: {} };
    var exports = module.exports;
    const React = require('react');
    // Shared behaviour: the host owns how a dialog or a panel behaves, this pack
    // owns what it looks like. Never re-implement Escape, focus or Tab here.
    const { ui } = require('@scitiger-ai/lwb-dsh-bundle');
    const h = React.createElement;

    const css = `
      /* Colours come from the host tokens only. A pack that hardcodes a hex has to
         ship its own dark override and will drift when the host retunes; a pack that
         reads the tokens follows the host for free. Reach for a local variable (set on
         your own root class) only when the colour is not a UI semantic — an
         illustration, a chart series, a third-party brand mark. */
      .tm-page { display:grid; gap:16px; max-width:960px; margin:0 auto; color:var(--lwb-ink); font-size:var(--lwb-text-base,14px); }
      .tm-bar { display:flex; gap:8px; align-items:center; }
      .tm-input { height:34px; flex:1; padding:0 10px; border:1px solid var(--lwb-line); border-radius:6px; color:var(--lwb-ink); background:var(--lwb-surface); font:inherit; }
      .tm-list { display:grid; gap:8px; margin:0; padding:0; list-style:none; }
      .tm-item { display:flex; justify-content:space-between; gap:12px; width:100%; padding:12px 14px; border:1px solid var(--lwb-line); border-radius:9px; color:var(--lwb-ink); background:var(--lwb-surface); font:inherit; text-align:left; cursor:pointer; }
      .tm-item:hover { border-color:var(--lwb-blue); }
      .tm-empty { padding:30px; border:1px dashed var(--lwb-line); border-radius:9px; color:var(--lwb-muted); text-align:center; }
      .tm-error { margin:0; padding:10px 12px; border:1px solid var(--lwb-red-line); border-radius:7px; color:var(--lwb-red); background:var(--lwb-red-soft); }
      .tm-detail { display:grid; gap:10px; padding:18px; }
      .tm-detail h2 { margin:0; font-size:var(--lwb-text-section,18px); }
      .tm-detail dt { color:var(--lwb-muted); font-size:var(--lwb-text-sm,13px); }
      .tm-detail dd { margin:2px 0 0; }
      .tm-close { justify-self:start; }
    `;

    /**
     * The pack's only page.
     *
     * `ui.api('myPack')` binds the namespace once and applies the envelope check,
     * so the call sites below only deal with the answer.
     */
    function Home() {
      const api = React.useMemo(() => ui.api('myPack'), []);
      const [items, setItems] = React.useState(null);
      const [title, setTitle] = React.useState('');
      const [error, setError] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      const [selected, setSelected] = React.useState(null);
      const dialog = ui.useDialog();

      const load = React.useCallback(() => {
        api('list').then((next) => { setItems(next); setError(''); }).catch((cause) => setError(cause.message));
      }, [api]);
      React.useEffect(() => { load(); }, [load]);

      const create = async () => {
        if (!title.trim()) return;
        // Ask before writing: the shared dialog returns a promise, and the page
        // only has to render its own markup for it.
        if (!await dialog.confirm({ title: '新建这条记录？', description: title.trim(), confirmLabel: '新建' })) return;
        setBusy(true);
        try {
          await api('create', { title: title.trim() });
          setTitle('');
          load();
        } catch (cause) {
          setError(cause.message);
        } finally {
          setBusy(false);
        }
      };

      return h('section', { className: 'tm-page' },
        h('h1', null, '我的场景能力包'),
        error ? h('p', { className: 'tm-error', role: 'alert' }, error) : null,
        h('div', { className: 'tm-bar' },
          h('input', { className: 'tm-input', value: title, maxLength: 200, placeholder: '写点什么', onChange: (event) => setTitle(event.target.value) }),
          h('button', { className: 'lwb-primary-button', type: 'button', disabled: busy || !title.trim(), onClick: () => void create() }, busy ? '正在保存…' : '新建')),
        items === null
          ? h('p', null, '读取中…')
          : items.length === 0
            ? h('p', { className: 'tm-empty' }, '还没有记录。')
            : h('ul', { className: 'tm-list' }, items.map((item) =>
              h('li', { key: item.id },
                h('button', { className: 'tm-item', type: 'button', onClick: () => setSelected(item) },
                  h('strong', null, item.title),
                  h('span', { className: 'lwb-status' }, new Date(item.createdAt).toLocaleString()))))),
        selected ? h(DetailPanel, { item: selected, onClose: () => setSelected(null) }) : null,
        dialog.request ? h(ConfirmPanel, { dialog }) : null);
    }

    /** This pack's dialog markup; the behaviour comes from `ui.useDialog()`. */
    function ConfirmPanel({ dialog }) {
      const { request, resolve, panelProps } = dialog;
      return h(React.Fragment, null,
        h('div', { className: 'lwb-pack-empty', onClick: () => resolve(false), 'aria-hidden': true }),
        h('div', { className: 'lwb-card tm-detail', role: 'dialog', 'aria-label': request.title, ...panelProps },
          h('h2', null, request.title),
          h('p', { className: 'tm-detail' }, request.description),
          h('div', { className: 'lwb-row-actions' },
            h('button', { className: 'lwb-plain-button', type: 'button', onClick: () => resolve(false) }, '取消'),
            h('button', { className: 'lwb-primary-button', type: 'button', onClick: () => resolve(true) }, request.confirmLabel))));
    }

    /** This pack's panel markup; Escape, focus and the scroll lock are shared. */
    function DetailPanel({ item, onClose }) {
      const panelProps = ui.useOverlay({ onClose });
      return h(React.Fragment, null,
        h('div', { className: 'lwb-pack-empty', onClick: onClose, 'aria-hidden': true }),
        h('div', { className: 'lwb-card tm-detail', role: 'dialog', 'aria-label': item.title, ...panelProps },
          h('h2', null, item.title),
          h('dl', null, h('dt', null, '建立时间'), h('dd', null, new Date(item.createdAt).toLocaleString())),
          h('button', { className: 'lwb-plain-button tm-close', type: 'button', onClick: onClose }, '关闭')));
    }

    function apply(ctx) {
      ctx.effect(() => {
        const style = document.createElement('style');
        // The attribute is the pack's identity; without it the host cannot take
        // the stylesheet away when the pack unloads.
        style.dataset.plugin = '@your-scope/lwb-my-pack';
        style.textContent = css;
        document.head.append(style);
        return () => style.remove();
      }, 'my-pack: styles');
      ctx.effect(() => ctx.lwbPackClient.register({
        packId: 'my-pack',
        pages: { home: Home },
      }), 'my-pack: register pages');
    }

    exports.inject = ['lwbPackClient'];
    exports.apply = apply;
    return module.exports;
  },
});