# dsh-pocket-glide

手机远程 DSH 桥（phone remote selfbuild）。**跑在宿主进程里的 DSH 插件**：桌面端侧栏「pocket」打开配对面板，
手机浏览器用二维码/连接密码配对后，经桥访问本机 DSH 会话——会话列表、历史、发送、流式回复、模型/preset 设置、
斜杠命令、附件上传、会话导出。局域网（LAN）直连与 Cloudflare quick tunnel 两条来路。

## 形态：插件，不是独立进程

- 入口 `lib/index.js` 只导出 `name='pocket'` / `inject=[]` / `apply(ctx, config)`（含 `export default apply`），
  **没有 main 守卫** ⇒ `node lib/index.js` 不是运行方式，装载只由宿主完成。
- 桥本身是**宿主进程内**的一个独立 `node:http` 监听（`LanMobileBridge.start()`），刻意不挂 `ctx.webServer`
  （宿主 web server 只绑 loopback， LAN 手机连不上）。它的启停随插件 `effect`：activation 起、dispose 全停
  （隧道、mux、socket）。
- 半区两块（`package.json` 声明，`cordis.patch.yml` 的头注同样说明）：
  - **node 半区**：桥、配对门禁、设备登记表、隧道管理、手机路由；并把桌面配对面
    （`/desktop`、`/brand-logo`）代理到应用 origin，好让 GUI 用同源 iframe 显示。
  - **浏览器半区**：`client/client.js`，经 `dsh.client.inject`（`@deepseek-ai/dsh-client-ui-slots` +
    `-ui-sidebar`）装载，只注册一件事——侧栏页脚「pocket」动作，点开就是上面那个内嵌 `/desktop`。
    它是源码直出的单文件，无构建产物。
- 所有手机页面也是宿主产出的纯 HTML 串（`lib/pages.js`），经桥自己的路由下发 ⇒ 本仓没有 React bundle、没有构建步骤。

## 端口与绑定

- 绑 `0.0.0.0`（局域网扫码需要），端口优先级：`DSH_MOBILE_PORT`（正整数才生效）→ 构造入参 `config.port`
  → 产品默认 **43127**。`config.port = 0` 表示 OS 随机端口，测试依赖它。
- 让号条件**只看端口号与尝试序号，不看值从哪来**（判据是 `lib/bridge.js` 的 `LanMobileBridge.start()` 里那句
  `error.code === 'EADDRINUSE' && (chosenPort === 43127 || chosenPort === 43128) && attempt === 0`，
  现取命令见本节末）。所以真话是：**只有 43127 与 43128、且只有第一次 `listen` 失败**才 `+1`
  （43127→43128、43128→43129）。推论两条：`DSH_MOBILE_PORT=43127` 一样会让到 43128；而 `DSH_MOBILE_PORT=8080`
  或显式传任何别的端口被占时**直接抛错**，不自作主张挪号（把 iframe 悄悄指向错端口比失败更糟）。
- 抛错时桥会在错误对象上**自己钉** `listenPort`/`listenErrno` 再往上抛：Node 的 listen 错误在
  `listen(port, '0.0.0.0')` 形态下 `err.port` 是**空串**（只有 `address`/`code`/`errno`/`syscall`），白嫖不到端口。
- 于是「桥还没起来」时应用内配对面板现在**会报端口与 errno**：`lib/index.js` 的 `describeListenFailure()` 只收
  合法端口区间 + `[A-Z][A-Z0-9_]*` 形态的 errno 枚举名（**不收 `error.message`** ⇒ 宿主路径/栈行进不了错误体），
  `notReadyBody()` 产出 `Pocket bridge is not ready (port 43128, EACCES).`；两个字段都不知道时仍是原句
  `Pocket bridge is not ready.`。代理上游连接失败那一条仍是 `Pocket bridge is unavailable.`（`lib/index.js`）。
- 实际端口以 `bridge.start()` 返回快照的 `snap.port` 为准，工具/测试一律从快照取端口、不硬编码。
  启动成功日志行：`Pocket bridge ready on 0.0.0.0:<port>`（`lib/index.js`）。
- ⚠️ Windows 造端口冲突时注意：**先占 `127.0.0.1:P` 再绑 `0.0.0.0:P` 会成功**（两者不互斥），要复现 `EADDRINUSE`
  必须占同一个 wildcard 地址。

现值不抄进正文，用可复跑命令取（第一条打出让号判据原文，第二条直接演示 `notReadyBody()` 的两种形状）：

```
node --input-type=module -e "import{readFileSync}from'node:fs';const s=readFileSync('./lib/bridge.js','utf8');const i=s.indexOf('const retryable');console.log(s.slice(i,i+250))"
node --input-type=module -e "import('./lib/index.js').then(m=>console.log(JSON.stringify([m.notReadyBody(undefined),m.notReadyBody({port:43128,errno:'EACCES'})])))"
```

## 路由面（桥自己的 server）

| 面 | 路由 |
|---|---|
| 手机页 | `GET /`（App 页）、`GET /pair`、`GET /reconnect`、`GET /disconnected`、`POST /pair/verify`、`POST /pair/retry`、`GET /pair/pending`、`GET /consent`、`POST /consent/accept` |
| 手机数据 | `GET /api/status`、`GET /api/boot`、`POST /api/rpc`、`GET /api/session/stream`（SSE）、`GET /api/session-attachment`、`GET|HEAD /api/session-export` |
| 静态件 | `GET /app.css`、`GET /app.js`（URL 带内容哈希）、`GET /sw.js`、`GET /brand-logo/{,dark}`、`GET /app-icon`、`GET /manifest.json` |
| 桌面配对面 | `GET /desktop`（含一次性 `?k=` bootstrap）、`GET /desktop/status`、`GET /desktop/tunnel/status`、`POST /desktop/pairing/rotate`、`POST /desktop/pin/{consent,reset}`、`POST /desktop/tunnel/toggle`、`POST /desktop/disconnect`、`POST /desktop/revoke`、`GET|POST /desktop/notify`、`POST /desktop/notify/test`、`GET|POST /desktop/tunnel/config`、`POST /desktop/pair/confirm` |

> 旧的 `/phone*` 路由族已退役，不再是本插件的接口面。
> 表录全量接口面；穷举判据是 `bridge.handle()` 的 `url.pathname` 判定（35 处路由判定 `pathname ===` +
  1 处 `startsWith('/brand-logo/')`）。修后本表 4 行录 33 条方法条目、覆盖 35 个路径实例
  （`/brand-logo/{,dark}` 与 `/desktop/pin/{consent,reset}` 各一条目覆盖两径、`GET|POST` 两条目各覆盖双方法）。

## RPC 方法面

`POST /api/rpc`（需 `dsh_mobile` cookie + 同源/Sec-Fetch 校验），JSON `{method,payload}`。白名单判定在
`lib/constants.js` 的 `RPC_ALLOWLIST`，转发形状在 `HARNESS_ENDPOINTS`；改这两个才是改接口，README 只是抄录：

- 会话/模型/设置类（转发宿主 Typert 端点）：`session.list`、`session.history`、`session.create`、
  `session.prompt`、`session.cancel`、`session.models`（→ `session/modelCatalog`）、`session.selectModel`、
  `workspace.list`、`settings.describe`、`agentPreset.list`、`agentPreset.select`、`permissionPresets.catalog`、`session.projections`（投影增量）
- 命令/附件类：`command.execute`（→ `commands/execute`，桥补 `{agentId, line, submittedAttachments}`）、
  `file.upload`（→ `fileUploads/upload`，回 `{receiptId, file}`）、`skills.list`、`commands.list`（斜杠面板目录）、`session.updateQueue`（排队管理）
