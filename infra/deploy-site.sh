#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export AWS_DEFAULT_REGION=us-east-2 AWS_REGION=us-east-2 AWS_PAGER=""
source infra/common.sh sportfrenzy
[[ "$USER_NAME" == student-bellahe && "$STACK" == student-bellahe-sportfrenzy ]] || exit 1
SITE=$(stack_output "$STACK" SiteUrl)
BUCKET=$(stack_output "$STACK" SiteBucketName)
CLIENT=$(stack_output "$STACK" UserPoolClientId)
DOMAIN=$(class_output CognitoDomain)
: "${SITE:?}" "${BUCKET:?}" "${CLIENT:?}" "${DOMAIN:?}"
(cd speed/client && npm ci --no-audit --no-fund && VITE_API_BASE="$SITE" VITE_DISABLE_SSE=true VITE_COGNITO_DOMAIN="$DOMAIN" VITE_COGNITO_CLIENT_ID="$CLIENT" VITE_COGNITO_REDIRECT_URI="$SITE/auth/callback" VITE_COGNITO_LOGOUT_URI="$SITE/" npm run build)
aws s3 sync speed/client/dist/ "s3://$BUCKET/" --exclude index.html --cache-control 'public,max-age=31536000,immutable'
aws s3 cp speed/client/dist/index.html "s3://$BUCKET/index.html" --cache-control 'no-cache,max-age=0,must-revalidate' --content-type text/html
echo "Website: $SITE"
