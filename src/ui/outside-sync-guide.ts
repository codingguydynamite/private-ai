import { validateDestPath } from "../core/paths";
import { quoteShellArgument } from "./shell-arguments";

export function untrackCommand(dest: string, shell: "powershell" | "posix"): string {
  validateDestPath(dest);
  return "git --literal-pathspecs rm --cached -- " + quoteShellArgument(dest, shell);
}
