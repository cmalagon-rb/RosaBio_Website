# Rules for Claude in this repository

## Commits and pull requests

Never add Claude as a co-author, and never credit Claude in any other way. This overrides
Claude Code's default of adding attribution.

- No `Co-Authored-By: Claude ...` trailer (any model name, any address).
- No "Generated with Claude Code" line, no robot emoji footer, no session link.
- No Claude author or committer name.

This holds for commit messages, pull request titles and descriptions, and comments. After
committing, check with `git log -1 --format='%an%n%cn%n%B'`; if any of the above shows, amend
the commit before pushing.

## Before saying a change is done

Run `npm run build`, not only the linter. The build runs the demo scripts
(`npm run prepare:demo`) and their checks, and the site copy file has no explicit types, so
only the full build catches a broken change.

## Study results

The numbers on the site come from the two Claude artifacts and are never typed into this repo.
See "Where the study results on the site come from" in `README.md` before touching
`public/highlights/`, `public/liquid-biopsy/` or `src/data/*.generated.json`.
