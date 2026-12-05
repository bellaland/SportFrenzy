

CLASS_STACK=${CLASS_STACK:-webapp-class}


CALLER_ARN=$(aws sts get-caller-identity --query Arn --output text)
case "$CALLER_ARN" in
  *:user/*) USER_NAME=${CALLER_ARN##*/} ;;
  *)
    echo "Run this as your student IAM user (current identity: $CALLER_ARN)." >&2
    exit 1
    ;;
esac


APP=${1:-sportfrenzy}
STACK="$USER_NAME-$APP"

stack_output() { # stack_output <stack> <output-key>; prints "" if the output doesn't exist
  local value
  value=$(aws cloudformation describe-stacks --stack-name "$1" \
    --query "Stacks[0].Outputs[?OutputKey=='$2'].OutputValue | [0]" --output text)
  [ "$value" = None ] && value=
  printf '%s' "$value"
}
class_output() { stack_output "$CLASS_STACK" "$1"; }
