import { Component, StrictMode, type ErrorInfo, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import './styles.css'

interface BoundaryState {
  hasError: boolean
  message: string
}

class AppErrorBoundary extends Component<{ children: ReactNode }, BoundaryState> {
  state: BoundaryState = { hasError: false, message: '' }

  static getDerivedStateFromError(error: Error): BoundaryState {
    return { hasError: true, message: error?.message || '页面渲染遇到异常' }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[EchoLab UI Boundary]', error, info)
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="api-boot-screen">
          <div className="api-boot-card">
            <h2 className="api-boot-title">EchoLab 界面正在恢复</h2>
            <p className="api-boot-desc">
              刚刚发生了热更新或临时渲染异常（{this.state.message}）。你的词本、进度与本地数据库完好无损。
            </p>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => window.location.reload()}
            >
              立即刷新恢复
            </button>
          </div>
        </div>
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
  </StrictMode>
)
