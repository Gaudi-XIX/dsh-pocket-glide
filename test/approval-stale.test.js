// Expired approval card (2026-12-23): the card was answerable when rendered, the
// turn was then cancelled and the Host no longer holds the approval. Clicking
// allow makes `bot.approval` -> `approval-answer` come back `bot/stale`.
//
// Two defects this pins:
//  1. `invokeBotEndpoint` returned a bare `{ok:false, error:'The Host refused
//     that read.'}` with no code, so the page could not tell a dead card from a
//     genuine failure and toasted the generic 「这一步没完成」.
//  2. It also set `hostProbe.ok = envelope.ok === true`, so a business refusal
//     read as the Host being unreachable — the 「宿主未响应」/「桌面端没有响应」
//     banner that came with the same toast. A parsed envelope proves it answered.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startBridge, httpFetch } from './helpers.js'

test('bot.approval on a stale card answers errorCode bot/stale and leaves hostReachable true', async () => {
  const t = await startBridge({
    harness: 'fake',
    harnessOptions: {
      botRespond: (endpoint) => {
        if (endpoint === 'approval-answer') return { ok: false, error: 'unknown approval', code: 'bot/stale' }
        return undefined
      }
    }
  })
  try {
    const cookie = await t.pairMobile('PocketApproval/1.0')
    const res = await httpFetch(`${t.base}/api/rpc`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ method: 'bot.approval', payload: { id: 'ap-stale', choice: 'allow' } })
    })
    const body = await res.json()
    assert.equal(body.ok, false, 'a stale approval is refused')
    assert.equal(body.errorCode, 'bot/stale', 'the page can tell "this card is dead" from an ordinary failure')
    assert.doesNotMatch(String(body.error), /这一步没完成/, 'not the generic failure copy')
    // The Host ANSWERED (it refused) — that is not an outage.
    const status = await (await httpFetch(`${t.base}/api/status`, { headers: { cookie } })).json()
    assert.equal(status.hostReachable, true, 'a business refusal must not read as Host unreachable')
    assert.equal(status.hostProbeCode, 'bot/stale')
  } finally {
    await t.stop()
  }
})
