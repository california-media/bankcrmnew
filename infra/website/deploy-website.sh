#!/usr/bin/env bash
# Uploads the website (mysilah.ae) to its S3 bucket and clears the CloudFront cache.
# Usage: infra/website/deploy-website.sh <folder with the website files>
#
# Only the files listed below go up: the folder from Hostinger also holds internal
# documents, old copies and PHP that must not be public. To add a new page or
# picture, add it to FILES. The 9 product pages are uploaded as templates: the
# backend (services/websitePages.service.js) builds the copy visitors see, with
# the products inside, under _built/, within 5 minutes or on the next product save.
set -euo pipefail

SRC="${1:?Usage: $0 <website folder>}"
BUCKET="mysilah-website-prod"
DISTRIBUTION_ID="${WEBSITE_DISTRIBUTION_ID:?Set WEBSITE_DISTRIBUTION_ID}"
HERE="$(cd "$(dirname "$0")" && pwd)"

FILES=(
  index.html
  credit-cards-in-uae.html personal-loans-in-uae.html auto-loan-in-uae.html
  mortgage-loan-in-uae.html business-loans-in-uae.html pos-loans-in-uae.html
  current-account-in-uae.html savings-accounts-in-uae.html business-accounts-in-uae.html
  blogs.html blog.html terms.html privacy-policy.html cookie-policy.html data-policy.html
  delete-account.html
  cookie-consent.js
  favicon.png favicon.svg faviconnew.svg icons.svg logo.png logo.svg mysilah.svg
  uae-logo.png uae-pass.avif uaepass-icon.png uaepass-icon-white.png whatsapp-icon.png
  video.mov
  robots.txt sitemap.xml llms.txt
)

# Same caching as Hostinger: pages always re-checked by browsers, pictures/scripts kept
# a year. s-maxage lets CloudFront keep a copy for 5 minutes; this script clears it.
upload() {
  local file="$1" key="$2" type cache
  case "$file" in
    *.html) type="text/html; charset=utf-8";  cache="public, max-age=0, s-maxage=300" ;;
    *.js)   type="application/javascript";    cache="public, max-age=31536000" ;;
    *.css)  type="text/css";                  cache="public, max-age=31536000" ;;
    *.svg)  type="image/svg+xml";             cache="public, max-age=31536000" ;;
    *.png)  type="image/png";                 cache="public, max-age=31536000" ;;
    *.avif) type="image/avif";                cache="public, max-age=31536000" ;;
    *.mov)  type="video/quicktime";           cache="public, max-age=0, s-maxage=300" ;;
    *.xml)  type="application/xml";           cache="public, max-age=0, s-maxage=300" ;;
    *.txt)  type="text/plain; charset=utf-8"; cache="public, max-age=0, s-maxage=300" ;;
    *) echo "No content type for $file" >&2; exit 1 ;;
  esac
  aws s3 cp "$file" "s3://$BUCKET/$key" --content-type "$type" --cache-control "$cache" --only-show-errors
  echo "  up  $key"
}

for f in "${FILES[@]}"; do
  [ -f "$SRC/$f" ] || { echo "Missing $SRC/$f" >&2; exit 1; }
done

echo "Uploading to s3://$BUCKET"
for f in "${FILES[@]}"; do upload "$SRC/$f" "$f"; done
upload "$HERE/404.html" "404.html"

aws cloudfront create-invalidation --distribution-id "$DISTRIBUTION_ID" --paths '/*' \
  --query 'Invalidation.Id' --output text | sed 's/^/Cache cleared: /'
