<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:dev-server-lifetime -->
## Dev servers: do not leave them running

Never leave a dev server, file watcher, or background task running for more
than 2 hours. Stop it when the session ends, even if you expect to return
to it shortly.

Stale watchers are the specific risk. A wedged watcher will hold one CPU
core at 100% indefinitely while total system CPU still looks low, so it does
not stand out in Task Manager. An abandoned `expo start` once held a full
core for two and a half days and kept the laptop fan running.

- Before starting a dev server, check whether one is already running for
  this project.
- When you finish, terminate the process. Do not just close the terminal.
- Do not spawn a second copy of a server that is already up.
<!-- END:dev-server-lifetime -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
