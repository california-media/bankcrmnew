#!/usr/bin/env bash
# Uploads a portal build (app.mysilah.ae) to its S3 bucket and clears the CloudFront cache.
# Usage: infra/portal/deploy-portal.sh <build folder, e.g. frontend/dist>
#
# Every file in the folder goes up (a Vite build holds only public files), except
# .htaccess and .DS_Store; the only hidden folder sent is .well-known (app links).
# index.html goes last, so it never points to files that are not up yet. Old
# assets are kept: nothing in the bucket is deleted.
set -euo pipefail

SRC="${1:?Usage: $0 <build folder>}"
BUCKET="mysilah-portal-prod"
DISTRIBUTION_ID="${PORTAL_DISTRIBUTION_ID:?Set PORTAL_DISTRIBUTION_ID}"

[ -f "$SRC/index.html" ] || { echo "No index.html in $SRC" >&2; exit 1; }

upload() {
  local rel="$1" type cache
  case "$rel" in
    .well-known/*)  type="application/json";  cache="public, max-age=0, s-maxage=300" ;;
    *.html)         type="text/html; charset=utf-8"; cache="public, max-age=0, s-maxage=300" ;;
    assets/*.js)    type="application/javascript"; cache="public, max-age=31536000, immutable" ;;
    assets/*.css)   type="text/css";           cache="public, max-age=31536000, immutable" ;;
    assets/*.ttf)   type="font/ttf";           cache="public, max-age=31536000, immutable" ;;
    assets/*.woff2) type="font/woff2";         cache="public, max-age=31536000, immutable" ;;
    *.js)    type="application/javascript"; cache="public, max-age=604800" ;;
    *.svg)   type="image/svg+xml";          cache="public, max-age=604800" ;;
    *.png)   type="image/png";              cache="public, max-age=604800" ;;
    *.jpg|*.jpeg) type="image/jpeg";        cache="public, max-age=604800" ;;
    *.webp)  type="image/webp";             cache="public, max-age=604800" ;;
    *.ico)   type="image/x-icon";           cache="public, max-age=604800" ;;
    *.json)  type="application/json";       cache="public, max-age=0, s-maxage=300" ;;
    *.txt)   type="text/plain; charset=utf-8"; cache="public, max-age=0, s-maxage=300" ;;
    *) echo "No content type for $rel" >&2; exit 1 ;;
  esac
  aws s3 cp "$SRC/$rel" "s3://$BUCKET/$rel" --content-type "$type" --cache-control "$cache" --only-show-errors
  echo "  up  $rel"
}

cd "$SRC"
FILES=()
while IFS= read -r f; do FILES+=("${f#./}"); done < <(
  find . -type f \( -path './.well-known/*' -o ! -path './.*' \) \
    ! -name '.htaccess' ! -name '.DS_Store' ! -path './index.html' | sort
)
cd - >/dev/null

echo "Uploading to s3://$BUCKET"
for f in "${FILES[@]}"; do upload "$f"; done
upload "index.html"

aws cloudfront create-invalidation --distribution-id "$DISTRIBUTION_ID" --paths '/*' \
  --query 'Invalidation.Id' --output text | sed 's/^/Cache cleared: /'
