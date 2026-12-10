export type OpenPrompt = string | null

declare module 'claude-code' {
  interface PluginState {
    'custom-user-message': { open: OpenPrompt }
  }
}
