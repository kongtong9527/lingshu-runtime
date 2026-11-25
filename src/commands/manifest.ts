import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import {
  MANIFEST_FILE_NAME,
  buildPluginManifest,
  serializePluginManifest,
  type BuildPluginManifestResult,
} from '../plugin-manifest.js'
import type { PluginManifestEntry } from '../types.js'

export interface ManifestCommandOptions {
  dir?: string
  /** true = 按插件头重写 manifest.json；false/缺省 = 只校验。 */
  write?: boolean
}

/** 字段级差异（只给定位信息，不打印整份清单）。 */
function diffEntries(currentText: string, nextText: string): string[] {
  let current: { plugins?: PluginManifestEntry[] }
  try {
    current = JSON.parse(currentText)
  } catch {
    return ['当前 manifest.json 不是合法 JSON']
  }
  const next = JSON.parse(nextText) as { plugins: PluginManifestEntry[] }
  const currentById = new Map((current.plugins ?? []).map(entry => [entry.id, entry]))
  const nextById = new Map(next.plugins.map(entry => [entry.id, entry]))
  const out: string[] = []

  for (const [id, entry] of nextById) {
    const old = currentById.get(id)
    if (!old) {
      out.push(`+ ${id}（新增条目）`)
      continue
    }
    const keys = new Set([...Object.keys(old), ...Object.keys(entry)])
    const changed = [...keys].filter(
      key =>
        JSON.stringify((old as unknown as Record<string, unknown>)[key]) !==
        JSON.stringify((entry as unknown as Record<string, unknown>)[key])
    )
    if (changed.length) out.push(`~ ${id}: ${changed.join(', ')}`)
  }
  for (const id of currentById.keys()) {
    if (!nextById.has(id)) out.push(`- ${id}（删除条目）`)
  }
  return out
}

function reportBuildFailure(result: BuildPluginManifestResult): void {
  console.error(`✗ 插件清单校验失败（${result.errors.length} 项）：`)
  for (const error of result.errors) console.error(`  - ${error}`)
}

/** `lingshu manifest`：按插件头校验/生成 manifest.json。返回进程退出码。 */
export function manifestCommand(options: ManifestCommandOptions = {}): number {
  const dir = resolve(options.dir ?? 'lingshu-plugins')
  const manifestPath = join(dir, MANIFEST_FILE_NAME)
  if (!existsSync(dir)) {
    console.error(`✗ 插件目录不存在：${dir}`)
    return 2
  }

  let previous: { plugins?: PluginManifestEntry[] } | null = null
  if (existsSync(manifestPath)) {
    try {
      previous = JSON.parse(readFileSync(manifestPath, 'utf8'))
    } catch (error) {
      // 旧清单损坏时拒绝覆盖：`fileUrl` 只存在于清单里，解析失败就写回 = 静默丢分发地址。
      console.error(`✗ ${manifestPath} 不是合法 JSON，拒绝覆盖（避免丢失 fileUrl）：${(error as Error).message}`)
      return 1
    }
  }

  const result = buildPluginManifest(dir, previous)
  if (result.errors.length) {
    reportBuildFailure(result)
    return 1
  }

  const nextText = serializePluginManifest(result.plugins)
  if (options.write) {
    writeFileSync(manifestPath, nextText)
    console.log(`✓ 已写入 ${manifestPath}（${result.plugins.length} 个插件）`)
    return 0
  }

  const currentText = existsSync(manifestPath) ? readFileSync(manifestPath, 'utf8') : ''
  if (currentText !== nextText) {
    console.error(`✗ ${MANIFEST_FILE_NAME} 与插件头不一致（运行 lingshu manifest --write 重新生成）`)
    for (const line of diffEntries(currentText, nextText).slice(0, 40)) console.error(`  ${line}`)
    return 1
  }

  console.log(`✓ ${MANIFEST_FILE_NAME} 与 ${result.plugins.length} 个插件头一致`)
  return 0
}
