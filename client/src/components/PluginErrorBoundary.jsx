import { Component } from 'react';

/** A plugin slot on a learner page: if it throws, the page carries on without it. */
export default class PluginErrorBoundary extends Component {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error) { console.error('[plugin]', error); }
  render() { return this.state.failed ? null : this.props.children; }
}
