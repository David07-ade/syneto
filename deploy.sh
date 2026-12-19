#!/usr/bin/env bash
# Deploys the static demo (docs/ plus src/ and examples/, which it imports) to Vercel.
set -euo pipefail
cd "$(dirname "$0")"
npx vercel deploy --prod --yes
