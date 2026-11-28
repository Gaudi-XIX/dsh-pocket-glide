// DOM 桩的 innerHTML 初值必须等于**出货 HTML 里那一串**，不是测试作者手写的空串。
//
// 为什么要有这条：showSyncOverlay 的守卫是 if(!box.innerHTML)——它读的是浏览器里真实的
// 字节。桩若恒从 '' 起，桩说的就不是出货 DOM 说的话。2026-11-26 review-loop 判 Blocker 的
// 那次正是这个盲区：3b163a2 的出货 #syncOverlay 自带 <div class="card"></div>（当时
// lib/pages.js:1463），真机上守卫恒假、文案与 spinner 永不注入，而 2215 档全绿。
//
// 所以这里不从断言侧补洞，而是把「桩的初值」接回出货产物：renderMobilePage 渲染一次，
// 按 id 取开标签与配对闭合标签之间的那段 innerHTML。出货 markup 哪天回退成自带 card，
// 桩跟着变非空、守卫跟着挡住注入，断言当场红——钉的是出货真 DOM。
import { renderMobilePage } from '../../lib/pages.js'

const pages = new Map()

/** 出货页（每 locale 每进程只渲染一次；测试改它就会污染别的档，故只读缓存）。 */
export function shippedHtml(locale = 'zh') {
  if (!pages.has(locale)) pages.set(locale, renderMobilePage({ locale, boot: null }))
  return pages.get(locale)
}

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
])

const RAW_TEXT_TAGS = new Set(['script', 'style', 'textarea', 'title'])

const escapeRe = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// 扫标签的最小 tokenizer：引号里的 `>` 不算标签结束，注释与 doctype 跳过，script/style
// 这类 raw text 元素整段跳到它的闭合标签。够用且不吃 HTML 结构里的字面量（页尾那个
// <script> 里全是 '</div>'）。
function* tags(html) {
  let i = 0
  while (i < html.length) {
    const at = html.indexOf('<', i)
    if (at < 0) return
    if (html.startsWith('<!--', at)) {
      const end = html.indexOf('-->', at + 4)
      if (end < 0) return
      i = end + 3
      continue
    }
    if (html.startsWith('<!', at)) {
      const end = html.indexOf('>', at + 2)
      if (end < 0) return
      i = end + 1
      continue
    }
    const closing = html[at + 1] === '/'
    let j = at + (closing ? 2 : 1)
    let name = ''
    while (j < html.length && /[A-Za-z0-9:-]/.test(html[j])) name += html[j++]
    if (!name) { i = at + 1; continue }
    let quote = ''
    let selfClosing = false
    while (j < html.length) {
      const char = html[j]
      if (quote) { if (char === quote) quote = '' }
      else if (char === '"' || char === "'") quote = char
      else if (char === '>') { selfClosing = html[j - 1] === '/'; break }
      j += 1
    }
    const end = j + 1
    yield { name: name.toLowerCase(), closing, at, end, selfClosing }
    const lower = name.toLowerCase()
    if (!closing && RAW_TEXT_TAGS.has(lower)) {
      const closeAt = html.toLowerCase().indexOf(`</${lower}`, end)
      i = closeAt < 0 ? html.length : closeAt
      continue
    }
    i = end
  }
}

/** 出货页里含某标记的那段 <script> 正文（页里有多段脚本；按标记挑）。 */
export function scriptBlock(marker, html = shippedHtml()) {
  const blocks = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((match) => match[1])
  const block = blocks.find((src) => src.includes(marker))
  if (!block) throw new Error(`no <script> block contains ${marker}`)
  return block
}

/**
 * 从出货脚本切一个顶层 function 的完整源码。参数表用括号配平（默认值里有 `}`），
 * 函数体只配大括号——这几段函数体里的引号内不含大括号，够用。
 */
export function extractFunction(source, name) {
  const start = source.indexOf(`function ${name}(`)
  if (start < 0) throw new Error(`${name} must exist in the rendered asset`)
  let i = start + `function ${name}(`.length
  let paren = 1
  let quote = ''
  while (i < source.length) {
    const char = source[i]
    if (quote) {
      if (char === '\\') { i += 2; continue }
      if (char === quote) quote = ''
    } else if (char === "'" || char === '"' || char === '`') quote = char
    else if (char === '(') paren += 1
    else if (char === ')') {
      paren -= 1
      if (paren === 0) break
    }
    i += 1
  }
  if (i >= source.length) throw new Error(`${name} must have a closed parameter list`)
  let depth = 0
  for (; i < source.length; i++) {
    const char = source[i]
    if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) return source.slice(start, i + 1)
    }
  }
  throw new Error(`unbalanced braces after ${name}`)
}

function findOpen(html, id) {
  const wanted = new RegExp(`\\sid="${escapeRe(id)}"`)
  for (const tag of tags(html)) {
    if (tag.closing) continue
    if (wanted.test(html.slice(tag.at, tag.end))) return tag
  }
  return null
}

/** 该 id 的开标签原文；页里没有这个 id 时返回 null。 */
export function openTagOf(id, html = shippedHtml()) {
  const open = findOpen(html, id)
  return open ? html.slice(open.at, open.end) : null
}

/** 该 id 的初始 innerHTML（出货字节）；页里没有这个 id 时返回 null。 */
export function innerHtmlOf(id, html = shippedHtml()) {
  const open = findOpen(html, id)
  if (!open) return null
  if (open.selfClosing || VOID_TAGS.has(open.name)) return ''
  let depth = 1
  let started = false
  for (const tag of tags(html)) {
    if (tag.at < open.end) continue
    if (!started) started = true
    if (tag.name !== open.name) continue
    if (tag.closing) {
      depth -= 1
      if (depth === 0) return html.slice(open.end, tag.at)
    } else if (!tag.selfClosing) depth += 1
  }
  // 闭合标签没配上：交 null 让调用方看见「解析不出来」，不猜半截串。
  return null
}
