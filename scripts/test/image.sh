#!/usr/bin/env bash
# Runs the image as docs/gateways.md says, and the Kong example against it. Needs Docker, curl, jq; the image is apiward:dev.
set -euo pipefail
cd "$(dirname "$0")/../.."
work="$(mktemp -d "${TMPDIR:-/tmp}/apiward-image-XXXX")"
name="apiward-image-test-$$"
trap 'docker rm -f "$name" >/dev/null 2>&1 || true; rm -rf "$work"' EXIT
cp -R examples/kong/. examples/rules/. "$work"
chmod -R a+rX "$work"
# A rule in TypeScript too: its sandbox must work in the container
cat > "$work/rules/summary.ts" <<'R'
export default {
  id: "acme/short-summary",
  severity: "warn",
  why: "Long summaries don't fit in the menu of the docs.",
  given: { type: "Operation" },
  check(operation: any, ctx: any) {
    if (String(operation.summary).length > 8) ctx.report({ message: "Too long" });
  },
};
R
printf 'rules:\n  acme/short-summary: { module: ./summary.ts }\n' >> "$work/rules/.apiward.yaml"
docker run -d --name "$name" --read-only --tmpfs /tmp -p 127.0.0.1::8080 -e APIWARD_TOKEN=secret -v "$work/rules:/rules:ro" apiward:dev > /dev/null
export APIWARD_TOKEN=secret APIWARD_URL="http://$(docker port "$name" 8080/tcp | head -1)"
curl -sS --retry 30 --retry-all-errors --retry-delay 1 -o /dev/null "$APIWARD_URL/health" || { docker logs "$name"; exit 1; }
export DECK="docker run --rm --user $(id -u):$(id -g) -v $work:/work -w /work kong/deck:v1.71.0 --analytics=false"

"$work/deploy.sh"
grep -q 'name: rate-limiting' "$work/kong.yaml"
if grep -q health "$work/kong.yaml"; then echo "✖ health is published"; exit 1; fi
grep -q 'acme/short-summary' "$work/backend.result.json"
if grep -q 'acme/short-summary' "$work/gateway.result.json"; then echo "✖ the rule set has rules that aren't its own"; exit 1; fi

fails() { if "$@" > "$work/out" 2>&1; then echo "✖ should have failed"; cat "$work/out"; exit 1; fi; }
echo "— a breaking change"
sed 's#  /internal/health:#  /orders/export:#' "$work/openapi.yaml" > "$work/previous.yaml"
BASE=previous.yaml fails "$work/deploy.sh"
grep -q '^Breaking changes' "$work/out"
echo "— no rate limit"
sed -i.bak '/rate-limiting/d' "$work/kong-tags.yaml"
fails "$work/deploy.sh"
grep -q '^acme/rate-limit' "$work/out"
echo "— changed rules"
cp -R "$work/rules" "$work/new-rules"
mkdir "$work/specs"
cp examples/kong/openapi.yaml "$work/specs/orders.yaml"
"$work/test-rules.sh" "$work/new-rules" "$work/specs" > "$work/out"
grep -q '^✔ None of the 1 API' "$work/out"
sed 's#x-kong-plugin-rate-limiting, function#x-acme-owner, function#' "$work/rules/.apiward.yaml" > "$work/new-rules/.apiward.yaml"
echo "x-kong-plugin-rate-limiting: { config: { minute: 60, policy: local } }" >> "$work/specs/orders.yaml"
"$work/test-rules.sh" "$work/new-rules" "$work/specs" kong > "$work/out" || true
grep -q 'acme/rate-limit failed in 1 place' "$work/out" || { cat "$work/out"; exit 1; }
echo "— no token"
APIWARD_TOKEN=wrong fails "$work/deploy.sh"

echo "— every server is healthy, at any port"
servers=()
trap 'docker rm -f "$name" ${servers[@]+"${servers[@]}"} >/dev/null 2>&1 || true; rm -rf "$work"' EXIT
start() { servers+=("$name-$1"); docker run -d --name "$name-$1" --health-interval=1s -v "$work:/rules:ro" "${@:2}" > /dev/null; }
start serve apiward:dev serve --host 0.0.0.0 --port 9000
start env -e APIWARD_PORT=9001 --init apiward:dev
start mock apiward:dev mock openapi.yaml --host 0.0.0.0
start uploads apiward:dev mock --uploads /tmp/mocks --port 9002
start any -e APIWARD_PORT=0 apiward:dev
start six --sysctl net.ipv6.conf.all.disable_ipv6=1 apiward:dev serve --host ::
start script --entrypoint sh apiward:dev -c "apiward serve --port 6000; true"
start proxy apiward:dev verify --proxy http://127.0.0.1:1 --spec openapi.yaml
for s in "${servers[@]}"; do
  for _ in $(seq 30); do state="$(docker inspect -f '{{.State.Health.Status}}' "$s")"; [[ "$state" = healthy ]] && break; sleep 1; done
  [[ "$state" = healthy ]] || { echo "✖ $s is $state"; docker logs "$s"; exit 1; }
done

[[ "$(docker run --rm apiward:dev --version)" = "$(node -p 'require("./packages/cli/package.json").version')" ]]
docker stop -t 10 "$name" > /dev/null
[[ "$(docker inspect -f '{{.State.ExitCode}}' "$name")" = 0 ]]
echo "✔ The image works, with the Kong example"
