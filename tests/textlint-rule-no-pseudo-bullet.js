/**
 * Tests for the pseudo-bullet rule behind ~/.claude/hooks/check-writing-style.js.
 *
 *   bun run tests/textlint-rule-no-pseudo-bullet.js
 */
import { TextlintKernel } from "@textlint/kernel@15.8.0";
import markdownPlugin from "@textlint/textlint-plugin-markdown@15.8.0";
import rule from "../.chezmoitemplates/agents/textlint-rules/textlint-rule-no-pseudo-bullet.js";

const kernel = new TextlintKernel();

const options = {
  ext: ".md",
  plugins: [{ pluginId: "markdown", plugin: markdownPlugin.default ?? markdownPlugin }],
  rules: [{ ruleId: "no-pseudo-bullet", rule, options: true }],
};

const hits = async (text) => {
  const { messages } = await kernel.lintText(text, options);
  return messages.map((m) => [m.line, text.slice(...m.range)]);
};

const failures = [];
let checks = 0;

const check = (label, actual, expected) => {
  checks += 1;
  const [a, e] = [JSON.stringify(actual), JSON.stringify(expected)];
  if (a !== e) failures.push(`${label}\n      expected: ${e}\n      actual:   ${a}`);
};

const cases = [
  ["・項目1\n・項目2", [[1, "・"]]],
  ["• item one\n• item two", [[1, "•"]]],
  ["前置き:\n◦ 補足", [[2, "◦"]]],
  ["・段落1\n\n・段落2", [[1, "・"], [3, "・"]]],
  ["　・全角字下げ", [[1, "・"]]],
  ["- ・二重の記号", [[1, "・"]]],
  ["> ・引用内", [[1, "・"]]],
  ["- 項目1\n  - 項目2", []],
  ["東京・大阪・名古屋で開催します。", []],
  ["```\n・コードブロック\n```", []],
  ["`・` は中黒です。", []],
];

for (const [text, expected] of cases) {
  check(text, await hits(text), expected);
}

console.log(`${checks - failures.length}/${checks} passed`);
for (const failure of failures) console.error(`  x ${failure}`);
if (failures.length > 0) process.exit(1);
