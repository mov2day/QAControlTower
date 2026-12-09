import { Component, type ErrorInfo, type ReactNode } from 'react'

interface Props {
  /** Changing this (the route, say) clears the error, so moving elsewhere recovers the page. */
  resetKey: string
  children: ReactNode
}

interface State {
  error: Error | null
  resetKey: string
}

/** Keeps a rendering error on one page from blanking the whole Tower: the navigation stays usable. */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, resetKey: this.props.resetKey }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error }
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    return props.resetKey === state.resetKey ? null : { error: null, resetKey: props.resetKey }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[tower] a page failed to render:', error, info.componentStack)
  }

  render() {
    const { error } = this.state
    if (!error) return this.props.children
    return (
      <section className="page-error" role="alert">
        <h2>This page could not be shown</h2>
        <p>
          Something went wrong while drawing it. Your data is not affected: the Tower itself is still running,
          and the other pages still work.
        </p>
        <p className="meta">
          <code>{error.message || String(error)}</code>
        </p>
        <div className="row">
          <button type="button" className="primary" onClick={() => this.setState({ error: null })}>
            Try again
          </button>
          <button type="button" onClick={() => window.location.reload()}>
            Reload the page
          </button>
        </div>
      </section>
    )
  }
}
