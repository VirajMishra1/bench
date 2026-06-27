# Releasing Bench SDKs

Run releases from a clean, synchronized `main` branch. Never place npm or PyPI
tokens in commands, source files, or committed configuration.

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
