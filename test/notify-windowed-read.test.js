// 2026-12-23 通知链事件驱动改造：原来这里的「读取窗口化 + 10 分钟整表复读」整套被删掉。
// 完成通知正常路径由宿主 $events 增量判（见 notify-event-driven.test.js），只有启动 /
// 载体 ready 时做一次整表对账。这一组钉住被删掉的那两块不会再回来：
//   1. 对账只发整表 `session/list`（`_request:{}`），不发窗口 `sessionIds` 收窄读；
//   2. 时间推进不会自己冒出第二次整表读——没有 10 分钟整表复读定时器。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startBridge } from './helpers.js'

const REAL_KEY = 'windowedreadtestkey'

function notifyOptions(sent) {
  return {
    settingsStore: {
      load: () => ({ notify: { channel: 'bark', key: REAL_KEY, enabled: true } }),
      save: () => true
    },
    notifyFetchImpl: async (url) => {
      sent.push(String(url))
      return { ok: true, text: async () => '{}' }
    }
  }
}

test('对账只发整表读：没有窗口 sessionIds，也没有 10 分钟整表复读', async () => {
  const sent = []
  const requests = []
  let clock = 1_000_000
  const t = await startBridge({
    harness: 'fake',
    harnessOptions: {
      respond: (pathname, args) => {
        if (pathname !== '/api/session/list') return undefined
        requests.push({ ...((args && args._request) || {}) })
        return { ok: true, value: { items: [] } }
      }
    },
    bridgeOptions: { ...notifyOptions(sent), now: () => clock }
  })
  try {
    // 预热读与这次断言无关，先收干再清零。
    t.bridge.prewarmDelay = async () => {}
    await t.bridge._prewarmRun
    requests.length = 0

    t.bridge._sessionListCache = undefined
    await t.bridge.pollNotifyRunning()
    assert.equal(requests.length, 1, '对账读一次整表')
    assert.equal(requests[0].sessionIds, undefined, '对账不做窗口化收窄读（无 sessionIds）')

    // 推进 15 分钟，期间不调用任何东西：没有 10 分钟整表复读定时器去读宿主。
    clock += 15 * 60_000
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(requests.length, 1, '没有 10 分钟整表复读')
  } finally {
    await t.stop()
  }
})
