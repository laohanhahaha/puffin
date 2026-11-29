import type { ReactNode } from 'react'

const KEYWORDS = new Set([
  'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'def', 'default',
  'elif', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'fn', 'for', 'from', 'func',
  'function', 'go', 'if', 'implements', 'import', 'in', 'interface', 'is', 'lambda', 'let',
  'match', 'mut', 'new', 'none', 'not', 'null', 'or', 'package', 'pass', 'private', 'pub',
  'public', 'raise', 'readonly', 'return', 'self', 'static', 'struct', 'super', 'switch',
  'this', 'throw', 'true', 'try', 'type', 'typeof', 'undefined', 'var', 'void', 'while', 'with', 'yield',
  'None', 'True', 'False',
])

const HASH_COMMENT_EXT = /\.(?:py|sh|bash|zsh|yml|yaml|toml|rb|dockerfile|env|ini|conf)$/i
const TOKEN_RE = /('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g

export function HighlightLine({ text, path }: { text: string; path: string }) {
  if (!text) return null
  const isHashLang = HASH_COMMENT_EXT.test(path)
  let commentIndex = -1
  let inQuote: string | null = null
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inQuote) {
      if (ch === '\\') {
        i++
      } else if (ch === inQuote) {
        inQuote = null
      }
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      inQuote = ch
      continue
    }
    if (!isHashLang && ch === '/' && text[i + 1] === '/') {
      commentIndex = i
      break
    }
    if (isHashLang && ch === '#') {
      commentIndex = i
      break
    }
  }

  const codePart = commentIndex >= 0 ? text.slice(0, commentIndex) : text
  const commentPart = commentIndex >= 0 ? text.slice(commentIndex) : ''

  const out: ReactNode[] = []
  let last = 0
  let k = 0
  for (const match of codePart.matchAll(TOKEN_RE)) {
    const index = match.index ?? 0
    if (index > last) out.push(codePart.slice(last, index))
    const tok = match[0]
    const first = tok[0]
    if (first === '"' || first === "'" || first === '`') {
      out.push(<span key={k++} className="hl-str">{tok}</span>)
    } else if (first >= '0' && first <= '9') {
      out.push(<span key={k++} className="hl-num">{tok}</span>)
    } else if (KEYWORDS.has(tok)) {
      out.push(<span key={k++} className="hl-kw">{tok}</span>)
    } else {
      out.push(tok)
    }
    last = index + tok.length
  }
  if (last < codePart.length) out.push(codePart.slice(last))
  if (commentPart) out.push(<span key={k++} className="hl-com">{commentPart}</span>)

  return <>{out}</>
}