- 桥本地方法（在白名单判定**之前**就地处理，不落宿主）：`interaction.pending`、`interaction.answer`、
  `interaction.cancel`（宿主 `user-questions/request` 的应答回路）
- 不在面上的方法一律 **403** `RPC method is not available on mobile.`；`session.prompt` 的 `requestId`
  由桥生成并**置于参数末尾**，客户端 payload 无法钉住或覆写它。

**body 上限分级**：普通方法 64KB（`MAX_BODY_BYTES`）；`file.upload`、`session.prompt`、`command.execute`、
`session.updateQueue` 用大档
`LARGE_BODY_BYTES = ceil(25MB × 1.4)`（计入 base64 4/3 膨胀）；method 键必须在最前 `RPC_METHOD_PROBE_BYTES`
（2KB）内出现，否则无法提前定档。超限 413 `Request body is too large.`。

## 缓存与压缩（分层，按现值）

**文档、SSE、附件、导出、`/sw.js` 一律 `no-store`，并且 origin 侧不开压缩**——这是刻意设计：
`LanMobileBridge.renderMobilePage`/`html()` 一带的注释记着 2026-10-01 两次事故（缓存/压缩把手机上的
文档弄脏过一次）。以下三处是**仅有的**长 `max-age` 例外，判据是「名字恒定或内容寻址」：

| 响应 | `cache-control`（现值） | 为什么可以给 |
|---|---|---|
| `/brand-logo/*` | `public, max-age=3600` | 路径恒定的品牌图；且已纳入鉴权门禁 |
| `/app-icon` | `public, max-age=86400` | 同上 |
| `/app.css`、`/app.js` | `private, max-age=604800` | URL 带内容哈希，内容变则名变，永不 serve 旧代码 |

其余响应由 `handle()` 开头统一打 `cache-control: no-store`，并带 `x-content-type-options: nosniff`、
`x-frame-options: DENY`、`referrer-policy: no-referrer` 与每请求随机 nonce 的 CSP。
品牌资源公开探测已被收口：`canReadBranding()` 只放「已配对手机」或「loopback + 桌面会话」，
**未配对的手机读 `/brand-logo/*` 与 `/app-icon` 得到 401**（这是刻意的，不为一个 logo 开未认证资源面）；
需要在配对之前就出图的那枚页面走桥传入的 `iconDataUri`（`renderPairingPinPage` 的 `icon` 形参那一支），
不硬编这两条路由。`/sw.js` 按设计保持公开（浏览器在拿到任何凭据之前就要取它，且它不含数据）。
禁开 gzip、禁给文档强缓存——`lib/bridge.js` 的注释记着 2026-10-01 的两次事故，本节不是建议而是边界。

## 安全模型

- **配对**：桌面「pocket」面板展示二维码与连接密码；一次性配对 token 短时有效、用后即焚。
  连接密码位数由 `lib/constants.js` 的 `PAIRING_PIN_DIGITS` 决定（**现值 6 位纯数字**，生成空间
  `PAIRING_PIN_SPACE = 10 ** PAIRING_PIN_DIGITS`）。一次性密码 `PIN_TTL_MS` = 5 分钟；
  开隧道时临时密码当场换新（`rotateEphemeralPinForTunnel()`），长效密码（`pinConsent`）跨隧道续用、不自动过期。
- **位数是跨文件量，改动必须整组走**：`PAIRING_PIN_MIN_DIGITS`/`PAIRING_PIN_MAX_DIGITS`（现值 6–12）加
  `PAIRING_PIN_PATTERN` 是 `lib/pin-store.js` 读写校验的唯一门 ⇒ **盘上存量密码（6 位、8 位）零迁移继续可用**。
  手机侧那两枚 PIN 输入框（`renderPairingPinPage` 与 `renderMobileReconnectPage` 各一枚 `<input id="pin">`）
  现在是 `maxlength="12" pattern="\d{6,12}"`，**与 `PAIRING_PIN_PATTERN` 同域而不是恰好 6 位**，所以新发的 6 位密码
  和盘上的任何旧密码在同一个框里都打得进去（源码在模板串里把反斜杠写两遍），配套文案也刻意不写死位数。
  **把这个框收窄成 `maxlength="6" pattern="\d{6}"` 就会造成现网配对失败**：拿着旧密码的手机直接打不进去，
  重置长效密码等于把自己锁在门外。`test/pin-field-width.test.js` 正面钉住「6–12 位都接受、13 位被拒」。
  改之前跑这两条：

```
node --input-type=module -e "import('./lib/constants.js').then(c=>console.log(c.PAIRING_PIN_DIGITS, c.PAIRING_PIN_SPACE, c.PAIRING_PIN_MIN_DIGITS, c.PAIRING_PIN_MAX_DIGITS, String(c.PAIRING_PIN_PATTERN)))"
node --input-type=module -e "import{readFileSync}from'node:fs';const s=readFileSync('./lib/pages.js','utf8');console.log(s.match(/<input id=.pin. inputmode[^>]*>/g))"
```

- **暴破限制**：错 PIN 计数 + 按 IP 限流（429 带 `Retry-After`，指数退避 `PIN_FAIL_BASE_SECONDS`→`PIN_FAIL_MAX_SECONDS`），
  到 `PIN_FAIL_HARD_LOCK` 次**硬锁定** 15 分钟（`PIN_FAIL_LOCKOUT_MS`），到期自解；桌面改密码或重启桥可提前解除；
  限流键在 LAN 模式就是 socket 对端地址（隧道模式才取 `cf-connecting-ip`）。长效密码可随时在桌面面板重置/取消。
- **设备凭据**：每台手机独立 `dsh_mobile` 会话 cookie——`HttpOnly`、`SameSite=Strict`、
  `Max-Age=2592000`（30 天，`MOBILE_COOKIE_TTL_MS`；隧道 HTTPS 下追加 `Secure`）；有效期由服务端强制，
  页面只展示「本设备将于 … 失效」。桌面配对会话 `dsh_desktop` 是一个工作日档（`DESKTOP_COOKIE_TTL_MS` = 12h，
  `desktopCookieAttributes()` 现在把 `Max-Age=43200` 一起写出去，非 loopback 时同样加 `Secure`；过了这一档
  桌面重新兑换一次性的 `/desktop?k=` 链接）。
- **凭据隔离**：宿主内环凭证不再是可兑换的 `dsh-auth-` cookie / launch token——桥在进程内自造 32 字节 secret，
  用常量 header `x-dsh-pocket-inner`（`lib/inner-auth.js` 的 `INNER_AUTH_HEADER`）随每次回环调用带上，
  由桥自己在宿主 `connection.authentication.register` 注册的 Provider（`createInnerAuthProvider`）认回；
  它是桥与宿主进程内的一对配对，没有兑换、没有缓存、没有 TTL，**永不到达手机**；手机只持有 `dsh_mobile`，
  且只能调上面那张方法面。（`/connect` 换票仍在宿主里，但只给桌面客户端发票，插件拿不到 launch token。）
- **SSE**：`/api/session/stream` 需 `dsh_mobile` + 可信来源；桥每 15s（`SSE_KEEPALIVE_MS`）写 `: ping` 保活，
  并每 30s（`SSE_STATUS_MS`）推连接状态帧；断线 EventSource 自动重连，快照对齐。`retry:` 不再是常量、
  以及载体丢失时补发的 `event: failure`，见下面「状态与错误面」那一节。
- 页面渲染所有外部文本均经 HTML 转义；无 eval / shell 拼接。

### 局域网（LAN）明文风险

局域网（LAN）模式下手机与桥之间是**明文 HTTP**：同一网络内的其他设备可窃听或篡改流量，且无隧道端到端加密。
配对页与重连页在局域网模式下均显示双语风险提示（2026-10-10 改写：不再点名 Wi-Fi，避免出现第二个「无线网」概念）。

