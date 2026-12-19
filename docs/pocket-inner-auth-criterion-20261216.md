# 宿主内层凭据判据（pocket · 2026-12-16）

> **落位时点**：2026-12-17 W4 07:16（本地）。
> **适用仓与 HEAD**：`F:/defws/dsh-pocket-glide` @ `a698ddf6`（main）；宿主包 `D:/DSH/resources/app.asar`。本文所有 `lib/*.js` 行号是 `a698ddf6` 时点读数；`docs/` 内相邻提交不改 `lib/`。
> **版本前提**：`@deepseek-ai/dsh-client-connection@0.3.0-rc.2`（包内 `package.json:4`）；同一 bundle 另有 `@deepseek-ai/dsh-host-authentication-token@0.3.0-rc.2`，`/connect` 换票在它手里（见第三节）。
> **判据来源卡**：`b3cea980` → `58135e3e` → `1a41ea92`；归档卡 `F:/defws/.agents/flow/changes/archive/2026-12-16-fix-pocket-inner-auth-401/`。
> **复核方式**：仓内命令在仓根直接重跑；宿主包在 `app.asar` 内（不是普通目录），`grep` 目标是按 asar 头解包后的 `dsh/node_modules/@deepseek-ai/dsh-client-connection/src`。
> **写域声明**：本卡只新建本文件；`docs/` 既有文件与 `docs/` 之外零改动。
> **相抵声明**：本文原与 `docs/SPEC-ARCHITECTURE.md` 安全模型节「凭据隔离」条相抵；该条已由后续卡 `2026-12-17-fix-docs-inner-credential-spec` 就地更新为本文口径（不再称 `dsh-auth-` cookie / launch token，改述为进程内 `x-dsh-pocket-inner` 配对、由桥自注册 Provider 认回），SPEC 与本文现已一致，以本文为判据正本。

## 一句话判据

宿主不再把内层凭据当「票」发：桥在进程内自造 32 字节 secret，用常量 header `x-dsh-pocket-inner` 随每次回环调用带上，由桥自己在 `connection.authentication` 注册的 Provider 认回（`src/authentication.ts:27-33`）。
内层凭据因此是**桥与宿主进程内的一对配对**，不是可兑换、可缓存、可过期的票据。

## 一、唯一两条入口与「无 authenticatedUrl」的取证链

宿主 `connection` 在**凭据域**只给插件两个可写口：注册一个校验器、造一条 Peer（API 面另有 `rpc.handle`／`fetch.register`／`createSharedFetchHandler`，与凭据无关）。
桥侧对应「自造 header＋注册 Provider」，两头必须成对。

1. **注册口** `connection.authentication.register(provider)`（`src/authentication.ts:27-33`，注册归属调用方 ctx、卸载自动撤销）：`grep -nF 'register(provider' <解包>/…/dsh-client-connection/src/authentication.ts` → `27`。
2. **Peer 口** `connection.createPeer({ principal, interactions })`（`src/rpc-host.ts:124-130`，类型声明 `src/rpc.ts:236`）：`grep -rnF 'createPeer' <解包>/…/dsh-client-connection/src` → 2 行（`rpc-host.ts:124`、`rpc.ts:236`）。
3. **没有第三条「换票」口**：`grep -rcF 'authenticatedUrl' <解包>/…/dsh-client-connection` → `0`（2026-12-17 02:23 本地）；仓内 `grep -rcF 'authenticatedUrl' lib test` → `0`；`grep -nE 'launch|token|authenticatedUrl' lib/inner-auth.js` → 仅 `:12` 一处注释。

桥侧的配对落在三处：`lib/inner-auth.js:28` 定义 `INNER_AUTH_HEADER = 'x-dsh-pocket-inner'`，`:31` 定 `SECRET_BYTES = 32`，`:72` 的 `createInnerAuthProvider` 认这个 header；`lib/index.js:527` 把 `holder.innerAuth.credential` 交给 provider，`:533` 调 `hostCtx.connection.authentication.register(provider)`。

