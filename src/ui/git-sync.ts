import * as vscode from "vscode";
import { clientFileIgnored } from "../git/client-file";
import { clientGitReady } from "../git/client-state";
import { gitSyncTrigger, type GitHead } from "./git-sync-trigger";
import { services, workspaceFileIsDirty } from "./services";

interface GitRepository {
  rootUri: vscode.Uri;
  state: {
    HEAD?: Omit<GitHead, "branch"> & { name?: string };
    rebaseCommit?: unknown;
    mergeChanges: readonly unknown[];
    onDidChange: vscode.Event<void>;
  };
}

interface GitApi {
  repositories: readonly GitRepository[];
  getRepository(uri: vscode.Uri): GitRepository | null;
  onDidOpenRepository: vscode.Event<GitRepository>;
  onDidCloseRepository: vscode.Event<GitRepository>;
}

interface GitExtension {
  enabled: boolean;
  onDidChangeEnablement: vscode.Event<boolean>;
  getAPI(version: 1): GitApi;
}

interface Watch {
  head?: GitHead;
  timer?: ReturnType<typeof setTimeout>;
  running: boolean;
  queued: boolean;
  dispose: () => void;
}

function readHead(repo: GitRepository): GitHead {
  const head = repo.state.HEAD;
  return { branch: head?.name, commit: head?.commit, ahead: head?.ahead, upstream: head?.upstream && { ...head.upstream } };
}

function gitBusy(repo: GitRepository): boolean {
  return Boolean(repo.state.rebaseCommit) || repo.state.mergeChanges.length > 0;
}