### PIN 配对/重连页的键盘态（可视视口贴合）

- **只挂在这两页**：`pinKeyboard()` 定义在 `lib/pages.js` 的 `sharedStageScript()` 末尾；`renderPairingPinPage()` 无条件注入这段脚本，`renderMobileReconnectPage()` 仅在交互态（`!expired && !resumeUnavailable`）注入。两页的输入框都固定为 `<input id="pin">`；`expired` / `resumeUnavailable` 的静态终态页与 `/bye` 没有脚本，不会进入键盘态。`POCKET_STAGE_CSS` 里的 `html.pinKb` 规则也会随 `/bye` 出货，但没有类名和脚本，不生效。
- **判定式**：`baseH` 初值＝`max(round(initial innerHeight), round(initial visualViewport.height))`，两者都非正时兜底 `844`；失焦态下只在 `innerHeight` 更大时上调，不自动调低。每帧取 `ih=round(innerHeight)`、`vh=round(visualViewport.height||ih)`、`vt=max(0,round(visualViewport.offsetTop))`、`focused=document.activeElement===#pin`；`shrunk = vh < baseH-80 || ih < baseH-80`；仅当 `focused && (shrunk || vt>4)` 才进入键盘态。纯平移（`vt>4`）也会触发；缩小不超过 80 px 且未平移不触发。
- **写入与退出**：进入时给 `<html>` 加 `pinKb`，内联设 `--pinTop=vt+'px'`、`--pinH=max(1,min(vh,ih||vh))+'px'`；`html.pinKb body` 改成绝对定位到该纵向区间、`min-height:0`、`overflow:hidden` 并重新居中，同时收紧 `.stage` 间距与输入框上边距。退出（失焦、聚焦但视口恢复、页面可见性/尺寸事件触发后 `active` 为假）时移除 `pinKb` 与两个内联变量，回到静态居中 CSS；不保存/恢复旧内联快照，不主动 blur，不滚窗口。`--pinTop` / `--pinH` 只服务这一处，与主壳的 `--kb` / `--app-height` 是两套独立机制。
- **触发时机**：`pin` 的 `focus` / `blur`、`visualViewport` 的 `resize` / `scroll`、`window` 的 `resize` / `orientationchange`、`document` 的 `visibilitychange` 都经 `requestAnimationFrame` 合并到下一帧执行；`focus` 另排 `setTimeout(queue,160)` 与 `360` 毫秒两次补算，覆盖键盘晚到。脚本执行时先立即 `paint()` 一次。
- **验证边界**：仓库当前没有针对 `pinKeyboard()` / `pinKb` 的自动化用例；`test/script-embedding.test.js` 只证明共享脚本可解析、两页各注入一次，`test/pin-*` 只覆盖输入框位数、成功态与文案。现有实测依据仅为一次 390×844 的手工走查自述（overlay / pan / 布局真缩），原始读数未随仓存档；短屏、错误提示与键盘同屏、其他输入法形态未验证。

## 状态与错误面（B1/B2 之后的现值）

### `GET /api/status` 与 SSE 的 `status` 帧是同一个 builder

负载由 `LanMobileBridge.buildStatusPayload()` 一处产出（`/api/status` 的响应体 = 每
`SSE_STATUS_MS`（30s）推下会话流的那帧，字节级同源），核心字段与语义（**非穷举**：表外还有
`tunnelProvider`/`tunnelExpiresAt`/`issuedAt`/`expiresAt`/`settings`，页面已消费其中两枚）：

| 字段 | 取值 | 含义 |
|---|---|---|
| `connected` | **恒 `true`** | 一直就只表示「这个桥答了」。取值与含义**一字未动**（旧页面还在读它） |
| `hostReachable` | `true` / `false` / **`null`** | 宿主（桌面端）在不在答。取自**本就在做**的那次 `cachedSettings` 往返（`hostReachability()`），零额外流量 |
| `hostProbeAgeMs` | 数字 / `null` | 那次观测距今多久（`null` = 从没观测过；探针老了它仍是数字，见下一条） |
| `hostProbeCode` | 字符串 / `null` | 失败类别（宿主不可达时含 `__bridge/transport`），就是「为什么不可达」的那半个答案；宿主在答时它是 `null` |
| `muxConnected` | `true` / `false` | 事件载体那条出站 WebSocket 在不在（`createMuxMonitor` 经 `reportMuxState` 上报） |
| `devicesConnected` | `true` / `false` | 有没有挂着手机（桌面面那个 `connected` 一直就是这个意思） |

- **`null` 是「未观测」，不得当 `false` 用**（`hostReachability()` 的两条 `null` 路径）：一次探针都还没做过，
  或者探针已经老过缓存窗口（现值 10s，与 `cachedSessionList` 的窗口对齐——那时 `hostReachable` 翻回 `null`，
  而 `hostProbeAgeMs`/`hostProbeCode` 仍带着上一次的值）。把 `null` 读成「宿主死了」就是再造一个假红。
- 「绿点 + 内容冻结」那对症状的两条腿现在分别叫 `hostReachable === false` 与 `connected === true`
  （桥活着、宿主没答）。
- **消费现值**：`hostReachable === false` 已被页面双臂消费——`/api/status` 轮询臂与 SSE 状态帧臂都把它
  翻译成连接灯的 degraded 态（aria-label「宿主未响应」）；`muxConnected` / `devicesConnected` 仍零命中
  （只有测试在读）。本节承诺「负载里有这些字段」；连接灯把 degraded 那半句兑现了，「绿点+冻结」的
  残留半句随这两个未读字段走。

现取字段清单（只读符号，不起桥；带凭据的两态负载见 `test/bridge-review.test.js` 的 `B2 X4⑤` 两档）：

```
node --input-type=module -e "import{readFileSync}from'node:fs';const s=readFileSync('./lib/bridge.js','utf8');const i=s.indexOf('async buildStatusPayload');console.log(s.slice(i,i+700))"
```

### `event: failure` 的三种 `code`

会话流 `/api/session/stream`（`lib/session-stream.js`）在 SSE 上发 `event: failure`，`data` 一定带 `code`，三种形态：

| 来源 | `data` | 含义 |
|---|---|---|
| 宿主自己下的 `error` 帧 | `{message, code}`（`code` 可能是宿主码，也可能 `undefined`） | 宿主答了并拒绝了这次 follow ⇒ 只日志，**不喂重连退避**（`host-error` 分支） |
| 载体丢失 | `{message, code:'__bridge/stream-transport', retryMs}` | 那条出站 WS 死了/连不上，宿主从没 `end` 过。帧后**紧跟一行** `retry: <n>`，下一次重连就照它等 |
| 服务端抑制 | `{message:'The Host is not accepting this stream yet.', code:'__bridge/stream-backoff', retryInMs}` | 从**第二次连续失败**起，比公布窗口更早到的请求不再转发给宿主。**首次失败永不拦**（人按一次刷新不受罚）；HTTP 状态码仍是 200 |

重连节奏不再是常量：`bridge.streamRetryDelayMs(sessionId)` = `STREAM_RETRY_BASE_MS × 2^连续失败数`，封顶
`STREAM_RETRY_CAP_MS`（现值 500ms → 15s）；从没失败过的会话**仍是 500ms**（健康路径字节不变）。

### 状态码面（B1 起对手机可见的四处契约变化）

- `/api/rpc` 的**transport 类**失败（`errorCode ∈ {__bridge/not-ready, __bridge/transport, __bridge/rpc-mismatch}`，
  见 `TRANSPORT_ERROR_CODES`）由 **400 改 502**：宿主不可达不是「你的请求不对」，且要与导出/附件路径同类同码。
