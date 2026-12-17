# <img src="https://raw.githubusercontent.com/codingguydynamite/private-ai/main/media/private-ai-icon.png" width="48" height="48" align="absmiddle" alt=""> Private AI

**Share your AI coding setup with your team while keeping it out of the client’s Git repository.**

Private AI is a free, open-source VS Code extension that syncs coding instructions, skills, prompts, and settings through a private Git repository. Your files stay in their usual places inside the workspace, where your coding agents can use them.

I built it for a familiar problem. Your team improves a skill or an `AGENTS.md` file, and everyone should benefit from that work. With Private AI, teammates can pull the latest version, see what changed, and resolve overlapping edits without passing files around by hand. All you need for manual sync is VS Code, Git, and a private repository.

[Install from the VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=codingguydynamite.private-ai) · [Source code on GitHub](https://github.com/codingguydynamite/private-ai)

## Get started

1. **Install Private AI.** In VS Code Extensions, search for `codingguydynamite.private-ai`. Open a trusted workspace and make sure Git is available where the workspace runs.
2. **Create a private Git repository.** You can leave it empty when creating it. Set up Git authentication on the machine or remote host where your VS Code workspace runs. Creating the first branch, creating a project, and publishing changes require write access.
3. **Connect a repository for this workspace folder.** Open **Private AI** in the Activity Bar and choose **Connect Repository**. Each folder remembers its own repository, branch, and project, including when you open several VS Code windows. You can connect folders to different repositories or use the same remote from separate checkouts. Enter the Git URL and select a branch. If the repository is empty, choose a name such as `main`. Private AI will create and push the first commit. If your Git author name or email is missing, Private AI asks for the missing details.
4. **Choose a project.** In the last step of **Connect Repository**, select a project from the list. If the branch has no projects, enter a name. Private AI creates the project, pushes it, and links it to this folder automatically. Reconnecting opens this step again. Choosing the same project keeps your sync history. You can also use **Create Project** and **Link Project** separately after connecting.
5. **Review your paths and sync.** Use the sidebar gear icon or VS Code User Settings to review the paths Private AI discovers. Save your changes and select **Sync** to publish them to the shared project.

To install a downloaded `.vsix`, open the Command Palette and choose **Extensions: Install from VSIX...**.

In a multi-root window, the sidebar follows the active editor’s project folder. Use the Command Palette to pick a different folder. Disconnecting a repository revokes agent access for that folder.

**Disconnect Repository** works offline, even if the remote was deleted. Private AI archives the local clone under the folder’s `backups/_clone` directory in extension storage and keeps the project link and sync history. To switch repositories or branches, choose **Unlink Project** first. This action is also available after disconnecting.

Each workspace folder links to one project. Share the project name, repository URL, and branch with your teammates so they can link their own checkouts. When someone publishes a change with **Sync**, everyone else can fetch it with **Sync** or **Pull**. Anyone with read access to the private repository can read its projects and Git history.

**Unlink Project** leaves your files in place and stops syncing that folder. When you link the same folder to the same project, repository, and branch again, Private AI uses the last synced versions to compare edits made while the folder was unlinked.

## Manage files

The sidebar lists files under **Managed by Private AI** and **Outside sync**. Defaults cover paths such as `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.github/copilot-instructions.md`, `.claude/`, and `.codex/`. To discover an additional folder such as `.agents/skills/`, add it to **Managed Patterns**. Use workspace-relative paths with `/` separators and a trailing `/` for folders.

Use **Exclude Patterns** to skip a path, including a file already in a project or previously synced. Files tracked by the project repository stay outside sync. Built-in exclusions also skip paths such as `.env` and private key files.

Private AI adds ignore rules to the local Git exclude file (`.git/info/exclude`) by default. Choose `gitignore` to use the workspace’s `.gitignore`, or `none` to manage ignore rules yourself. A manual sync in VS Code asks before updating `.gitignore`.

### Move a tracked file into Private AI

1. Under **Outside sync**, choose **Bring Back into Sync**, then **Copy untrack command**.
2. Run the copied command from the project’s Git root. It stages the removal from tracking and keeps your local copy. Review and commit the removal.
3. Select **Recheck** and follow the prompts to confirm the ignore rule and sync the file.

Older Git commits retain their copies. If you need to remove those too, **Open history-rewrite guide** opens GitHub’s instructions for a separate, manual process.

## Sync and resolve conflicts

| Action | What it does |
| --- | --- |
| **Sync** | Fetches incoming changes, merges compatible edits, and pushes eligible saved changes to the private branch. |
| **Pull** | Reviews and applies incoming changes to the workspace. |
| **Show Status** | Previews pending changes using the local private clone. |
| **Auto Sync** | Pulls private updates when the current branch changes commit. Publishes eligible saved changes when VS Code detects a push. |

When edits overlap, open **Sync** to compare your changes with your colleague’s. Choose a version or edit the merged draft. Private AI backs up existing workspace files before overwriting or deleting them, subject to the configured backup retention.

If sync stops because the extension's private Git clone has uncommitted changes, choose **Open repository** to inspect them. Choose **Back up and discard** to save those edits and restore the clone to its last commit. The backup is under `backups/_clone/` in the extension's storage directory. It includes working copies of changed files and a separate Git patch for staged changes.

**Auto Sync** is on by default. After the first successful sync, a change to the current branch commit triggers a private pull. A detected push triggers a full private sync, including saved local additions and updates. In a VS Code terminal with trusted shell integration, a successful plain `git pull` or `git push` also triggers the corresponding action when Git reports everything is up to date. In an external terminal, detection requires an observable branch or upstream change. Changed paths must already be ignored by the project repository. Use **Sync** to review conflicts, merges, deletions, or warnings, and save any open edits to affected files before syncing.

Your private branch has its own Git history. Private AI prefixes its commits with `pai:` when it initializes a repository, creates a project, or publishes changes. If a change to `AGENTS.md` depends on a feature branch in the project repository, time your private **Sync** for when teammates are ready to use those instructions.

## Sync with an AI agent

In a linked workspace, open **Private AI → Actions → Connect External Agent**. Have Node.js on the workspace host's PATH so your agent can start the local MCP server. Save any open edits before syncing.

### GitHub Copilot in VS Code

1. Choose **Connect GitHub Copilot** and confirm access for the linked workspace. This option is available in versions of VS Code that support MCP servers registered by extensions.
2. Open Copilot Chat in that workspace and start an agent session with a model that supports tools. The extension supplies the **Private AI** MCP server to VS Code. To check that it's available in your session, open **Chat: Open Customizations → MCP Servers** and look for **Private AI**. Approve any server trust request from VS Code.
3. Ask Copilot to sync your AI files using Private AI.

### Claude Desktop, Claude Code, Codex, and other MCP clients

Choose your client from **Connect External Agent**.

- **Connect Claude Code** registers the server for the workspace using the executable bundled with the Claude Code extension, when available, or the `claude` CLI. Restart Claude Code in that project and ask it to resolve conflicts and sync your Private AI project.
- **Copy Claude Code MCP command** generates a `claude mcp add --scope local` command for PowerShell or Bash/Zsh (including Git Bash). Run it in the linked project folder with the Claude CLI installed. Then open a new session in that folder from the CLI or the **Code** tab in Claude Desktop.
- **Copy Claude Desktop MCP configuration** generates the JSON for the linked workspace. In Claude Desktop on the same machine, open **Settings → Developer → Edit Config**. Add the copied `mcpServers` section. If that section already exists, add or replace its `private-ai` entry. Save the file, fully quit Claude Desktop, and reopen it. Claude Desktop starts the server using Node.js. See the [Claude Desktop setup guide](https://modelcontextprotocol.io/docs/develop/connect-local-servers).
- **Start Codex with Private AI** launches a Codex session with the tools attached. To keep the registration for future sessions, use **Copy Codex MCP configuration** and add the block to `.codex/config.toml` in the trusted project. The copied paths are specific to your machine. Add `.codex/config.toml` to **Exclude Patterns** if you keep the registration there.
- **Copy settings for another MCP client** copies a stdio server configuration for clients that accept it. Use project-local settings for the linked workspace.

### Prompts to try

> Sync my AI files with Private AI.

> Use Private AI to sync my AI files. Resolve conflicts using the current project code, keep compatible edits from both sides, and ask me if the right resolution is unclear.

Ask **“Which AI files are outside sync because my project Git tracks them?”** The MCP tool `listOutsideSync` lists matching files in the linked workspace and skips intentional exclusions and local-only files. Ask **“Help me sync AGENTS.md with Private AI”** to get the untrack command for your shell. Removing earlier copies from Git history is a separate manual operation.

The MCP tools `planSync`, `readConflict`, and `applySync` plan changes, read overlapping text, and apply sync decisions. Each connection is scoped to one linked workspace. For code-aware conflict resolution, give the agent access to the project. If several linked folders are open, name the folder you want to sync in your prompt.

A full sync pauses when conflicts remain unresolved. To publish the other changes first, ask the agent to skip the unresolved conflicts and sync the remaining files.

Connecting an agent authorizes it to read conflict text and apply requested syncs, including conflict resolutions, deletions and pushes. Your selected model and its provider may receive conflict text. Ask the agent to resolve conflicts and sync. It applies the current plan directly and asks you in chat if a choice is ambiguous. Use **Disconnect external agents** to revoke MCP access for the linked workspace.

## Settings

Search for `privateAiConfig` in VS Code User Settings. Each setting below uses that prefix.

| Setting | What it controls |
| --- | --- |
| `managedPatterns` | Exact file paths and folders to discover in the workspace. |
| `excludePatterns` | Paths to skip, including paths already in a project. The Claude scheduler runtime file `scheduled_tasks.lock` is automatically excluded. |
| `ignoreTarget` | Where to manage ignore rules. Choose `exclude` (default), `gitignore`, or `none`. |
| `sync.afterGitChange` | Turns Auto Sync on or off. Defaults to `true`. |
| `backupRetention` | Number of backup runs kept per linked project. Defaults to `10`. |

## Uninstall

Uninstall **Private AI** in VS Code and restart VS Code to complete the removal. Cleanup removes each workspace folder’s local private clone, project links, sync history, backups, and MCP runtime. It also removes `privateAiConfig.*` entries from the user settings files of VS Code profiles where Private AI was activated. Extension updates retain this data.

For a full reset, close all VS Code windows and restart VS Code **before reinstalling**. Reinstalling immediately can cancel cleanup. If Private AI detects a replacement of the same version on activation, it starts disconnected and offers **Show Backup** for the previous project data. User settings are retained in this case.

Your workspace files, Git ignore rules, and private remote repository stay in place. External MCP registrations added in Claude Desktop, Claude Code, Codex, or another client can be removed in that client.

Private AI is MIT-licensed. If something feels clunky or you have an idea, [open an issue on GitHub](https://github.com/codingguydynamite/private-ai/issues).