export function installGitSync(
  context: vscode.ExtensionContext,
  refresh: () => Promise<void>,
  runCheck: (work: () => Promise<void>) => Promise<void> = (work) => work(),
): void {
  if (!("extensions" in vscode) || !vscode.extensions.getExtension) return;
  const watches = new Map<string, Watch>();
  let registrations: vscode.Disposable[] = [];
  let generation = 0;

  async function check(repo: GitRepository, head: GitHead, activeApi: GitApi, watch: Watch): Promise<void> {
    const { branch, commit } = head;
    if (!branch || !commit) return;
    const s = services(context);
    if (!s.settings.afterGitChange) return;
    const key = repo.rootUri.toString();
    const folders = new Map((vscode.workspace.workspaceFolders ?? [])
      .filter((folder) => activeApi.getRepository(folder.uri)?.rootUri.toString() === key)
      .map((folder) => [folder.uri.toString(), folder]));
    if (!folders.size) return;
    const projects = await s.state.listProjects({ readOnly: true });
    for (const project of projects) {
      const folder = folders.get(project.workspaceUri);
      if (!folder) continue;
      const sameCheckout = () => {
        const current = readHead(repo);
        return watches.get(key) === watch && !gitBusy(repo) && current.branch === head.branch &&
          current.commit === head.commit && vscode.workspace.getWorkspaceFolder(folder.uri)?.uri.toString() === project.workspaceUri;
      };
      if (!sameCheckout()) return;
      const offerSync = (message: string) => {
        void vscode.window.showInformationMessage(message, "Sync").then((choice) => {
          if (choice === "Sync") return vscode.commands.executeCommand("privateAiConfig.sync", project.workspaceUri);
        });
      };
      const root = folder.uri.fsPath;
      let changedPaths: string[] = [];
      const isCurrent = () => sameCheckout() && !changedPaths.some((dest) => workspaceFileIsDirty(root, dest));
      const result = await s.engine(folder.uri.fsPath, { review: async () => undefined }).checkAfterGitChange(project, {
        onPlan: (plan) => { changedPaths = plan.items.filter((item) => item.action !== "NONE").map((item) => item.dest); },
        isCurrent,
        canApply: async () => {
          if (!isCurrent()) return false;
          for (const dest of changedPaths) {
            if (!await clientFileIgnored(root, dest)) return false;
          }
          const current = services(context).settings;
          if (!current.afterGitChange || current.remote !== s.settings.remote ||
            current.branch !== s.settings.branch || JSON.stringify(current.patterns) !== JSON.stringify(s.settings.patterns) ||
            JSON.stringify(current.excludes) !== JSON.stringify(s.settings.excludes)) return false;
          return await clientGitReady(repo.rootUri.fsPath, branch, commit) && isCurrent();
        },
      }).catch(() => {
        if (changedPaths.length && sameCheckout()) offerSync("Private AI could not finish Auto Sync for " + folder.name + ".");
      });
      if (!sameCheckout()) continue;
      void refresh();
      if (result?.status === "synced") {
        void vscode.window.showInformationMessage("Private AI synced changes for " + folder.name + ".");
      } else if (result?.status === "pulled") {
        void vscode.window.showInformationMessage("Private AI pulled clean updates for " + folder.name + ".");
      } else if (changedPaths.length && result?.status === "cancelled") {
        offerSync("Private AI has changes that need manual sync for " + folder.name + ".");
      } else if (result?.status === "pulled-not-pushed") {
        offerSync("Private AI could not publish changes for " + folder.name + ".");
      } else if (result?.status === "blocked" && (result.reason === "offline" || result.reason === "auth")) {
        offerSync("Private AI could not check the private profile for " + folder.name + ".");
      }
    }
  }

  function attach(repo: GitRepository, activeApi: GitApi): void {
    const key = repo.rootUri.toString();
    if (watches.has(key)) return;
    const schedule = () => {
      clearTimeout(watch.timer);
      watch.timer = setTimeout(() => void run(), 350);
    };
    const run = async () => {
      if (watches.get(key) !== watch || gitBusy(repo)) return;
      if (watch.running) {
        watch.queued = true;
        return;
      }
      const head = readHead(repo);
      const trigger = gitSyncTrigger(watch.head, head);
      if (!trigger) {
        watch.head = head;
        return;
      }
      watch.running = true;
      try {
        // Wait out a checkout, merge or rebase even if the Git API reports an intermediate HEAD.
        if (head.commit && !await clientGitReady(repo.rootUri.fsPath, head.branch, head.commit)) return;
        const latest = readHead(repo);
        if (watches.get(key) !== watch || gitBusy(repo) || latest.branch !== head.branch || latest.commit !== head.commit) return;
        void refresh();
        if (trigger === "refresh") {
          watch.head = head;
        } else {
          await runCheck(async () => {
            watch.head = head;
            await check(repo, head, activeApi, watch);
          });
        }
      } catch {
        // A background check can be retried from Sync without surfacing Git stderr.
      } finally {
        watch.running = false;
        if (watch.queued && watches.get(key) === watch) {
          watch.queued = false;
          schedule();
        }
      }
    };
    const watch: Watch = {
      head: gitBusy(repo) ? undefined : readHead(repo), running: false, queued: false,
      dispose: () => { clearTimeout(watch.timer); listener.dispose(); },
    };
    const listener = repo.state.onDidChange(schedule);
    watches.set(key, watch);
  }

  function detach(key: string): void {
    watches.get(key)?.dispose();
    watches.delete(key);
  }

  function clear(): void {
    for (const repo of watches.keys()) detach(repo);
    for (const registration of registrations) registration.dispose();
    registrations = [];
  }

  async function configure(): Promise<void> {
    const revision = ++generation;
    clear();
    if (!services(context).settings.afterGitChange) return;
    const extension = vscode.extensions.getExtension<GitExtension>("vscode.git");
    if (!extension) return;
    const git = extension.isActive ? extension.exports : await extension.activate();
    if (revision !== generation || !git) return;
    const attachRepos = (enabled: boolean) => {
      for (const repo of watches.keys()) detach(repo);
      for (const registration of registrations.splice(1)) registration.dispose();
      if (!enabled || revision !== generation) return;
      const active = git.getAPI(1);
      for (const repo of active.repositories) attach(repo, active);
      registrations.push(active.onDidOpenRepository((repo) => attach(repo, active)), active.onDidCloseRepository((repo) => detach(repo.rootUri.toString())));
    };
    registrations.push(git.onDidChangeEnablement(attachRepos));
    attachRepos(git.enabled);
  }

  const reload = () => { void configure().catch(() => { }); };
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((event) => {
    if (event.affectsConfiguration("privateAiConfig.sync.afterGitChange")) reload();
  }), { dispose: () => { ++generation; clear(); } });
  reload();
}