- `/api/rpc` 的**入参**类失败是 400 + `errorCode:'__bridge/invalid-arguments'`（`readNumericArgument` 的越界值
  **不静默夹**，见 `HISTORY_PAGE_MAX_MESSAGES`/`SESSION_LIST_MAX_ROWS`）。
- `/desktop/tunnel/toggle` 的 **409 只剩 in-flight 一种**（`A tunnel switch is already in progress.`）；
  过去那种「还有设备挂着就不许切」的拒绝已撤。
- `/api/boot` 失败回 503 + 固定文案 `Boot failed.`（不再转写宿主内部错误原文）；导出/附件的宿主 5xx 同样泛化成 502。

### 冷启动等待链（首读、等待窗与自愈）

2026-12-04 fix-pocket-entry-speed 后：文档不再为会话目录等满 20s。`POCKET_DOC_WAIT_MS` 已退役，换成 `POCKET_BOOT_TAIL_STALL_MS=4_500`（尾巴腿「多久没有新尾巴落地」的 stall 窗口）。`renderMobilePage()` 走 `buildMobileBoot({ docFast: true })`：清单已在手就带完整 boot 载荷出门；冷宿主则最多等一次有界首读（250ms），仍未落地即落 `boot=syncing` 立刻返回，并把真读交给 `prewarmMobileBoot('doc')`。页侧以 200ms 的快轮拉 `/api/boot?fast=1`（缓存只读、后台单飞预热），总数上限 600×200=120,000ms，与 `POCKET_COLD_PREWARM_BUDGET_MS` 同步结束。现役进主页（收卡）只有一道门：`visibleRowsReady()` → `tSyncNow()`，放行条件全部显形在两行同步卡上（`tS` / `tSay` / `tSyncNow`）：

- **行 1「同步对话列表」**：`listed`（可见真实行至少画出一行，或列表确为空（`lr>0 || lr>=0 && !s.v`），且 BOT 资料已落定（`!bwp`）、名单不是部分到达（`!bootListPartial`）、延迟名单已补齐（`!tListDeferred`）、待创建会话都已在 `sessionSummaries` 现身（`ovPendIds` 无缺项））落地那一刻，`tSay()` 冻结本次快照的会话 id 集合（`tS.tIds`），N=集合长度，右侧从「—」开始报「已同步 K/N 个对话」；K=集合里 `bootLatestReady(id)` 为真的会话数，只增（`tS.tK`）。N 在整趟同步内不变，补拉、重试、后续刷新与条件回退都不改。`listed` 未满足时行 1 保持进行中、右侧「—」，不显示计数。行 1 的 `is-done` 不再由 `listed` 单独决定，而是与行 2 一起在稳定定稿时落下；K/N 只是显示读数，不参与放行。
- **行 2「同步最新消息」** 名单落地即点亮，与行 1 同刻 `is-active`；完成条件是 `all = listed && s.m===0 && !tHold`，右侧实时报「已同步 X 条消息」（X 为 0 时「—」）。`tStat()` 只遍历 `titleRowsOnScreen`，跳过非 BOT 的 `noSyncIds` 与 `!tCan`；真实行须有行戳（`rowStampOf`：正的 `projections.asOfSeq` 优先，否则 `updatedAt`），`noTitle` 占位、`missingSummary` 合成幽灵行与无行戳行不计入。每行就绪＝本次新鲜尾巴（`tFresh(id,st)`，不要求 `full`）或确定性终态（`tailSettled[id]===st`：`no-cursor` / `subagent` / `unknown`）；非终态失败累计 `TAIL_RETRY_MAX` 次进入失败 `tHold` 并走失败块+重试，不伪装就绪。失败 hold 与缺失行都让行 2 保持进行中并显形。
- **稳定定稿与收卡**：`tSay()` 在 `now.all` 后起 350ms 稳定计时，期间任一条件回退即清零；连续稳定 350ms 才置 `tS.row2Done=true` 并冻结 `frozenN`（X）；两行同时转 `is-done`，行 1 写「已同步 N/N 个对话」。`gP()` 在行 2 定稿且当前门仍全成后再停 350ms，`gD()` 到点复核 `tS.row2Done && visibleRowsReady()` 才隐藏卡、停轮询/慢表并上报 `bootRelease`；复核失败则撤手，`tSyncHook` 清掉收卡计时。定稿后若 `now.all` 回退，`tSay()` 撤回 `row2Done`、清 `frozenN` 与收卡计时，两行回到进行态（行 1 的 N 与 K 不回退，重试才清 K），重新稳定后才再次定稿；`X` 来自只增的 `latestKeys`，回退不清零（仅重试清空），故读数不会变小。正常一轮只收卡一次。

`ovFull`（六格数字 + `syncReady===true`）只用于判断摘要是否可用、预热是否在手，不再是放行旁路；快轮拿到完整摘要也只走 `ovEnter() → gKick() → gP()/gD()` 同一道门。仍然没有「到点强行放人」。行/读数与放行判据见 `lib/pages.js` 的 `tSyncNow` / `tSay` / `tStat` / `tFresh` / `tCan` / `gP` / `gD` / `tSyncHook`，以及 `test/sync-card-two-row.test.js`、`test/sync-flow-ready.test.js`、`test/pocket-ready-gate-round2.test.js`、`test/sync-gate-visible-rows.test.js`；节点身份、稳定 350ms + 收卡 dwell 350ms 与只收一次的帧序列锚在 `test/sync-flow-ready.test.js` 的「行2 全生命周期」用例。

会话内 `#syncOverlay` 不再单独写一套：它复用冷启动的同一套两行骨架（`bootStepsMarkup`）与行状态更新（`bootRows` / `chatSyncRows`），单会话时以 `bootLatestReady`（`ready`）同时决定两行完成，第一行报「已同步 1/1 个对话」、第二行报「已同步 X 条消息」；`showSyncOverlay` 把 `#bootOverlay` 唯一的 `.brand` 节点整体搬进遮罩，不二次请求或解码图标。慢速/失败/地址失效只多挂面板，两行骨架与状态不变。

### 尾巴缓存、fresh 判据与会话回写

