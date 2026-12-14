---
name: lingshu-plugin-dev
description: 为灵枢(Lingshu)开发/调试数据源插件(.plugin.js)：实测目标站(HTML/JSON API/SSR/SPA)、实现 fetchList/fetchDetail 等导出、用 $lib 受控能力解析、用 lingshu CLI + 离线 fixture 验证。当用户说「支持某个网站」「新增内容源」「写个插件」「抓一下这个站」，或插件报错、列表返回空、详情恒报不存在、封面不显示、详情画廊缺失，或要补分类/搜索/阅读页/目录页/播放解析/账号登录/设置项/写侧动作/卡片 DSL/探索页/标签索引/详情延迟段，或处理站群多域名、图片加密、直播源、插件分发 manifest 时使用。不适用于宿主侧（DevConsole/iOS 渲染、HLS 播放链路）与插件仓审核政策本身。
---

# 灵枢插件开发

给一个站点，产出一个单文件 `.plugin.js` + `_fixtures/<id>/` + 可复跑的验证命令。

## 何时用 / 不用

- **适用**：给灵枢接新内容源；修插件的列表/详情/阅读/播放/筛选/搜索/账号问题；把站点适配成 `.plugin.js`。
- **不适用**：宿主侧（DevConsole/iOS 渲染、HLS 播放链路、runtime 沙箱）→ 对应 `AGENTS.md` / `docs/`；插件仓发布审核 → `CONTENT-POLICY.md`。
- **输入**：站点 URL 或现有插件 + 报错。**输出**：插件文件 + 离线 fixture + 通过的 `lingshu run` 命令。

## 快速开始

```bash
npm i -g lingshu-runtime          # 全局 CLI
lingshu skill install              # 装本 skill（已装可跳过）
cd <任意空目录>
lingshu init <plugin-id>           # 生成 <id>.plugin.js + _fixtures/<id>/
```

1. 填 `// ==Plugin==` 元数据头（`sourceUrl` 填站点公开地址；`description` 写站点与内容的总体介绍、不写实现；`tags` 默认使用中文，详见 [`manifest.md`](references/manifest.md)）。
2. 实现 `fetchList(entry)` → `ListResult` 与 `fetchDetail(entry)` → `ArticleDetail`；需要分类/搜索/阅读/播放时再补可选导出。
3. 用 fixture 离线跑通，再打在线回归：

```bash
lingshu run <id> list   --dir . --fixture _fixtures/<id>/list.html
lingshu run <id> detail "https://example.com/post/1" --dir . --fixture _fixtures/<id>/detail.json
```

七个入口都只收一个 `PageEntry`：**读 `entry.url`，其余字段都可缺；缺失只能降级、不许抛错**（列表侧连 `url` 也可缺 = 站点默认页）。

## 阶段 1：分析站点

> 浏览器实测用 frx-director MCP。开始前 `frx_status` 确认 `bridgeConnected=true` 且 `ready=true`，再 `agent_tools` 确认工具目录可用；工具名/参数以实时 README + `agent_tools` 为准，本文件不写死。桥断/`frx_env_open` 速死按 [`references/browser-startup.md`](references/browser-startup.md) 恢复。直驱不需要 worker Key；签名逆向委派 worker。

1. **先开捕获再导航**：`net_capture start`（含 body）→ `page_navigate` → `net_list` / `net_get`。xhr/fetch 里直接含列表/详情字段 → JSON API 路径；全是埋点统计 → HTML/SSR 路径。
2. **采 fixture**：JSON 存 `list.json` / `detail.json`；HTML 存 `list.html` / `detail.html`。落到当前插件目录的 `_fixtures/<id>/`。
3. **详情页**：从列表取一个 `ListItem.url` 重走 1-2；顺带判定是否有画廊/预览网格（作品页缩略图、截图墙、剧照集）——有则产出 `gallery`（**全量**，只渲染部分时同源补全；有阅读通道用缩略图，无则原图链；放在章节上方）。
4. **阅读页/播放页**（可选）：章节页看 `img`/`amp-img`/`a[href]`；播放页看 `player_aaaa` / iframe / 真实 m3u8，记录 `fetchPlayUrl` 要复刻的链路（含签名/加密）。
5. **分类/目录页**（可选）：分类页看筛选控件与 URL 参数，确认 `type`（select/check/text/sort）与多选/排除是否真被站点支持；目录页看页签与页级筛选。产物 `categories.html` / `listings` fixture。每个 `category` 必须经 `fetchList` 跑通；能给出真实页面地址的目录页必须写 `url`（iOS「网站原页」），只有 `category` 的补 `origin`；`explore` 的 `url` 是标识不是地址，原页用显式 `origin`。
6. **站群**（一份代码多域名）：先从共享 bundle 提取域名清单，再用「浏览器渲染 id vs Node 换值复测」定站点身份，用**同一 type 的频道列表**划内容池（别用首页推荐位）。详见 [`references/website-analysis.md`](references/website-analysis.md) §6。

