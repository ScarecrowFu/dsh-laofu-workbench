import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { projectRoot } from './account-review-paths.mjs'

async function opportunities({ workspacePath }) {
  const file = join(projectRoot(workspacePath), '数据', '契约', 'topics.json')
  const data = await readFile(file, 'utf8').then(JSON.parse).catch(error => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  return Object.entries(data?.platforms ?? {}).flatMap(([platform, info]) =>
    (info.gaps || []).map((gap, index) => ({
      type: 'idea', menu: 'topics', title: gap.题材, id: platform + '-' + index,
      version: data.generatedAt, updatedAt: data.generatedAt, status: info.label + ' · ' + gap.类型,
      note: [info.label, data.generatedAt, gap.类型, ...(gap.证据 || []).map(item =>
        [item.作者, item.标题, item.指标, item.值, item.链接].join(' '))].join('\n'),
    })))
}

export const reviewStudio = {
  list: opportunities,
  async export(ctx, id) { return (await opportunities(ctx)).find(item => item.id === id) },
}
