# Contributing

Thanks for helping. Conn Live stays small on purpose: a lean Node server with one runtime dependency (the MCP SDK),
a React UI, the agent skills and plain Markdown playbooks.

## Setup

You need macOS, Node.js 22.18 or later (the tests import TypeScript files directly), and npm.

```sh
git clone https://github.com/TNEP4/conn-live.git && cd conn-live
npm run setup                             # deps, the UI build, links the CLI and the skill, doctor
npm test                                  # offline, a few minutes, no keys needed
conn-live keys && conn-live doctor --check
```

`npm run test:live` exercises the real providers (OpenAI realtime minting, web search, one Claude and one Codex job,
Openverse). It costs a few cents, needs your own keys and never runs in CI. `npm run test:engines` checks that
Antigravity and Hermes jobs stay read-only on the real CLIs.

During UI work, `conn-live dev <room-dir>` runs the server and the Vite dev server together.

## Ground rules

- **The contract first.** [docs/contract.md](docs/contract.md) is the spec the server, app, CLI and skills agree on.
  Change it, then the code.
- **One action registry.** Anything a participant can do is an action in `server/actions.mjs`: name, JSON Schema,
  who may call it, voice tool name, handler. REST, the CLI, MCP, the voice tools and [docs/actions.md](docs/actions.md)
  are all generated from it. Never add an endpoint, a CLI verb or a tool by hand. After changing an action, run
  `npm run docs` and commit the regenerated `docs/actions.md`.
- **Every action has a test.** `test/server.test.mjs` needs a sample for each action; the suite fails otherwise.
- **One persistence seam.** Session data is read and written only through `server/store.mjs`.
- **Network calls live in `server/providers.mjs`**, each with an offline fake (used by `npm test`). Add a row to the
  table in [SECURITY.md](SECURITY.md#what-leaves-your-machine) when you add a provider.
- **Keys.** Never log, print or write a key. New provider keys go through `server/keys.mjs` and must be on the list of
  variables stripped from background jobs (a unit test checks this).
- **Style.** ES modules, no frameworks, no build step for the server. Prefer deleting code to adding it. No personal
  names, paths, keys or emails in code, docs or fixtures: test data is made up.
- **Extending.** See [docs/extending.md](docs/extending.md) for runtimes, actions, providers and bridges.

## Pull requests

1. Open an issue first for anything larger than a fix, so we can agree on the shape.
2. Keep a pull request to one change, with tests. `npm test` and `npm run build` must pass (CI runs both on macOS).
3. Changed the UI? `npm --prefix app run design` opens every screen on a Marver canvas (`app/design`): look at the
   board for the area you changed, and add a frame for a new state.
4. Describe what changed and how you checked it.

## License

By contributing, you agree that your contributions are licensed under the Apache License 2.0
([LICENSE](LICENSE)), as described in section 5 of that license.

## Conduct

This project follows the [Code of Conduct](CODE_OF_CONDUCT.md).
