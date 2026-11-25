import { describe, it, expect, afterAll } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { executeRun } from '../commands/run.js'

// 探针插件：把收到的 entry 原样回显，用来锁「宿主到底传了什么」（/）
// 七个入口全部把入参 JSON.stringify 进可断言的位置——这是「宿主恒传对象」唯一可靠的验证方式。
const dir = mkdtempSync(join(tmpdir(), 'lingshu-entry-'))
const probe = join(dir, 'entry-probe.plugin.js')
writeFileSync(
  probe,
  `// ==Plugin==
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
`,
)

afterAll(() => rmSync(dir, { recursive: true, force: true }))

/** 探针把 entry 编码进了列表首条标题（list/search）；这里还原成对象 */
const entryOfList = (r: any) => JSON.parse(r.items[0].title)

describe('页面入口 PageEntry', () => {
  it('detail 默认只传 { url }（无上下文降级路径）', async () => {
    const detail = await executeRun(probe, 'detail', 'https://probe.test/detail', {})
    expect(JSON.parse(detail.title)).toEqual({ url: 'https://probe.test/detail' })
  })

  it('reading 默认带 page=1（分批模式）', async () => {
    const page = await executeRun(probe, 'reading', 'https://probe.test/read', {})
    expect(JSON.parse(page.title)).toEqual({ url: 'https://probe.test/read', page: 1 })
  })

  it('reading --all-pages 回退旧整章全量（只传 { url }）', async () => {
    const page = await executeRun(probe, 'reading', 'https://probe.test/read', { allPages: true })
    expect(JSON.parse(page.title)).toEqual({ url: 'https://probe.test/read' })
  })

  it('--entry 补丁合并进入口：origin 原样到达插件', async () => {
    const origin = { kind: 'block', value: { type: 'video', metadata: { media: { id: 1 } } } }
    const play = await executeRun(probe, 'play', 'https://probe.test/play', { entry: { origin } })
    const got = JSON.parse(play.referer)
    expect(got.url).toBe('https://probe.test/play')
    expect(got.origin).toEqual(origin)
  })

  it('--entry 里的 url 不覆盖命令行 target（url 恒取跳转目标）', async () => {
    const detail = await executeRun(probe, 'detail', 'https://probe.test/target', {
      entry: { url: 'https://probe.test/other', from: { kind: 'external' } },
    })
    const got = JSON.parse(detail.title)
    expect(got.url).toBe('https://probe.test/target')
    expect(got.from).toEqual({ kind: 'external' })
  })
})

// 列表侧四个入口同样收 PageEntry（此前各有一套 context 类型）。
// 这四条是「宿主恒传对象」的锁：任何回退到 `undefined` / 裸字符串 / 双参都会红。
describe('七入口统一 PageEntry', () => {
  it('list 恒收到对象：无参也带 page >= 1', async () => {
    expect(entryOfList(await executeRun(probe, 'list', undefined, {}))).toEqual({ page: 1 })
  })

  it('search 的词在 entry.query（旧首参位置不再收字符串）', async () => {
    const got = entryOfList(await executeRun(probe, 'search', 'hello', { page: '2' }))
    expect(got).toEqual({ query: 'hello', page: 2 })
  })

  it('explore / tags 空参也收到 {}（永不 undefined；tags 无 page 即 legacy 全量）', async () => {
    const feed = await executeRun(probe, 'explore', undefined, {})
    expect(JSON.parse(feed[0].title)).toEqual({})
    const tags = await executeRun(probe, 'tags', undefined, {})
    expect(JSON.parse(tags.groups[0].title)).toEqual({})
  })

  it('explore 翻页：page/cursor 只在显式给出时进 entry', async () => {
    const paged = await executeRun(probe, 'explore', undefined, { url: 'anime', page: '2', cursor: 'cur-2' })
    expect(JSON.parse(paged[0].title)).toEqual({ url: 'anime', page: 2, cursor: 'cur-2' })
    // 非法页码不注入（与 tags 同口径：>0 才带，插件按缺省 1 处理）
    const bogus = await executeRun(probe, 'explore', undefined, { page: '0' })
    expect(JSON.parse(bogus[0].title)).toEqual({})
  })

  it('--entry 对 list 也生效（补丁与命令行事实合并，page 非法值兜底 1）', async () => {
    const got = entryOfList(
      await executeRun(probe, 'list', undefined, {
        url: 'https://probe.test/list',
        channel: 'video-list',
        page: '0',
        cursor: 'c1',
        entry: { category: 'tid=1' },
      }),
    )
    expect(got).toEqual({
      url: 'https://probe.test/list',
      category: 'tid=1',
      channel: 'video-list',
      page: 1,
      cursor: 'c1',
    })
  })
})

// 详情延迟段补取是一个**可选**入口——`entry.segments` 只服务它，
// 且只在真给了 key 时进入口（其余入口不受影响）。
describe('详情延迟段补取', () => {
  const segProbe = join(dir, 'segment-probe.plugin.js')
  writeFileSync(
    segProbe,
    `// ==Plugin==
// id: segment-probe
// name: segment-probe
// version: 1.0.0
// ==EndPlugin==
async function fetchList(entry) { return { items: [] } }
async function fetchDetail(entry) { return { title: JSON.stringify(entry), sourceName: 'p', sourceUrl: 'u', blocks: [] } }
async function fetchDetailSegments(entry) { return [{ type: 'text', content: JSON.stringify(entry) }] }
module.exports = { fetchList, fetchDetail, fetchDetailSegments }
`,
  )

  it('detail-segments 把 --segments 拆成 entry.segments 交给插件', async () => {
    const out = await executeRun(segProbe, 'detail-segments', 'https://probe.test/d', {
      segments: 'enriched, recommendations',
    })
    expect(JSON.parse(out[0].content)).toEqual({
      url: 'https://probe.test/d',
      segments: ['enriched', 'recommendations'],
    })
  })

  it('detail-segments 透传--cursor / --page（画廊续批）', async () => {
    const out = await executeRun(segProbe, 'detail-segments', 'https://probe.test/d', {
      segments: 'gallery:1',
      cursor: '2',
      page: '2',
    })
    expect(JSON.parse(out[0].content)).toEqual({
      url: 'https://probe.test/d',
      segments: ['gallery:1'],
      page: 2,
      cursor: '2',
    })
  })

  it('不给 --segments 时不注入空数组（插件看到的是纯 { url }）', async () => {
    const out = await executeRun(segProbe, 'detail-segments', 'https://probe.test/d', {})
    expect(JSON.parse(out[0].content)).toEqual({ url: 'https://probe.test/d' })
  })

  it('detail 动作不透传 segments（字段只服务分段入口）', async () => {
    const detail = await executeRun(segProbe, 'detail', 'https://probe.test/d', { segments: 'enriched' })
    expect(JSON.parse(detail.title)).toEqual({ url: 'https://probe.test/d' })
  })

  it('插件未导出 fetchDetailSegments 时如实报错（不静默返回空段）', async () => {
    await expect(executeRun(probe, 'detail-segments', 'https://probe.test/d', { segments: 'x' })).rejects.toThrow(
      /fetchDetailSegments/,
    )
  })
})