- **落包**：`absorbTail(id, hit)` 是运行时写 `tailCache` 的唯一入口（另一处是热重载 `loadTailBase()`）。它把 `hit.delta`＋本地非空 `pack` 或 `hit.events` 裁成 `tailPack`（最多取最新 `TAIL_PACK_MAX=40` 条）、`trimTo`、`extractTail` 后写入 `{text,time,pack,filled:true,...}`，再盖 `tailArmedAt`/`tailReadyAt`、`lmAt` 与确认时刻 `at`，并持久化到 `localStorage` 的 `dsh_pocket_tail_base`（`saveTailBase` 只存 `{text,time,pack,filled,u}`，最多 `TAIL_BASE_MAX=12` 条）；`loadTailBase()` 恢复时 `at=e.time`、`lmAt=e.time`，不恢复 `tailDom`。空包也是有效答案（`filled=true`，可被 `tFresh` 认可，但不算 `poolHit`、画不出 `painted_first`）。
- **确认时刻 `at`**：设 `u=+hit.updatedAt||0`、`lastAt=Number(hit.lastMessageAt)>0 ? Number(hit.lastMessageAt) : extracted.time`、`maxSeq=包内最大 eventSeq`。最终公式：`at = Math.min(u, (lastAt||∞) + (maxSeq>=stamp ? ∞ : 60_000)) || lastAt`。即包内已有事件序号覆盖到本次水位（`maxSeq>=stamp`）时，确认时刻直接取桥回的 `hit.updatedAt`（`u` 缺失则回落 `lastAt`）；包没盖到水位时只给包内最新消息时间 60 秒容差（`min(u, lastAt+60_000)`；`u` 缺失则回落 `lastAt`）。旧包即使被桥带上新 `updatedAt`/行戳，只要没取到最新消息、确认时刻早于行 `updatedAt`，就不算新鲜。提交历史里的「+2h」是中间实现，最终以本公式为准。
- **`tFresh`**：`tailArmedAt[id]===st && c.filled && tailReadyAt[id]===st && !(r && c.at>0 && c.at<(r.updatedAt||0))`，`st=rowStampOf(row)`；不要求 `full`、不检查 `tailDom`；`at=0` 或缺 `at` 时该守卫不拦，行 `updatedAt` 为 0 也不拦。`poolFresh = poolHit && poolStamp>0 && tFresh(id,poolStamp)===tv`；过期但非空的缓存仍可 `painted=true` 先上屏并收遮罩（`openDecision.reason='painted_from_cache'`），但不再标 `painted_first`；`painted && !poolFresh && !sessionBlank` 时发单行 `session.tails` 后台补取，`poolFresh` 真才不发请求并直接进。`requestVisibleTails` 扫描时，`tFresh` 为真但 `c.lmAt>0` 且与 `lastMessageAtOf(row)` 不一致仍会重拉；空包 `lmAt=0` 不因这条重拉。
- **会话回写 `kT()`**：`applyHistory()` 合并完 `value.events` 后，以及 `applyStreamEventFrame` 收到小写类型为 `user/message` 或 `assistant/message` 的 durable 帧时，调 `absorbTail(activeSession,{events:streamEvents,seq:rowStampOf(row),updatedAt:row.updatedAt})`；SSE `snapshot` 先并入 `streamEvents` 再走 `applyHistory`，所以 history 与快照两条补到路径都回写。回写传当前 `streamEvents` 缓冲（上限 `STREAM_EVENTS_CAP=2000`，落包仍裁到 40 条），不单独传 `lastMessageAt`；仍走同一套域/水位/`at`/落盘判据。`streamEvents` 在回主页时清空，重进该会话命中 `poolFresh`：首帧直接含最新消息、零遮罩、不再发 `session.tails`。边界：无 `asOfSeq` 的时间戳域行回写时 `maxSeq<stamp`，`at=min(row.updatedAt,末条文本时间+60s)`；若行 `updatedAt` 比末条文本晚超过 60 秒，回写后仍不 fresh，会继续按 `painted_from_cache` 后台补。

### 迟到旧数据不回退（列表 / 尾巴 / 水位）

- **完整列表标记 `listFull`**：`applyBootData` 在 `!bootListPartial && !tListDeferred` 时置 `listFull=true`；`fillListFromServer` 完成后也置真。此后 `applyBootData` 遇到 `sessInput.partial` 或 `ws.idListsDeferred` 的旧快照只丢弃列表部分，仅在 `bwp` 仍为真时吸收 BOT/team 资料并补齐 `bwp`；boot 快轮同样在 `listFull && !bwp && (partial || idListsDeferred)` 时整份跳过。`ensureLandingRows()` 在 `listFull` 后不再重放旧的内联 boot。完整表先落、迟到的 partial/deferred 快照后到：表、两行、pending 都不回退，只收卡一次；partial 先到（尚未 full）可暂存，完整表后到正常升级；full 缺 BOT（`bwp` 仍真）时，迟到 fast 只补 BOT，不用部分行覆盖完整表。
- **收窄读**：`loadListData(true)` 的 `session.list` 回包走 `mergeScopedRows(prev,items)`——同 id 保留行戳较新者（行戳同则比 `updatedAt`），新回包里没有的已有行原样保留；较旧的收窄回包只补缺，不缩列表、不覆盖较新摘要/投影。
- **尾巴请求**：`requestVisibleTails` 每批发请求前按 id 记下 `bst[id]=rowStampOf(row)`；回包或失败只在 `bst[id]===当前行戳` 时落地，旧行戳的终态（如 `no-cursor`）或失败不记到新行戳上。同域迟到的低水位包由 `absorbTail` 拒绝并恢复旧缓存对象，不动 `armed/ready`、不写 `tailFailed/tailSettled`、不落盘。
- **水位域 `tailDom`**：`absorbTail` 按读取时的行定域：行存在、无正数 `projections.asOfSeq` 且 `updatedAt>0` 为 `dom=0`（时间戳域），其余（含找不到行）为 `dom=1`（序号域）。时间戳域水位固定取 `r.updatedAt`（无视 `hit.seq`）；序号域取 `hit.seq`，无效时依次回落 `hit.base.s`、同域旧 `tailArmedAt`、包内最大 `eventSeq`、0。仅当 `tailDom[id]===dom && stamp<tailArmedAt[id]` 才拒收；相等可重新吸收，任何跨域或 `tailDom[id]` 缺失都不比较数值、直接重绑 `armed/ready` 到新水位并记 `tailDom[id]=dom`。所以行从无 `asOfSeq` 升级到有 `asOfSeq`（时间戳域→序号域）时，旧时间戳不再等于 `rowStampOf`、旧包不算新鲜而重新取尾巴；桥确认当前序号（`seq` 为当前序号，或 `delta:[]` 且 `base.s` 为当前序号）到来时允许重绑并正常定稿，不再把新序号和旧时间戳比大小而误拒；旧版持久化水位无 `tailDom` 记录时，首个桥确认同样允许重绑。同域内更旧的 seq 仍拒收。

## 环境变量

> 插件跑在宿主进程内 ⇒ 改这些变量的**生效方式是重启 DeepSeek Harness**，不是刷新页面。

| 变量 | 读点 | 语义 |
|---|---|---|
| `DSH_MOBILE_PORT` | `LanMobileBridge.start()` | 正整数才生效，压过 `config.port` 与默认 43127。让号与否**只看端口号**：取 `43127`/`43128` 时照样让一次，取别的端口被占就直接抛（见「端口与绑定」节） |
| `DSH_POCKET_DEBUG` | `lib/bridge.js`（文档体积报告处） | 仅 `=1` 时恢复体积报告；默认关。注意它只管这一处，boot/文档渲染行仍恒开 |
| `DSH_POCKET_CLOUDFLARED` | `resolveCloudflared()` | 本插件自己的 cloudflared 覆盖（绝对路径） |
| `DSH_PHONE_NATIVE_CLOUDFLARED` | 同上 | 上一代插件留下的兼容别名，仅作回落读取 |
| `CLOUDFLARED_BIN` | 同上 | 通用变量名，优先级低于 `DSH_POCKET_CLOUDFLARED` |
| `CLOUDFLARED_VERSION` | `tools/fetch-cloudflared.mjs` | **只对预置工具有效**，运行时不读它；非 pinned 值需再加 `--allow-unverified` |
| `DSH_HOME` | `lib/constants.js` 的 `defaultDshHome()`/`dshHomeOverridden()`（`lib/file-log.js` re-export 同一个） | 统一数据根。**设了它 = 隔离到底**（日志 + 长效密码 + 隧道缓存全部只认它，见「数据根」节）；**没设 = 只有日志落到 `~/.dsh/pocket/`**，密码与缓存留在机器原位 |
| `LOCALAPPDATA` / `XDG_CACHE_HOME` | `pin-store.js` 的 `legacyDataDir()`、`tunnel.js` 的 `preUnificationCacheDir()` | **仅在未设 `DSH_HOME` 时**是长效密码与 cloudflared 缓存的写根；设了 `DSH_HOME` 就整体不参与 |

## 数据根（一个解析器；写根与读根分开裁决）

解析规则只有一处，在 `lib/constants.js`：`defaultDshHome()` = `DSH_HOME?.trim() || ~/.dsh`、
`dshHomeOverridden()` = 有没有设 `DSH_HOME`、`pocketDataDir(…segments)` = `<统一根>/pocket/…`。
`lib/file-log.js` 改为取用它（并继续 re-export `defaultDshHome`，旧调用点不破）。

