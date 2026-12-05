#!/usr/bin/env bash
set -euo pipefail

# Build, smoke-test, stage, and atomically deploy the local LearnHarness fork
# to ~/.local/share/learnharness/releases/ and restart learnharness-host.service.

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BASE_DIR="${LH_INSTALL_BASE:-$HOME/.local/share/learnharness}"
RELEASES_DIR="$BASE_DIR/releases"
CURRENT_LINK="$BASE_DIR/current"
PREVIOUS_LINK="$BASE_DIR/previous"
KEEP_RELEASES="${LH_KEEP_RELEASES:-3}"

SKIP_TESTS=0
for arg in "$@"; do
  case "$arg" in
    --skip-tests) SKIP_TESTS=1 ;;
    *) echo "Unknown argument: $arg" >&2; exit 2 ;;
  esac
done

cd "$REPO_ROOT"

if [[ ! -L "$CURRENT_LINK" || ! -d "$CURRENT_LINK" ]]; then
  echo "Expected existing Electron installation symlink at $CURRENT_LINK" >&2
  exit 1
fi

SHORT_SHA="$(git rev-parse --short=7 HEAD)"
FULL_SHA="$(git rev-parse HEAD)"
PKG_VERSION="$(node -p "require('./package.json').version")"
TAG="v${PKG_VERSION}"
RELEASE_NAME="${TAG}-fork-${SHORT_SHA}"
RELEASE_DIR="$RELEASES_DIR/$RELEASE_NAME"
TARGET_APP="$RELEASE_DIR/app"

if [[ "$SKIP_TESTS" -eq 0 ]]; then
  echo "==> Running typecheck and tests..."
  npm run typecheck
  TEST_DATA_DIR="$(mktemp -d)"
  LH_DATA_DIR="$TEST_DATA_DIR" npm test
  rm -rf "$TEST_DATA_DIR"
fi

echo "==> Building core plugins, authoring docs, Next.js, and standalone server..."
rm -rf .next/standalone
npm run build
node scripts/build-server.mjs
node scripts/smoke-server.mjs

if [[ -e "$RELEASE_DIR" ]]; then
  RELEASE_NAME="${TAG}-fork-${SHORT_SHA}-$(date +%H%M%S)"
  RELEASE_DIR="$RELEASES_DIR/$RELEASE_NAME"
  TARGET_APP="$RELEASE_DIR/app"
fi

echo "==> Staging release $RELEASE_NAME..."
CURRENT_RESOLVED="$(readlink -f "$CURRENT_LINK")"
mkdir -p "$RELEASE_DIR"
cp -a "$CURRENT_RESOLVED" "$TARGET_APP"

rm -rf "$TARGET_APP/resources/server/standalone"
mkdir -p "$TARGET_APP/resources/server"
cp -a "$REPO_ROOT/.next/standalone" "$TARGET_APP/resources/server/standalone"

echo "==> Packaging updated Electron shell scripts into app.asar..."
SCRATCH_ASAR="$(mktemp -d)"
trap 'rm -rf "$SCRATCH_ASAR"' EXIT
node - "$TARGET_APP/resources/app.asar" "$SCRATCH_ASAR" "$REPO_ROOT/electron" <<'NODE'
const fs = require("node:fs");
const path = require("node:path");
const asar = require("@electron/asar");

