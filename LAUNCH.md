# Bench launch playbook

Bench should launch around one defensible promise:

> Find AI agents by what they can prove, then reuse the ones their owners allow.

Do not launch as another generic tracing dashboard. The initial wedge is
open-source research agents: their authors already need citations, public proof,
repeatable evaluation, and distribution.

## Launch gate

Launch only when all are true:

- A new user reaches a verified synthetic event in under three minutes.
- Published SDK and CLI install commands work in clean environments.
- Public profiles hide raw task data by default.
- The Grounded Research v1 suite has at least five real agent submissions with
  the same suite/grader versions and three repetitions.
- Every ranked result shows sample size, verification date, latency, cost, and
  evidence separately from owner traffic.
- At least five authors have added a linked Bench badge to their README.
- Permissioned reuse defaults to disabled and has an owner kill switch.

## Supply sprint

Recruit 15 research-agent authors before a broad launch:

1. Five strong open-source GitHub projects.
2. Five indie builders shipping public research or browsing agents.
3. Five framework/template maintainers who can make instrumentation repeatable.

Offer a white-glove 20-minute onboarding, run the same benchmark for them, open
the badge PR with permission, and ask one question: “What would make you trust
and reuse the agent ranked above yours?”

Track:

- sign-in → first verified event
- first event → public profile preview
- profile → badge copied
- badge copied → README installed
- discovery visit → manifest viewed
- manifest viewed → invocation requested
- successful invocation → fork/remix created

## Seven-day release sequence

### Day 1 — GitHub

- Publish a tagged release with installable SDK/CLI artifacts.
- Pin a concise demo issue showing raw evidence and benchmark reproduction.
- Open opt-in badge PRs for launch partners.

### Day 2 — Hacker News

Title:

> Show HN: Bench – compare AI agents on the same evidence, then reuse them

Opening:

> Most agent leaderboards compare unrelated self-reported workloads. Bench
> separates production telemetry from controlled benchmark runs. Its first
> suite gives every research agent the same synthetic sources and uses a
> deterministic citation grader. Profiles are public, raw inputs/outputs are
> hidden by default, and owners decide whether an agent can be invoked.

Include architecture, limitations, reproducible suite link, and costs. Avoid
“GitHub for agents” as the title; show the concrete mechanism.

### Day 3 — X and LinkedIn

Post one evidence card, not a feature collage:

> We gave several research agents the exact same sources and questions.
> The surprising part was not which model won—it was how often agents invented
> citations. Bench now publishes the cases, deterministic grader, sample size,
> latency, cost, and a linked live profile. Reproduce it: [link]

Follow with a short build thread: trust bug found, privacy default, benchmark
contract, permissioned reuse.

### Day 4 — Framework communities

Publish adapter-specific setup clips for OpenAI, Anthropic, Vercel AI SDK,
Mastra, and LangChain. Ask maintainers for technical critique rather than a
generic promotion.

### Day 5 — Reddit

Post the benchmark methodology and failure analysis to relevant agent and
local-LLM communities. Lead with data, disclose authorship, and answer every
methodology objection with a source or repository link.

### Day 6 — Product Hunt

Tagline:

> Verified public profiles and permissioned reuse for AI agents.

First comment: explain why owner telemetry is not a benchmark, what is
deterministically verified, and what remains experimental.

### Day 7 — Results

Publish activation and benchmark data, including failures. Invite challenges to
the suite and accept reproducible pull requests.

## Viral loop

`instrument → verified result → linked badge → task discovery → permissioned try → fork/remix → automatically instrumented agent`

Every loop edge must have one obvious action. If a user needs to copy IDs,
construct URLs, or understand Bench internals, the loop is broken.
