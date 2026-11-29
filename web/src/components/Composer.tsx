import { useRef, useState } from 'react'

interface Props {
  placeholder: string
  disabled?: boolean
  busy?: boolean
  onSubmit: (text: string) => void
  onStop?: () => void
}

// 底部输入框：一行文字，右下角一个圆形按钮。运行中按钮变成「停止」。
export function Composer({ placeholder, disabled, busy, onSubmit, onStop }: Props) {
  const [text, setText] = useState('')
  const box = useRef<HTMLTextAreaElement>(null)
  const ready = Boolean(text.trim()) && !disabled

  const fit = (el: HTMLTextAreaElement) => {
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`
  }
  const send = () => {
    if (!ready) return
    onSubmit(text.trim())
    setText('')
    if (box.current) box.current.style.height = 'auto'
  }

  return (
    <form
      className="composer"
      onSubmit={(e) => {
        e.preventDefault()
        send()
      }}
    >
      <textarea
        ref={box}
        rows={1}
        value={text}
        disabled={disabled}
        placeholder={placeholder}
        aria-label="给 puffin 的消息"
        onChange={(e) => {
          setText(e.target.value)
          fit(e.target)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            send()
          }
        }}
      />
      {busy ? (
        <button type="button" className="composer-btn" onClick={onStop} aria-label="停止" title="停止，之后可从检查点续跑">
          <svg viewBox="0 0 16 16" aria-hidden>
            <rect x="4.5" y="4.5" width="7" height="7" rx="1.5" fill="currentColor" />
          </svg>
        </button>
      ) : (
        <button type="submit" className="composer-btn" data-ready={ready} disabled={!ready} aria-label="发送" title="发送（Enter）">
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" />
          </svg>
        </button>
      )}
    </form>
  )
}
