// 门 4 · 页面入口门（→）：插件访问页面数据 = 单个 `PageEntry` 对象。
//
// 为什么需要它：页面入口是「宿主 ↔ 插件」的第四个契约面（前三个是卡片 DSL / $lib 注入面 / 语料），
// 却一直是三端各自手写的裸 URL 字符串。一旦有人顺手改回 `fetchDetail(url)`，插件侧会在真机拿到
// `[object Object]` 或 undefined——而前四道门一条都拦不住（contracts/README.md 自认的缺口）。
//  把列表侧四个入口（`fetchList`/`search`/`getExplore`/`getTags`）也收进同一个对象，
// 于是「七入口同一个形状」成为本门的主断言：多一套 context 类型就是回退。
//
// 四条腿：
//   E1 形状—— types.ts 的 `PageEntry` / `PageSource` / `ClickOrigin`（五类）结构 + 七入口签名；
//                  三个旧 context 类型（PluginContext/ExploreContext/TagContext）必须已删除（不留别名）
//   E2 插件—— 每个 `*.plugin.js` 与 `template.plugin.js` 的七入口首参必须叫 `entry`
//   E3 宿主—— 真跑探针（探针插件回显 entry）+ 真插件真跑（community_site_a fixture 跑 list/search）
//   E4 三端—— iOS `RunEngine` / DevConsole `plugin-service` 必须真的把 entry 传下去（缺腿跳过），
//                  含「list 动作也透传 entry」这条（列表侧是本次新增的消费方）
//
// `entryApiHash` 是**结构指纹**：形状变了就必须做一次显式决定——递增 `contractVersion`（语义变了）
// 或跑 `node scripts/contract-gates/run.mjs --record-entry-hash`（只是重排/注释修订）。
//
// 用法：node scripts/contract-gates/run.mjs（本文件是库，无 CLI 入口；E3 需要先 npm run -w runtime build）

import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync, writeFileSync as write } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { PATHS, REQUIRE_ALL, ROOT, createReport, parseTypescript, readJSON, readText, resolveLayout } from './lib.mjs'

const CONTRACT = 'contracts/lib-api.json'
const PLUGINS_DIR = 'lingshu-plugins'
const TEMPLATE = 'lingshu-skills/lingshu-plugin-dev/template.plugin.js'
/** 七个页面入口+ 详情分段入口（可选）：全部只收 `(entry: PageEntry)`；
 *  必填只有前两个 */
const ENTRY_METHODS = ['fetchList', 'fetchDetail', 'fetchDetailSegments', 'fetchReadingPage', 'fetchPlayUrl', 'search', 'getExplore', 'getTags']
const REQUIRED_ENTRY_METHODS = new Set(['fetchList', 'fetchDetail'])
/** 旧的三套 context 类型（硬约定 1：删除，不保留别名） */
const RETIRED_CONTEXTS = ['PluginContext', 'ExploreContext', 'TagContext']
/** E3 真跑用的插件与 fixture（community_site_a：媒体首页 + 搜索接口都有加密夹具，能覆盖 list/search） */
const REAL_RUN_PLUGIN = 'community_site_a'
const REAL_RUN_FIXTURE = `${PLUGINS_DIR}/_fixtures/${REAL_RUN_PLUGIN}`

/** 极简 semver 比较：a<b → -1，相等 → 0，a>b → 1（只认 x.y.z） */
function cmpSemver(a, b) {
  const pa = String(a).split('.').map(Number)
  const pb = String(b).split('.').map(Number)
  for (let i = 0; i < 3; i += 1) {
    const x = pa[i] || 0
    const y = pb[i] || 0
    if (x !== y) return x < y ? -1 : 1
  }
  return 0
}

/** 从 types.ts 抽取七入口的声明形态（首参名 + 类型），用于 E1 的签名腿 */
function entryMethodSignatures(typesText) {
  const out = []
  for (const m of ENTRY_METHODS) {
    // 可选标记 `?` 只在非必填入口上出现（fetchList / fetchDetail 无 `?`）
    const optional = REQUIRED_ENTRY_METHODS.has(m) ? '' : '\\??'
    const re = new RegExp(`\\b${m}${optional}\\(\\s*(\\w+)\\s*:\\s*(\\w+)\\s*\\)`)
    const hit = typesText.match(re)
    out.push({ method: m, param: hit?.[1] ?? null, type: hit?.[2] ?? null })
  }
  return out
}

