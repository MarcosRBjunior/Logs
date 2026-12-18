#!/usr/bin/env bash
# Clones the five real log-source projects into sources/repos/<Repo>, each pinned to a fixed commit.
# Re-running is safe: an existing clone is fetched and checked out at the pinned commit again.
set -euo pipefail

OWNER_URL="https://github.com/MarcosRBjunior"
# Pinned with `git ls-remote <url> HEAD`. Bump a SHA deliberately to pick up upstream changes.
REPOS=(
  "FinanceIA d6cc9957ee7bafbd3a37e6b32c8a3e743a9e46c7"
  "Teste_E2E 914e4516cec0c10b6f3d9a2aa170d9510b31db90"
  "MicroservicoGo 3037de44e1b422ecab73e109379ebc3a7bcf3ec6"
  "Mapp e3ebd35d0290f2e044309a677e33db1d87bf0e23"
  "BibliotecaCrud 8104d49afebfca000c4205e77b8c7633895339bb"
)

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEST="$ROOT/sources/repos"
mkdir -p "$DEST"

for entry in "${REPOS[@]}"; do
  read -r repo sha <<<"$entry"
  dir="$DEST/$repo"
  if [[ ! -d "$dir/.git" ]]; then
    echo "cloning $repo"
    git clone --quiet --depth 1 "$OWNER_URL/$repo.git" "$dir"
  fi
  # Fetch the exact commit, so the pin still works after the upstream default branch moves on.
  git -C "$dir" fetch --quiet --depth 1 origin "$sha"
  git -C "$dir" -c advice.detachedHead=false checkout --quiet "$sha"
  echo "$repo @ $(git -C "$dir" rev-parse --short HEAD)"
done
