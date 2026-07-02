#!/usr/bin/env bash
# Run this immediately before flipping the bench repo from private to public.
# Not run automatically — these docs are the canonical handoff log for AI
# sessions working on this repo (see PLAN.md's own "Instructions for the next
# AI" section) and stay useful right up until the repo is actually public.
#
# Usage: bash scripts/scrub-before-public.sh
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

git rm PLAN.md PLAN_LEGACY.md MASTER_PLAN.md LAUNCH.md RELEASING.md

git commit -m "chore: remove internal planning docs before going public

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"

echo ""
echo "Removed from HEAD. They still exist in git history — this repo has"
echo "never been public, so history exposure risk is low, but if any of"
echo "these ever contained a real secret (not just competitor analysis /"
echo "roadmap language), that needs a history rewrite (git filter-repo),"
echo "not a plain rm + commit. Re-check before pushing if unsure."
echo ""
echo "Next: git push origin main, then flip repo visibility to public"
echo "on GitHub (Settings > General > Danger Zone > Change visibility)."
