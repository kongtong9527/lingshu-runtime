# CLI 动作与验证命令

> 归属：`runtime` 宿主侧。插件侧怎么写对应方法见 `../../lingshu-skills/lingshu-plugin-dev/SKILL.md`；fixture 细节见 `fixture-modes.md`；账号/写侧见 `account.md`。

## 版本号

CLI 版本号必须从 `package.json` 取，勿写死（勿回退）：`program.version(packageVersion())`（`src/pkg-version.ts`）。写死会静默漂移——包已发到 `1.0.1` 时 `lingshu --version` 仍报 `1.0.0`，而这是用户确认「装的是哪一版」的唯一入口。回归锁 `src/__tests__/cli-version.test.ts`。

## 动作分派（`executeRun`）

`src/commands/run.ts` 的 `executeRun(pluginFile, action, target, options)` 按 `VALID_ACTIONS` 派发到插件方法。新增动作时三处同步：`VALID_ACTIONS` 集合 + 错误信息文案 + 分派分支。

现有动作：`list` / `detail` / `search` / `reading` / `play` / `categories` / `listings` / `explore` / `tags` / `detail-segments` / `setting-action` / `login` / `captcha` / `logout` / `me` / `invoke`。最后一个是通用写侧调用：方法名与参数全由调用方给出，宿主通用直调、不映射方法（详见 `account.md`）。

`list` 支持：

- `--url <url>`（页面通道）：透传进 `PageEntry.url`，插件按 URL 分派到任意列表页解析；`--url` 与 `--category` 可并存（插件定优先级）。
- `--channel <id>`（列表通道标识）：原样透传进 `PageEntry.channel`，插件优先按它分派、无则回退 URL 正则（`listings` 逐叶子透传 `Listing.channel`）。
- `--entry <json>`：页面入口补丁，对**全部七个入口**生效（`origin`/`from` 调试用）。

**七个入口恒传对象**：`fetchList`/`search`/`getExplore`/`getTags` 无参也传 `{}`，插件永不面对 `undefined` 或裸字符串；`list`/`search` 的 `page` 恒 ≥ 1，`search` 的词在 `entry.query`；`fetchDetail`/`fetchReadingPage`/`fetchPlayUrl` 至少带 `entry.url`，缺 target 由宿主报错。

## explore 动作（探索页条目）

`explore` 分派到 `plugin.getExplore(entry)`。`--url` 为**探索页标识**（对应 `getListings()` 里 `kind:'explore'` 条目的 url 字段），透传为 `entry.url`（无 url 时除 `page`/`cursor` 外为 `{}` = 默认探索页）。旧插件忽略入参零改动；新插件可按 url 返回不同分区（多探索页）。

## tags 动作（标签索引页 + 分页 + 页级筛选）

`tags` 分派到 `plugin.getTags(entry)`（入口即 `PageEntry`：`entry.page`/`entry.category` 有则带，全无则传 `{}` = legacy 全量云），返回 `TagIndex`（legacy 裸 `TagGroup[]` 全量云）或 `TagResult`（`{groups, pagination}` 分页云）；`--page/--category` 透传 entry——`category` 是**标签索引页自己的筛选组合串**（与 `list` 的 `category` 同口径同编码，`RunOptions.category` 一字段两用途、按动作分派），如 kvs_site_a `type=album`（换抓图集侧索引页）。

**服务端排序档已退役**（那曾是宿主硬编码的单站排序档，对无此能力的站是假能力；服务端排序现在是普通筛选组）。

**标签索引不是视频列表**：`fetchList({url:'/tags/'})` 须报错指引到 `getTags`，标签视频列表走 `/tags/<slug>/` 页面通道。`--fixture` 覆盖单次索引抓取（kvs_site_b fixtures：`tags.html`）。

## play 动作（语义泛化）

`play <出流入口URL>`（target 必填）：分派到 `plugin.fetchPlayUrl(entry)`（`entry.url` = 出流入口），返回 `PlayUrlResult {url, referer?, platform?, poster?, duration?}`。**target 泛化**：可为剧集播放页、视频详情页，或任何能解析出最终流的页面——插件在入口页内多跳（详情 → 解包参数 → 解析接口/加密链路 → m3u8/直链），复用 `$lib.http`/`$lib.CryptoJS`。`--fixture` 只覆盖第一跳（入口页抓取）——解析接口等后续跳需在线；离线验证建议以「第一跳能解出入口页内嵌参数」为断言，完整链路走在线。

## detail-segments 动作（详情延迟段补取）

`detail-segments <url> --segments a,b`：target 必填；`--segments` 逗号分隔，透传进 `PageEntry.segments`；`--cursor` / `--page` 透传同名字段（画廊分段续批）。分派到 `plugin.fetchDetailSegments(entry)`；插件未导出该方法即报「插件不支持 fetchDetailSegments（未声明详情延迟段）」，不返回空数组。

## reading 动作（章内批次）

