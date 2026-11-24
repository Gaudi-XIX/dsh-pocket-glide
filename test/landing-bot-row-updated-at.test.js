// 主页 BOT 卡红点根因卡：botStage 的 put() 曾把桥侧 bot.team 已带的
// updatedAt 整个丢弃，占位行固定 {updatedAt:0}；而 session.list 又剥离
// Bot 工区行，于是 isNoticeUnread 的 `at<=0 → false` 让 Bot 卡红点
// 永远不亮（行钟走 lastMessageAtOf 所以看起来是新的，掩盖了零输入）。
// 本文件钉：桥侧 stamp 必须接进行摘要，且 max 合并不回退已有值。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { botStage } from '../lib/pages.js'

const LABELS = { mainBot: '主BOT', otherBots: '其他BOT', rooms: '群聊', tagMain: '', tagNoModel: '' }

const TEAM = {
  mainBotIds: ['b1'],
  bots: [
    // 推送后推进完成、本机没读过：updatedAt 晚于账本任何旧戳。
    { id: 'b1', name: '开发', role: '', sessionId: 'sess-dev', updatedAt: 1764000000000, working: false, hidden: false },
    // 桥没带 updatedAt（旧宿主/undefined 路径）不得炸，占位行保持 0。
    { id: 'b2', name: '设计', role: '', sessionId: 'sess-design', working: false, hidden: false },
  ],
  rooms: [
    { id: 'room-1', name: '群聊', updatedAt: 1764000001000 },
    { id: 'room-2', name: '群聊-无戳' },
  ],
}

test('botStage 接住桥侧 updatedAt：Bot 行与群聊行不再是零输入', () => {
  const summaries = []
  const cards = botStage(TEAM, summaries, LABELS)
  const rows = summaries
  const dev = rows.find((r) => r.sessionId === 'sess-dev')
  assert.ok(dev, 'dev bot row must be projected into summaries')
  assert.equal(dev.updatedAt, 1764000000000, 'bridge stamp must land on the row (red-dot input)')

  const design = rows.find((r) => r.sessionId === 'sess-design')
  assert.ok(design, 'design bot row must exist')
  assert.equal(design.updatedAt, 0, 'no stamp from the bridge → placeholder stays 0 (no invented time)')

  const room = rows.find((r) => r.sessionId === 'room-1')
  assert.ok(room, 'room row must exist')
  assert.equal(room.updatedAt, 1764000001000, 'room stamp must land too')

  const room2 = rows.find((r) => r.sessionId === 'room-2')
  assert.equal(room2.updatedAt, 0, 'stamp-less room stays 0')
})

test('宿主真值优先（AC2.2）：已有 updatedAt 的行不被 bot.team 戳覆盖', () => {
  const summaries = [{ sessionId: 'sess-dev', updatedAt: 1764000009999, blank: false }]
  botStage(TEAM, summaries, LABELS)
  const dev = summaries.find((r) => r.sessionId === 'sess-dev')
  assert.equal(dev.updatedAt, 1764000009999, 'session.list truth must win over the team stamp')
})