三份数据**怎么用**这条规则是刻意的不对称，不是一处漏改：

| 内容 | 设了 `DSH_HOME`（隔离跑法） | 没设（真机默认） |
|---|---|---|
| 文件日志 `pocket.log` | 只读写 `<DSH_HOME>/pocket/logs/pocket.log` | `~/.dsh/pocket/logs/pocket.log` |
| bot 工作区缓存 `bot-workspace-cache.json` | 只读写 `<DSH_HOME>/pocket/`（`botWorkspaceCachePath()`，见 `lib/bot-workspace-store.js`） | `<统一数据根>/pocket/`（按 `defaultDataDir()` 解析；默认在用户数据根下，如 `~/.dsh`） |
| 长效配对密码 `mobile-pairing-pin.json` | 只读写 `<DSH_HOME>/pocket/` | **写** `%LOCALAPPDATA%\dsh-pocket\`（非 Windows `~/.dsh-pocket/`，见 `legacyDataDir()`）；**读**先机器位、再兜底 `<统一根>/pocket/`（见 `pairingPinReadPaths()`） |
| cloudflared 懒下载缓存 | 只读写 `<DSH_HOME>/pocket/cloudflared/` | **写** `%LOCALAPPDATA%\dsh-pocket\cloudflared\`（非 Windows `$XDG_CACHE_HOME/dsh-pocket/cloudflared`，见 `preUnificationCacheDir()`）；**只读**沿用统一根与上一代的 `…\dsh-phone-native\cloudflared\`（见 `cloudflaredCacheCandidates()`） |

两条承诺同时成立，靠的正是「写根保持原位、统一根只当读兜底」：

- **隔离性**：设了 `DSH_HOME` ⇒ 读候选链**提前收成单元素**（`pairingPinReadPaths()` 与
  `cloudflaredCacheCandidates()` 都只回隔离那一条），既不读也不写机器位；
  `migrateLegacyCloudflaredCache()` 在 `dshHomeOverridden()` 为真时**整段跳过**——它原本用 `rename`
  搬家，那一步会把真机的缓存搬走。
- **不搬家**：没设时长效密码与隧道缓存留在它们今天所在的位置 ⇒ 已配对设备不掉线，那枚 pinned 件
  （本机实测 **54,893,480 字节**，时点 2026-10-03 04:0x +08:00；复刷=`Get-Item` 那条路径）既不重下也不被移走；
  而曾在隔离根下写过的密码，变量清掉后仍读得到（兜底那一 rung）。

**这就是为什么默认写根不能统一**：统一一次，测试与真机就共用同一枚 cloudflared 缓存目录。本卡实证过一遍——
把默认写根统一到 `~/.dsh/pocket` 之后，本仓自己的 `test/tunnel.test.js` 把一枚 17 字节的假 cloudflared 件
写进了真机 `~/.dsh/pocket/cloudflared/`，而且它排在解析链首位，下一次真隧道真的会用它。

两条规则各自的现值，用同一条命令对照着取（PowerShell 下先临时把 `DSH_HOME` 指到一个假根 = 隔离那一支；
`Remove-Item` 掉它 = 机器默认那一支。这条命令**只解析、不写任何文件**）：

```
$probe = "import('./lib/constants.js').then(async c=>{const p=await import('./lib/pin-store.js');console.log(JSON.stringify({overridden:c.dshHomeOverridden(),unified:c.pocketDataDir(),logDir:(await import('./lib/file-log.js')).defaultLogDir(),pinWrite:p.defaultDataDir(),pinReads:p.pairingPinReadPaths()},null,1))})"

node --input-type=module -e $probe                                    # 未设 DSH_HOME：写根在机器原位，读候选两条
$env:DSH_HOME = Join-Path $env:TEMP 'fake-dsh-home'; node --input-type=module -e $probe   # 设了：全部收成隔离那一条
Remove-Item Env:DSH_HOME
```

隧道那侧的两个解析器是模块私有的（`cloudflaredCacheDir()` / `cloudflaredCacheCandidates()`），所以现值从符号取：

```
node --input-type=module -e "import{readFileSync}from'node:fs';const s=readFileSync('./lib/tunnel.js','utf8');console.log(s.match(/function (cloudflaredCacheDir|cloudflaredCacheCandidates)\(\) \{[\s\S]{0,200}/g).join('\n---\n'))"
```

## 日志（`pocket.log`，现值如实记载）

- 落点见「数据根」那张表：`<DSH_HOME 或 ~/.dsh>/pocket/logs/pocket.log`。行是 JSON（`t`/`level`/`message`），
  写入器 `lib/file-log.js` 的 `createFileLogger()`，**永不抛**（日志失败不许把插件带倒）。
- 轮转是**级联 3 代**（`ROTATIONS = 3`）：超过 `MAX_BYTES`（512KB）就把 `pocket.log`→`.1`→`.2`→`.3`
  逐代下压，最老一代丢弃。
- 驱动轮转的字节数**每行从磁盘重读**（`bytesOnDisk()` 用 `statSync`），不是在 logger 里累加。原因是宿主可以
  同时跑两个进程共享同一个 `pocket.log`：各自累加时双方都以为文件只有自己写的那点大，文件于是越过一切上限
  而无视。
- 每行先过**单行上限** `MAX_LINE_BYTES`（32KB）：超长行截断续写并计 `truncatedLines`，不整行丢弃。
- `rename` 失败**不把计数归零**（记 `rotationFailures`），下一条继续尝试轮转；轮转永久失败时文件涨到
  `MAX_CEILING_BYTES`（= `MAX_BYTES × 4`，即 2MB）封顶，此后**丢行**并计 `droppedLines`——丢行比占满磁盘轻。
- 可观测面：`logger.stats()` → `{bytes, rotationFailures, rotated, droppedLines, truncatedLines,
  writeFailures, lastWriteError}` 七字段（`bytes` 同样是磁盘现值；以 `lib/file-log.js` 的
  `PocketFileLoggerStats` typedef 为准）。
- `droppedLines` 的宿主侧出口**已有，粒度是 dispose 时汇总**：插件收尾时 `reportFileLogHealth()`
  （`lib/index.js`）读 `stats()` 上告一行 `pocket file log degraded: …`（含 droppedLines/truncatedLines/
  writeFailures），写失败另有 warn-once。不是逐条实时告警；要看实时，握着 logger 对象看 `stats()`。
  要改上限/代数/单行截断，改 `lib/file-log.js` 的 `MAX_BYTES`/`MAX_CEILING_BYTES`/`MAX_LINE_BYTES`/`ROTATIONS`。

现取那四个常量（模块私有常量，从符号取，不抄进正文）：

```
node --input-type=module -e "import{readFileSync}from'node:fs';const s=readFileSync('./lib/file-log.js','utf8');console.log(s.match(/const (MAX_BYTES|MAX_CEILING_BYTES|MAX_LINE_BYTES|ROTATIONS) = [^\n]+/g).join('\n'))"
```

## 云隧道（cloudflared quick tunnel）

- 二进制解析链（`lib/tunnel.js resolveCloudflared()`，**顺序即优先级**）：调用方 `binaryPath` →
  `DSH_POCKET_CLOUDFLARED` → `DSH_PHONE_NATIVE_CLOUDFLARED`（legacy）→ `CLOUDFLARED_BIN` →
  `<插件根>/vendor/cloudflared(.exe)` → 裸名 `cloudflared`（PATH；查不到就进懒下载）。
- 运行时**钉一个发布版并校 SHA-256**：`CLOUDFLARED_VERSION`（现值 `2026.8.2`）+ 六平台摘要表
  `tunnel.js ASSETS`。下载件落在上面那张缓存表里的 cloudflared 目录；上一代插件（`dsh-phone-native`）的缓存目录
  是**一次性 `rename` 迁移**过来，而它只在**未设 `DSH_HOME`** 时跑——隔离跑法下旧位置改成**只读复用**，
  不搬（`migrateLegacyCloudflaredCache()` 的那道 `dshHomeOverridden()` 短路）。
- 想把二进制**预置**进仓（省掉首次开隧道时的下载）：`node tools/fetch-cloudflared.mjs`。
  它写出的文件名就是解析链要查的 `vendor/cloudflared(.exe)`（不是发布件原名），版本与摘要都从
  `lib/tunnel.js` 里读，不自己另抄一份，下载后必校摘要、不符即删。先看契约不联网：`--print`。
  `vendor/` 已在 `.gitignore` 内。macOS 的发布件是 `.tgz`，与「裸可执行件」这一契约不符——那条路交给运行时懒下载。
- quick tunnel URL 每次启动都可能变，隧道重建后手机要用新址。

### Named tunnel（token 模式，固定主机名）

- 桌面面板可配 Cloudflare tunnel token + hostname（`GET|POST /desktop/tunnel/config`，经
  `lib/settings-store.js` 原子落盘 `0600`）。两者齐且 hostname 形状合法（`isValidTunnelHostname`）时走
  `cloudflared tunnel run`（token 经 `TUNNEL_TOKEN` 环境变量交给子进程，不进命令行），URL 固定为
  `https://<hostname>`。
