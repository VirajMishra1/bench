# Releasing Bench

Run releases from a clean, synchronized `main` branch. Never put npm or PyPI
tokens in commands, source files, workflow files, or committed configuration.

## 1. Verify

```bash
npm ci
npm test
npm run typecheck
npm run sdk:build
python3 -m compileall -q packages/python-sdk packages/adapters/langchain
git diff --check
git status --short --branch
```

Confirm release versions and the changelog:

```bash
node -p 'require("./packages/sdk/package.json").version'
node -p 'require("./packages/cli/package.json").version'
grep '^version = ' packages/python-sdk/pyproject.toml
grep '^version = ' packages/adapters/langchain/pyproject.toml
```

## 2. Inspect packages

```bash
npm pack --workspace=@virajmishra1/bench-sdk --dry-run
npm pack --workspace=@virajmishra1/bench-cli --dry-run
npm pack --workspace=@virajmishra1/bench-anthropic --dry-run
npm pack --workspace=@virajmishra1/bench-vercel-ai --dry-run
npm pack --workspace=@virajmishra1/bench-openai --dry-run
npm pack --workspace=@virajmishra1/bench-mastra --dry-run

python3 -m pip install --upgrade build twine
python3 -m build packages/python-sdk
python3 -m build packages/adapters/langchain
python3 -m twine check packages/python-sdk/dist/*
python3 -m twine check packages/adapters/langchain/dist/*
```

Packages must contain their built runtime, types, license, and README without
credentials, local settings, caches, or unrelated repository files.

## 3. Configure trusted publishing

### npm

The npm workflow supports current OIDC trusted publishing and automatically
generates provenance. Configure each existing npm package with:

- provider: GitHub Actions
- organization/user: `VirajMishra1`
- repository: `bench`
- workflow filename: `publish.yml`
- allowed action: `npm publish`
- environment: blank

The packages that do not exist on npm need a one-time bootstrap publication
before their settings page exists. Create a granular npm automation token with
the narrowest required scope and add it through GitHub's secure prompt:

```bash
gh secret set NPM_TOKEN
```

The workflow prefers OIDC and uses this secret only as a fallback. After every
package has been published once and its trusted publisher is configured,
delete the repository secret:

```bash
gh secret delete NPM_TOKEN
```

Then set package publishing access to require 2FA and disallow traditional
tokens. Do not use the release workflow until either trusted publishing or the
bootstrap secret is configured for every package in the release.

Reference: <https://docs.npmjs.com/trusted-publishers/>

### PyPI

Configure trusted publishers for `bench-observe` and a pending publisher for
`bench-langchain`:

- owner: `VirajMishra1`
- repository: `bench`
- workflow: `publish-python.yml`
- environment: blank

The workflow uses GitHub OIDC and needs no PyPI token.

## 4. Release

1. Replace `Unreleased` in `CHANGELOG.md` with the release date.
2. Commit and push the release metadata.
3. Create the release tag, for example:

   ```bash
   git tag v0.1.2
   git push origin v0.1.2
   ```

4. Watch both `publish.yml` and `publish-python.yml`.

The npm workflow checks each exact name/version before publishing, so a rerun
can recover safely after a partially completed multi-package release. The
PyPI workflow skips distributions that already exist for the same reason.

Package versions remain immutable. Never reuse a version after any registry
accepted it.

## 5. Smoke-test registry artifacts

Use fresh temporary environments rather than workspace symlinks:

```bash
mkdir -p /tmp/bench-ts-smoke
cd /tmp/bench-ts-smoke
npm init -y
npm install @virajmishra1/bench-sdk@0.1.2
npm install @virajmishra1/bench-cli@0.1.0
```

```bash
python3 -m venv /tmp/bench-py-smoke
/tmp/bench-py-smoke/bin/pip install bench-observe==0.1.2
/tmp/bench-py-smoke/bin/pip install bench-langchain==0.1.0
```

Verify imports and run only synthetic events against a disposable agent.
Confirm the README and dashboard use versions that are actually public.

## Database migrations

Production's historical `0009`/`0010` ledger drift was reconciled on
2026-06-27. Migrations `0011`–`0015` were subsequently applied normally, and
production was verified with no pending migrations.

Use only Wrangler's migration runner:

```bash
npx wrangler d1 migrations list bench-db --remote
npm run db:remote --workspace=@bench/worker
```

Never run migration files through `wrangler d1 execute --file`; that bypasses
the ledger.

D1 migrations are forward-only. Before a destructive migration, export the
database. Reverse a bad migration with a new migration file; never edit or
delete an already-applied file.
