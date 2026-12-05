# AGENTS.md — rules for the implementing model

You are implementing the **private-ai** VS Code extension in TypeScript.
Use the implementation and tests to verify extension behaviour. `README.md` describes the user workflow.

## How you work (every session)

1. Read the relevant code, tests, and documentation before making changes.
2. Write any required tests before implementing the change.
3. Use Biome for linting and formatting. Run `npm run format` after editing source or tests. Follow the file exclusions in `biome.json` and `.gitignore`. Biome skips `package-lock.json`.
4. Run `npm run check` before finishing. Fix every error and repeat until it passes.

If a rule below blocks the work, raise the question with the user.
Do not guess about operations that can lose data.

## Commands

| Command | Meaning |
|---|---|
| `npm run format` | Apply Biome formatting to project files. |
| `npm run biome:check` | Check lint rules, formatting and import order with Biome in read-only CI mode. |
| `npm run lint` | Run ESLint on `src` and `test`, then run `npm run biome:check`. |
| `npm run check` | Run the TypeScript typecheck, `npm run lint` and all Vitest tests, in that order. |
| `npm run trivy` | Scan dependencies, including dev dependencies. CI runs this separately on Linux and fails on any detected vulnerability. |
| `npm run build` | esbuild bundle to `dist/extension.js` |
| `npm run test` | vitest only |
| `npm run package` | build the `.vsix` |

## Hard rules (never break these)

1. Never write to a workspace file without a backup of the previous content.
2. Never change the baseline before the file writes it describes have been verified.
3. Never run `git push --force`, `git push -f`, `git clean`, or `git rm --cached`.
4. `git reset --hard` is allowed in exactly one place: `undoRunCommit`, with its guard.
5. Never apply AI output to a workspace file without an explicit user decision.
6. Never send file content to a non-loopback AI endpoint without stored consent.
7. Never put file content, URLs with credentials, or API keys in logs or error messages.
8. Every path that comes from the repo, a manifest, or state goes through `paths.ts`.
9. Git is started with `spawn` and an argument array. Never build a shell string.
10. Tests never use the network. Remotes are local bare repositories. AI is a fake provider.

## Code rules

- Files under `src/core` and `src/git` must **not** import `vscode`. Only `src/ui` and
  `src/extension.ts` may. ESLint enforces this.
- Use the types in `src/core/types.ts` exactly as written. Do not rename or reshape them.
  If a type is missing a field, raise the question with the user.
- Runtime dependencies: `zod` only. Do not add others or change the dev dependencies.
- One file stays under 300 lines. Split helpers out instead of growing a file.
- No `any`. No `// @ts-ignore`. No skipped tests (`it.skip`, `it.todo`) in completed work.
- Do not edit existing tests just to make them pass. If an existing test is wrong, raise it with the user.
- All paths inside state, plans and the repo use `/` separators. Convert at the file-system edge.

## What "done" means

- All tests required for the change exist and pass.
- `npm run check` passes with zero errors.
- No scaffolding left as `TODO` for requested behaviour.

Do not report a feature as complete if you did not run the tests.