判据：凭据域的两个可写口加一条只读判定链，就是凭据的全部写入面。
`/connect` 换票链在宿主里还在，但它只给桌面客户端发票、不给插件（第三节），所以「第三条 cookie 路」不是没人写，是无票可换。

## 二、四问结论：HTTP 谁覆盖 / WS 谁覆盖 / 失败面 / 为何不再常态 401

**HTTP 面谁覆盖**——宿主 `connection.authentication.authenticate` 按 providers 插入序询问（`src/authentication.ts:41-55`），命中即返回该 Peer；全不收时的拒绝码分三档，见本节「失败面」。
pocket 的 Provider 追加在宿主持有的 Token Provider（`dsh-host-authentication-token/src/index.ts:77`）之后，cookie 请求先由前者认领，只剩 `x-dsh-pocket-inner` 的请求落到 pocket 这一档。
证据：`grep -nF 'this.authentication.authenticate(facts)' <解包>/…/src/rpc-host.ts` → `91`。

**WS 面谁覆盖**——`/api` 前缀 route 带 `auth: 'required'`，到达它的请求（含 upgrade 握手）都先过 `webserver/authorize`，再由同一条 `authenticate` 判定。
握手成功的 Peer 由 `connection.createPeer` 造（`src/rpc-host.ts:124-130`）。
证据：`grep -nF "ctx.on('webserver/authorize'" <解包>/…/src/rpc-host.ts` → `87`；`grep -nF 'createPeer(options' <解包>/…/src/rpc-host.ts` → `124`。

**失败面**——收录分三档：Provider 抛错→503（`src/authentication.ts:52-55` 的 `failed ? 503 : 401`）、来源不可信→403（`src/rpc-host.ts:89`）、其余不收→401。401 只呈现成一条日志行，没有第二种失败形态可读：`harness answered 401 endpoint=<端点> rpcId=<uuid>`。
证据：`grep -m1 -F 'harness answered 401' F:/AgentData/dsh/data/pocket/logs/pocket.log` → `{"t":"2026-12-16T06:07:04.644Z",…"endpoint=session/list"…}`。

**为何不再常态 401**——旧链「先换票、再带票、票过期再换」有三个必然失效点：兑换失败、缓存过期、TTL 计时。
新链把这三个点整体删掉，只留「一直带同一张证」：secret 进程内生成一次（`lib/inner-auth.js:47`），比对走定长 `timingSafeEqual`（`:86`），没有兑换、没有缓存、没有 TTL。
这只说明**机制上不再有「票过期」这一态**，不等于日志里的 401 计数已经收敛；收敛与否待宿主重启后验证，见第六节。

## 三、历史演进：两张 2026-12-16 卡

| 结论 | 被推翻点 | 证据 |
|---|---|---|
| `b3cea980`：用宿主 Token v2 的 `/connect` 换 `dsh-auth-*` cookie，桥缓存 cookie 并在 401 时重兑换 | 宿主 `connection` 已无 `authenticatedUrl`（`58135e3e` 提交说明原文写「全树 grep 零命中」，实测该口径要收窄：`dsh-client-connection` 包内 0，全安装树 6 处、均不属该包），换票入口对插件不再存在；路由还在，票不发插件 | commit `b3cea980`；`58135e3e` 提交说明「installed 宿主 0.3.0-rc.1/rc.2 的 connection 已无 `authenticatedUrl`」 |
| `58135e3e`：桥自造常量 header＋在宿主注册 `AuthenticationProvider` 认回自己，删除 cookie/TTL 整链 | 注册取法写成 `hostCtx['connection.authentication']`，cordis 把点号名当服务名查、抛 `cannot get property without inject`，provider 一次没注册上、现网仍旧全量 401；`1a41ea92` 改成服务对象上的字段直读 | commit `58135e3e`、`1a41ea92` |