`reading <url> --page N`：target 必填；默认 `entry.page=1`（分页模式，插件只回该批并带 `pagination`）；`--all-pages` 回退旧行为整章全量（不传 `entry.page`）；`--cursor` 透传游标式分页。分派到 `plugin.fetchReadingPage(entry)`。

## listings 命令（/ / / / / / / /）

`node runtime/dist/index.js listings <id> --dir lingshu-plugins`（仓库根执行；在 `runtime/` 下则为 `node dist/index.js`）：跑 `getListings()` 后**递归验证导航树**：分组结点（带 `children`）只打印并递归子项；**叶子目录页用其 `url`（页面通道）优先、否则 `category`** 调 `fetchList` 验证能出条目（两者都缺省用默认列表）。

- **`kind:'explore'` 的叶子改调 `getExplore`**（带 url = 探索页标识透传 `entry.url`，无 url = 默认探索页），验证返回分区数；explore 条目不消费 filters（打印「探索页不消费筛选」提示）。
- **`kind:'tags'` 的叶子改调 `getTags`**（`url` 仅展示/回退，验证时**把叶子的基础 `category` 一并传入**——与 iOS `mergedCategory(base:filters:)` 同口径，索引页用 category 里的内部键分流多张标签云（`source=artists`、`type=album`），不传会每张云都验成默认那张），验证归一化双形态（Array = legacy 全量，Object = 分页信封，打印 `[page=N hasMore=]`），返回组数/标签数（空索引判失败）；**tags 叶子同样消费 `filters`**——打印筛选摘要并**用 `getTags` 验证组合串**（不是 `fetchList`）。

输出带缩进展示树形层级。实现见 `src/commands/listings.ts`（内部复用 `executeRun` 的 `listings` / `list` / `explore` / `tags` 动作，`--fixture` 可选）。

**（目录页筛选）**：listing 可携带 `filters: CategoryGroup[]`。命令对声明了 filters 的目录页：打印筛选组摘要（组名 × 选项数，分节组按节计数并取首节首叶子作首选项，`display:'tags'` 后缀 `·tag`），并**用「category + 每组前 2 个非空 id 选项」组合查询串调消费该筛选的动作**（`list` 叶子走 `fetchList`、`tags` 叶子走 `getTags`，带 `url` 时一并传）验证筛选参数能被消费。**只验首项不够**：类型开关的首项往往就是 listing 自己那页，会漏掉真正换页的那一支（kvs_site_a `type=album`）。筛选验证是**增强信息而非硬门槛**：目录页本身 fetchList 出条目才是通过标准；筛选验证失败（如站点反爬拦截 `/show/`，movie_site_c 案例）只提示不置 exitCode，与「不冒充能力」原则一致——声明了筛选但站点不可达时，命令如实展示而非误判失败。

**筛选组联动（勿回退）**：联动静态校验收敛在 `src/filters-linkage.ts`（5 类 error 判失败 exitCode=1，覆盖不全只 warn）；摘要给联动子组打 `→父key` 标记，并逐父值 × 子首选项打组合探针（上限 8 组，只提示不判失败）。**组合探针跳过子组在该父值下被 `visibleWhen` 隐藏的分支**（`isVisibleForParent`，与三端运行期同口径——隐藏组不编码，用户组合不出来，探针打了只会把插件的显式拦截误报成失败，manga_site_b 子分类×标签实测）。校验逻辑禁各命令自写一套。

**落页自声明筛选**：叶子额外打印一行 `落页自声明筛选（ListResult.filters）: 组名(N项) / …`——它与目录页内嵌 `filters`（上面「filters: …」那行）是**两个来源**，刻意分开打印；只在结果真带 `filters` 时出现，不消费也不判失败（那是列表页属性，不是目录页属性）。

**网站原页标注（2026-10）**：每个叶子目录页额外打印 `[原页=<地址>]` 或 `·无原页`，取法与 iOS 宿主 `WebsiteOrigin.listingOriginAddress` **同一口径**（显式 `origin` 恒优先 > 非探索页的 `url`；`category` 永不当地址、`kind:'explore'` 的 `url` 是探索页标识不是地址、分组结点无单一内容页——分组结点自身不进名单、只递归子项）；末尾一行小结 `网站原页（globe）：N/M 个叶子目录页有地址`，缺地址时在 stderr 列出叶子名（带分组路径）。**只提示不置 exitCode**：站点是否真有对应目录页只有插件作者知道（manga_site_b 这类纯接口源本就无网页），但「没地址就没 globe」必须显式说出来——否则整份 listings 缺地址时发现页各页签一颗按钮都没有，CLI 却是一片 `✓`（video_site_f 21 条叶子曾静默全缺，2026-10 修）。

判定原则：一个目录页 fetchList 抛错或返回空数组即视为未通过（`exitCode = 1`），但输出仍继续验证其余页签，便于一次看清全部目录页状态。