(async () => {
  const archive = path.resolve(process.argv[2]);
  const scratch = path.resolve(process.argv[3]);
  const electronDir = path.resolve(process.argv[4]);
  asar.extractAll(archive, scratch);
  for (const entry of fs.readdirSync(electronDir)) {
    if (!entry.endsWith(".cjs")) continue;
    const src = path.join(electronDir, entry);
    const dst = path.join(scratch, "electron", entry);
    if (fs.statSync(src).isFile()) {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
    }
  }
  const next = archive + ".new";
  await asar.createPackage(scratch, next);
  fs.renameSync(next, archive);
  asar.uncache(archive);
  const main = asar.extractFile(archive, "electron/main.cjs").toString();
  if (!main.includes("publishRemoteHost") || !main.includes("--remote-host")) {
    throw new Error("Remote shell hooks missing from packaged electron/main.cjs");
  }
  console.log("Electron app.asar updated cleanly.");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
NODE

echo "==> Writing fork release manifest..."
node - "$TARGET_APP/.learnharness-release.json" "$TAG" "$SHORT_SHA" "$FULL_SHA" "$REPO_ROOT" "$CURRENT_RESOLVED/.learnharness-release.json" <<'NODE'
const fs = require("node:fs");
const [manifestPath, tag, shortSha, fullSha, repoRoot, prevManifestPath] = process.argv.slice(2);
let customization = "local-fork";
try {
  const prev = JSON.parse(fs.readFileSync(prevManifestPath, "utf8"));
  if (typeof prev.customization_sha256 === "string" && prev.customization_sha256) {
    customization = prev.customization_sha256;
  }
} catch {}
const manifest = {
  tag,
  release_id: 0,
  official_sha256: `local-fork-${shortSha}`,
  customization_sha256: customization,
  source_commit: fullSha,
  installed_at: new Date().toISOString().replace(/\.\d{3}Z$/, "+00:00"),
  release_url: `file://${repoRoot}`,
};
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
NODE

echo "==> Atomically activating $RELEASE_NAME..."
PREV_REL="$(readlink "$CURRENT_LINK")"
ln -sfn "$PREV_REL" "$PREVIOUS_LINK.tmp" && mv -Tf "$PREVIOUS_LINK.tmp" "$PREVIOUS_LINK"
ln -sfn "releases/$RELEASE_NAME/app" "$CURRENT_LINK.tmp" && mv -Tf "$CURRENT_LINK.tmp" "$CURRENT_LINK"

echo "==> Restarting LearnHarness background host..."
systemctl --user restart learnharness-host.service

echo "==> Waiting for healthy host endpoint..."
python3 - <<'PY'
import json, pathlib, time, urllib.request
descriptor = pathlib.Path.home() / ".config/LearnHarness/remote-host.json"
deadline = time.time() + 30
last_err = None
while time.time() < deadline:
    try:
        host = json.loads(descriptor.read_text())
        req = urllib.request.Request(
            host["origin"] + "/api/settings",
            headers={"x-learnharness-desktop": host["capability"]},
        )
        with urllib.request.urlopen(req, timeout=3) as resp:
            if resp.status == 200:
                print(f"Live host healthy at {host['origin']} (PID {host['pid']})")
                raise SystemExit(0)
    except Exception as e:
        last_err = e
    time.sleep(0.5)
raise SystemExit(f"Host health check timed out: {last_err}")
PY

echo "==> Pruning archived releases (keeping newest $KEEP_RELEASES + current/previous)..."
python3 - "$RELEASES_DIR" "$CURRENT_LINK" "$PREVIOUS_LINK" "$KEEP_RELEASES" <<'PY'
import pathlib, shutil, sys
releases_dir = pathlib.Path(sys.argv[1])
current_target = pathlib.Path(sys.argv[2]).resolve()
previous_target = pathlib.Path(sys.argv[3]).resolve() if pathlib.Path(sys.argv[3]).exists() else None
keep_n = max(1, int(sys.argv[4]))

entries = sorted(
    [p for p in releases_dir.iterdir() if p.is_dir()],
    key=lambda p: p.stat().st_mtime,
    reverse=True,
)
keep = set(entries[:keep_n])
for protected in (current_target, previous_target):
    if protected is not None:
        for entry in entries:
            if protected == entry.resolve() or protected.is_relative_to(entry.resolve()):
                keep.add(entry)
removed = 0
for entry in entries:
    if entry not in keep:
        shutil.rmtree(entry)
        removed += 1
print(f"Kept {len(keep)} release(s), pruned {removed} old release(s).")
PY

echo "==> Deployed $RELEASE_NAME successfully."
