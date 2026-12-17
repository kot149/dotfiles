export type Rejected = readonly string[]
export type IsOpen = boolean

declare module 'claude-code' {
  interface PluginState {
    'hide-rejected-reply': { rejected: Rejected; isOpen: StateFamily<IsOpen> }
  }
}
