#!/bin/sh
# Create or update the "QuantMail" OpenID Connect auth source for Quant ID.
#
# Dry-run by default: prints the gitea commands with the client secret masked.
# Pass --apply to run them. Run as root on the QuantGit VM, after apply.sh has
# installed the new app.ini fragment.
#
# The client secret is read from /etc/quantgit/quantid-client-secret, which must
# be root-owned mode 600. The value is passed to `gitea admin auth ... --secret`,
# so it is briefly visible to local users in the process list while that command
# runs. This is the same trade-off as the CLI's own secret flag; rotate the secret
# in Quant ID and this file together if that exposure is not acceptable.
#
# Note: [oauth2_client] OPENID_CONNECT_SCOPES in app.ini takes precedence over
# per-source scopes, so no --scopes flag is needed here.
set -eu

SECRET_FILE=/etc/quantgit/quantid-client-secret
ISSUER=${QUANTID_ISSUER:-https://id.quantmail.in/oidc}
ROOT_URL=${QUANTGIT_ROOT_URL:-https://git.quantrinity.in}

NAME=QuantMail
CLIENT_ID=quantgit
PROVIDER=openidConnect
# Same user, binary, config and work path that ops/apply.sh and README.md use.
GITEA=/usr/local/bin/gitea
GITEA_USER=git
GITEA_CONFIG=/etc/gitea/app.ini
GITEA_WORK_PATH=/var/lib/gitea

DISCOVERY_URL=${ISSUER%/}/.well-known/openid-configuration
ICON_URL=${ROOT_URL%/}/assets/img/quantmail.svg

APPLY=0
for arg in "$@"; do
  case "$arg" in
    --apply) APPLY=1 ;;
    -h|--help)
      echo "usage: $0 [--apply]"
      echo "  dry-run by default; --apply creates or updates the QuantMail auth source"
      exit 0
      ;;
    *)
      echo "unknown argument: $arg" >&2
      exit 2
      ;;
  esac
done

if [ "$(id -u)" -ne 0 ]; then
  echo "must run as root: it reads $SECRET_FILE and runs gitea as $GITEA_USER" >&2
  exit 1
fi

[ -f "$SECRET_FILE" ] || {
  echo "missing $SECRET_FILE; create it root-owned mode 600 first" >&2
  exit 1
}
mode_owner=$(stat -c '%u %a' "$SECRET_FILE")
[ "$mode_owner" = "0 600" ] || {
  echo "$SECRET_FILE must be root-owned mode 600; refusing" >&2
  exit 1
}

SECRET=
IFS= read -r SECRET <"$SECRET_FILE" || true
[ -n "$SECRET" ] || {
  echo "$SECRET_FILE is empty; refusing" >&2
  exit 1
}

gitea_admin() {
  sudo -u "$GITEA_USER" "$GITEA" --config "$GITEA_CONFIG" --work-path "$GITEA_WORK_PATH" admin "$@"
}

# "ID Name Type Enabled", one source per line; --pad-char defaults to a tab and
# awk collapses runs of whitespace, so the fixed name lands in field 2.
auth_list=$(gitea_admin auth list) || {
  echo "gitea admin auth list failed; refusing to add a possible duplicate" >&2
  exit 1
}
existing_id=$(printf '%s\n' "$auth_list" | awk -v name="$NAME" 'NR > 1 && $2 == name { print $1; exit }')
if [ -n "$existing_id" ]; then
  case "$existing_id" in
    *[!0-9]*)
      echo "could not parse the auth source id for '$NAME' from admin auth list" >&2
      exit 1
      ;;
  esac
fi

if [ -n "$existing_id" ]; then
  echo "QuantMail auth source exists (id $existing_id): update-oauth"
  echo "  sudo -u $GITEA_USER $GITEA --config $GITEA_CONFIG --work-path $GITEA_WORK_PATH \\"
  echo "    admin auth update-oauth --id $existing_id --name $NAME --provider $PROVIDER \\"
  echo "    --key $CLIENT_ID --secret *** --auto-discover-url $DISCOVERY_URL \\"
  echo "    --icon-url $ICON_URL --skip-local-2fa=false"
  if [ "$APPLY" -eq 1 ]; then
    gitea_admin auth update-oauth \
      --id "$existing_id" \
      --name "$NAME" \
      --provider "$PROVIDER" \
      --key "$CLIENT_ID" \
      --secret "$SECRET" \
      --auto-discover-url "$DISCOVERY_URL" \
      --icon-url "$ICON_URL" \
      --skip-local-2fa=false
  fi
else
  echo "QuantMail auth source is absent: add-oauth"
  echo "  sudo -u $GITEA_USER $GITEA --config $GITEA_CONFIG --work-path $GITEA_WORK_PATH \\"
  echo "    admin auth add-oauth --name $NAME --provider $PROVIDER \\"
  echo "    --key $CLIENT_ID --secret *** --auto-discover-url $DISCOVERY_URL \\"
  echo "    --icon-url $ICON_URL --skip-local-2fa=false"
  if [ "$APPLY" -eq 1 ]; then
    gitea_admin auth add-oauth \
      --name "$NAME" \
      --provider "$PROVIDER" \
      --key "$CLIENT_ID" \
      --secret "$SECRET" \
      --auto-discover-url "$DISCOVERY_URL" \
      --icon-url "$ICON_URL" \
      --skip-local-2fa=false
  fi
fi

if [ "$APPLY" -eq 1 ]; then
  echo "done: QuantMail auth source configured"
else
  echo "dry-run: no changes; re-run with --apply"
fi
