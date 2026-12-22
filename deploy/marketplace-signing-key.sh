#!/bin/sh
# Create the key that signs the module marketplace (docs/MODULES.md "The marketplace"). Run it
# yourself, on your own machine, from a clone of the repository: the private key must never be
# on a Colony server, in the repository, or pasted anywhere else.
#
#   deploy/marketplace-signing-key.sh [name]
#
# It writes the public key to registry/keys/<name>.pem (commit that), stores the private key as
# the COLONY_MARKETPLACE_SIGNING_KEY secret of the GitHub repository with the GitHub CLI (gh)
# if you agree, and leaves one copy in a private temporary folder for you to move to your
# offline backup (a password manager, for example). Needs openssl 1.1.1+.
set -eu

NAME=${1:-marketplace-$(date +%Y)}
case $NAME in *[!A-Za-z0-9._-]*) echo "name: letters, digits, . _ - only" >&2; exit 2 ;; esac
ROOT=$(cd "$(dirname "$0")/.." && pwd)
PUB="$ROOT/registry/keys/$NAME.pem"
[ -e "$PUB" ] && { echo "$PUB already exists" >&2; exit 1; }
command -v openssl >/dev/null || { echo "openssl is required" >&2; exit 1; }

umask 077
DIR=$(mktemp -d)
KEY="$DIR/colony-$NAME.pem"
openssl genpkey -algorithm ed25519 -out "$KEY"
openssl pkey -in "$KEY" -pubout -out "$PUB"
chmod 644 "$PUB"

echo "Public key (commit this): ${PUB#"$ROOT"/}"
cat "$PUB"
echo

if command -v gh >/dev/null 2>&1; then
  printf 'Store the private key as the COLONY_MARKETPLACE_SIGNING_KEY secret of this repository with gh? [y/N] '
  read -r answer
  case $answer in
    y | Y | yes)
      (cd "$ROOT" && gh secret set COLONY_MARKETPLACE_SIGNING_KEY <"$KEY")
      echo "Secret stored." ;;
    *) echo "Not stored. Add it yourself: Settings → Secrets and variables → Actions → COLONY_MARKETPLACE_SIGNING_KEY, value = the whole file below." ;;
  esac
else
  echo "gh isn't installed. Add the secret yourself: repository Settings → Secrets and variables → Actions →"
  echo "New repository secret COLONY_MARKETPLACE_SIGNING_KEY, value = the whole content of the file below."
fi

cat <<MSG

The private key is in $KEY (readable only by you).
1. Copy it to your offline backup. If it is lost, nothing new can be published until installs
   have updated to a Colony that trusts a new key.
2. Delete the temporary copy: rm -r '$DIR'
3. Commit the public key: git add '${PUB#"$ROOT"/}' && git commit -m 'registry: add marketplace signing key $NAME'
Never commit, paste or upload the private key anywhere else.
MSG