- **token 模式下本地转发目标由 Zero Trust 面板的 ingress 决定，不是桥端口**：ingress 必须指向
  `http://127.0.0.1:<桥端口>`（桥端口可能让位 43128 或被 `DSH_MOBILE_PORT` 覆盖，见「端口与绑定」）。
  配置错了隧道照样显示在线、手机全部 502——online 日志里带这句提示（`lib/tunnel.js`）。
- hostname 上限与 QR 容量的推导关系见 `lib/qr-svg.js` 容量常量注释与 `lib/settings-store.js`（配对 URL
  要塞进一枚 QR），现值用可复跑命令取，不在本文硬编。

## 装到 profile（junction 桥接）

```
node tools/install-to-profile.mjs --dry-run     # 只看会写什么
node tools/install-to-profile.mjs               # 写 dependencies + dsh.profile.bundles 两处
node tools/install-to-profile.mjs --install     # 写完后顺带跑 pnpm install
```

脚本先做 preflight（源树四件齐不齐、链接路径与脚本所在树是否同一棵树、profile `package.json` 能否解析），
不合格**一个字节都不写**；写之前先落 `package.json.bak-before-pocket-<yyyymmdd>` 备份，写完回读复核两条目都在。
默认**不**跑 `pnpm install`（登记了却没装成，就是半改态）。之后必须**重启 DeepSeek Harness**——
本版宿主不做新 bundle 热挂载，且 `link:` 是 junction，改源码同样要重启才生效。

## 测试与工具

```
node --test --test-concurrency=1 test/*.test.js   # test/ 套件（真桥 + 假宿主，npm test 同此）
node test-real-webserver.mjs                      # 官方 dsh-host-webserver 真装载集成件（见其头注）
node tools/gen-qr-fixtures.mjs                    # 重生成 test/fixtures/qr-matrices.json（dev-only，需 qrcode 包）
node tools/render-stub.mjs                       # 渲染桩：真实页面资产+桩数据起本地服务（默认 127.0.0.1:4399），浏览器手机视口目验
```

- 根上的 `test-real-webserver.mjs` 是**集成件**：它加载官方 payload 里的 `dsh-host-webserver` 与 `cordis`，
  把本插件按真实 cordis 装载链（`apply()` → `ctx.inject(['connection','webServer'])` → `webServer.register`）
  装上去，验注册形状被官方 `register()` 接受、重复 `(kind,path)` 抛错、插件只占 `/desktop` 与 `/brand-logo`
  两个前缀、dispose 后路由消失、未注册路径仍 404。它**不在 `test/*.test.js` glob 里**（跑它会起真监听），
  所以 `npm test` 不含它；入口是 `npm run test:real-webserver`。它要求官方 payload 的解包件在场，
  路径可用 `DSH_OFFICIAL_MODULES` 覆盖；不在场就 fail-loud 退出并告诉你缺哪个文件。
- **真实宿主/本机可选项走环境门控**：`test/dsh-client-connection-fallback.test.js` 的 asar 同源两条需同时设置 `POCKET_REAL_ASAR`（真实 `app.asar` 文件）与 `POCKET_REAL_PROFILE`（已装 profile 目录）；`test/reconnect-icon.test.js` 的真机图标一条需 `POCKET_REAL_HOST_ICON`。未设置或目标不存在时显式 `t.skip`，默认 `npm test` 只跑合成 asar 与通用断言；设置后仍执行版本同源、逐文件 sha256 等严校验，不放宽。工具侧 `tools/dsh-session-list-window-patch/test/patch.test.mjs` 的真 asar 只读校验同样只认 `POCKET_REAL_ASAR`，该文件不在 `npm test` glob 内，需要时单跑。
- **随包开发/运维工具的宿主路径**：`tools/dsh-client-connection-fallback.mjs` 未显式传 `--asar` / `--host-exe` 时优先读 `DSH_HOST_EXE`，否则回落 `%ProgramFiles%\DeepSeek Harness\DeepSeek Harness.exe`；`tools/dsh-session-list-window-patch/patch-session-list-window.mjs` 与 `register-upgrade-hook.ps1` 未显式传 `--asar` / `-AsarPath` 时优先读 `DSH_APP_ASAR`，否则回落 `%ProgramFiles%\DeepSeek Harness\resources\app.asar`。显式命令行参数仍优先；DSH 装在自定义目录时请设置对应环境变量或传参。
- **源码调试安装工具**：`tools/install-to-profile.mjs` 从脚本自身位置（`import.meta.url`）推导本仓绝对路径并规范化为 `link:<path-to-repo>`（正斜杠），不写死克隆目录；源树缺必需文件或目标 profile 不存在时拒绝写入，写入前自动备份 profile 的 `package.json`。
- 实机 UI 审计（触摸目标/对比度/回流）不在本仓，走工作区 `tmp/phone-e2e/` 那套脚本。
- **发送的可见反馈必须留在第一个 `await` 之前**（2026-10-16 首次发送延迟修复）：`send()` 的同步段先
  清输入框、画乐观气泡、置 `agentRunning`／`sendBusy`，之后才 `await ensureSession()`（草稿态要走
  `session.create` ＋ `applyDraftPending`，最多 3 次额外往返）。**别再把这些搬回 await 之后**——那段窗口
  里屏幕一动不动，用户会以为没发出去再点一次，直接造成重复发送；连点由 `sendBusy` 闩锁挡在入口。
  `const owner=activeSession` 必须捕获在 `ensureSession()` **之后**（草稿态在之前是 `null`，两处会话守卫
  会永远不成立）。回归锁在 `test/pages-send-latency.test.js`（钉顺序，不钉措辞）。
- **模板字符串注释地雷**：`lib/pages.js` 的页面脚本区是一个大模板字符串资产。区内（包括注释里）
  写反引号或 `${` 插值序列会提前终止字面量 → 整资产 SyntaxError、多个测试文件同瞬全红。撞上时
  红名就是方向：先查最近改过的**注释**，不是产品逻辑（R1 卡 apply 期真实踩中一次，现有测试即
  防线——教训入档于此，别再靠当轮自捕）。
- **镜像/变异测试的模块解析前置**：本仓测试解析仓内 `node_modules`（`pngjs` 等，reconnect-icon
  实证）。任何用于变异测试或并行验证的**镜像副本必须放在交付仓树内**（或显式给镜像一个可解析
  的模块根）——镜像放在仓外（如工作区 `tmp/`）时 `require` 解析不到仓内依赖，报的是**假失败**，
  会被误读成产品回归（R2 前身卡 verify 轮为此烧掉一整轮诊断）。
