# Demo sync: how the site follows the Claude artifacts

The homepage "Single Cell Demo" and the full demo at `/highlights/` mirror the public Claude
artifact `https://claude.ai/artifact/CcKXrB5KSXn2khh9pR5Y4X`; the "Liquid Biopsy Demo" mirrors
`https://claude.ai/artifact/GdVZhFeKtZ9uyrx1xFWiE6` (see also `docs/liquid-biopsy-sync-routine.md`).

## The automatic sync (GitHub Actions, every 15 minutes)

`.github/workflows/sync-demos.yml` needs no account, token or person. Since 2026-12-09:

1. **Is there a new version?** A public artifact's files are served by its frame host,
   `https://<frame-id>.frame.claudeusercontent.com`. `/_f/current/` redirects to
   `/_f/<version>/`, so one request gives the published version. The job compares it with
   `public/<demo>/.artifact-version.json` and ends there, in a few seconds, when they match.
2. **Download** (`scripts/fetch-artifact.mjs`). Files other than HTML are saved byte for byte.
   HTML files are served with one injected block, `<!-- frame-runtime --> ... <!-- /frame-runtime -->`;
   with it cut out the page is identical to the Artifact tool's export. The host has no file
   listing, so files are found from `index.html`, the file list of the last sync, and every
   relative file name inside the downloaded pages. Two kinds of file are loaded by computed
   names and have their own rule in the script: `panels/card<N>.json` and a study page's
   `data/<model>__<part>.js`. Checked on 2026-12-09 against a fresh export: all 70 files of
   the Single Cell Demo and both files of the Liquid Biopsy Demo, identical, also when
   starting with no file list.
3. **Import, build, commit** (`scripts/sync-artifacts.mjs`, then `npm run build`). The same
   importers as before. Only `public/highlights/`, `public/liquid-biopsy/` and the two
   `src/data/*.generated.json` files may change; anything else stops the job. The commit goes
   straight to `main` as `content: sync <demo> from artifact <version>` and Vercel deploys it.
   If Vercel's own build fails, the previous deployment stays live.

When something goes wrong the site keeps the last good version and the job opens **one**
issue, then stays quiet:

- "Demo sync failed: artifact `<version>`": download, import or build failed (most often the
  artifact's HTML changed shape and `scripts/extract-demo.mjs` or
  `scripts/extract-liquid-biopsy.mjs` needs updating). That version is not tried again while
  the issue is open; close the issue to retry. A newer version is still picked up.
- "Demo sync failed: could not read the artifact versions": the frame host did not answer, or
  an artifact is no longer public. Closes itself when it answers again.

Good to know:

- The frame id belongs to the artifact and is set in `scripts/sync-artifacts.mjs`. If a demo
  moves to a different artifact, change it there together with `artifactUrl` in
  `src/data/siteContent.ts`. The claude-artifacts `get_artifact` tool names the frame host of
  a public artifact.
- The pages cannot simply be embedded from claude.ai: the frame host only allows claude.ai to
  frame them.
- A page that starts loading a new file by a computed name that follows neither rule in step 2
  would be missing that file on the site. `fetch-artifact` prints "links to ..., which is not
  published" for a broken `src`/`href`, and the daily routine below reads the real file list.
- Text edited in place on the Liquid Biopsy page is not in the public files; only the routine
  in `docs/liquid-biopsy-sync-routine.md` can read it.
- GitHub pauses scheduled workflows in a public repository after 60 days without a commit, and
  emails the repository owner first. Re-enable it under Actions.
- Run it by hand under Actions, "Sync demos from Claude artifacts", "Run workflow"; `force`
  re-imports a demo even when its version is unchanged.

## The Claude Code cloud routine (optional daily cross-check)

Before 2026-12-09 this routine was the only sync (a test on 2026-11-01 found the artifact
host refusing requests from servers). It still runs once a day under the Rosa Bio account and reads
the artifact through the Artifact tool, which has the real file list. With the job above it
normally finds nothing to do; it opens a pull request only if the job missed a version.

## Who sets it up

The routine belongs to the Claude account that creates it. Use **cmalagon@rosabio.com**
(an account inside Rosa Bio's organization, so it keeps working even if the artifact is made
private again).

## One-time setup (about 10 minutes)

1. **GitHub access for cloud sessions.** Signed in as cmalagon@rosabio.com, open
   https://claude.ai/code, connect GitHub, and grant the Claude GitHub app access to
   `cmalagon-rb/RosaBio_Website`. The account needs push rights on the repo (it pushes a branch
   and opens a PR; it never pushes to `main`).
2. **Create the routine** from a terminal:
   ```
   cd ~/RosaBio_Website
   claude
   /login            # sign in as cmalagon@rosabio.com
   /schedule         # choose "create"
   ```
   When asked:
   - repo: `https://github.com/cmalagon-rb/RosaBio_Website`
   - schedule: daily, 07:00 America/New_York (`0 11 * * *` UTC in summer, `0 12 * * *` in
     winter; pick one, the hour does not matter)
   - model: the default (Sonnet) is fine
   - connectors: Gmail and Slack (for the PR / failure notifications in step 8 of the prompt)
   - prompt: paste the block below, unchanged