/** 结构指纹：注释/空白/字段顺序变动不算，字段集/必填集/判别值/入口签名变了就算 */
function entryShapeHash(parsed, signatures) {
  const pick = (name) => ({
    fields: [...(parsed.interfaces.get(name) ?? [])].sort(),
    required: [...(parsed.required.get(name) ?? [])].sort(),
  })
  const origin = (parsed.unions.get('ClickOrigin') ?? [])
    .map((v) => ({
      kind: v.disc,
      fields: [...v.fields].sort(),
      required: [...v.required].sort(),
    }))
    .sort((a, b) => String(a.kind).localeCompare(String(b.kind)))
  const shape = {
    entry: pick('PageEntry'),
    source: pick('PageSource'),
    origin,
    methods: signatures.map((s) => ({ method: s.method, param: s.param, type: s.type })),
  }
  return 'sha256:' + createHash('sha256').update(JSON.stringify(shape)).digest('hex')
}

/**
 * 抽一个插件文件里七入口的首参名。三种定义形态都要认（2026-10 实测：19 个插件用对象方法简写，
 * 只认 `async function`/`const` 会让它们对门完全不可见）：
 *   `async function fetchList(entry) {` / `fetchList = async (entry) =>` / `async fetchList(entry) {`
 * 首参带默认值（`entry = {}`）也算合规——那是旧宿主的防御写法，名字仍是 entry。
 */
function entryParams(text) {
  const found = []
  const re = /(?:async\s+function\s+|function\s+|(?:const|let|var)\s+|async\s+|^[ \t]*)(fetchList|fetchDetail|fetchDetailSegments|fetchReadingPage|fetchPlayUrl|search|getExplore|getTags)\s*(?:=\s*(?:async\s*)?(?:function\s*)?)?\(([^)]*)\)/gm
  for (const m of text.matchAll(re)) {
    const fn = m[1]
    const params = (m[2] ?? '').split(',').map((s) => s.trim()).filter(Boolean)
    // 首参名 = `=`（默认值）/ `:`（TS 注解）左边的标识符
    const first = (params[0] ?? '').split('=')[0].split(':')[0].trim()
    found.push({ fn, first, count: params.length })
  }
  return found
}

