export type IsOpen = boolean

declare module 'claude-code' {
  interface PluginState {
    'collapse-diff': { isOpen: StateFamily<IsOpen> }
  }
}