- **渲染桩与线上探针（tools/render-stub.mjs / probe-updatequeue.mjs / red-check.mjs）**：render-stub
  服务 `lib/pages.js` 真实渲染资产+罐头 RPC/SSE 桩数据，起服务后浏览器（手机视口 390×844）目验，免宿主
  重启；桩数据/端口/pendingQuestion 桩态在文件头 CONFIG 对象，换场景改那里。probe-updatequeue 打 live 桥
  实测（产品默认端口 43127；token 从 mobile-sessions.json 读、只进 Cookie 不打印）。**桥无会话 delete 通道：
  每次探针在当前工作区残留一条不可删除的会话**——探针会话标题统一带 `[pocket-probe]` 前缀（实机核验：宿主派生标题剥掉方括号），清理由用户
  在 DSH 主界面按标记词 `pocket-probe` 筛选后手动删除（探针前先向用户披露残留）。red-check 是断言强化的红形态验证器
  （extractFunction 抽真函数+沙盒+回归模拟），可作同类验证的模板。

## 打包与许可

- `package.json files` = `lib/**/*.js`、`client/**/*.js`、`test`、`tools`、`cordis.patch.yml`、`README.md`、
  `LICENSE`、`CHANGELOG.md`。本机装机是 `link:` **junction**，白名单只对发布态（`npm pack`/publish）生效，不影响装机态；
  列全 `test`/`tools` 的意义是：发布件里 `npm test` 与 README 承诺的工具面真能跑。
- 源码调试安装工具 `tools/install-to-profile.mjs` 不排除，随 `tools/` 一起出货；随包的 `test/install-to-profile.test.js` 与 repo-hygiene 会读取/复制它，发布件内可直接运行测试。发布件不含 `.git` 时另有 5 条仓库专用用例显式 skip：4 条前置提交回归基线（提交不在随包历史）与 1 条 git 追踪的 `.md` 卫生检查；仓库检出的完整套件仍执行它们。
- 许可 MIT，正文见 `LICENSE`。
- 版本策略：现值 `0.4.65`。逐版的**对外变化**（修复 / 契约变更 / 已知边界）见根 `CHANGELOG.md`；
  更细的逐笔施工账在 `git log` 与 flow change 卡里。从 `0.2.0` 起本仓维护这份 CHANGELOG，
  README 承诺的是「它存在且跟着版本走」，不承诺它随每一笔提交更新。
- 依赖与兼容口径：运行时 `dependencies` 仍只有 `pngjs ^5.0.0`；`engines.node` 仍为 `^22.19.0 || >=24.0.0`，`engines.dsh` = `^0.3.0-rc.5`（≥0.3.0-rc.5 且 <0.4.0-0）。本版 `engines.dsh` 下沿从 rc.2 抬到 rc.5，其余依赖与 `engines.node` 未改。

## 已知边界

- **「工作步骤展示」的 detailed 档在手机上与 standard 等价（死档，2026-10-08 刀⑤批登记）**：宿主桌面端该设置
  有四档（简洁/标准/详细/完全展开），pocket 继承该设置（`ui-chat` 命名空间 `chat.transcriptView`），但渲染层只有
  `==='compact'`（推理块隐藏）与 `==='verbose'`（默认展开）两类比较——`detailed` 落进默认折叠分支，与 standard
  行为相同，没有桌面端「详细」的中间档语义。维持现状的理由：手机屏幕上三档折叠密度收益有限；若要补齐，
  需定义 detailed 在分段转录上的独立行为（候选：过程段默认开、推理块仍折）。
- PWA：manifest 已挂——`<link rel="manifest">` → `/manifest.json`（配对门禁后可取，`renderManifestJson()`）。
  Service Worker 注册失败时本会话静默停用（sessionStorage 去重、下次访问重试），无用户可见提示。
- 那个「假服务注册」已经删掉了：入口不再向宿主声明这枚 `pocket` 服务（它从来没被 `provide` 过，也没有任何
  消费方），启停改用双臂 `then(onFulfilled, onRejected)` ⇒ **`bridge failed to start` 现在只可能来自 `start()`
  真的被拒**，成功路径不再刷一堆假错误进日志。判据在 `test/index-service.test.js`。
  （这一节以前把它列为「已知边界」，那句话现在已经不成立，故从边界清单里移除。）
- **未修的残留限制**（都在 change `2026-10-02-fix-pocket-audit-remediation` 登记为候选，别读成已解决）：
  - 「绿点 + 冻结」的 degraded 半句已上页面（连接灯三态，见「状态与错误面」一节）；`muxConnected` /
    `devicesConnected` 两字段页面侧仍未读。
  - `droppedLines` 的宿主侧出口已有（dispose 时 `reportFileLogHealth()` 汇总上告，见「日志」一节）；逐条实时告警仍没有。
  - 宿主被**硬杀**时 `process.on('exit')` 不跑 ⇒ cloudflared 子进程可能留孤儿；闭合它需要「本桥 pid sidecar +
    镜像名校验」，**不能按镜像名扫杀**（那会打到别人为别的端口跑的隧道）。
  - 会话级载体 WS 复用没做（本卡选了「退避」那一支）。`_sessionCursors` 现按 `SESSION_CURSOR_MAX`（128）
    LRU 淘汰、读时重插（`capSessionCursors()`）——原先「运行中既不淘汰也不刷新」的陈述已随实现翻转，此处存档。
- **刻意代价（不是缺陷）：进入「一条都还没画出来」的会话会多发一次头页请求**。触发面＝每次进入一个缓冲为空的会话，含全新空会话：页面侧 `fetchOlderPage()` 遇到 `anchorSeq<0` 按「从头拉」处理，发一条**不带 `beforeSeq`** 的 `session.history`（`maxMessages: 30`）去铺第一页；`ensureTranscriptFilled()` 的空转录自举循环因此会先走这一条。**为什么可接受**：这一条请求本身就是空缓冲会话唯一的自举路径，去掉它「加载更多」就没有出口；它拿到的是最新一页，且两道门都不会让它空转——页面侧 `ensureTranscriptFilled()` 用 `count()<=before` 判「没多出消息就停」，桥侧 `LanMobileBridge.forwardRpc` 的 `session.history` 分支在不带 `beforeSeq` 时保留三级阶梯护栏（`pageRequests` 三种形状）。行为锁在 `test/stream-watermark.test.js` 的 `AC-A6 an empty buffer pulls the head page without beforeSeq` 与 `test/transcript-order.test.js` 的头页用例里。
- 一切页面/桥侧改动的上线方式都是「改完 → 用户重启 DSH → 手机上目验」，中途不催重启。
- 通知出站的 wxpusher 通道（2026-10-07 起）**读业务码而非只看 HTTP 200**：WxPusher 的业务错误随 HTTP 200 回在
  body JSON 的 `code`（1000=成功），桥现在解析 body、`code!==1000` 判失败，并把对面的 `msg` 记进桥日志供诊断
  （msg 里若回显了 key 会先打码；key 本身仍只存在于设置文件与出站请求两处）。密钥形态决定端点：`spt.` 前缀
  （个人 SPT，扫码获取，无需建应用）走极简推送 `simple-push` 端点，其余按 `appToken` 走经典 send 端点；`summary`
  出站前截到 100 字。残余边界：仍只发文本（`contentType=1`）、不带 `uid`/`tagIds`/`url`；Server酱/Bark 仍只判
  HTTP 2xx（其业务码语义未接）；「测试」按钮只显示成功/失败两态，对面的 `msg` 要到桥日志（宿主控制台 + 滚动
  文件日志）里看。
