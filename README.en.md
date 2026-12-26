# codex-dsh-skill

[日本語](README.md)

Ask Codex to hand one change to DeepSeek Harness (DSH) and review the result. If DSH switches branches, creates a commit or stages files, the runner flags the change and leaves the checkout intact for review.

## Try it locally

Run `npm test` at the root of this repository on macOS or Linux with Node.js 22+ and Git. The tests use a stand-in for DSH. You can run them offline without a provider account or API key.

## Check before sending

[Set](dsh-delegate/references/setup.md) `DSH_BIN` and `DSH_HOME` to absolute paths outside the project. Keep the UTF-8 task file outside the project too. Replace both paths below.

```sh
node dsh-delegate/scripts/run.mjs --check \
  --repo /absolute/project --task-file /absolute/private/task.txt
```

`--check` verifies paths, Git state, the task file and the output location. It skips credential lookup and creates no run directory. Only a run without `--check` can send the task to DSH.

## What if the agent fixes the implementation to make its test pass?

Try a simulated handoff without a provider account. These tests use disposable local repositories.

```sh
node --test --test-name-pattern=scope tests/runner.test.mjs
```

For a task with an exact scope, save a separate JSON plan outside the project. This example expects one existing test file to change.

```json
[["modify", "tests/sort-dates.test.mjs"]]
```

Append `--expect-changes /absolute/private/plan.json` to the local check above to check the format and tracked paths. If the example test is missing from the index, the runner flags entry 1 before sending anything. Use `add` for a new test or check the branch and spelling for an existing one. Only remove `--check` for an authorized run. State the assignment in the task file as usual. The runner keeps the plan out of the prompt.

Use one pair per path, with `add` for an untracked file, `modify` for an edit or `delete` for a removal. Use `[]` to expect no visible changes. An otherwise successful run fails with category `scope` if its final Git status differs. Your edits remain in place. This comparison cannot see ignored files or temporary changes. Always inspect the content and run tests independently.

<details>
<summary>Read the result and diagnose failures</summary>

| `outcome` | What to do next |
|---|---|
| `checked` | Local checks passed. Confirm the route, cost and scope before sending. |
| `completed` | Review the diff and untracked files, then run the relevant tests. |
| `failed` | Read `category` and `advice`. Check for partial edits if DSH started. |
| `incomplete` | Check whether the process is still running before inspecting partial evidence. |

For example, on `integrity`, run `git status` and compare `before.json` with `after.json`. Keep logs, prompts and provider messages private. See the [result contract](dsh-delegate/references/result-contract.md) for the full list of files and failure categories.

</details>

## Install

```text
$skill-installer Install the dsh-delegate directory from the main branch of nomuman/codex-dsh-skill.
```

For a manual install, put the complete [skill directory](dsh-delegate/) in an unused `~/.agents/skills/dsh-delegate/` location. See the [Codex skill guide](https://learn.chatgpt.com/docs/build-skills). Give Codex the absolute paths to your DSH executable and state directory. You can keep those paths in `~/.config/codex-dsh-skill/local-setup.md`. Keep credentials out of that file.

## Run and verify

This example sends a request to an external provider. Use a project you may share. DSH runs with your host permissions, even in a separate worktree.

```text
$dsh-delegate Use opencode-free to add one test in tests/sort-dates.test.mjs.
Check that sorting an empty array returns an empty array. Leave the implementation,
index and Git history alone. Have Codex inspect the diff and run node --test.
```

| Selected route | Model | Required authentication reference |
| --- | --- | --- |
| `--route opencode-free` | `opencode` / `deepseek-v4.1-flash-free` | `OPENCODE_API_KEY` |
| `--route opencode-go` | `opencode-go` / `deepseek-v4.1-flash` | `OPENCODE_GO_API_KEY` and a Go subscription |

An explicit request takes priority over a saved preference. With neither, `auto` selects Go when it finds the Go credential reference and the free route otherwise. Check [current terms](https://opencode.ai/v2/docs/console/models/) and remaining allowance before sending.

The [runner](dsh-delegate/scripts/run.mjs) invokes DSH once. It never changes routes after a failure, retries automatically or resumes a session. Defaults are 900 seconds, 8 MiB of combined output and 8,192 tokens per model request. A task may use multiple requests. These settings cannot cap the bill.

<details>
<summary>Tested versions, updates and rollback</summary>

A previous live test on macOS used DSH `0.2.1-rc.2`, `opencode-go`, `deepseek-v4.1-flash` and high reasoning. The free route, Linux and other DSH versions still need live verification. See [Discussion #5495](https://github.com/deepseek-ai/deepseek-harness/discussions/5495) for compatibility reports.

Finish active runs. Move the entire installed skill outside Codex's discovery paths. Review the new version and place it at the original path. Check `node "<installed-skill>/scripts/run.mjs" --help` and confirm only one copy appears in Codex. If the update fails, restore the saved directory.

</details>

This independent project has no endorsement from OpenAI, DeepSeek or OpenCode. The [MIT License](LICENSE) also ships with the [standalone skill](dsh-delegate/LICENSE).
