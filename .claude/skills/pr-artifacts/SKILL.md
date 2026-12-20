---
name: pr-artifacts
description: Commands for publishing, listing, reading and updating GitHub pull request artifacts (the Artifacts tab) with the gh-pr-artifact extension. Use when you need to publish, read or update one and don't already know the commands. Not for files uploaded by GitHub Actions.
---

# PR artifact commands

When to publish, and under which names, is in the `pull-request` skill. Install the extension once with `gh extension install github/gh-pr-artifact`.

## Publish

Write the report as Markdown, reference the images by relative path, and pass each one to `--attach`:

```sh
gh pr-artifact publish <number> --name ui-walkthrough --body-file report.md \
  --commit <full id of the captured commit> \
  --attach ./before-sidebar.png --attach ./after-sidebar.png
```

- `--commit` defaults to the PR's head on GitHub, which can be newer than your checkout. Pass the commit you captured.
- A name only finds your own artifacts. Publishing under the same name adds a new version of yours, and never touches one that another account published. Use the number from `list` to edit someone else's.
- Only Markdown artifacts accept `--attach`, not HTML ones.
- Images can be PNG, JPG, GIF, WebP or SVG up to 10 MB. Videos can be MP4, MOV or WebM up to 100 MB, or 10 MB when the repository owner is on GitHub's free plan. One command takes up to 50 files.
- Put a video reference, such as `![](./after.mp4)`, alone in its own paragraph. In a table or a sentence it becomes a link instead of a player.

## List

```sh
gh pr-artifact list <number>               # artifacts for the current head
gh pr-artifact list <number> --commit all  # every artifact, whatever its commit
```

## Read

```sh
gh pr-artifact view <number> <artifact number>                         # metadata and body
gh pr-artifact view <number> <artifact number> --json body --jq .body  # the Markdown alone
```

`view` takes the number from `list`, not the name. Images and videos are links in the body: download them with `curl -L` to look at them.

## Move to another commit

```sh
gh pr-artifact edit <number> ui-walkthrough --commit <full commit id>
```
