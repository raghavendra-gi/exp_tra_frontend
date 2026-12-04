import { Component } from 'react';

/*
 * Safety net: if a page throws while it renders (or inside one of its effects), React removes the WHOLE app from the
 * screen and leaves a blank white page with no explanation. This shows a message instead, with the error text (so it
 * can be reported) and a way out. Going to another page (the address changes) clears the message by itself.
 */
export default class ErrorBoundary extends Component {
  state = { error: null };

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error('[app] a page crashed:', error, info?.componentStack);
  }

  componentDidMount() {
    window.addEventListener('hashchange', this.clear);
  }

  componentWillUnmount() {
    window.removeEventListener('hashchange', this.clear);
  }

  clear = () => { if (this.state.error) this.setState({ error: null }); };

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div role="alert" className="card" style={{ maxWidth: 560, margin: '12vh auto', padding: 24, textAlign: 'center' }}>
        <h2 style={{ marginTop: 0 }}>Something went wrong on this page</h2>
        <p>The rest of the app is fine. Try again, or go back to your home page.</p>
        <p style={{ fontSize: 12, opacity: 0.7, overflowWrap: 'anywhere' }}>{String(error?.message || error)}</p>
        <button type="button" className="btn btn-primary" onClick={this.clear}>Try again</button>
        {' '}
        <button type="button" className="btn btn-outline" onClick={() => { window.location.hash = '#/'; }}>Go to home page</button>
      </div>
    );
  }
}