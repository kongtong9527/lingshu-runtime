# 插件运行时（runtime）开发准则

灵枢的 **Node 发行端**（`node:vm` 沙箱 + `lingshu` CLI）。本文件是 **runtime 宿主侧** 的红线索引：每条只留「禁止/必须 + 症状」，全文进 `runtime/docs/`（分层与预算见内部设计记录）。

> 插件侧约定见 `../lingshu-skills/lingshu-plugin-dev/SKILL.md`；DevConsole 侧见 `../devconsole/AGENTS.md`；职责划分见 `../docs/agents/plugin-host-boundary.md`。runtime 无法满足调试需求时，按根 `AGENTS.md` 直接优化 runtime。

## 文档索引
| 主题 | 文档 |
| --- | --- |
| 契约门 0–5 / 字段集合 / `$lib` 签名 / 语料 / 入口 / 清单 | `../contracts/README.md`、`../scripts/contract-gates/run.mjs` |
| CLI 动作 / 七入口 / listings·explore·tags 验证 | `docs/actions.md` |
| 沙箱 `$lib` 注入 / cookie jar / `$lib.ui` / 屏蔽能力 | `docs/program-api.md` |
| 账号登录 / 验证码 / 通用写侧调用 | `docs/account.md` |
| fixture 两形态 / `index.json` routes / 副作用 | `docs/fixture-modes.md` |
| 二进制 HTTP 与 gzip | `docs/binary-http.md` |
| 存储语义与容量 | `docs/storage.md` |
| 挑战识别下沉宿主 | `docs/challenge-stub-message.md` |

## 契约门（改卡片 DSL / `$lib` 前必读）
- **门 0–5 用 `npm run contract:check` 跑**（先 `npm run -w runtime build`）；母仓 CI 设 `CONTRACT_REQUIRE_ALL=1`，缺腿即红。
- **门 1 字段集合**：schema ↔ `src/types.ts` ↔ `ios/**/CardModels.swift` **逐容器字段集相等**（含必填集合、`CardNode.CodingKeys` 并集）；加/删卡片字段必须同时改三处 + 语料，**skill `references/card-dsl.md` 仍需人工同步**（示例见 pill 节）。这条取代原根 `AGENTS.md` 中 schema/types/iOS 三处的人工互锁；卡片校验出口统一走 `src/lib.ts` 的 `validateCardDSL`/`shouldFallbackCard`/`CARD_LIMITS`（未知 root 整卡回退，未知子节点跳过）。
- **门 2 `$lib` 签名**：`contracts/lib-api.json` ↔ 真跑 `createSandbox()` 反射 ↔ iOS 桥静态抽取 ↔ `lib-api.md`；实现里**禁止给可选参数写 JS 默认值**（`options = {}` 会让 `fn.length` 截断）。
- **门 3 conformance**：`contracts/conformance/*.json` 同时喂 schema 与 `validateCardDSL`；schema 声明的字段必须被语料真实用到。补 counts 用 `node scripts/contract-gates/conformance.mjs --record`（CI 不得带）。
- **门 4 页面入口 / 门 5 插件清单**：七入口首参必须 `entry`（旧 context 类型已删）；`manifest.json` 由 `lingshu manifest --write` 从插件头生成，禁两边手写。
- **契约版本 ≠ 包版本（勿互锁）**：`contractVersion` 只随宿主↔插件接口变更递增，包版本随发布递增，iOS 常量与契约版本恒等；改注入面必须显式决定（递增契约版本，或 `--record-surface-hash`）——混用 = 宿主宣称还未实现的注入面。

## 运行时 API（`$lib`）
`createSandbox(options)` 在 `src/sandbox.ts` 构建 `$lib` 并注入沙箱全局：