3. **Run it once by hand** ("run now" in `/schedule`, or https://claude.ai/code/routines).
   The run log must show the Artifact tool listing the artifact's files, then either
   "no change" or a pull request link. If the log shows the Artifact tool is unavailable in
   the cloud session, run `/sync-demo` from a local Claude Code session on the same account
   instead; the steps are identical.
4. **Merging.** The routine emails cmalagon@rosabio.com and sends a Slack DM when it opens a PR
   or fails. A person reviews and merges that PR; Vercel deploys `main` automatically. (The
   15-minute job above commits on its own and involves no PR.)
   The PR summary (or the build output) may contain `prepare-highlights:` lines:
   `mapped to s/sN/index.html by its title` means a new study page was matched and recorded in
   `public/highlights/.study-pages.json` (part of the PR, nothing to do);
   `no local study page, link dropped` means a card's "full results" link was removed because
   the export has no page for it. Neither fails the build. The featured cards, stats strip and
   badges follow the artifact by rule, so a new or reordered card needs no config change.

## Routine prompt

```
You are in a fresh clone of cmalagon-rb/RosaBio_Website (the Rosa Bio website, Next.js).
Your job: keep the Single Cell Demo in sync with the public Claude artifact that holds the
p2single results. Do exactly this, in order, and stop at the first failure with a clear report.

1. git checkout main && git pull --ff-only. Run: npm ci

2. Read the artifact URL from src/data/siteContent.ts (key singleCellDemo.artifactUrl;
   today it is https://claude.ai/artifact/CcKXrB5KSXn2khh9pR5Y4X).
   Use the Artifact tool, action "list", scope "files", with that url. Note the artifact
   version in the result header (e.g. 1793305793-e4a8) and every published path.

3. Compare that version with the "version" field in public/highlights/.artifact-version.json.
   If they are equal, finish with the message "Single Cell Demo already at artifact version
   <version>, nothing to do." and make no changes. Send no email and no Slack message in this case.

4. Otherwise use the Artifact tool, action "read", the same url, with paths = every path from
   the listing (up to 256 per call). Do not set out_dir. The result says the folder the files
   were saved under; call it DOWNLOAD_DIR.

5. Run: node scripts/import-highlights.mjs DOWNLOAD_DIR --version <version>
   Then: npm run build
   If the build fails, do not commit. Report the error output; the most likely cause is that
   the artifact's HTML changed shape and scripts/extract-demo.mjs needs updating by a person.

6. Review: git status and git diff --stat. Only public/highlights/ and
   src/data/singleCellDemo.generated.json may change. Summarise from the diff of
   src/data/singleCellDemo.generated.json which cards were added, removed, retitled or got a
   new headline number.

7. Create a branch named demo-sync-<YYYY-MM-DD>, stage the sync files with
   git add public/highlights src/data/singleCellDemo.generated.json
   and commit with exactly this command, so the commit carries no Claude author, co-author
   or session line:
   git -c user.name="cmalagon-rb" -c user.email="cmalagon@rosabio.com" commit --author="cmalagon-rb <cmalagon@rosabio.com>" -m "content: sync Single Cell Demo from artifact <version>"
   Then run git log -1 --format='%an%n%cn%n%B'. If it shows "Claude", "Co-Authored-By",
   "Claude-Session" or "Generated", something added it: amend with the same command plus
   --amend until it does not. The pull request text below must not contain "Generated by
   Claude Code" or any other Claude attribution either. Push the branch with
   git push -u origin <branch>. Then open a pull request against main through the GitHub REST
   API (gh pr create does NOT work in these cloud sessions, because GitHub GraphQL is blocked):
   write the summary from step 6 plus the artifact url to a file in your scratchpad, then run
   gh api repos/cmalagon-rb/RosaBio_Website/pulls -X POST -f title="content: sync Single Cell Demo from artifact <version>" -f head="<branch>" -f base="main" -F body=@<that file> --jq .html_url
   It prints the pull request link.
   Never push to main, never force-push, never merge the pull request, never edit files other
   than the ones named above.

8. Notify Calvin, in both of these ways, whenever you opened a pull request OR whenever any
   step failed (never when step 3 found nothing to do):
   a. Email, using the Gmail tools: to cmalagon@rosabio.com, subject
      "RosaBio demo sync: PR opened for artifact <version>" (or "RosaBio demo sync FAILED"),
      body = the PR link (or the error), the summary from step 6, and the artifact url.
   b. Slack direct message, using the Slack tools: send to Slack user id U09JE47UN3B
      (Calvin, cmalagon@rosabio.com) with the same content. If that id is rejected, search
      users for "cmalagon" (searching by the full email returns nothing) and DM the match.
   If one of the two notifications fails, still send the other and mention the failure in
   your final report.

9. Finish with the PR link and the summary.

Further detail, if needed, is in README.md ("Single Cell Demo") inside the repo.
```

## What the routine must never do

- Push to `main` or force-push anything.
- Put Claude attribution anywhere: no Claude author, no `Co-Authored-By`, no session link, no
  "Generated by Claude Code" footer, in commits, pull requests or comments.
- Edit anything outside `public/highlights/` and `src/data/singleCellDemo.generated.json`.
- Commit when `npm run build` fails.
