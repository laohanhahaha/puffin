import { Component, StrictMode, type ErrorInfo, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource/ibm-plex-sans/400.css'
import '@fontsource/ibm-plex-sans/500.css'
import '@fontsource/ibm-plex-mono/400.css'
import '@fontsource/ibm-plex-mono/500.css'
import '@fontsource/nunito/latin-800.css'
import './styles/base.css'
import './styles/shell.css'
import './styles/thread.css'
import './styles/review.css'
import './styles/pages.css'
import App from './App.tsx'

class AppErrorBoundary extends Component<{ children: ReactNode }, { error?: Error }> {
  state: { error?: Error } = {}
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('puffin render error:', error, info.componentStack)
  }
  render() {
    if (this.state.error) {
      return (
        <main style={{ padding: 32, maxWidth: 680, margin: '0 auto', fontFamily: 'var(--sans)' }}>
          <h1 style={{ fontSize: 18, marginBottom: 10 }}>界面渲染出错</h1>
          <pre style={{ padding: 12, borderRadius: 6, background: 'var(--side)', overflow: 'auto', whiteSpace: 'pre-wrap' }}>
            {this.state.error.message}
            {'\n'}
            {this.state.error.stack}
          </pre>
          <button type="button" className="btn btn-primary" style={{ marginTop: 12 }} onClick={() => window.location.reload()}>
            重新加载
          </button>
        </main>
      )
    }
    return this.props.children
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </StrictMode>,
)
