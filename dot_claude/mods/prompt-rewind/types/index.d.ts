export type OpenPrompt = string | null

declare module 'claude-code' {
  interface PluginState {
    'prompt-rewind': { open: OpenPrompt }
  }
}
