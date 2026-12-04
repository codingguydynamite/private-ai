interface Token {
  text: string;
  start: number;
  end: number;
}

export function removePrivateAiSettings(contents: string): string {
  const tokens: Token[] = [];
  const lex = /\s+|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\\\r\n]|\\[^\r\n])*"|[{}\[\]:,]|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/y;
  while (lex.lastIndex < contents.length) {
    const match = lex.exec(contents);
    if (!match) throw new Error("Invalid settings syntax");
    if (!/^[\s/]/.test(match[0])) tokens.push({ text: match[0], start: match.index, end: lex.lastIndex });
  }
  if (!tokens.length) return contents;
  // Validate JSONC before using token positions to edit the shared settings file.
  const closing = (text?: string) => text === "}" || text === "]";
  const trailing = (i: number) => tokens[i].text === "," && closing(tokens[i + 1]?.text)
    && !["{", "[", ","].includes(tokens[i - 1]?.text);
  const parsed: unknown = JSON.parse(tokens.filter((_, i) => !trailing(i)).map(t => t.text).join(" "));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Settings must be an object");

  const removals: Array<Pick<Token, "start" | "end">> = [];
  let depth = 1;
  let property = 1;
  let lastKeptComma: Token | undefined;
  for (let i = 1; i < tokens.length; i++) {
    const token = tokens[i];
    if (depth === 1 && (token.text === "," || token.text === "}") && property < i) {
      const key: unknown = JSON.parse(tokens[property].text);
      if (typeof key === "string" && key.startsWith("privateAiConfig.")) {
        removals.push({ start: tokens[property].start, end: tokens[i - 1].end });
        if (token.text === ",") removals.push(token);
        else if (lastKeptComma) removals.push(lastKeptComma);
      } else {
        lastKeptComma = token.text === "," ? token : undefined;
      }
      property = i + 1;
    }
    if (token.text === "{" || token.text === "[") depth++;
    if (closing(token.text)) depth--;
  }

  let result = contents;
  for (const { start, end } of removals.sort((a, b) => b.start - a.start)) {
    result = result.slice(0, start) + result.slice(end);
  }
  return result;
}
