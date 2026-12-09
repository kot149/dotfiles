export type Prompt = { id: string; text: string }

declare module 'claude-code' {
  interface PluginState {
    'prompt-nav': { prompts: Shaped<Prompt[]> }
  }
}
