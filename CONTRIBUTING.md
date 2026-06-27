# Contributing to Bench

Thanks for considering a contribution! This guide gets you running locally and shipping changes.

## Setup

```bash
git clone https://github.com/VirajMishra1/bench
cd bench
npm install
```

You'll need a Cloudflare account for the worker side. The SDK side has no CF dependency.

## Repo layout

```
bench/
├── packages/
│   ├── sdk/        @virajmishra1/bench-sdk npm package — runs anywhere
│   └── worker/     Cloudflare Worker — backend + UI
└── examples/       Integration examples
```

- **Backend changes** → `packages/worker/src/`
- **SDK changes** → `packages/sdk/src/`
- **UI changes** → `packages/worker/public/`
- **Architecture / planning** → `MASTER_PLAN.md`

## Local development

```bash
cd packages/worker
npx wrangler dev
```

The Worker boots against Cloudflare's edge (D1, KV, Workers AI all proxied for local dev). Use a personal Cloudflare account so you don't collide with prod.

For SDK changes:

```bash
npm run sdk:build
```

## What we're looking for

Open issues tagged `good-first-issue` and `help-wanted` are the easiest starting points. The roadmap in [MASTER_PLAN.md](./MASTER_PLAN.md) lists the bigger pieces.

Big sweet spots right now:
- Framework adapters (`@virajmishra1/bench-anthropic`, `@virajmishra1/bench-vercel-ai`, `@virajmishra1/bench-mastra`)
- Compare URLs (`/vs/@a/agent1/@b/agent2`)
- Failure clustering (AI insights from embeddings)
- GitHub Action that posts Bench results as PR comments

## What we're NOT looking for

- Adding paid-tier gates to public-by-default features. The public profile and the badge stay free forever.
- "Enterprise" features (SSO, white-label, private cloud) before MVP is rock-solid.
- Comments/docstrings on existing code that isn't being changed.

## Pull request checklist

- [ ] Small, focused diff. Big changes get their own issue first.
- [ ] If you added a feature, demo it in the PR body (screenshot / curl example).
- [ ] If you changed the SDK API, update `packages/sdk/README.md` and `MASTER_PLAN.md`.
- [ ] If you added a route, update the endpoint catalog in `MASTER_PLAN.md`.
- [ ] Match the existing code style. No comments on code you didn't change.

## Bench's voice

We've shipped a personality system (`packages/worker/src/personality.ts`). New UI surfaces should reach for `pickPersonality()` rather than corporate copy. Bench has a voice. Keep it.

## License

By contributing, you agree your contributions are released under the MIT License.

---

Stuck? DM [@virajmishra_](https://x.com/virajmishra_) or open an issue.
