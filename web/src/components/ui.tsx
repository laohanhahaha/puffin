import { useState, type ReactNode } from 'react'

export function CopyButton({ text, label = '复制' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <button
      type="button"
      className="btn-text"
      onClick={() => {
        void navigator.clipboard?.writeText(text)
        setCopied(true)
        window.setTimeout(() => setCopied(false), 1500)
      }}
    >
      {copied ? '已复制' : label}
    </button>
  )
}

function tone(line: string) {
  if (/^(FAILED|FAIL\b|--- FAIL|E\s)|\bfailed\b|Error\b/.test(line)) return 'bad'
  if (/\bpassed\b|^ok\s|^PASS\b/.test(line)) return 'good'
  return undefined
}

// 测试输出：失败行标红，通过行标绿。
export function LogText({ text }: { text: string }) {
  return (
    <pre className="code">
      {text.split('\n').map((l, i) => (
        <span key={i} className="code-line" data-tone={tone(l)}>
          {l}
          {'\n'}
        </span>
      ))}
    </pre>
  )
}

// report.json 的语法着色：只给键和字面量上色，字符串和数字保持正文色，避免满屏彩色。
export function JsonCode({ value }: { value: unknown }) {
  const text = JSON.stringify(value, null, 2)
  const out: ReactNode[] = []
  const re = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b/g
  let last = 0
  let k = 0
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push(text.slice(last, m.index))
    if (m[1] && m[2]) {
      out.push(
        <span key={k++} className="j-key">
          {m[1]}
        </span>,
      )
      out.push(m[2])
    } else if (m[1]) out.push(m[1])
    else
      out.push(
        <span key={k++} className="j-lit">
          {m[3]}
        </span>,
      )
    last = re.lastIndex
  }
  out.push(text.slice(last))
  return <pre className="code json">{out}</pre>
}
