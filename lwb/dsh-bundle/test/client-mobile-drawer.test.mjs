// The host frame keeps its own narrow sidebar column inert and slid off-canvas,
// so a child cannot reveal itself by translating in place. These checks keep the
// drawer a single navigation that leaves that column for the body while narrow,
// stays unfocusable while closed, and yields Escape to a dialog above it.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import test from 'node:test'

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')

function sliceBetween(start, end) {
  const from = source.indexOf(start)
  const to = source.indexOf(end, from + start.length)
  assert.ok(from >= 0 && to > from, `the bundle must still define ${start}`)
  return source.slice(from, to)
}

const sidebarSource = sliceBetween('function LwbSidebar(', 'async function packOperation(')
const css = source.match(/const css = `([\s\S]*?)`;/u)?.[1]
assert.ok(css, 'client must define its product CSS')

function rule(selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  return css.match(new RegExp(`${escaped} \\{[^}]*\\}`, 'u'))?.[0]
}

test('the narrow drawer leaves the inert host column as one navigation', () => {
  assert.match(sidebarSource, /return mobile \? createPortal\(sidebar, document\.body\) : sidebar;/u,
    'only the narrow layout escapes the host column, and it reuses the same element')
  assert.equal((sidebarSource.match(/h\('aside'/gu) || []).length, 1,
    'the drawer is one navigation, not a portalled copy beside a rendered one')
})

test('the closed drawer is off-canvas, out of the pointer path and out of the tab order', () => {
  const closed = css.match(/\.lwb-sidebar \{ position:fixed;[^}]*\}/u)?.[0]
  assert.ok(closed, 'the narrow drawer rule must exist')
  assert.match(closed, /position:fixed;/u, 'the narrow drawer is positioned against the viewport')
  assert.match(closed, /transform:translateX\(-105%\);/u)
  assert.match(closed, /visibility:hidden;/u, 'an off-screen drawer must not be reachable by keyboard')
  assert.match(closed, /pointer-events:none;/u, 'an off-screen drawer must not catch clicks')
  assert.match(closed, /visibility 0s linear \.18s/u, 'visibility must follow the slide-out, not cut it')

  const open = rule('.lwb-sidebar[data-mobile-open="true"]')
  assert.ok(open)
  assert.match(open, /transform:translateX\(0\);/u)
  assert.match(open, /visibility:visible;/u)
  assert.match(open, /pointer-events:auto;/u)

  assert.match(sidebarSource, /inert: mobile && !state\.mobileNavOpen \? true : undefined/u,
    'the portalled drawer owns the inertness the host column used to provide')
})

test('opening moves focus into the drawer and closing hands it back', () => {
  assert.match(sidebarSource, /navOpener\.current = view\.activeElement/u, 'the opener is remembered')
  assert.match(sidebarSource, /navClose\.current\?\.focus\?\.\(\)/u, 'opening focuses the drawer close control')
  assert.match(sidebarSource, /ref: mobile \? navClose : undefined/u)
  assert.match(sidebarSource, /querySelector\('\.lwb-mobile-nav-trigger'\)\?\.focus\?\.\(\)/u,
    'focus returns to the navigation trigger when the opener left with the route')
})

const escapeHelpers = vm.runInNewContext(`(() => {
  ${sliceBetween('function sideChatEscape(', 'function SideChatPanel(')}
  return { sideChatEscape, drawerEscape }
})()`)

test('Escape closes the drawer only when no dialog above claimed the press', () => {
  const { drawerEscape } = escapeHelpers
  assert.equal(drawerEscape({ key: 'Escape' }), true)
  assert.equal(drawerEscape({ key: 'Esc' }), true)
  assert.equal(drawerEscape({ key: 'Escape', defaultPrevented: true }), false,
    'a leave question consumed this press, so the drawer stays open')
  assert.equal(drawerEscape({ key: 'Enter' }), false)
  assert.equal(drawerEscape(null), false)

  assert.match(sidebarSource, /if \(!drawerEscape\(event\)\) return;/u)
  assert.match(sidebarSource, /addEventListener\('keydown', onKeyDown, true\)/u,
    'the drawer must answer in the capture phase, before the side assistant document listener')
  assert.match(sidebarSource, /\[data-lwb-leave-guard\][^\n]*aria-modal[^\n]*dialog\[open\]/u,
    'an open dialog keeps the press, so Escape only dismisses it')
  assert.match(sidebarSource, /event\.stopPropagation\(\)/u,
    'one press must not also close a surface below the drawer')
  assert.match(sidebarSource, /updateProduct\(\{ mobileNavOpen: false \}, false\)/u,
    'closing the drawer is not a route change and is not persisted')
})

test('the leave question is portalled above the drawer', () => {
  assert.match(source, /createPortal\(h\(LeaveGuardDialog, \{ dialog: leaveDialog \}\), document\.body\)/u,
    'the shell overlay layer is its own stacking context and would trap the dialog below the drawer')
  const leaveZ = Number(css.match(/\.lwb-leave-dialog \{[^}]*z-index:(\d+)/u)?.[1])
  const drawerZ = Number(css.match(/\.lwb-sidebar \{ position:fixed; z-index:(\d+)/u)?.[1])
  assert.ok(Number.isFinite(leaveZ) && Number.isFinite(drawerZ) && leaveZ > drawerZ,
    'the leave question outranks the navigation drawer')
})

test('the desktop sidebar keeps its in-column layout', () => {
  const desktop = css.match(/\.lwb-sidebar \{ display:flex; height:100%;[^}]*\}/u)?.[0]
  assert.ok(desktop, 'the desktop sidebar rule must survive')
  assert.doesNotMatch(desktop, /position:fixed|transform|visibility:hidden/u)
  assert.match(sidebarSource, /return mobile \? createPortal\(sidebar, document\.body\) : sidebar;/u,
    'the desktop branch returns the drawer in place')
})