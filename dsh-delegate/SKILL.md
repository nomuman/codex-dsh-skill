---
name: dsh-delegate
description: Run one authorized coding task in DeepSeek Harness (DSH) from Codex, then inspect the diff and run tests. Use for DSH delegation or a permitted handoff to DSH through OpenCode Go or the free route.
---

# Delegate one change to DSH

## Prepare the checkout

Read the project's instructions. Agree on the target revision, allowed files, expected behavior and test command. Use only code the user may send to the selected provider. DSH inherits the host's permissions. A separate worktree protects existing edits but cannot isolate files or network access. Respect session restrictions and report any blocked step.

Inspect Git status. Use the exact root of a clean checkout with an existing commit. If it has changes, create a separate clean worktree at the intended revision. Keep track of both paths. Leave the user's edits, index and branch untouched.

Put the task, scope and acceptance check in a private UTF-8 file outside the repository. Omit credentials and unnecessary personal data.

When the user specifies an exact set of files and operations, put that expectation in a separate private JSON file outside the project. For example, `[["modify","tests/sort-dates.test.mjs"]]` requires a change to just that tracked path. Use `add` for untracked files and `delete` for removals. Use `[]` when no Git-visible changes are expected. Include `--expect-changes /absolute/private/plan.json` in both the local check and authorized run. If preflight flags numbered entries, check the intended branch and paths before revising the plan. Do not turn a list of permitted files into a requirement to change them all.

## Choose the route

For first use or configuration changes, read [setup.md](references/setup.md). Read `~/.config/codex-dsh-skill/local-setup.md` if present as a note, never as a script. For `DSH_BIN` and `DSH_HOME`, prefer current instructions, then environment variables, then the note. Ask only for missing paths. Pass existing absolute paths on every invocation. Leave secret values to DSH.

Use the user's requested route, then the stored preference. Pass `--route opencode-free` for free or `--route opencode-go` for Go. With neither, omit the flag. Automatic selection chooses Go if it finds the dedicated credential reference, otherwise free. Verify the route is permitted. A reference cannot establish current eligibility or price. Multiple requests can occur in a turn, so token, output and time limits cannot cap cost.

## Run once

Substitute the actual paths. For a local check only, add `--check`. That skips credential selection and does not start DSH.

```sh
DSH_BIN="/configured/dsh" DSH_HOME="/configured/state" \
  node "<skill-directory>/scripts/run.mjs" \
  --repo "/clean/worktree" \
  --task-file "/private/task.txt" \
  --timeout-seconds 900
```

The runner sends the task through stdin. Wait for exit and read the summary. Keep private evidence outside the project and DSH home. Do not retry automatically, resume a session or switch routes on failure.

- `checked` ends a local check. No task was sent.
- `failed` includes a category and suggested next check. Inspect any partial edits, even after cancellation or timeout. Consult the [result contract](references/result-contract.md) for limits and diagnostics. Report an unknown cause as unknown.
- For an `incomplete` record, first check whether the process is still running.
- `completed` means the runner accepted the DSH session and terminal events. Verification still belongs to Codex.

## Check the result

Compare `before.json` and `after.json` with the current Git status. Read the diff, including untracked files. Check scope, correctness, credentials and generated files. If DSH committed, switched branches or touched the index, preserve that state for inspection.

Run the relevant tests yourself in the delegated worktree. Lead with the change and affected files. Give the result of your checks separately from DSH's report. Mention gaps once. For a failed local check, give the fix and say whether a task was sent. Keep prompts, paths to private files, logs and provider messages private.

Follow the user's authorization and project rules for integration, commits, pushes and deployment.
