#!/bin/sh
# Run from a checkout of the source commit on the Stria host.
set -eu
revision=${1:?pass the full source commit}
home_dir=${2:-/opt/stria}
case "$revision" in *[!0-9a-f]*|'') exit 2;; esac
[ "${#revision}" -eq 40 ] || exit 2
compose(){ docker compose --project-directory "$home_dir" -f "$home_dir/compose.yaml" "$@"; }
image="stria-local:$revision"
docker build -f deploy/Dockerfile --build-arg "STRIA_RELEASE=$revision" -t "$image" .
docker run --rm --network none --entrypoint node "$image" --import tsx -e "
  const fs = require('node:fs');
  for (const file of ['apps/api/server.ts', 'apps/api/worker.ts', 'packages/core/trace.ts', 'dist/web/index.html'])
    fs.accessSync(file, fs.constants.R_OK);
"
previous=$(docker inspect stria-api-1 --format '{{.Image}}')
previous_worker=$(docker inspect stria-worker-1 --format '{{.Image}}')
prior_release=$(docker inspect stria-api-1 --format '{{index .Config.Labels "org.opencontainers.image.revision"}}')
new_id=$(docker image inspect "$image" --format '{{.Id}}')
docker tag "$previous" "stria-local:before-$revision"
backup=$(mktemp "$home_dir/compose.previous.XXXXXX")
cp -p "$home_dir/compose.yaml" "$backup"
compose_tmp=$(mktemp "$home_dir/compose.next.XXXXXX")
trap 'rm -f "$compose_tmp"' EXIT
sed "s|\${STRIA_IMAGE:-stria-local:production}|$image|g" deploy/compose.yaml > "$compose_tmp"
# Existing investigators can finish before the worker is replaced.
for attempt in $(seq 1 61); do
  running=$(compose exec -T db psql -U stria -Atc "select count(*) from jobs where state='running'")
  [ "$running" = 0 ] && break
  [ "$attempt" -lt 61 ] || { echo "Active tasks: $running. Release deferred." >&2; exit 3; }
  sleep 10
done
healthy(){
  [ "$(docker inspect stria-api-1 --format '{{.Image}}')" = "$1" ] &&
  [ "$(docker inspect stria-worker-1 --format '{{.Image}}')" = "$2" ] &&
  [ "$(docker inspect stria-worker-1 --format '{{.State.Running}}')" = true ] &&
  python3 deploy/check-live.py "$3"
}
verify_candidate(){
  healthy "$new_id" "$new_id" "$revision" || return 1
  # An operator can arm one post-switch failure for this exact commit on the host.
  marker="$home_dir/.rollback-drill-$revision"
  if [ -f "$marker" ]; then
    rm -f "$marker" || return 1
    echo "Rollback drill: candidate $revision served over HTTPS; rejecting after switch." >&2
    return 1
  fi
}
mv "$compose_tmp" "$home_dir/compose.yaml"
if compose up -d --no-build --wait --wait-timeout 180 api worker && verify_candidate; then
  rm -f "$backup"
  echo "Released and verified $revision"
else
  echo 'Deployment failed. Restoring previous compose configuration.' >&2
  mv "$backup" "$home_dir/compose.yaml"
  if compose up -d --no-build --wait --wait-timeout 180 api worker && healthy "$previous" "$previous_worker" "$prior_release"; then
    echo "Rollback verified: $prior_release" >&2
  else
    echo 'Rollback did not pass verification. Inspect api, worker and public HTTPS.' >&2
  fi
  exit 1
fi
