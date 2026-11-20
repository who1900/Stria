#!/bin/sh
# Run from the extracted git archive on the Stria host.
set -eu
revision=${1:?pass the full source commit}
home_dir=${2:-/opt/stria}
case "$revision" in *[!0-9a-f]*|'') exit 2;; esac
[ "${#revision}" -eq 40 ]
image="stria-local:$revision"
docker build -f deploy/Dockerfile --build-arg "STRIA_RELEASE=$revision" -t "$image" .
previous=$(docker inspect stria-api-1 --format '{{.Image}}')
backup_tag="stria-local:before-$revision"
docker tag "$previous" "$backup_tag"
running=$(docker compose --project-directory "$home_dir" -f "$home_dir/compose.yaml" exec -T db psql -U stria -Atc "select count(*) from jobs where state='running'")
[ "$running" = 0 ] || { echo "Active tasks: $running. Retry after they finish."; exit 3; }
apply_image(){
  sed "s|\${STRIA_IMAGE:-stria-local:production}|$1|g" deploy/compose.yaml > "$home_dir/compose.release.tmp"
  mv "$home_dir/compose.release.tmp" "$home_dir/compose.yaml"
  docker compose --project-directory "$home_dir" -f "$home_dir/compose.yaml" up -d --no-build --wait api worker
}
if apply_image "$image" && docker exec stria-api-1 node -e "fetch('http://127.0.0.1:4310/api/health').then(r=>r.json()).then(x=>process.exit(x.release==='$revision'&&x.ok?0:1)).catch(()=>process.exit(1))"; then
  echo "Released $revision. Rollback image: $backup_tag"
else
  apply_image "$backup_tag"
  exit 1
fi
