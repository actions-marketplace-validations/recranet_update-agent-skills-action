# Update Agent Skills from skills-lock.json

A GitHub Action that keeps agent skills up to date. It reads the `skills-lock.json` that the [`skills` CLI](https://github.com/vercel-labs/skills) writes, looks for a newer version of every source, and opens a pull request with the changed skill files and lock file.

- One pull request per source, or per group of sources.
- A version must be public for 3 days before it is offered. You can change or turn off this cooldown.
- The action never merges or approves a pull request.

## Usage

Create `.github/workflows/update-agent-skills.yml`:

```yaml
name: Update agent skills

on:
    schedule:
        - cron: '0 5 * * *'
    workflow_dispatch:

permissions: {}

jobs:
    update:
        runs-on: ubuntu-latest
        permissions:
            contents: write
            pull-requests: write
        steps:
            - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
              with:
                  persist-credentials: false
            - uses: recranet/update-agent-skills-action@v1
              with:
                  commit-message-prefix: chore
```

Then allow the workflow to open pull requests, see [Token](#token).

## Options

| Option | Default | Description |
| --- | --- | --- |
| `github-token` | `${{ github.token }}` | Token that creates the branches, commits and pull requests. |
| `commit-message-prefix` | empty | Text in front of commit messages and pull request titles, at most 50 characters. A colon follows when the prefix ends with a letter, number, `)` or `]`. End the prefix with a space to leave the colon out. |
| `commit-message-include` | empty | `scope` adds `(skills)` after the prefix: `chore(skills): bump ...`. |
| `labels` | `skills` | Comma-separated labels. Use an empty value for no labels. |
| `groups` | empty | YAML with groups of sources that share a pull request. |
| `cooldown` | 3 days for all sources | YAML with the number of days a version must be public before it is offered. |

Patterns in `groups` and `cooldown` match on the source, `owner/repo`. A `*` matches any text.

### Groups

```yaml
- uses: recranet/update-agent-skills-action@v1
  with:
      groups: |
          frontend:
              patterns:
                  - "angular/*"
                  - "acme/design-skills"
          vendors:
              patterns:
                  - "*"
              exclude-patterns:
                  - "acme/*"
```

A source goes in the first group that matches. A source without a group gets its own pull request. Group names start and end with a letter and hold only letters, `|`, `_` and `-`.

### Cooldown

```yaml
- uses: recranet/update-agent-skills-action@v1
  with:
      cooldown: |
          default-days: 7
          exclude:
              - "acme/*"
```

`include` limits the cooldown to the sources that match. `exclude` wins over `include`. Sources without a cooldown update to the latest commit right away. Set `default-days: 0` to turn the cooldown off.

The age of a version is the time of its push in GitHub's activity log, not the commit date, because anyone can set a commit date.

## How pull requests are maintained

- **Same skills:** an open pull request stays as it is. When it has conflicts, its branch is rebuilt on the current base branch.
- **Newer version:** a new pull request opens, and the older one is closed and its branch deleted.
- **Up to date:** when the base branch already has the skills, the pull request is closed.
- **Closed by you:** the same skills are not offered again. The next version is.
- **Changed by someone else:** after another commit, an amended commit or a merge into the branch, the action leaves the pull request alone. It opens no other pull request for that source or group until this one is merged or closed.

A skill that is gone from its source, or fails to install, keeps its current files. The run shows a warning and updates the other skills.

## Token

With the default token:

- Turn on **Allow GitHub Actions to create and approve pull requests** in the Actions settings of the repository or organization.
- Workflows that run on pull requests wait for approval. Someone with write access starts them with **Approve workflows to run** in the pull request.

To start them without approval, pass the token of a GitHub App or bot account with write access to contents and pull requests:

```yaml
- uses: recranet/update-agent-skills-action@v1
  with:
      github-token: ${{ secrets.AGENT_SKILLS_TOKEN }}
```

## Security

Skills are instructions for an agent and can hold scripts. Review every pull request before you merge it.

- The `skills` CLI runs in the same job as the token, so it is not isolated from it. The action never passes the token to the CLI: the CLI gets a new environment with only `PATH`, an empty home folder and two settings.
- Keep `persist-credentials: false` on the checkout step. Otherwise the checkout stores the token where the CLI can read it.
- The CLI has an exact version and is installed from a lock file without install scripts. The action does not run scripts from skills.
- Only `skills-lock.json` and the folders of the updated skills can change. A group fails without a commit when anything else changes, or when a symlink points outside the repository.
- An update never goes back to an older commit, and never offers a commit that a force push removed from the branch.
- Text from upstream commits is escaped, so it cannot mention people or close issues.

## Limits

- Only public sources on GitHub are updated. Other sources, and skills pinned to a tag or commit, are skipped.
- `skills-lock.json` must be in the root of the repository and have version 2. Run `npx skills update --project --yes` to convert an older file.
- The runner needs Linux or macOS with Node.js 22.20 or later.
- When a source removes the locked commit from its branch, run `npx skills update` yourself once.
- Skills installed as copies are updated in the agent folders that have them, such as `.claude/skills`. Copies in `agent/skills` and `data/skills` are not updated.
- The run fails for a source when one of its skills was edited by hand. Undo the edits, or remove the skill from `skills-lock.json`.
- After you rename a group or move a source to another group, close the open pull requests of the old group yourself.

## License

[MIT](LICENSE)