```bash
# fixture 采集完成后，先跑通再写业务
lingshu run <id> list --dir . --fixture _fixtures/<id>/list.html
```

## 阶段 2：写插件

### 入口

| 入口 | 何时调用 | 返回 |
|---|---|---|
| `fetchList(entry)` | 列表 / 目录 / 频道 | `ListResult` |
| `search(entry)` | 搜索（词在 `entry.query`） | `ListResult` |
| `getExplore(entry)` | 探索页 | `ExploreFeed` 或 `ExploreResult` |
| `getTags(entry)` | 标签索引 | `TagGroup[]` 或 `{groups, pagination}` |
| `fetchDetail(entry)` | 详情 | `ArticleDetail` |
| `fetchReadingPage(entry)` | 阅读页 | `ReadingPage` |
| `fetchPlayUrl(entry)` | 播放解析 | `{url, referer?, platform?}` |

可选导出：`getCategories` / `getListings` / `getSettingsSchema` + `runSettingAction` / `getAccountSchema` + `getAccountCaptcha` + `login` + `logout` + `getMe` / `fetchDetailSegments` / 卡片直调的写侧方法。

### 最小契约

- `fetchList` 回 `{ items, pagination? }`；分页在 `pagination` 声明 `strategy:'page'|'cursor'`。列表过滤状态回 `ListResult.filters`（与 `Listing.filters` 同型），别把页面私有的选项写成全局常量。
- 目录树站（专辑/内容页同 URL）用 `ListResult.redirect` 同栈位替换详情，**必须同时给 `items`**（旧宿主只认它）。
- 详情画廊、推荐、章节、剧集、标签都走 `blocks`；块顺序、字段和可点对象见 [`references/data-model.md`](references/data-model.md)。
- 需要用户偏好（线路/清晰度/开关）或按钮动作时实现 `getSettingsSchema()`；值由宿主按 run 注入 `$lib.settings`（只读、不持久）。
- 账号/写侧：`getAccountSchema` + `login`（图形验证码走 `captcha` 协议）；写侧用 `getMe` + `invoke`，卡片用 `{action:'invoke', call:{function, params}}`。reCAPTCHA/hCaptcha 需浏览器执行 JS → 改 Cookie 登录。

### 契约红线

- **插件头 `description` 是对插件与网站的总体描述**：一句话面向用户说明站点与内容；**禁止出现插件开发或代码相关内容**（抓取方式、接口/加密、入口实现、播放链路等，如「走 JSON API」「AES 解密」「直链 m3u8」）。
- **封面缺失用站点自带占位图**，别留空也别自造；空 URL 在 iOS 是常驻 spinner。
- **列表要「看见」时间/数量必须进角标**：`publishTime` / `metadata.itemCount` 只是数据字段，宿主瀑布流不渲染。
- **阅读页 `pages` 取原图链**，不是 `img` 缩略图；取错不报错、只是投糊图。`gallery` 同规矩：无阅读通道时必须给原图链。
- **播放路由三支路**：懒解析型（`video` 无 `url` + `target.play`，`fetchPlayUrl` 多跳）/ 直嵌型（m3u8 在详情 JSON，`fetchDetail` 直出、无需 `fetchPlayUrl`）/ 入口页型（页面 URL 绝不能当 `video.url`）。
- **「线路」不是清晰度**：多 URL 型显式声明 `qualities`；master playlist（含 `#EXT-X-STREAM-INF`）零声明，宿主自动渲染。`fetchPlayUrl` 内择优、不暴露切换。
- **同一 URL 承载不同语义时用 `channel`**（如站群的「相关推荐」），宿主原样透传，插件优先按 `entry.channel` 分派。
- **详情实体（分类/主演/标签）是可点列表入口**：用 `tags`/`tagGroups` + `target:{action:'list'}` 接上，站点真实排序档经 `target.filters` 带上，别写进 base `category`。
- **详情延迟段**：慢块用 `{type:'delayed', key, label?, blocks?}` 占位并立即返回；宿主首帧后调 `fetchDetailSegments(entry)`。**必须抬 `manifest.minRuntimeVersion`**（老宿主遇未知块类型整页失败），返回只含这些段且幂等，别把必要内容挪进段。
- **阅读器 / 画廊分页**：图片接口按页返回时，`fetchReadingPage` 在宿主给 `entry.page` 时**只取该批**并回 `pagination`（`pageSize`/`total` 必填，`totalPages` 给批数）；详情画廊用 delayed 段 + `gallery.pagination`（游标式），每次只取一页，宿主横滑队尾带 `entry.cursor` 续批。**禁止 `Promise.all` 拉全章**；不带 `entry.page`（旧宿主 / CLI `--all-pages`）才回整章。**画廊续批失败必须抛错**——返回空 gallery 会被宿主当成「已到底」；宿主向上跨章会按 `totalPages/pageSize` 直接取末批，批大小必须与接口页一致。
- **网盘线路按名剔除**（网盘/UC/夸克/百度/阿里/115/迅雷）；`fetchPlayUrl` 加防护。时效流（`auth_key`）现算、会话缓存；多跳失败带 URL/状态抛错。

