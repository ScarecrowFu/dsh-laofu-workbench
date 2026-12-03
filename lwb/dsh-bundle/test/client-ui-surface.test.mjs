import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

/**
 * The host bundle's `ui` surface, evaluated the way the browser runs it.
 *
 * The bundle is a hand-written client module: it registers a factory and the
 * module system calls it with `require`. Evaluating it here proves the surface a
 * pack reaches through `require('@scitiger-ai/lwb-dsh-bundle')` exists — the
 * behaviour itself belongs to the packs that use it, and their render harnesses
 * load this same module rather than a copy of it.
 */
function loadSurface() {
  const React = {
    Fragment: Symbol('Fragment'),
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState: value => [typeof value === 'function' ? value() : value, () => {}],
    useRef: value => ({ current: value }),
    useEffect: () => {},
    useCallback: fn => fn,
    useMemo: fn => fn(),
    Component: class { constructor(props) { this.props = props; this.state = {} } setState() {} },
  }
  let factory = null
  const sandbox = {
    console,
    setTimeout, clearTimeout, setInterval, clearInterval,
    crypto: { getRandomValues: bytes => bytes.fill(1) },
    document: { getElementById: () => null, addEventListener() {}, removeEventListener() {}, documentElement: { style: { removeProperty() {} } } },
    window: { __ModuleLoader__: { load: ({ factory: register }) => { factory = register } }, addEventListener() {}, removeEventListener() {} },
  }
  sandbox.globalThis = sandbox
  vm.runInNewContext(readFileSync(new URL('../client.js', import.meta.url), 'utf8'), sandbox, { filename: 'lwb/dsh-bundle/client.js' })
  assert.ok(factory, 'the bundle client must register itself with the module loader')
  return factory(name => {
    if (name === 'react') return React
    if (name === 'react-dom') return { createPortal: node => node }
    // Icons and other primitives are irrelevant to the surface under test.
    return new Proxy({}, { get: (_target, key) => (typeof key === 'string' && /^[A-Z]/u.test(key) ? class {} : () => null) })
  })
}

test('the host bundle exports one versioned surface for packs to share', () => {
  const exported = loadSurface()
  assert.equal(exported.ui.version, 1)
  assert.equal(typeof exported.ui.api, 'function')
  assert.equal(typeof exported.ui.useDialog, 'function')
  assert.equal(typeof exported.ui.useOverlay, 'function')
  // A pack that needs the behaviour also needs the shell to keep working.
  assert.equal(typeof exported.apply, 'function')
  assert.ok(Array.isArray(exported.inject))
})

test('a pack call fails loudly before the shell has services', async () => {
  const exported = loadSurface()
  // `api` reads the host services at call time. Without a shell it must throw —
  // a helper that silently resolved `undefined` would make every pack page look
  // empty instead of broken.
  const call = exported.ui.api('modelReview')
  assert.equal(typeof call, 'function')
  await assert.rejects(call('tasks'))
})