// 桌面配对页「工作区同步与显示」区的渲染契约：
//   每行先「不同步」后「不显示」；hidden-only 行 noSync 显示 checked+disabled；
//   noSync-only 行 hidden disabled；提示文案写清依赖；脚本用委托 change 同步
//   disabled 状态，且没有 CSP 会挡掉的 inline onchange。
import test from 'node:test'
import assert from 'node:assert/strict'
import { renderDesktopPairingPage } from '../lib/pages.js'

function desktopHtml(locale) {
  return renderDesktopPairingPage({
    locale,
    nonce: 'n0nce',
    qrSvg: '<svg></svg>',
    pairingUrl: 'http://127.0.0.1/pair?token=x',
    expiresAt: Date.now() + 60_000,
    workspacePrefs: {
      options: [
        { id: 'w1', title: '工作区一' },
        { id: 'w2', title: '工作区二' },
        { id: 'w3', title: '工作区三' }
      ],
      hidden: ['w1'],
      noSync: ['w2']
    }
  })
}

function row(html, id) {
  const m = html.match(new RegExp(`<div class="ws-pref-row" data-ws-pref-id="${id}">[\\s\\S]*?</div>`))
  assert.ok(m, `row ${id} must render`)
  return m[0]
}

function inputTag(rowHtml, pref) {
  const m = rowHtml.match(new RegExp(`<input[^>]*data-ws-pref="${pref}"[^>]*>`))
  assert.ok(m, `${pref} input must render`)
  return m[0]
}

for (const locale of ['zh', 'en']) {
  test(`workspace prefs rows: noSync precedes hidden, hidden locks noSync (${locale})`, () => {
    const html = desktopHtml(locale)

    for (const id of ['w1', 'w2', 'w3']) {
      const r = row(html, id)
      assert.ok(
        r.indexOf('data-ws-pref="noSync"') < r.indexOf('data-ws-pref="hidden"'),
        `${id}: the noSync input must come before the hidden input`
      )
    }

    const hiddenOnly = row(html, 'w1')
    const lockedNoSync = inputTag(hiddenOnly, 'noSync')
    assert.match(lockedNoSync, /\schecked/, 'hidden-only row: noSync is checked')
    assert.match(lockedNoSync, /\sdisabled/, 'hidden-only row: noSync is disabled')
    const hiddenBox = inputTag(hiddenOnly, 'hidden')
    assert.match(hiddenBox, /\schecked/, 'hidden-only row: hidden stays checked')
    assert.doesNotMatch(hiddenBox, /\sdisabled/, 'hidden-only row: hidden is the user-facing safe box, still editable')

    const noSyncOnly = row(html, 'w2')
    const checkedNoSync = inputTag(noSyncOnly, 'noSync')
    assert.match(checkedNoSync, /\schecked/, 'noSync-only row: noSync is checked')
    assert.doesNotMatch(checkedNoSync, /\sdisabled/, 'noSync-only row: noSync stays editable')
    const gatedHidden = inputTag(noSyncOnly, 'hidden')
    assert.doesNotMatch(gatedHidden, /\sdisabled/, 'once noSync is picked, hidden becomes selectable')
    assert.doesNotMatch(gatedHidden, /\schecked/, 'noSync-only row: hidden is not checked')

    const neither = row(html, 'w3')
    const idleNoSync = inputTag(neither, 'noSync')
    assert.doesNotMatch(idleNoSync, /\schecked/, 'neither row: noSync starts unchecked')
    assert.doesNotMatch(idleNoSync, /\sdisabled/, 'neither row: noSync is always selectable')
    const blockedHidden = inputTag(neither, 'hidden')
    assert.match(blockedHidden, /\sdisabled/, 'neither row: hidden is disabled until noSync is picked')
    assert.doesNotMatch(blockedHidden, /\schecked/, 'neither row: hidden starts unchecked')
  })

  test(`workspace prefs hint spells the dependency order (${locale})`, () => {
    const html = desktopHtml(locale)
    if (locale === 'zh') {
      assert.match(html, /只有勾选「不同步」/)
      assert.match(html, /自动固定/)
    } else {
      assert.match(html, /Only after No sync is checked/)
      assert.match(html, /pins No sync on/)
    }
  })

  test(`workspace prefs script uses delegated change + disabled sync, no inline onchange (${locale})`, () => {
    const html = desktopHtml(locale)
    assert.match(html, /syncWorkspacePrefRow/, 'the disabled-sync helper must be in the page')
    assert.match(html, /addEventListener\('change'/, 'the change listener must exist')
    assert.match(html, /input\[data-ws-pref\]/, 'the delegated listener must key on the checkbox')
    assert.doesNotMatch(html, /\sonchange=/, 'inline onchange is blocked by CSP and must not appear')
  })
}
