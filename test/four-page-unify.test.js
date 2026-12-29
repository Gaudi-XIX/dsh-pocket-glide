// 四页统一（2026-12-27）：PIN 配对/重连、冷启动 #bootOverlay、/bye、会话内 #syncOverlay
// 同一套三段排布（logo+Pocket / Curiouser and curiouser! / .card 内容区）与同一套旧风格元素。
import test from 'node:test'
import assert from 'node:assert/strict'
import { renderPairingPinPage, renderMobileReconnectPage, renderByePage, renderMobilePage, mobilePageAssets } from '../lib/pages.js'

const ICON = 'data:image/png;base64,iVBORw0KGgo='
const BOOT = renderMobilePage({ locale: 'zh', boot: null, icon: ICON })
const PIN = renderPairingPinPage('zh', ICON)
const RECONNECT = renderMobileReconnectPage('zh', 'lan', { icon: ICON })
const BYE = renderByePage('zh', ICON)
const ASSETS = mobilePageAssets({ locale: 'zh' })

function threeSections(html, name) {
  const brand = html.indexOf('class="brand"')
  const quote = html.indexOf('Curiouser and curiouser!')
  const card = html.indexOf('class="card"')
  assert.ok(brand > -1, name + ': 第一段有 logo+Pocket 的 .brand')
  assert.ok(quote > brand, name + ': 第二段台词在 brand 之内')
  assert.ok(card > quote, name + ': 第三段 .card 在台词之后')
  assert.ok(/<span>Pocket<\/span>/.test(html), name + ': wordmark 只写 Pocket')
  assert.equal(html.slice(brand, card).indexOf('DSH Pocket'), -1, name + ': brand 段不写 DSH Pocket 混用')
}

test('四页统一：PIN 配对 / 重连 / 冷启动 / bye 都是三段排布', () => {
  threeSections(PIN, 'PIN 配对页')
  threeSections(RECONNECT, '重连页')
  threeSections(BOOT, '冷启动页')
  threeSections(BYE, '/bye')
  for (const [name, html] of [['PIN', PIN], ['重连', RECONNECT], ['冷启动', BOOT], ['bye', BYE]]) {
    assert.equal(html.indexOf('pk-'), -1, name + ': 不引入 .pk-* 新皮肤')
    assert.ok(html.indexOf('.card') > -1, name + ': 用旧 .card 元素')
  }
  assert.match(PIN, /<h1 id="heading">输入连接密码<\/h1>/)
  assert.match(RECONNECT, /id="heading">/)
  assert.match(BOOT, /<h1>正在进入 Pocket<\/h1>/)
  assert.match(BYE, /<h1>正在重启<\/h1>/)
})

test('/bye 两句提示与加粗的任意回复', () => {
  assert.ok(BYE.indexOf('宿主重启成功后将推送消息。') > -1)
  assert.ok(BYE.indexOf('<b>任意回复</b>获得本轮公网地址。') > -1)
  assert.equal(BYE.indexOf('in case i don\'t see you'), -1, '旧四行道别台词已退役')
  assert.equal(BYE.indexOf('<script'), -1, 'bye 不带脚本')
})

test('冷启动两行逻辑保持：两行名、初值 —、第一行亮', () => {
  const card = BOOT.match(/<div id="bootOverlay"[\s\S]*?<div id="workspaces"/)[0]
  const steps = [...card.matchAll(/<div class="boot-step([^"]*)"[^>]*><span class="boot-step-label">([^<]*)<\/span><span class="boot-tail">([^<]*)<\/span><\/div>/g)]
  assert.equal(steps.length, 2)
  assert.deepEqual(steps.map((m) => m[2]), ['同步对话列表', '同步最新消息'])
  assert.deepEqual(steps.map((m) => m[3]), ['—', '—'])
  assert.equal(steps[0][1], ' is-active')
  assert.ok(card.indexOf('id="bootNote"') > -1 && card.indexOf('id="bootFail"') > -1)
})

test('会话内同步遮罩四态文案与旧 .boot-step 转圈', () => {
  const js = ASSETS.js
  assert.ok(js.indexOf('正在同步最新消息') > -1)
  assert.ok(js.indexOf('网络较慢，仍在同步最新消息…会自动继续') > -1)
  assert.ok(js.indexOf('没能同步最新消息') > -1)
  assert.ok(js.indexOf('连接地址失效了：请回电脑前，在 Pocket 里重新获取地址。') > -1)
  assert.ok(js.indexOf('function syncOverlayHtml(){') > -1)
  assert.ok(js.indexOf('chatSyncTitle') > -1)
  assert.ok(js.indexOf('data-chat-panel') > -1)
  assert.ok(BOOT.indexOf('Curiouser and curiouser!') > -1, '唯一一枚 Logo 台词留在冷启动卡 DOM')
  assert.equal(js.indexOf('Curiouser and curiouser!'), -1, '会话内同步页不生成第二枚 Logo')
  assert.ok(js.indexOf('function bootStepsMarkup(') > -1 && js.indexOf('function bootRows(') > -1 && js.indexOf('function chatSyncRows(') > -1, '两处同步卡共用行骨架与行状态')
  assert.ok(js.indexOf('bootStepsMarkup([L.bootList,L.bootLatest],esc)') > -1, '会话内同步页复用冷启动行骨架')
  assert.ok(js.indexOf("querySelector('.brand')") > -1, '显示时搬移同一枚 Logo DOM')
  assert.equal(/#syncOverlay\{[^}]*pointer-events:none/.test(ASSETS.css), false, '#syncOverlay 显示时挡住下面交互')
})

test('统一路径 share transitionBrandRow: 旧 .brand em 台词样式与 icon 真图标', () => {
  for (const [name, html] of [['PIN', PIN], ['重连', RECONNECT], ['冷启动', BOOT], ['bye', BYE]]) {
    assert.ok(html.indexOf('src="' + ICON + '"') > -1, name + ': 用真实图标')
    assert.ok(html.indexOf('flex-basis:100%;text-align:center') > -1, name + ': 台词独占一行居中')
  }
})
