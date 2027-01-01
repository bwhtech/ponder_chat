# Releasing

`develop` is where work lands. `main` is what production runs, and every release is tagged on it.

## Every pull request

1. Open it against `develop`, never against `main`.
2. If it should ship in the next release, add the `backport main` label, before or after it merges.
3. Once it is merged with the label, the Backport workflow (`.github/workflows/backport.yml`) opens a pull request into `main` with the same commits, titled `<title> (backport #N)`. CI runs on it; review and merge it as usual.
4. If the cherry-pick conflicts, the workflow opens that pull request as a draft with the first conflict committed, and says on the original pull request how to finish it. Resolve it on the backport branch and push a new commit.

A change that needs another unshipped change goes to `main` only with it: label both.

## Every week

Tag `main` with the next version:

```sh
git fetch origin
git tag v1.3.0 origin/main
git push origin v1.3.0
```

The Release workflow (`.github/workflows/release.yml`) builds the tarball and publishes the GitHub Release with notes. An urgent fix is backported the same way and tagged as a patch release (`v1.3.1`) without waiting for the week.

## Setup

- The `backport main` label.
- A GitHub App on the organisation with read and write access to contents and pull requests, installed on this repository only. Its App ID goes in the `BACKPORT_APP_ID` variable and its private key in the `BACKPORT_APP_PRIVATE_KEY` secret (Settings → Secrets and variables → Actions). A pull request opened with the workflow's own token would start no CI.
- Rulesets on `main` and `develop`: changes through pull requests only, the CI check must pass, no force pushes.
