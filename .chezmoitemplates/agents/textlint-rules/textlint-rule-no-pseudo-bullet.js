/**
 * Flag lines that start with a bullet character (`・`, `•`, `◦`, ...) instead of Markdown list syntax. Renderers show them as one run-on paragraph, since the soft line breaks between them collapse.
 *
 * Only the first such line of each paragraph is reported, so a pseudo list yields one finding.
 */

// Leading indentation and blockquote markers, then the bullet character.
const PSEUDO_BULLET = /^(?:[ \t　]|>)*([・･•◦‣⁃▪])/;

const ADVICE =
  "記号の箇条書き → Markdownでは行頭の `・` `•` `◦` などは箇条書きにならず、改行も詰まって1段落に表示される。`- ` の箇条書きにし、入れ子は2スペースで字下げする" +
  " (例: 「・項目」→「- 項目」、「 ◦ 補足」→「  - 補足」)";

function linter(context) {
  const { Syntax, RuleError, report, getSource, locator } = context;

  return {
    [Syntax.Paragraph](node) {
      const source = getSource(node);
      let offset = 0;
      for (const line of source.split("\n")) {
        const match = line.match(PSEUDO_BULLET);
        if (match) {
          const start = offset + match[0].length - match[1].length;
          report(node, new RuleError(ADVICE, { padding: locator.range([start, start + 1]) }));
          return;
        }
        offset += line.length + 1;
      }
    },
  };
}

export default { linter, fixer: linter };
