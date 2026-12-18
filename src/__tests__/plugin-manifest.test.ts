import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parsePluginMeta, isValidPluginDate } from '../types.js'
import {
  buildPluginManifest,
  serializePluginManifest,
  isPluginFileUrl,
} from '../plugin-manifest.js'
import { manifestCommand } from '../commands/manifest.js'

const HEADER = `// ==Plugin==
// id: demo
// name: 演示
// version: 1.2.3
// updatedAt: 2026-11-28
// author: tester
// description: 演示插件
// sourceUrl: https://demo.test
// categories: video,comic
// tags: hot,zh
// languages: zh-Hans,en
// contentRating: safe
// minRuntimeVersion: 1.6.0
// iconUrl: https://demo.test/icon.png
// ==EndPlugin==
`

const tmpDirs: string[] = []

function makePluginDir(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lingshu-manifest-'))
  tmpDirs.push(dir)
  for (const [name, source] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), source)
  return dir
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('parsePluginMeta', () => {
  it('解析新字段（updatedAt/categories/tags/languages/contentRating/minRuntimeVersion/iconUrl）', () => {
    const meta = parsePluginMeta(HEADER)!
    expect(meta.id).toBe('demo')
    expect(meta.updatedAt).toBe('2026-11-28')
    expect(meta.categories).toEqual(['video', 'comic'])
    expect(meta.tags).toEqual(['hot', 'zh'])
    expect(meta.languages).toEqual(['zh-Hans', 'en'])
    expect(meta.contentRating).toBe('safe')
    expect(meta.minRuntimeVersion).toBe('1.6.0')
    expect(meta.iconUrl).toBe('https://demo.test/icon.png')
  })

  it('兼容旧字段 lang/nsfw', () => {
    const legacy = HEADER.replace('// languages: zh-Hans,en\n', '// lang: zh-Hant\n')
      .replace('// contentRating: safe\n', '// nsfw: 2\n')
    const meta = parsePluginMeta(legacy)!
    expect(meta.languages).toEqual(['zh-Hant'])
    expect(meta.contentRating).toBe('adult')
  })
})

describe('isValidPluginDate', () => {
  it('接受真实公历 YYYY-MM-DD（含闰年 2 月 29 日）', () => {
    expect(isValidPluginDate('2026-11-28')).toBe(true)
    expect(isValidPluginDate('2024-02-29')).toBe(true)
  })

  it('拒绝非法格式或不存在的日历日期', () => {
    expect(isValidPluginDate('2026-02-30')).toBe(false)
    expect(isValidPluginDate('2025-02-29')).toBe(false)
    expect(isValidPluginDate('2026-13-01')).toBe(false)
    expect(isValidPluginDate('2026-1-5')).toBe(false)
    expect(isValidPluginDate('2026-12-17T00:00:00Z')).toBe(false)
  })
})

describe('buildPluginManifest', () => {
  it('按插件头生成条目并保留旧清单的 fileUrl', () => {
    const dir = makePluginDir({ 'demo.plugin.js': HEADER })
    const result = buildPluginManifest(dir, {
      plugins: [
        {
          id: 'demo',
          name: '旧名',
          version: '1.0.0',
          categories: ['video'],
          languages: ['zh-Hans'],
          contentRating: 'safe',
          fileUrl: 'https://cdn.test/demo.plugin.js',
        },
      ],
    })
    expect(result.errors).toEqual([])
    expect(result.plugins).toHaveLength(1)
    expect(result.plugins[0]!.fileUrl).toBe('https://cdn.test/demo.plugin.js')
    expect(result.plugins[0]!.name).toBe('演示')
    expect(result.plugins[0]!.updatedAt).toBe('2026-11-28')
    expect(result.plugins[0]!.categories).toEqual(['video', 'comic'])
  })

  it('拒绝缺失或非法的 updatedAt', () => {
    const missingDir = makePluginDir({
      'demo.plugin.js': HEADER.replace('// updatedAt: 2026-11-28\n', ''),
    })
    expect(buildPluginManifest(missingDir).errors.some(e => e.includes('缺少 updatedAt'))).toBe(true)

    const invalidDir = makePluginDir({
      'demo.plugin.js': HEADER.replace('// updatedAt: 2026-11-28', '// updatedAt: 2026-02-30'),
    })
    expect(buildPluginManifest(invalidDir).errors.some(e => e.includes('updatedAt 必须是合法 YYYY-MM-DD'))).toBe(true)
  })

  it('拒绝旧字段与缺失的受控字段', () => {
    const dir = makePluginDir({
      'demo.plugin.js': HEADER.replace('// contentRating: safe\n', '// nsfw: 0\n')
        .replace('// categories: video,comic\n', '')
        .replace('// languages: zh-Hans,en\n', '// lang: zh-Hans\n'),
    })
    const { errors } = buildPluginManifest(dir)
    expect(errors.some(e => e.includes('旧字段 lang'))).toBe(true)
    expect(errors.some(e => e.includes('旧字段 nsfw'))).toBe(true)
    expect(errors.some(e => e.includes('缺少 categories'))).toBe(true)
    expect(errors.some(e => e.includes('缺少 languages'))).toBe(true)
  })

  it('拒绝 id 与文件名不一致', () => {
    const dir = makePluginDir({ 'other.plugin.js': HEADER })
    const { errors } = buildPluginManifest(dir)
    expect(errors.some(e => e.includes('与文件名不一致'))).toBe(true)
  })

  it('序列化稳定（同输入同输出）', () => {
    const dir = makePluginDir({ 'demo.plugin.js': HEADER })
    const { plugins } = buildPluginManifest(dir)
    const text = serializePluginManifest(plugins)
    expect(serializePluginManifest(buildPluginManifest(dir).plugins)).toBe(text)
  })

  it('旧清单损坏时拒绝覆盖（避免丢 fileUrl）', () => {
    const dir = makePluginDir({ 'demo.plugin.js': HEADER, 'manifest.json': '{bad' })
    expect(manifestCommand({ dir, write: true })).toBe(1)
    expect(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')).toBe('{bad')
  })
})

describe('isPluginFileUrl', () => {
  it('接受绝对 http(s) 与相对 .plugin.js', () => {
    expect(isPluginFileUrl('https://cdn.test/a.plugin.js')).toBe(true)
    expect(isPluginFileUrl('plugins/a.plugin.js')).toBe(true)
    expect(isPluginFileUrl('./a.plugin.js')).toBe(true)
  })

  it('拒绝非法 scheme 与非插件文件', () => {
    expect(isPluginFileUrl('file:///tmp/a.plugin.js')).toBe(false)
    expect(isPluginFileUrl('javascript:alert(1)')).toBe(false)
    expect(isPluginFileUrl('a.js')).toBe(false)
  })
})
