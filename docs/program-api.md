# 编程式 API 入口（`runtime/src/lib.ts`）

`lib.ts` 是 runtime 对 **Node 宿主**的公开面（DevConsole BFF、测试脚本经它拿运行时能力与契约类型）；CLI 入口 `src/index.ts` 不经它，两者互不影响。`package.json` 的 `exports` 暴露**两个**出口：

```json
"exports": {
  ".":          { "types": "./dist/lib.d.ts",      "default": "./dist/lib.js" },
  "./card-dsl": { "types": "./dist/card-dsl.d.ts", "default": "./dist/card-dsl.js" }
}
```

## 两个出口：Node 宿主面 vs **浏览器安全面**（2026-10 补）

**包根是 Node 宿主入口，浏览器里不能用**：`dist/lib.js` 会带进 `commands/run.js` → `plugin-loader.js`
→ `runtime/storage.js` 等 Node-only 模块（`node:fs` / `node:url` / `node:vm`）。浏览器打包器
（Vite/rollup）遇到这些只会把它们 externalize 成 `__vite-browser-external`，然后在**生产构建**里报

```
"fileURLToPath" is not exported by "__vite-browser-external", imported by "…/@lingshu/runtime/dist/runtime/storage.js"
```

> 上面这行报错**逐字保留**：它是搜索键，改了后人就搜不到这条错误了。（当时的包名还是 `@lingshu/runtime`，
> 2026-10 才去掉 scope 改成 `lingshu-runtime`——原因见内部设计记录（补记）。）

而 `vite dev`（esbuild）能容忍 → **开发期一切正常、`vite build` 整包失败**。

**纯逻辑的契约代码一律走 `lingshu-runtime/card-dsl` 子路径**（`dist/card-dsl.js` 只 import 类型，
编译期擦除，零 Node 依赖）：`validateCardDSL` / `shouldFallbackCard` / `CARD_LIMITS`。

- **值 import 必须挑出口**：浏览器侧写 `import { shouldFallbackCard } from 'lingshu-runtime/card-dsl'`；
  Node 侧（BFF/测试）从包根拿什么都行。
- **类型 import 无所谓**（`import type { … } from 'lingshu-runtime'` 编译期擦除）。
- **新增浏览器可用的纯逻辑时，一并加子路径出口**，别让消费方被迫从包根 import。

> 2026-10 实测（这条是被公开仓 CI 抓出来的）：母仓 CI 只跑 devconsole 的 `typecheck` + `test`，
> 两者都走 esbuild、不做打包 ⇒ **`vite build` 从来没被覆盖**，包根 import 让生产构建一直是红的。
> 现在母仓 CI 也跑 `npm run -w devconsole build`（公开仓 CI 本来就跑 `npm run build`）。

## 出口政策

```ts
// 值：逐个具名导出（不 export *，避免内部实现意外成为 API）
export { executeRun, findPluginFile, resolvePluginDir } from './commands/run.js'
export { loadPlugin } from './plugin-loader.js'
export { parsePluginMeta } from './types.js'
export { isChallengeResponse as isChallengeProbe, /* … */ } from './runtime/challenge.js'
// 类型：全量转发契约（types.ts 是所有宿主的类型来源）
export type * from './types.js'
```

**契约类型一律 `export type * from './types.js'`，勿回退成手工白名单**：白名单会随 `types.ts` 增字段而漂移，且漂移只在消费方 `tsc` 时报 TS2305——vitest 不做类型检查，单测照样全绿。

2026-10 实测：`lib.ts` 的白名单漏列 `CategoryFilterDisplay` / `TagContext`（该类型已于 并入 `PageEntry`）/ `TagResult`，DevConsole 的 `src/types.ts` 里这 3 个类型名转发不到（TS2305），而 `npm run -w devconsole test` 227 条一直是绿的。改为全量转发后零下游改动即修复（未暴露任何新错误，说明当初只是漏列、不是有意收窄）。

`types.ts` 内所有导出都是公开契约（含 `CardNode` / `CardDSL` 等卡片类型），没有仅供内部使用的类型；**新增契约类型只改 `types.ts`，本文件不需要动**。

## 消费面是 dist：改了 `src` 必须 build

`exports` 指向 `dist`，因此有两条硬约束：

- **改 `runtime/src/**` 后不 build，消费方拿到的是陈旧契约**：新增字段不报错、删掉的字段假报错、类型描述与运行时行为不一致（DevConsole 的 BFF 运行时同样走 `dist/lib.js`，不只是类型问题）。iOS 侧的同类陷阱见 `ios/docs/simulator-debugging.md`。
- **DevConsole 的 `typecheck` / `build` 已内置重建**：`npm run -w devconsole typecheck` 的第一步是 `cd ../runtime && npm run build`（`build:runtime`），所以它不会对着陈旧 `dist` 撒谎；只有手工跑 `npx tsc --noEmit` 才需要自己先 `npm run -w runtime build`。