为什么不会再有第三条 cookie 路：宿主侧仍在 `/connect` 上给**桌面客户端**发票（`dsh-host-authentication-token/src/index.ts:107-124`，anonymous 路由＋launch token 校验），但发票口是 `auth.authorizeConnect`，不在 `connection` 服务上——插件既拿不到 launch token，也没有 `authenticatedUrl`。

要复活 cookie 路，必须宿主先把 launch token 重新暴露给插件（第六节触发清单第 ① 条）。

## 四、生命周期判据：Provider 的 disposer 与 withdraw

| 行为 | 代码锚（现盘 `a698ddf6`） | 不变量 |
|---|---|---|
| 幂等注册 | `lib/index.js:518` `if (holder.registeredAuthCtx === hostCtx) return` | 同一个 hostCtx 只注册一次；re-provide 换了 ctx 才重注册，且重注册前先撤旧（`:522`） |
| disposer 归 holder 独占持有 | `:533` `const dispose = hostCtx.connection.authentication.register(provider)`、`:536` `holder.registeredAuthDispose = dispose` | 认证 disposer 不进 `disposeRoutes`（`grep -nF 'push(dispose'` 零命中）；唯一撤回点是 `:349` 的 `withdrawInnerCredential(holder, nextHostCtx)` |
| re-provide 到同一 webServer／同一 listener | 早退分支 `:464` 内 `:468` `withdrawInnerCredential(holder, hostCtx)`；注册前 `:522` 再撤一次 | 旧 Provider 先撤再挂，不驻留到收尾；`nextHostCtx` 与已注册 ctx 相等时不动（`:350` 的守卫） |
| 两面各自早退 | 路由面 `:464`（换 server 时 `:472` 整表 splice、`:485` route push）；认证面 `:518` | 两面各自幂等：路由随 `webServer` 换对象整表换，凭据随 `hostCtx` 换对象单点撤 |
| 收尾清空 | `:558` `scheduleBridgeTeardown`、`:565` `withdrawInnerCredential(holder)`、`:567` 的 `disposeRoutes.splice(0)` | 凭据先撤、路由后撤；按 `holder.generation` 判定不误杀新代 |
| Provider 本体 | `lib/inner-auth.js:72`、`:86`、`:47` | 只认自家 header、只造一个 owner Peer、全分支 try/catch 返回 `undefined` |
| withdraw 边界 | `src/authentication.ts:27-33` | 宿主 `register` 返回的 disposer 即 withdraw；注册随调用方 ctx 卸载而撤销 |

边界一句话：Provider 只判「这个 header 是不是我的」，不判请求来源是否可信（`isTrustedRequest` 在 `src/rpc-host.ts:133-136`，pocket 一字不碰），也不承担 Peer 生命周期以外的职责。

表内行号都是现盘 `a698ddf6` 重跑核过的读数（2026-12-17 07:16 本地实跑，均 ≥1 命中）：`grep -nF 'function withdrawInnerCredential' lib/index.js` → `349`；`grep -nF 'holder.registeredWebServer === hostCtx.webServer' lib/index.js` → `464`；`grep -nF 'holder.registeredAuthCtx === hostCtx' lib/index.js` → `518`；`grep -nF 'authentication.register(provider)' lib/index.js` → `533`；`grep -nF 'holder.registeredAuthDispose = dispose' lib/index.js` → `536`；`grep -nF 'function scheduleBridgeTeardown' lib/index.js` → `558`；`grep -nF 'push(dispose' lib/index.js` → 0 命中；`grep -nF 'disposeRoutes' lib/index.js` → 6 行（`241`／`320`／`:338` 注释／`472`／`485`／`567`）；`grep -nF 'export function createInnerAuthProvider' lib/inner-auth.js` → `72`；`grep -nF "INNER_AUTH_HEADER = 'x-dsh-pocket-inner'" lib/inner-auth.js` → `28`。

