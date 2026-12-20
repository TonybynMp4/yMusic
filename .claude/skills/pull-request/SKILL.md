---
name: pull-request
description: How to open, update and finish a pull request on yMusic, including its description, diagrams, screenshots, benchmarks and GitHub PR artifacts. Use before creating a PR, editing its description, pushing to an open PR, or marking one ready for review.
---

# Pull requests

Fill in `.github/pull_request_template.md`. The description must make sense on its own. The Artifacts tab holds the evidence that would make it too long.

PR artifacts are Markdown or HTML documents in a pull request's Artifacts tab. They are a [GitHub preview](https://docs.github.com/en/pull-requests/reference/pull-request-artifacts) that each person enables for their own account, so never put something a reviewer needs only there. They are not the files a GitHub Actions run uploads, such as the `.deb`.

## Steps

1. Open the PR as a draft. An artifact needs a PR to attach to.
2. For a visible change, take the screenshots, put the main pair in the description and publish the rest as `ui-walkthrough`.
3. For a performance or memory change, put the results table in the description and publish the runs as `benchmark`.
4. Before marking the PR ready, check that the artifacts describe the current head commit. A PR that changes the UI stays a draft until it has screenshots, or a sentence under Screenshots saying why there are none. "Not attached yet" is not a reason.

## Diagrams

Add one to the Change section when the change isn't visible in the app and a picture explains it better than prose:

- Data or events moving between the React app, the IPC package and Rust: a Mermaid sequence diagram or flowchart.
- A new or changed state machine, such as playback, the queue, sign-in, library scanning or updates: a Mermaid state diagram.
- The database schema, stored settings or IPC payloads: a Mermaid ER diagram, or a before and after code block.

Keep to one idea and about 10 nodes per diagram. Skip it for small fixes, refactors that keep behaviour, dependency bumps, docs-only changes, and anything where it would repeat the diff.

## Screenshots

- Capture `main` and the branch in the same state: same song, same window size, both playing or both paused. Explain any difference that comes from the data and not from the change.
- Cover the states the change is about, such as hover, disabled, loading, error and narrow windows. Capture light and dark when colours or contrast change.
- Record a short video when the change is about motion or timing, such as scrolling, dragging or transitions.
- Crop to the component with a small margin, and look at every image before uploading it.
- Blur names, email addresses, avatars and private playlists. The repository is public, so anything uploaded is too.
- Name files `before-<surface>.png` and `after-<surface>.png`. Keep them outside the repository and never commit them.

Add the main pair to the description with `gh pr edit --attach`. Reference each file by its local path in the body, and `gh` replaces the path with the uploaded URL:

```sh
gh pr edit <number> --body-file body.md \
  --attach ./before-sidebar.png --attach ./after-sidebar.png
```

Skip the artifact when that one pair shows the whole change.

## Publishing artifacts

Install the extension once with `gh extension install github/gh-pr-artifact`. Write the report as Markdown, reference the images by relative path, and pass each one to `--attach`:

```sh
gh pr-artifact publish <number> --name ui-walkthrough --body-file report.md \
  --attach ./before-sidebar.png --attach ./after-sidebar.png
```

- Use the fixed names `ui-walkthrough` and `benchmark`. Publishing under the same name adds a new version of your artifact. A new name adds a second artifact.
- Use Markdown, not HTML. Only Markdown artifacts accept `--attach`.
- In `ui-walkthrough`, give each surface a heading and a before and after table, then list what you did not check.
- Images can be PNG, JPG, GIF, WebP or SVG up to 10 MB. Videos can be MP4, MOV or WebM up to 100 MB. One command takes up to 50 files.
- Name the artifact in the description, so reviewers know to open the tab.

If publishing fails, put the screenshots in the description and say in your reply what failed.

## After a push

Each artifact version belongs to the commit that was the PR's head when it was published. By default the API and `gh pr-artifact list` leave out versions for older commits, so a push hides them. This includes the commits Pullfrog pushes.

```sh
gh pr-artifact list <number>               # artifacts for the current head
gh pr-artifact list <number> --commit all  # every artifact, whatever its commit
```

When one is missing from the first list, read what changed since its commit. If the push could change what it shows, take the screenshots or run the benchmark again, then publish under the same name. If it could not, move the artifact to the new head:

```sh
gh pr-artifact edit <number> ui-walkthrough --commit <full head commit id>
```

Never move it without reading the diff, because the commit tells reviewers which code the evidence describes. Replace outdated images in the description too.

## Benchmarks

Put a before and after table in Verification with units, run count, medians and the range, and say how you measured. Mark a change smaller than the range as within noise.

Publish the individual runs and charts as the `benchmark` artifact. Results that a page in `docs/` cites still go in the repository, such as `docs/memory/<change>/`, because GitHub's docs don't say how long artifacts are kept.
