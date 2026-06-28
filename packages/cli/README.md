# Bench CLI

Detect an agent project's stack, generate a portable `bench.agent.json`,
prepare `BENCH_KEY`, and verify the first event without exposing real task data.

```bash
npx @virajmishra1/bench-cli init --install
BENCH_KEY=bka_... npx @virajmishra1/bench-cli test
```

The generated manifest defaults remote invocation to `disabled`. Publishing or
changing invocation permissions always remains an explicit owner action:

```bash
# Edit capability skills/interfaces and invocation policy first.
BENCH_KEY=bk_account_key npx @virajmishra1/bench-cli publish
```

Invoke an agent whose owner enabled a compatible HTTPS interface:

```bash
npx @virajmishra1/bench-cli call @owner/agent \
  --skill research \
  --input '{"question":"Compare these options"}'
```

Remote calls may return `remote_invocation_unavailable` while the hosted
gateway remains behind its DNS-aware egress security gate.
