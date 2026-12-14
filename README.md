# Ratchet

Tracks my OpenCode work as a tree of tasks, attaches the pull requests, tickets
and threads each task touches, and wakes the session or person who acts next.

The design is in [docs/design.md](docs/design.md). So far it mirrors the
OpenCode session tree into tasks.

It runs in [workerd](https://github.com/cloudflare/workerd), through
[Alchemy](https://alchemy.run)'s `alchemy dev`, on my dev VM, written in
TypeScript with Effect v4: `hub` holds the tasks as typed actors, and `gateway`
holds every connection to the outside.

## Run it

Needs `bun` and `node` on `PATH`, and a running OpenCode service. `bun install`
brings Alchemy and workerd. Nothing is deployed to Cloudflare: every resource is
local.

The service runs from its own checkout, `~/.local/share/ratchet/live`, so an
edit in a working checkout never reaches the sessions that call it. A systemd
user unit, `ratchet.service`, runs `bun run dev` there on
`http://127.0.0.1:9876`. The unit is in `nix/ratchet.nix` of my dotfiles. A
deploy restarts it.

```sh
scripts/deploy.sh   # move the service to origin/main, after the checks pass here
```

The first run creates the checkout. `scripts/dev-vars.sh` writes its `.env`: the
OpenCode URL and password, and the lines of `~/.config/ratchet/secrets.env` and
`settings.env`.

| Secret | For |
| --- | --- |
| `GITHUB_TOKEN` | Reading pull requests. Required |

Ratchet reads Linear, incident.io and Buildkite through their MCP servers and
Spacelift through its GraphQL API, signed in as me with OAuth, and holds no key
for any of them. To sign in, open the address that
`GET /gateway/sign-ins/linear/login` answers with (or `incident-io`,
`buildkite`, `spacelift`, `webhook-proxy`) in a browser. The browser is sent
back to `127.0.0.1:9876`: when it runs on another machine, the page does not
load, and requesting the address it shows from this machine finishes the
sign-in. Ratchet renews the token from then on. Until someone has signed in, an
issue or an incident cannot be registered, and the builds of a commit are not
followed.

| Route | Does |
| --- | --- |
| `GET /gateway/opencode` | Starts the OpenCode connection if it is not running, and reports it |
| `GET /tree` | Returns the task forest |
| `GET /resources` | Returns the pull requests, Linear issues and incidents tasks follow |
| `GET /prs` | Returns the pull requests alone |
| `GET /builds?url=<address>` | Returns one Buildkite build. The address is `https://buildkite.com/<organization>/<pipeline>/builds/<number>` and must name `BUILDKITE_ORGANIZATION` |
| `POST /mcp` | The tools sessions call |
| `GET /gateway/sign-ins` | Says where Ratchet's sign-in to each system stands: `signed-out`, `pending` or `signed-in` |
| `GET /gateway/sign-ins/<system>/login` | Starts a sign-in to `webhook-proxy`, `linear`, `incident-io`, `buildkite` or `spacelift`, and returns the address to open in a browser |
| `GET /gateway/sign-ins/<system>/callback` | Finishes the sign-in. The browser is sent here, on the machine Ratchet runs on |

State lives in `.alchemy/local` of the service's checkout.

`scripts/scratch.sh` runs a scratch Ratchet with empty state against a stand-in
for OpenCode, for trying a change end to end before it is deployed.

## OpenCode plugin

`plugin/register-prs` registers each pull request an agent opens from the shell
(`gh pr create`, a POST to the pulls API through `gh api`, or a stack tool's
submit) with Ratchet, as the session that ran the command. OpenCode loads it
from the service's checkout, `~/.local/share/ratchet/live/plugin/register-prs`,
which is listed in `opencode.jsonc` of my dotfiles.

## Checks

`bun run check` runs everything a commit must pass:

| Command | Does |
| --- | --- |
| `bun run lint` | oxlint with the [anti-slop](https://github.com/dmmulroy/anti-slop) rules, vendored in `tools/oxlint/anti-slop`. `bun run lint:fix` adds the blank lines it asks for |
| `bun run fmt:check` | [rumdl](https://github.com/rvben/rumdl) on the Markdown. `bun run fmt` rewrites it |
| `bun run typecheck` | `tsc` |
| `bun test` | The tests |

[lefthook](https://lefthook.dev) runs these before each commit, from
`lefthook.yml`. It lints and formats the staged files and stages what it fixed.
`bun install` installs the hook.
