export function quoteShellArgument(value: string, shell: "powershell" | "posix"): string {
  if (/[\p{Cc}\p{Cf}]/u.test(value)) throw new Error("Argument contains terminal control characters");
  const escaped = shell === "powershell"
    ? value.replace(/['\u2018\u2019\u201A\u201B]/g, "$&$&")
    : value.replaceAll("'", "'\\''");
  return "'" + escaped + "'";
}
