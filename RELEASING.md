# Releasing Bench SDKs

Run releases from a clean, synchronized `main` branch. Never place npm or PyPI
tokens in commands, source files, or committed configuration.

## 0. Migration ledger reconciliation (one-time, do before any `db:remote`)

Wrangler tracks applied migrations in a `d1_migrations` table on the
database, keyed by filename. Production has columns that were added by
running `wrangler d1 execute --remote --file=...` directly instead of
`wrangler d1 migrations apply`, so they were never recorded in that ledger:

- `0009_agent_recipe.sql` (`model`, `framework`, `architecture`, `tools`) —
  applied directly to remote.
- `0010_repo_url.sql` (`repo_url`) — column already exists in production from
  an earlier manual `ALTER TABLE`; the migration file was added after the
  fact so fresh/local databases match.

If `wrangler d1 migrations apply bench-db --remote` runs now, it will try to
replay both files and fail with "duplicate column name" because the columns
already exist.

**Fix: mark them applied without re-running the `ALTER TABLE` statements.**

```bash
# 1. Confirm what's actually in the remote ledger vs. on disk:
npx wrangler d1 migrations list bench-db --remote

# 2. Confirm the columns already exist (expect repo_url, model, framework,
#    architecture, tools in the output):
npx wrangler d1 execute bench-db --remote --command="PRAGMA table_info(agents);"

# 3. Only if both above confirm the columns exist and the migrations are
#    missing from the ledger, insert ledger rows directly — do NOT run the
#    .sql files themselves against remote:
npx wrangler d1 execute bench-db --remote --command="INSERT INTO d1_migrations (name, applied_at) SELECT '0009_agent_recipe.sql', datetime('now') WHERE NOT EXISTS (SELECT 1 FROM d1_migrations WHERE name = '0009_agent_recipe.sql');"
npx wrangler d1 execute bench-db --remote --command="INSERT INTO d1_migrations (name, applied_at) SELECT '0010_repo_url.sql', datetime('now') WHERE NOT EXISTS (SELECT 1 FROM d1_migrations WHERE name = '0010_repo_url.sql');"

# 4. Verify the ledger now matches the migrations directory, then the normal
#    path is safe going forward:
npx wrangler d1 migrations list bench-db --remote
npm run db:remote --workspace=@bench/worker
```

This is a one-time fix. After it, `npm run db:remote` (now
`wrangler d1 migrations apply bench-db --remote`) is the only sanctioned way
to change production schema — never `wrangler d1 execute --file=...` again,
since that bypasses the ledger and recreates this problem.

This reconciliation touches production directly and is not run by any script
in this repo. Run the commands above manually and verify each output before
proceeding to the next.

### Rollback

D1 migrations are forward-only `ALTER TABLE` / `CREATE TABLE` statements;
there is no `wrangler d1 migrations rollback`. To undo a bad migration in
production:

1. Write a new migration file that reverses the change (e.g. a new table
   recreated without the column — SQLite's `ALTER TABLE` cannot `DROP COLUMN`
   defaults or types, and old D1 versions may not support `DROP COLUMN` at
   all; recreate-and-copy if a column truly must go).
2. Never edit or delete an already-applied migration file — its filename is
   permanently in the `d1_migrations` ledger on every environment that ran
   it, and editing it in place (see the `0007_privacy.sql` incident below)
   creates schema drift between fresh databases and production.
3. Take a D1 export before any destructive change:
   `npx wrangler d1 export bench-db --remote --output=backup-$(date +%Y%m%d).sql`

**Past incident:** `0007_privacy.sql` (already applied to production) was
edited in place to change two column defaults from `0` to `1`. The edit was
reverted because it had no behavioral effect — `auth.ts` always passes
explicit `1, 1` on insert — but it's a concrete example of why shipped
migrations must never be edited, only superseded by a new file.

## 1. Verify

```bash
npm ci
npm test
npm run typecheck
npm run sdk:build
git diff --check
git status --short --branch
```

Confirm the version and changelog agree:

```bash
node -p 'require("./packages/sdk/package.json").version'
grep '^version = ' packages/python-sdk/pyproject.toml
```

## 2. Inspect package contents

```bash
npm pack --workspace=@virajmishra1/bench-sdk --dry-run

python3 -m pip install --upgrade build twine
python3 -m build packages/python-sdk
python3 -m twine check packages/python-sdk/dist/*
```

The generated packages must contain the recipe fields and must not contain
credentials, local settings, caches, or unrelated repository files.

## 3. Publish TypeScript

```bash
npm publish --workspace=@virajmishra1/bench-sdk --access public
npm view @virajmishra1/bench-sdk version
```

Use the npm account's normal interactive authentication/OTP flow.

## 4. Publish Python

```bash
python3 -m twine upload packages/python-sdk/dist/*
python3 -m pip index versions bench-observe
```

Use a configured keyring or Twine's secure prompt. Do not pass a token on the
command line.

## 5. Smoke test published artifacts

Test in fresh temporary projects, not against workspace symlinks:

```bash
mkdir -p /tmp/bench-ts-smoke
cd /tmp/bench-ts-smoke
npm init -y
npm install @virajmishra1/bench-sdk@0.1.2
```

```bash
python3 -m venv /tmp/bench-py-smoke
/tmp/bench-py-smoke/bin/pip install bench-observe==0.1.2
```

Verify each public API imports and that a test event reaches a non-production
test agent.

## 6. Finish the release

1. Change the changelog heading from `Unreleased` to the release date.
2. Commit the final release metadata.
3. Tag the commit: `sdk-v0.1.2`.
4. Push the tag.
5. Confirm npm, PyPI, the dashboard quickstart, and README all show the same
   version and API.

## Adapter release gate

Do not advertise an adapter as installable until:

- its peer dependency uses the published SDK name;
- it builds and has tests;
- package metadata includes repository/homepage/bugs;
- `npm pack --dry-run` contains the expected files;
- the package name is owned and the package is visible from npm;
- its README installation command succeeds in a clean project.