| API | 工厂 | 说明 |
|---|---|---|
| `$lib.http` | `src/runtime/http.ts` | get/post/del + cookie jar + 二进制（`responseType:'base64'`） |
| `$lib.zlib` | `src/runtime/zlib.ts` | gzipBase64/gunzipBase64 字符串通道 |
| `$lib.storage` | `src/runtime/storage.ts` | 文件持久 KV（每次 set 重写整份，见 `docs/storage.md`） |
| `$lib.settings` | `src/runtime/settings.ts` | 按 run 注入、只读 |
| `$lib.util` | `src/runtime/util.ts` | randomUUID/randomInt/randomDouble |
| `$lib.ui` | `src/runtime/ui.ts` | 插件直问用户 |
| `$lib.browser` | `src/runtime/browser.ts` | 抓取存根：无浏览器恒抛 CHALLENGE |
| 第三方库 | `src/lib-loader.ts` | CryptoJS/cheerio/dayjs/iconv-lite 等 |

- **登录必须传共享 cookie jar**：`RunOptions.cookieStore → buildSandbox → createSandbox({cookieStore}) → createHttpAPI(onRequest, cookieStore)`；类型与隔离见 `docs/program-api.md`。
- **`$lib.http.post` body**：字符串原样透传、`Uint8Array` 按字节发、对象 `JSON.stringify`；二进制响应加 `responseType:'base64'`；**每次 `$lib.storage.set` 重写整份 JSON**，只存小结果，禁塞整页 HTML/二进制。
- **危险能力显式屏蔽**：`require`/`process`/`Buffer`/定时器类置 `undefined`；异步暂停只允许经宿主回调的 `$lib.http`/`$lib.ui`（判定与理由见 `docs/program-api.md`）。
- **HTTP 挑战与二进制**：挑战识别下沉宿主（`$lib.http.get` 命中共享表即抛 `CHALLENGE`；插件侧浏览器重抓已退役）；二进制走显式通道（发 `Uint8Array`/`$lib.Buffer`、收 `responseType:'base64'`、gzip 走 `$lib.zlib`），禁文本通道传字节。

## CLI 动作
- `executeRun` 按 `VALID_ACTIONS` 派发到插件方法；新增动作三处同步：集合 + 错误文案 + 分派分支。动作清单与参数见 `docs/actions.md`（含 `detail-segments`）。
- **七个入口恒传对象**（`fetchList`/`search`/`getExplore`/`getTags`/`fetchDetail`/`fetchReadingPage`/`fetchPlayUrl`）：`fetchList`/`search`/`getExplore`/`getTags` 无参也传 `{}`，插件永不面对 `undefined`/裸字符串；`list`/`search` 的 `page` 恒 ≥ 1，搜索词在 `entry.query`；`fetchDetail`/`fetchReadingPage`/`fetchPlayUrl` 至少带 `entry.url`，缺 target 由宿主报错。
- `list` 支持 `--url`（页面通道）、`--channel`、`--entry`（入口补丁）；`listings` 递归验证导航树，explore 叶子走 `getExplore`、tags 叶子走 `getTags`。
- **fixture 两形态**：文件 = 整份快照；目录 = `index.json` routes 按 URL/请求头匹配，未命中显式报错；多跳动作必须用目录形态。**L3 在线如实抛 `CHALLENGE`**：CLI 保持纯 Node，禁加 `--browser`/headless sidecar（详见 `docs/fixture-modes.md`）。

## 写侧交互
- **字段 schema（pre-run）**：`getAccountSchema()` 声明 `loginFields`/`cookieFields`，宿主渲染表单，值经 `login(inputs)` 回传。
- **`login` / `captcha`**：`captcha` 现取图，两次 run 共用宿主 jar，验证码中间态落 `$lib.storage`。
- **`me`/`logout`/`invoke`**：`invoke` 通用直调（方法名取 target，参数取 `--params`）；插件未导出即报「插件不支持 `<name>`」；未登录错误含 `loginRequired`（详见 `docs/account.md`）。
- **`$lib.ui`**：窄口径 `showInputDialog`/`confirm`/`showMessage`/`launchUrl`；无 `onUiRequest` 时前者清晰报错、后者静默 no-op。

## 测试
- `src/__tests__/` 用 vitest；合成插件必须带 `// ==Plugin== ... // ==EndPlugin==` 元数据头；**vitest 不做类型检查**，契约联合类型/可选字段必须显式收窄（`npm run -w devconsole typecheck` 会先构建 runtime）。
