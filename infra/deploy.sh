#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export AWS_DEFAULT_REGION=us-east-2 AWS_REGION=us-east-2 AWS_PAGER=""
source infra/common.sh sportfrenzy
[[ "$USER_NAME" == student-bellahe && "$STACK" == student-bellahe-sportfrenzy ]] || { echo 'Wrong course identity'; exit 1; }
ARTIFACT_BUCKET=$(class_output ArtifactBucket)
DEPLOYER_ROLE=$(class_output DeployerRoleArn)
HBASE="${HBASE_REST_OVERRIDE:-$(class_output HBaseRestUrl)}"
echo "Deploying with HBase endpoint: $HBASE"
HOST=$(node -e 'console.log(new URL(process.argv[1]).hostname)' "$HBASE")
PARAMS=("SubnetIds=$(class_output SubnetIds)" "LambdaSecurityGroupId=$(class_output LambdaSecurityGroupId)" "HBaseRestUrl=$HBASE" "HBasePrivateHost=$HOST" "PermissionsBoundaryArn=$(class_output PermissionsBoundaryArn)" "WebAclArn=$(class_output WebAclArn)" "UserPoolId=$(class_output UserPoolId)" "CognitoIssuer=$(class_output CognitoIssuer)")
for param in "${PARAMS[@]}"; do [[ "$param" != *= ]] || { echo "Missing shared setting: ${param%%=*}"; exit 1; }; done
# Feedback stays disabled unless explicitly enabled for this deployment.
PARAMS+=("MskClusterArn=$(class_output MskClusterArn)" "MskBootstrapBrokersIam=$(class_output MskBootstrapBrokersIam)")
for param in "${PARAMS[@]}"; do [[ "$param" != *= ]] || { echo "Missing shared setting: ${param%%=*}"; exit 1; }; done
FEEDBACK_DEPLOYMENT="${FEEDBACK_DEPLOYMENT:-false}"
case "$FEEDBACK_DEPLOYMENT" in
  true)
    KEY_FILE="$HOME/.config/sportfrenzy/feedback.keys"
    [[ -f "$KEY_FILE" ]] || { echo 'Missing stable feedback keys; generate once as instructed'; exit 1; }
    { IFS= read -r HMAC_KEY; IFS= read -r ENC_KEY; } < "$KEY_FILE"
    [[ "$HMAC_KEY" =~ ^[a-fA-F0-9]{64}$ && "$ENC_KEY" =~ ^[a-fA-F0-9]{64}$ && "$HMAC_KEY" != "$ENC_KEY" ]] || { echo 'Invalid feedback keys'; exit 1; }
    PARAMS+=("FeedbackEnabled=true" "FeedbackHmacKey=$HMAC_KEY" "FeedbackEncryptionKey=$ENC_KEY")
    ;;
  false) PARAMS+=("FeedbackEnabled=false");;
  *) echo 'FEEDBACK_DEPLOYMENT must be true or false'; exit 1;;
esac
mkdir -p build/lambda/catalog
# Rebuild only our generated staging directory.
rm -rf build/lambda
mkdir -p build/lambda/catalog
cp speed/api/package{,-lock}.json build/lambda/
cp -R speed/api/src build/lambda/src
for f in games.ndjson players.ndjson teams.ndjson overview.json forecast_predictions.json; do cp "speed/api/catalog/$f" build/lambda/catalog/; done
if [[ -f data/forecasts/run_002/model_metrics_002.json ]]; then cp data/forecasts/run_002/model_metrics_002.json build/lambda/catalog/model_metrics.json; fi
(cd build/lambda && npm ci --omit=dev --no-audit --no-fund)
python3 - <<'PY'
from pathlib import Path
n=sum(p.stat().st_size for p in Path('build/lambda').rglob('*') if p.is_file())
print('Uncompressed package bytes:',n)
assert n < 250*1024**2, 'Lambda package too large; do not deploy'
PY
# Ensure the installed handler and request-scoped gateway auth exist.
grep -q runWithGatewayIdentity build/lambda/src/lambda.js
grep -q TRUST_GATEWAY_IDENTITY build/lambda/src/auth.js
if ! aws cloudformation describe-stacks --stack-name "$STACK" >/dev/null 2>&1; then
  PARAMS+=("OriginVerifySecret=$(openssl rand -hex 32)")
fi
aws cloudformation package --template-file infra/template.yaml --s3-bucket "$ARTIFACT_BUCKET" --s3-prefix "$USER_NAME" --output-template-file build/packaged.yaml
aws cloudformation deploy --template-file build/packaged.yaml --stack-name "$STACK" --role-arn "$DEPLOYER_ROLE" --capabilities CAPABILITY_IAM --tags "owner=$USER_NAME" --no-fail-on-empty-changeset --no-execute-changeset --parameter-overrides "${PARAMS[@]}"
echo 'Change set prepared, not executed. Inspect it before deployment.'