/** E3：宿主真跑探针——用临时插件把收到的 entry 原样回显 */
async function runHostProbe(report, executeRun) {
  const dir = mkdtempSync(join(tmpdir(), 'lingshu-entry-probe-'))
  try {
    const file = join(dir, 'entry-probe.plugin.js')
    write(file, `// ==Plugin==
// id: entry-probe
// name: entry-probe
// version: 1.0.0
// ==EndPlugin==
async function fetchList(entry) { return { items: [{ id: '1', title: JSON.stringify(entry), url: 'https://probe.test/1' }] } }
async function fetchDetail(entry) { return { title: JSON.stringify(entry), sourceName: 'p', sourceUrl: 'u', blocks: [] } }
async function fetchReadingPage(entry) { return { title: JSON.stringify(entry), sourceName: 'p', sourceUrl: 'u', pages: [] } }
async function fetchPlayUrl(entry) { return { url: 'https://probe.test/v.m3u8', referer: JSON.stringify(entry) } }
async function search(entry) { return { items: [{ id: '1', title: JSON.stringify(entry), url: 'https://probe.test/1' }] } }
async function getExplore(entry) { return [{ title: JSON.stringify(entry), items: [] }] }
async function getTags(entry) { return { groups: [{ title: JSON.stringify(entry), tags: [] }] } }
module.exports = { fetchList, fetchDetail, fetchReadingPage, fetchPlayUrl, search, getExplore, getTags }
`)
    const url = 'https://probe.test/page'
    const from = { kind: 'external' }
    const origin = { kind: 'block', value: { type: 'video', metadata: { v: 1 } } }

    const detail = await executeRun(file, 'detail', url, { entry: { from } })
    const gotDetail = JSON.parse(detail.title)
    report.expect(
      gotDetail.url === url && gotDetail.from?.kind === 'external',
      'E3 宿主探针 · detail 收到 { url, from }',
      `实际 ${JSON.stringify(gotDetail).slice(0, 160)}`,
    )

    const play = await executeRun(file, 'play', url, { entry: { origin } })
    const gotPlay = JSON.parse(play.referer)
    report.expect(
      gotPlay.origin?.kind === 'block' && gotPlay.origin?.value?.metadata?.v === 1,
      'E3 宿主探针 · play 收到 origin（含 metadata）',
      `实际 ${JSON.stringify(gotPlay).slice(0, 160)}`,
    )

    const reading = await executeRun(file, 'reading', url, {})
    const gotReading = JSON.parse(reading.title)
    report.expect(
      gotReading.url === url && gotReading.origin === undefined && gotReading.from === undefined,
      'E3 宿主探针 · url-only 降级路径仍成立（红线）',
      `实际 ${JSON.stringify(gotReading).slice(0, 160)}`,
    )

    // 列表侧四个入口：宿主恒传对象，无参也是 `{}` 而不是 undefined
    const list = await executeRun(file, 'list', undefined, {})
    const gotList = JSON.parse(list.items[0].title)
    report.expect(
      gotList && typeof gotList === 'object' && gotList.page === 1,
      'E3 宿主探针 · list 无参收到 { page: 1 }（恒传对象）',
      `实际 ${JSON.stringify(gotList).slice(0, 160)}`,
    )

    const search = await executeRun(file, 'search', 'kw', { page: '2' })
    const gotSearch = JSON.parse(search.items[0].title)
    report.expect(
      gotSearch?.query === 'kw' && gotSearch?.page === 2,
      'E3 宿主探针 · search 词进 entry.query',
      `实际 ${JSON.stringify(gotSearch).slice(0, 160)}`,
    )

    const explore = await executeRun(file, 'explore', undefined, {})
    const gotExplore = JSON.parse(explore[0].title)
    const tags = await executeRun(file, 'tags', undefined, {})
    const gotTags = JSON.parse(tags.groups[0].title)
    report.expect(
      JSON.stringify(gotExplore) === '{}' && JSON.stringify(gotTags) === '{}',
      'E3 宿主探针 · explore / tags 无参收到 {}（永不为 undefined）',
      `explore=${JSON.stringify(gotExplore).slice(0, 80)} tags=${JSON.stringify(gotTags).slice(0, 80)}`,
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * E3 第二条：真插件真跑——用 community_site_a 的加密 fixture 跑 `list` 与 `search`。
 * 探针只能证明「宿主传了什么」，这条证明「真插件按新入口能拿到数据」（多入口共用一份
 * 构造逻辑的端到端回归：list 的默认页、search 的词进 query 都在这里被真跑一遍）。
 */
async function runRealPluginProbe(report, executeRun) {
  const pluginRel = resolveLayout([`${PLUGINS_DIR}/${REAL_RUN_PLUGIN}.plugin.js`])
  const fixtureRel = resolveLayout([`${REAL_RUN_FIXTURE}/index.json`])
  if (!pluginRel || !fixtureRel) {
    report.note(`缺 ${REAL_RUN_PLUGIN} 插件或 fixture：公开仓/发布快照跳过 E3 真跑腿`)
    return
  }
  const fixtureDir = join(ROOT, REAL_RUN_FIXTURE)

  try {
    const list = await executeRun(join(ROOT, pluginRel), 'list', undefined, { fixture: fixtureDir })
    const items = Array.isArray(list?.items) ? list.items : []
    report.expect(
      items.length > 0,
      `E3 真跑 · ${REAL_RUN_PLUGIN} list 默认页出条目（entry 单参形态可跑通）`,
      items.length ? `${items.length} 条` : `实际 ${JSON.stringify(list).slice(0, 160)}`,
    )
  } catch (e) {
    report.fail(`E3 真跑 · ${REAL_RUN_PLUGIN} list 默认页出条目`, `抛错：${e?.message ?? e}`)
  }

  try {
    const searched = await executeRun(join(ROOT, pluginRel), 'search', '动漫', { fixture: fixtureDir })
    const items = Array.isArray(searched?.items) ? searched.items : []
    report.expect(
      items.length > 0,
      `E3 真跑 · ${REAL_RUN_PLUGIN} search 词取 entry.query 并出条目`,
      items.length ? `${items.length} 条` : `实际 ${JSON.stringify(searched).slice(0, 160)}`,
    )
  } catch (e) {
    report.fail(`E3 真跑 · ${REAL_RUN_PLUGIN} search 词取 entry.query 并出条目`, `抛错：${e?.message ?? e}`)
  }
}

export async function runEntryApiGate({ record = false } = {}) {
  const report = createReport('门 4 · 页面入口（PageEntry 七入口）')

  // ── E1 形状 ─────────────────────────────────────────────
  const typesRel = resolveLayout(PATHS.types)
  const typesText = typesRel ? readText(typesRel) : null
  if (!typesText) {
    report.fail('E1 形状 · types.ts 可读', `候选：${PATHS.types.join('、')}`)
    report.print()
    return report
  }
  const parsed = parseTypescript(typesRel)
  const entryFields = parsed.interfaces.get('PageEntry') ?? null
  const entryRequired = parsed.required.get('PageEntry') ?? null
  if (!entryFields) {
    report.fail('E1 形状 · PageEntry 存在', `${typesRel} 缺 interface PageEntry`)
    report.print()
    return report
  }
  report.sameSet(
    entryFields,
    ['url', 'query', 'category', 'channel', 'page', 'cursor', 'segments', 'origin', 'from'],
    'E1 形状 · PageEntry 字段集（九个，全可选；segments 服务 详情分段）',
  )
  report.sameSet(entryRequired ?? [], [], 'E1 形状 · PageEntry 必填集（全可选，url 也不再必填）')

  const sourceFields = parsed.interfaces.get('PageSource') ?? null
  const sourceRequired = parsed.required.get('PageSource') ?? null
  if (!sourceFields) report.fail('E1 形状 · PageSource 存在', '缺 interface PageSource')
  else {
    report.sameSet(sourceFields, ['kind', 'url', 'title', 'coverUrl', 'metadata'], 'E1 形状 · PageSource 字段集（含来源页封面/data）')
    report.sameSet(sourceRequired ?? [], ['kind'], 'E1 形状 · PageSource 必填集')
  }

  // 硬约定 1：三套旧 context 删除，不保留别名——留着就是第二套词汇
  const leaked = RETIRED_CONTEXTS.filter((n) => new RegExp(`(?:interface|type)\\s+${n}\\b`).test(typesText))
  report.expect(
    leaked.length === 0,
    'E1 形状 · 旧 context 类型已删除（不留别名）',
    leaked.length ? `仍声明：${leaked.join('、')}` : `${RETIRED_CONTEXTS.join(' / ')} 均已删除`,
  )

  const originKinds = (parsed.unions.get('ClickOrigin') ?? []).map((v) => v.disc)
  report.sameSet(originKinds, ['list-item', 'episode', 'chapter', 'block', 'row'], 'E1 形状 · ClickOrigin 五类判别值')
  const originNoFields = (parsed.unions.get('ClickOrigin') ?? []).filter((v) => !v.fields.includes('kind') || !v.fields.includes('value'))
  report.expect(originNoFields.length === 0, 'E1 形状 · ClickOrigin 每支都含 kind + value',
    originNoFields.length ? `缺字段的支：${originNoFields.map((v) => v.disc ?? '(无判别值)').join('、')}` : '五支齐全')

  const signatures = entryMethodSignatures(typesText)
  for (const s of signatures) {
    report.expect(
      s.param === 'entry' && s.type === 'PageEntry',
      `E1 形状 · LingshuPlugin.${s.method}(entry: PageEntry)`,
      s.param ? `实际 ${s.param}: ${s.type}` : '找不到该入口声明',
    )
  }

  // ── E2 插件与模板 ────────────────────────────────────────
  const pluginsAbs = join(ROOT, PLUGINS_DIR)
  if (!existsSync(pluginsAbs)) {
    report.note(`缺 ${PLUGINS_DIR}/：公开仓/发布快照跳过 E2`)
  } else {
    const files = readdirSync(pluginsAbs).filter((f) => f.endsWith('.plugin.js')).sort()
    const bad = []
    const missing = []
    const counts = Object.fromEntries(ENTRY_METHODS.map((m) => [m, 0]))
    for (const file of files) {
      const text = readText(`${PLUGINS_DIR}/${file}`)
      if (!text) continue
      const params = entryParams(text)
      for (const req of REQUIRED_ENTRY_METHODS) {
        if (!params.some((p) => p.fn === req)) missing.push(`${file}:${req}`)
      }
      for (const p of params) {
        if (p.fn in counts) counts[p.fn] += 1
        if (p.first !== 'entry') bad.push(`${file}:${p.fn}(${p.first || '?'})`)
      }
    }
    report.expect(missing.length === 0, 'E2 插件 · 每个插件都能识别到 fetchList / fetchDetail 入口',
      missing.length ? `识别不到 ${missing.length} 处：${missing.slice(0, 6).join('、')}` : `${files.length} 个插件入口均可识别`)
    report.expect(bad.length === 0, 'E2 插件 · 七入口首参必须叫 entry',
      bad.length ? `${bad.length} 处：${bad.slice(0, 6).join('、')}${bad.length > 6 ? ' …' : ''}` : `${files.length} 个插件全部合规`)
    report.note(
      '插件入口统计：' + ENTRY_METHODS.map((m) => `${m} ${counts[m]}`).join(' / '),
    )

    // 插件声明的最低宿主版本必须已跟到当前契约版本：新插件收对象，旧宿主只会传字符串
    const manifestRel = resolveLayout([`${PLUGINS_DIR}/manifest.json`])
    const contractNow = readJSON(CONTRACT)
    if (manifestRel) {
      const manifest = readJSON(manifestRel)
      const stale = (manifest.plugins ?? [])
        .filter((p) => p.minRuntimeVersion && cmpSemver(p.minRuntimeVersion, contractNow.contractVersion) < 0)
        .map((p) => `${p.id}@${p.minRuntimeVersion}`)
      report.expect(stale.length === 0,
        'E2 插件 · manifest.minRuntimeVersion ≥ 契约版本',
        stale.length ? `${stale.length} 个落后：${stale.slice(0, 6).join('、')}` : `${(manifest.plugins ?? []).length} 项均已 ≥ ${contractNow.contractVersion}`)
    }
  }

  const templateText = readText(TEMPLATE)
  if (!templateText) {
    report.note(`缺 ${TEMPLATE}：公开仓/发布快照跳过模板腿`)
  } else {
    const bad = entryParams(templateText).filter((p) => p.first !== 'entry')
    const templateFns = new Set(entryParams(templateText).map((p) => p.fn))
    report.expect(bad.length === 0, 'E2 模板 · template.plugin.js 七入口首参必须叫 entry',
      bad.length ? bad.map((p) => `${p.fn}(${p.first})`).join('、') : `${[...templateFns].length} 个入口合规`)
  }

  // ── E3 宿主探针 + 真插件真跑 ─────────────────────────────
  const distRel = resolveLayout(['runtime/dist/lib.js', 'dist/lib.js'])
  if (!distRel) {
    report.fail('E3 宿主探针 · runtime dist 可读', `缺 dist/lib.js —— 先 ${PATHS.buildHint}`)
  } else {
    const { executeRun } = await import(pathToFileURL(join(ROOT, distRel)).href)
    await runHostProbe(report, executeRun)
    await runRealPluginProbe(report, executeRun)
  }

  // ── E4 三端（缺腿跳过） ──────────────────────────────────
  const runEngineRel = resolveLayout(PATHS.runEngine)
  if (!runEngineRel) {
    report.note('缺 ios/Lingshu/Runtime/RunEngine.swift：公开仓/发布快照跳过 iOS 腿')
  } else {
    // 入口层已按职责拆成 RunEngine（线程/求值）+ PluginInvoker（action 分派）+
    // PageEntryObjectBuilder（纯 JSON 容器）；门沿这三个文件一起看。
    const invokerRel = resolveLayout(PATHS.pluginInvoker)
    const builderRel = resolveLayout(PATHS.pageEntryObjectBuilder)
    const runEngineText = readText(runEngineRel) ?? ''
    const invokerText = invokerRel ? readText(invokerRel) ?? '' : ''
    const builderText = builderRel ? readText(builderRel) ?? '' : ''
    // 形态（三处都必须真的连上，不能用「文件里出现了某个词」糊弄）：
    // RunEngine 调 PageEntryObjectBuilder.make(request) → 把 pageEntryBox.value 交给 PluginInvoker
    // → PluginInvoker 的 entryArgument 用 JSValue(object:) 桥给插件。
    const feedsEntry =
      /PageEntryObjectBuilder\.make\(request\)/.test(runEngineText) &&
      /PluginInvoker\(context:[\s\S]{0,200}?pageEntryObject:\s*pageEntryBox\.value/.test(runEngineText) &&
      /JSValue\(object:\s*object/.test(invokerText) &&
      /static func make\(_ request: RunRequest\)/.test(builderText)
    report.expect(feedsEntry, 'E4 iOS · 入口层把 PageEntry 作为唯一入参传给插件',
      feedsEntry ? 'RunEngine → builder → invoker 的 entry 桥接已连上' : '入口层的 entry 桥接断了 —— iOS 还没接上 entry')
    // 列表侧也吃 entry：只截 `.list` 分支本身，禁止拿后面 `.detail` 的 entryArgument 冒充。
    const listBlock = invokerText.match(/case\s+\.list\s*:([\s\S]*?)(?=\n\s*case\s+\.)/)?.[1] ?? ''
    const listFeedsEntry = /entryArgument/.test(listBlock) && /fetchList/.test(listBlock)
    report.expect(listFeedsEntry, 'E4 iOS · list 分支把 entry 传给 fetchList（列表侧已收编）',
      listFeedsEntry ? 'list 分支自己构造 entry 并传给 fetchList' : '入口层的 .list 分支仍是零参/裸参 fetchList')
  }
  //  JSON 键（"origin"/"from"）落在内容模型里，RunEngine 只负责编成 JS 值
  const modelRels = PATHS.lingshuModels.map((rel) => resolveLayout([rel])).filter(Boolean)
  if (runEngineRel && modelRels.length > 0) {
    const models = modelRels.map((rel) => readText(rel) ?? '').join('\n')
    const hasKeys = models.includes('"origin"') && models.includes('"from"')
    report.expect(hasKeys, 'E4 iOS · PageEntry.jsonObject 含 origin/from 键',
      hasKeys ? '模型已带两键' : 'PageEntry 模型里找不到 "origin"/"from"')
  }
  const devconsoleRel = resolveLayout(['devconsole/server/src/plugin-service.ts'])
  if (!devconsoleRel) {
    report.note('缺 devconsole/server：跳过 DevConsole 腿')
  } else {
    const ts = readText(devconsoleRel) ?? ''
    report.expect(/entry/.test(ts), 'E4 DevConsole · plugin-service 透传 entry', /entry/.test(ts) ? '已透传' : '未见 entry')
    // 列表侧也吃 entry：entry 补丁必须与动作无关地交给 executeRun，
    // 否则点列表页（list）这条路永远是「无上下文」，只有 detail/reading/play 有来源信息。
    const listFeedsEntry = /opts\.entry\s*=/.test(ts) && /executeRun\s*\(/.test(ts)
    report.expect(listFeedsEntry, 'E4 DevConsole · entry 补丁对 list 等全部动作生效',
      listFeedsEntry ? 'opts.entry 与 executeRun 已连上' : '在 plugin-service 里找不到 opts.entry = … 或 executeRun 调用')
  }

  // ── 结构指纹 ─────────────────────────────────────────────
  const actual = entryShapeHash(parsed, signatures)
  const contract = readJSON(CONTRACT)
  if (record) {
    contract.entryApiHash = actual
    writeFileSync(join(ROOT, CONTRACT), JSON.stringify(contract, null, 2) + '\n')
    report.pass('E1 指纹 · 已刷新 entryApiHash', `写入 ${CONTRACT}：${actual.slice(0, 23)}…`)
  } else if (typeof contract.entryApiHash !== 'string' || !contract.entryApiHash) {
    report.fail('E1 指纹 · 契约声明 entryApiHash',
      `缺 entryApiHash —— 跑 node scripts/contract-gates/run.mjs --record-entry-hash 补上（首次落契约时）`)
  } else {
    report.expect(contract.entryApiHash === actual, 'E1 指纹 · 入口结构 ↔ entryApiHash',
      contract.entryApiHash === actual
        ? `无变化（${actual.slice(0, 23)}…）`
        : `入口结构变了（契约 ${contract.entryApiHash.slice(0, 23)}… → 实际 ${actual.slice(0, 23)}…）：` +
          '是契约面变更就递增 contractVersion（并同步 iOS 常量与插件 minRuntimeVersion），' +
          '只是重排/注释修订就跑 node scripts/contract-gates/run.mjs --record-entry-hash')
  }

  report.print()
  return report
}
