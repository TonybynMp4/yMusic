---
name: pr-artifacts
description: Commands for publishing, listing and updating GitHub pull request artifacts (the Artifacts tab) with the gh-pr-artifact extension. Use when you need to publish or update one and don't already know the commands. Not for files uploaded by GitHub Actions.
---

# PR artifact commands

When to publish, and under which names, is in the `pull-request` skill. Install the extension once with `gh extension install github/gh-pr-artifact`.

## Publish

Write the report as Markdown, reference the images by relative path, and pass each one to `--attach`:

```sh
gh pr-artifact publish <number> --name ui-walkthrough --body-file report.md \
  --attach ./before-sidebar.png --attach ./after-sidebar.png
```

- Publishing under the same name adds a new version of your artifact. A new name adds a second artifact.
- Only Markdown artifacts accept `--attach`, not HTML ones.
- Images can be PNG, JPG, GIF, WebP or SVG up to 10 MB. Videos can be MP4, MOV or WebM up to 100 MB. One command takes up to 50 files.

## List

```sh
gh pr-artifact list <number>               # artifacts for the current head
gh pr-artifact list <number> --commit all  # every artifact, whatever its commit
```

## Move to another commit

```sh
gh pr-artifact edit <number> ui-walkthrough --commit <full commit id>
```