### 沙箱约束

单文件自包含，不能 `require`/`import`；没有 `fetch`/`XMLHttpRequest`/`setTimeout`/`setInterval`/`fs`/`process`。网络用 `$lib.http`，HTML 用 `$lib.cheerio`，时间用 `$lib.dayjs`，加解密用 `$lib.CryptoJS`，持久化用 `$lib.storage`，日志用 `console.*`。`$lib.http.post` 的 `data` 为字符串时原样透传，为对象时 `JSON.stringify`；发 form 用字符串 + `contentType:'application/x-www-form-urlencoded'`。

## 阶段 3：验证

```bash
lingshu --version
lingshu run <id> list   --dir . --fixture _fixtures/<id>/list.html
lingshu run <id> detail "https://example.com/post/1" --dir . --fixture _fixtures/<id>/detail.json
lingshu run <id> categories --dir . --fixture _fixtures/<id>/categories.html
lingshu listings <id> --dir . --fixture _fixtures/<id>
lingshu run <id> search "关键字" --dir . --page 1 --fixture _fixtures/<id>
lingshu run <id> reading "https://example.com/chapter/1" --dir .
lingshu run <id> play "https://example.com/play/1" --dir . --fixture _fixtures/<id>
```

- **fixture 文件 vs 目录**：单跳动作用文件；多跳动作（play、延迟段、账号链路）必须用目录，读 `<dir>/index.json` 的 `routes` 按 URL 匹配。单文件会把 A 的响应喂给 B，静默给出假结果。
- `lingshu test <id> --dir .` 只校验元数据头 + 方法签名（七入口首参必须是 `entry`），**不验证返回结构**，别当测试用。
- `lingshu list --dir .` 确认元数据头合法、插件能被加载。
- 上线前去掉 `--fixture` 跑在线回归：至少 `list` + `detail` + 一条分类/搜索路径。
- **全量 action、选项作用域、`index.json` schema 见 [`references/cli.md`](references/cli.md)**。

## 阶段 4：提交

- **自建插件仓**：`<id>.plugin.js` + `_fixtures/<id>/` 一起提交；跑 `lingshu manifest --dir . --write` 生成 `manifest.json`，App 填该文件的 raw 地址。
- **向官方 `lingshu-plugins` 投稿**：先读 `CONTENT-POLICY.md`（只收公开、可匿名访问、`contentRating: safe` 的源），再按 `CONTRIBUTING.md` 走 PR。
- **母仓内**：插件 + fixture 提交后跑 `lingshu manifest --dir lingshu-plugins --write` 一起提交，再跑阶段 5（第三方可跳过；维护者见 [`references/maintenance.md`](references/maintenance.md)）。

## 能力索引

