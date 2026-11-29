import type { ChangedFile } from './types'

export function buildUnifiedPatch(files: ChangedFile[]) {
  return files
    .map((f) => {
      const head = [
        `diff --git a/${f.path} b/${f.path}`,
        `--- ${f.status === 'A' ? '/dev/null' : `a/${f.path}`}`,
        `+++ ${f.status === 'D' ? '/dev/null' : `b/${f.path}`}`,
      ]
      const body = f.hunks.flatMap((h) => [h.header, ...h.lines.map((l) => `${l.kind}${l.text}`)])
      return [...head, ...body].join('\n')
    })
    .join('\n\n')
}