验证顺序（离线）：

```bash
npm run -w runtime build          # 或直接跑下面一条，它会自己构建
npm run -w devconsole typecheck     # 先重建 runtime → 前端 + BFF 类型检查
```

## 沙箱注入面（`$lib` 与屏蔽能力）

`createSandbox(options)` 在 `src/sandbox.ts` 构建 `$lib` 并注入沙箱全局；各 API 工厂：

| API | 工厂 | 说明 |
|---|---|---|
| `$lib.http` | `src/runtime/http.ts` | get/post/del + cookie jar（setCookies/getCookies/deleteCookies）+ 二进制（post 发字节 + `responseType:'base64'`） |
| `$lib.zlib` | `src/runtime/zlib.ts` | gzipBase64/gunzipBase64 字符串通道 |
| `$lib.storage` | `src/runtime/storage.ts` | 文件持久 KV（每次 `set` 重写整份文件，详见 `storage.md`） |
| `$lib.settings` | `src/runtime/settings.ts` | 用户偏好（按 run 注入、只读） |
| `$lib.util` | `src/runtime/util.ts` | randomUUID/randomInt/randomDouble |
| `$lib.ui` | `src/runtime/ui.ts` | 插件直问用户 |
| `$lib.browser` | `src/runtime/browser.ts` | 列表/详情浏览器抓取存根：无浏览器恒抛 CHALLENGE |
| 第三方库 | `src/lib-loader.ts` | CryptoJS/cheerio/dayjs/iconv-lite 等 |

**危险能力显式屏蔽**：`require`/`process`/`Buffer`/`setTimeout`/`setInterval`/`setImmediate` 等置 `undefined`。其中**定时器类**刻意禁用——引入时间相关的隐式行为、破坏可重放性、且无对应宿主语义。但「异步暂停」本身不禁：`$lib.http`（暂停等网络）与 `$lib.ui`（暂停等人类）都是合法的、可录放的异步原语（经 `onRequest`/`onUiRequest` 由宿主提供结果，fixture 可回放）。二者同构——确定性来自「外部输入被记录、可重放」，而非「无暂停」。新增异步能力前判它属于哪类：定时器/隐式时间 → 禁；显式暂停等外部系统、经宿主回调拿结果 → 许。

## cookie jar 跨 run 共享

`createHttpAPI(onRequest?, sharedStore?)` 的 cookie jar 默认 per-run 短命（随 sandbox 销毁）。**登录场景必须传共享 jar**：登录 run 写入的 session cookie，后续读取 run 才能带上，否则「登录后读取」不成立。

- 类型：`CookieJar = Map<string, Map<string, SimpleCookie>>`（domain → name → cookie），导出自 `src/runtime/http.ts`。
- 透传链：`RunOptions.cookieStore` → `buildSandbox` → `createSandbox({ cookieStore })` → `createHttpAPI(onRequest, cookieStore)`。
- 宿主（如 DevConsole `plugin-service.ts`）持模块级共享 jar 注入每次 run。CLI 每次 run 是独立进程，跨进程不共享（进程内足够）。
- 隔离：按域隔离，多源同域才会串。如需按插件隔离，需让 http 层感知插件 id（当前未做，debug 场景可接受）。

## `$lib.http.post` body 约定

`post(url, data?, options?)`：`data` 为**字符串时原样透传**（用于 `application/x-www-form-urlencoded` 等已编码体）；为 `Uint8Array`/`$lib.Buffer` 时按字节原样发出（加密接口的二进制体）；为对象时 `JSON.stringify`。写侧动作（登录等）发表单：传字符串 body + `options.contentType: 'application/x-www-form-urlencoded'`。收二进制响应加 `options.responseType: 'base64'`。改此约定前确认不破坏既有对象型 post 调用。

## `$lib.ui` 注入

`createUiAPI(onUiRequest?)` 的透传链：`RunOptions.onUiRequest` → `buildSandbox` → `createSandbox({ onUiRequest })` → `createUiAPI(onUiRequest)`。

- **与 `$lib.http` 同构**：都是「暂停 run、等外部系统返回」的异步原语（http 等网络、ui 等人类）；确定性来自「外部输入被记录、可回放」（fixture），而非「无暂停」。
- **headless 行为（无 `onUiRequest`）**：`showInputDialog`/`confirm` 清晰报错（headed 原语要求人类，不静默降级——降级会把验证码吞成空串、藏起 bug）；`showMessage`/`launchUrl` 静默 no-op（非关键副作用）。
- **`executeRun` 透明**：run 仍是「调一个方法→拿结果」，方法内部 `await $lib.ui.*` 对 executeRun 透明，无需新动作；`login` 等写侧方法可直接在中途 `await $lib.ui.showInputDialog()`。
- **DevConsole 桥接**：前端渲染对话框/输入框/toast，收齐人类输入后 resolve；SSE 通道与 `flushHeaders()` 约束见 `../../devconsole/docs/interaction.md`。