**机制演进（时点）**：`afb1eb9d` 及以前，认证 disposer 走 `holder.disposeRoutes.push(dispose)`，与 route disposer 同住一张表、由 teardown 的 splice 一并撤；`e63ccef1`（2026-12-17 06:21，兄弟卡 `2026-12-16-fix-pocket-inner-auth-disposer-withdraw`，merge `a698ddf6`）改为 holder 独占持有 + 单一 `withdrawInnerCredential` 调用点。**为什么**（`lib/index.js:338-342` 注释原意）：同 `webServer` 的 re-provide 会在 `ensureBridge` 早退，若旧 disposer 只是被追加进表，旧 Provider 会一直服务旧 ctx 到收尾；`webServer` 换对象时整表 splice，而 registry 的 disposer 没有幂等契约 ⇒ 它只能有一个调用点。两条入口因而都补了撤回：早退分支先撤再返回（`:468`）、注册前再撤一次（`:522`），所以「换 ctx 不换 listener」这条路径不会留下服务旧 ctx 的 Provider。

## 五、已知不确定性 I1：WS upgrade 分支未实测

WS 侧判定链已按 `app.asar` 解包静态取证，「WS 侧与 HTTP 侧共用同一条 `authorize → authenticate` 判定」有盘上代码为本，不是推理所得：`@deepseek-ai/dsh-host-webserver/src/index.ts:690-743`（`:705` 按 pathname 取 upgrades、`:719-722` `this.authorize(...route.auth)`、`:730-733` 把 `admission.peer` 传给 `webserver/upgrade`）、同文件 `:784-790` `bail('webserver/authorize')`、`@deepseek-ai/dsh-api-gateway/src/index.ts:280-281` mux route `auth: 'required'`、`dsh-client-connection/src/rpc-host.ts:87-95` authorize→authenticate。asar 是可静态读的明文归档（解包法见头注「复核方式」），本轮仍未做的是**运行时 upgrade 握手实测**。

缺的用例只有一个：宿主断线重连后 401 是否复发。

重估条件：宿主重启后首个 24 小时内，带时点的整文件计数归零、mux 不再 30 s 周期掉线，则 I1 降级为背景；若重启后仍非零，I1 升级为「必须实测 upgrade 分支」的阻塞项。

## 六、依赖前提与重估触发

全部结论建立在宿主 `@deepseek-ai/dsh-client-connection@0.3.0-rc.2` 同时提供 `connection.authentication.register` 与 `connection.createPeer` 之上。
`ensureInnerCredential` 用 `try/catch` 兜底（捕获后 warn `inner credential not registered`），provider 本体也是全分支 `try/catch`（`lib/inner-auth.js:82-92`）：符号缺失时降级为「401 自愈、不崩」，宿主换代只丢功能，不会打挂启动。

触发重估的情形（任一条成立即重写本文对应段落）：

1. 宿主把 launch token 重新暴露给插件，或新增可兑换成员。
2. `register` 签名变化（现签名 `src/authentication.ts:27`）。
3. `createPeer` 选项变化（现 `{ principal, interactions }`，`src/rpc-host.ts:124-127`）。
4. provider 询问顺序语义变化（现按插入序、命中即返回，`src/authentication.ts:44-54`）。
5. pocket 侧 header 名或 secret 长度变化（`lib/inner-auth.js:28`、`:31`）。

读数口径：`grep -cF 'harness answered 401'` 是**整文件累计**，同一文件里改前与改后的行共存，不可跨时点直接相减。
引用必须带采集时点，并用按小时切分核对：

```bash
grep -F 'harness answered 401' F:/AgentData/dsh/data/pocket/logs/pocket.log \
  | cut -d'"' -f4 | cut -c1-13 | sort | uniq -c
```

本卡时点读数（2026-12-17 02:40 本地）：整文件 `291` 条，13 个整点桶（06 时 51／10 时 24／14 时 68／18 时 7 等），末条 `2026-12-16T18:35:08.533Z`，改前基线 64。
日志仍在增长、末条早于采集时点 ⇒ 宿主未重启、跑的仍是旧代码，故 **401 归零 NOT VERIFIED（restart-gated）**；重启后按 T0 切片复测，脚本见归档卡 `verification-report.md` 的 M1 条。