| 你要做 | 实现 | 先读 |
|---|---|---|
| 分类筛选 | `getCategories` + `entry.category` | [`data-model.md`](references/data-model.md) CategoryGroup；[`listings.md`](references/listings.md) |
| 目录页 / 页签 | `getListings` | [`listings.md`](references/listings.md)；[`data-model.md`](references/data-model.md) Listing |
| 探索页 | `getExplore` + `kind:'explore'` | [`data-model.md`](references/data-model.md) ExploreFeed；[`listings.md`](references/listings.md) |
| 标签索引 | `getTags` | [`data-model.md`](references/data-model.md) TagIndex；[`listings.md`](references/listings.md) |
| 阅读页 | `fetchReadingPage` | [`data-model.md`](references/data-model.md) ReadingPage |
| 播放解析 | `video` + `fetchPlayUrl` | [`video-playback.md`](references/video-playback.md)；[`data-model.md`](references/data-model.md) 线路×剧集 |
| 账号登录 | `getAccountSchema` + `login` + `getAccountCaptcha` | [`data-model.md`](references/data-model.md) 账号登录；[`pitfalls-index.md`](references/pitfalls-index.md) 人机验证 |
| 设置项 | `getSettingsSchema` + `runSettingAction` | [`api-reference.md`](references/api-reference.md) 设置项 |
| 写侧 | `getMe` + `invoke` | [`examples.md`](references/examples.md) video_site_g 写侧实战 |
| 详情延迟段 | `delayed` + `fetchDetailSegments` | [`data-model.md`](references/data-model.md) 详情延迟段 |
| 卡片 DSL | `metadata.card` / `target` | [`card-dsl.md`](references/card-dsl.md) |
| 图片加密 | 加密图片取证与标注 | [`image-encryption.md`](references/image-encryption.md) |
| 站群多域名 | 身份 + 内容池 | [`website-analysis.md`](references/website-analysis.md) §6 |

## 失败模式

> 先查 [`references/pitfalls-index.md`](references/pitfalls-index.md) 的结论索引，命中后到 [`pitfalls.md`](references/pitfalls.md) 搜同关键词读全文。以下是最常踩、最贵的几条。

1. **详情恒报「不存在」**：先查 id 提取正则——`\d+` 会把 hex id 静默截断；再查 URL 终止符断言。
2. **列表 0 条但分页正常**：拉取成功、匹配失败。站点 URL 形态改成 `/v/<id>.html` 时，`(?:\/|$)` 会把每张卡判空丢弃。
3. **「有数据 ≠ 参数有效」**：筛选选项做「无参 / 有效 / 无效」三点对照；无落点组合显式报错；不冒充站点不支持的多样/排除。
4. **封面/时间/数量**：封面缺失用站点占位图；时间/数量必须进角标（见契约红线）。
5. **阅读页/画廊**：`pages` 取原图链；`gallery` 全量、章节上方；伪装 `.jpg` 的 HLS 按 `0x47` 判。
6. **播放/直播**：先判懒解析/直嵌/入口页；直播源先验流形态（HTTP-FLV/RTMP 宿主都播不了，`.flv` 换 `.m3u8` 一般 403）。
7. **图片/封面走独立 CDN**：可能需逐路径签名，症状是只有最前面的新条目封面裂；别把视频域经验套到图片域。
8. **CDN 不校验 Referer 就别声明**；全站 CF 拦截直抛 `CHALLENGE` 交宿主，别在插件里硬绕。
9. **探索页分页**：分区头只在第 1 页回是错的——后续页**新增**的分区头必须回（不重复回已出现过的即可）。
10. **CLI flag 不是七入口共用**：`--page` 只对 list/search/tags/explore 等生效，逐 action 范围见 [`cli.md`](references/cli.md)。
11. **付费墙**：按「能出流就直取」判层级；同一 URL 必须带登录态复测（游客只给前 2 页 ≠ 登录门）；媒体地址直出即用。

## 参考索引

| 你要做的事 | 先读 |
|---|---|
| 第一次写插件 | 本文件「快速开始」→「阶段 2」；[`examples.md`](references/examples.md) 的 `github-trending` |
| 不确定能导出什么 / 字段长什么样 | [`data-model.md`](references/data-model.md)（顶部目录） |
| 写自定义卡片 | [`card-dsl.md`](references/card-dsl.md) |
| 解析空 / id 截断 / 封面糊 / CF 拦截 | [`pitfalls-index.md`](references/pitfalls-index.md) → [`pitfalls.md`](references/pitfalls.md) |
| 浏览器实测 / 签名逆向 | [`website-analysis.md`](references/website-analysis.md) |
| 图片加密 | [`image-encryption.md`](references/image-encryption.md) |
| 视频播放 / HLS | [`video-playback.md`](references/video-playback.md) |
| 目录页 / 筛选 | [`listings.md`](references/listings.md) |
| 找可抄的实现 | [`examples.md`](references/examples.md) |
| `$lib` API | [`api-reference.md`](references/api-reference.md) |
| CLI 全量命令与 fixture | [`cli.md`](references/cli.md) |
| 浏览器启动与恢复 | [`browser-startup.md`](references/browser-startup.md) |
| 分发清单 `manifest.json` | [`manifest.md`](references/manifest.md) |
| 母仓技能自进化 | [`maintenance.md`](references/maintenance.md) |
| 插件骨架 | [`template.plugin.js`](template.plugin.js) |
