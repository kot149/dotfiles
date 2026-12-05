import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";

export default function (pi: ExtensionAPI) {
  pi.on("before_agent_start", (event) => {
    const instructions = event.systemPrompt[0];
    const patched = instructions?.replace(
      /^(# 3\. Cleanup\r?\n(?:After smoke proof: permanent|Permanent) fix\/feature: )update docs\/changelog(; delete throwaway scripts\.)$/m,
      "$1update docs/changelog only when warranted, respecting each document's existing purpose, scope, and level of detail$2",
    );
    if (patched === undefined || patched === instructions) return;

    const systemPrompt = event.systemPrompt.slice();
    systemPrompt[0] = patched;
    return { systemPrompt };
  });
}
