#!/usr/bin/env bash
# End-to-end dry run of the dsh launch commands built by src/main/server.js
# WITHOUT touching the real dsh, profiles, or ~/.dsh-desktop runtime:
#   - a fake `dsh` shim on PATH echoes the argv it receives
#   - HOME points into a throwaway sandbox and DSH_HOME is unset, so
#     ${DSH_HOME:-$HOME/.dsh} resolves inside it and both manifest branches
#     can be exercised
#   - the real resources/wsl/launch.sh is used, with a sandboxed
#     DSH_DESKTOP_HOME default (empty runtime dirs satisfy its checks)
# Usage: bash tools/dry-run-launch.sh   (exit 0 = all argv match)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SB="$(mktemp -d /tmp/dsh-dryrun.XXXXXX)"
trap 'rm -rf "$SB"' EXIT
mkdir -p "$SB/bin" "$SB/home/.dsh-desktop/runtime/node-v22.23.2/bin" "$SB/home/.dsh-desktop/npm-global/bin"

cat > "$SB/bin/dsh" <<'EOF'
#!/usr/bin/env bash
printf 'FAKE_DSH_ARGS:'
for a in "$@"; do printf ' [%s]' "$a"; done
printf '\n'
EOF
chmod +x "$SB/bin/dsh"

build_cmd() { # build_cmd <settings-json> <safeMode:0|1> -> full command on stdout
  DSH_TOOLS_ROOT="$ROOT" node -e '
    const path = require("node:path");
    const root = process.env.DSH_TOOLS_ROOT;
    const bootstrap = require(path.join(root, "src/main/bootstrap.js"));
    bootstrap.setScriptsDir(path.join(root, "resources", "wsl"));
    const { buildDshCommand } = require(path.join(root, "src/main/server.js"));
    const { envPrefix, sq } = require(path.join(root, "src/main/util.js"));
    const settings = JSON.parse(process.argv[1]);
    const { env, dshCmd } = buildDshCommand(settings, process.argv[2] === "1");
    const command = "echo \"DSHDESKTOP_PID=$$\" && " + envPrefix(env) +
      "exec bash " + sq(bootstrap.launchScriptWslPath()) + " --exec " + dshCmd;
    process.stdout.write(command);
  ' "$1" "$2"
}

run_case() { # run_case <settings-json> <safeMode:0|1> -> FAKE_DSH_ARGS line
  local cmd
  cmd="$(build_cmd "$1" "$2")"
  # -u DSH_HOME: the manifest check honors a pre-set DSH_HOME exactly like the
  # real launcher does; the dry run must isolate the decision to sandbox HOME.
  ( cd "$SB" && env -u DSH_HOME HOME="$SB/home" PATH="$SB/bin:/usr/bin:/bin" \
      bash -c "{ $cmd; } 2>&1" ) | grep '^FAKE_DSH_ARGS:' || true
}

BASE='{"fixedPort":0,"bindHost":"127.0.0.1"}'
EXPECT_INIT='FAKE_DSH_ARGS: [--profile] [desktop-safe] [--from-default-profile] [web] [--host] [127.0.0.1] [--port] [0] [--no-open]'
EXPECT_BOOT='FAKE_DSH_ARGS: [--profile] [desktop-safe] [web] [--host] [127.0.0.1] [--port] [0] [--no-open]'
EXPECT_NORM='FAKE_DSH_ARGS: [web] [--host] [127.0.0.1] [--port] [46683] [--no-open] [--patch] [/tmp/a] [b.yml]'

fails=0
expect() { # expect <label> <expected> <actual>
  if [ "$2" = "$3" ]; then echo "ok   $1"; else
    echo "FAIL $1"; echo "  expected: $2"; echo "  actual:   $3"; fails=$((fails+1)); fi
}

# 1) safe mode, profile missing -> create-from-template branch
expect "safe / profile missing (init branch)" "$EXPECT_INIT" "$(run_case "$BASE" 1)"

# 2) safe mode, profile exists -> plain boot branch
mkdir -p "$SB/home/.dsh/profiles/desktop-safe"
echo '{}' > "$SB/home/.dsh/profiles/desktop-safe/package.json"
expect "safe / profile exists (boot branch)" "$EXPECT_BOOT" "$(run_case "$BASE" 1)"

# 3) normal mode with unquoted extraArgs (regression; shlex splits them)
expect "normal / extraArgs split" "$EXPECT_NORM" \
  "$(run_case '{"fixedPort":46683,"bindHost":"127.0.0.1","extraArgs":"--patch /tmp/a b.yml"}' 0)"

echo
if [ "$fails" -gt 0 ]; then echo "$fails case(s) FAILED"; exit 1; fi
echo "All dry-run cases passed."
