# Working on DeskPet

Rules for coding agents (Codex, Claude Code, OpenCode) working in this repository.

## Source of every build

- Commit before you package. A daily build is made only from a clean, committed
  `HEAD` on a named branch. If `git status` shows changes, commit them first.
- An install report (`output/<topic>/final-cutover-report.json`) names the branch
  and the commit it was built from. Never record "uncommitted changes" as a source.
- Work in your own worktree and branch. Before you start, check whether the installed
  build came from a commit that is not on `main`, and build on top of it rather than
  beside it.
- Merging into `main` and pushing to `origin` need the owner's explicit go-ahead.

## Installing

- Install only a build the owner approved in the conversation, using
  `scripts/daily-install/run.sh --install --stage=... --approved-asar=<full hash>`.
- Pin every build in `electron/scripts/install-cutover-policy.mjs` and run
  `npm run test:release-policy` before installing.

## Product rules

- Keep complexity in the system. Interface text is plain Chinese/English for the
  owner, not engineering vocabulary (no "provider", "Job", "回执", "投递", "去重证据").
  Say what happens and what to do.
- No hidden model calls. A feature must not send a request to a model unless the
  owner's action or an enabled setting asks for it. Many e2e tests count requests.
- New console features go inside the existing groups (聊天, 陪伴, 日程, 记忆, 动态,
  工具, 设置). Do not add a new top-level entry or tab when an existing page fits.
- Console surfaces use the tokens in `electron/src/renderer/console/sky-glass.css`
  (frame, pane, capsule, reading fill). Do not add per-surface colours or blur.

## Tests

- A test that passes and fails on the same build is a bug: fix the wait, do not
  retry it until it passes.
- Before calling a failure pre-existing, run the same test on the installed build's
  source and say so in the report.
