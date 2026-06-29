# Bench Agent Registry Extension v1

`bench_extension` is portable registry metadata attached to one immutable
capability-manifest version. Its canonical JSON Schema is served at:

`https://bench.virajmishratakehome.workers.dev/bench-extension-v1.schema.json`

The extension records:

- source repository, visibility, commit, license, and provider;
- references to controlled benchmark submissions;
- owner-declared input/output/event retention and training use;
- the coarse invocation-policy mode at publication time.

Benchmark references are not free-form marketing claims. Bench accepts a
reference only when the submission belongs to the same agent, is completed,
is trusted-runner verified, and matches the stated suite and version.

Retention fields are owner declarations, not proof of deletion. `null` and
`not_declared` mean no claim was made; `0` means the owner declares that the
corresponding content is not retained. Public consumers should display these
as declared policy, separately from Bench verification.

The current live invocation policy remains a separate response field because
owners can change access without rewriting manifest history. The extension's
`invocation_policy` is the immutable snapshot from publication time.

Legacy clients may continue sending `provenance` with
`source_repository`, `license`, and `provider_name`. Bench normalizes it to a
v1 extension and continues returning `provenance` as a compatibility alias.
New clients should send `bench_extension`.
