#!/bin/sh
# Deploys the current commit of main to the Compute Engine VM (Lecture 14 / P3
# pattern). Run by the `deploy` job in .gitlab-ci.yml.
#
# Sign-in has no stored secret: GitLab gives the job a short-lived ID token
# (GITLAB_OIDC_TOKEN), and Google Cloud's Workload Identity Federation swaps
# it for the deploy service account. No key file exists anywhere.
#
# The VM keeps its own .env (never committed, never copied by this script).
set -eu

: "${GCP_PROJECT_ID:?GCP_PROJECT_ID is not set}"
: "${GCP_REGION:?GCP_REGION is not set}"
: "${GCP_WIF_PROVIDER:?GCP_WIF_PROVIDER is not set}"
: "${GCP_DEPLOY_SA:?GCP_DEPLOY_SA is not set}"
: "${GCP_VM_NAME:?GCP_VM_NAME is not set}"
: "${GITLAB_OIDC_TOKEN:?the job needs id_tokens: GITLAB_OIDC_TOKEN}"

ZONE="${GCP_ZONE:-${GCP_REGION}-a}"
APP_DIR="${GCP_VM_DIR:-custos}"
SSH_FLAGS=""
if [ "${GCP_USE_IAP:-false}" = "true" ]; then
  SSH_FLAGS="--tunnel-through-iap"
fi

# Each job makes a new SSH key and OS Login stores it on the deploy account,
# whose profile has a size limit. Let the keys expire on their own.
SSH_FLAGS="$SSH_FLAGS --ssh-key-expire-after=1h"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# 1. Workload Identity Federation: GitLab ID token -> deploy service account.
printf '%s' "$GITLAB_OIDC_TOKEN" > "$WORK/oidc_token"
gcloud iam workload-identity-pools create-cred-config "$GCP_WIF_PROVIDER" \
  --service-account="$GCP_DEPLOY_SA" \
  --credential-source-file="$WORK/oidc_token" \
  --credential-source-type=text \
  --output-file="$WORK/wif.json"
gcloud auth login --cred-file="$WORK/wif.json" --quiet
gcloud config set project "$GCP_PROJECT_ID"

# 2. Copy the committed files (the CI checkout has no .env or keys).
tar --exclude=.git --exclude=node_modules -czf "$WORK/custos.tgz" .
# shellcheck disable=SC2086
gcloud compute scp "$WORK/custos.tgz" "$GCP_VM_NAME:/tmp/custos.tgz" --zone "$ZONE" --quiet $SSH_FLAGS

# 3. Unpack and restart the stack on the VM, then wait for the health check.
# shellcheck disable=SC2086
gcloud compute ssh "$GCP_VM_NAME" --zone "$ZONE" --quiet $SSH_FLAGS --command "
set -e
mkdir -p ~/$APP_DIR
tar -xzf /tmp/custos.tgz -C ~/$APP_DIR
rm -f /tmp/custos.tgz
cd ~/$APP_DIR
if [ ! -f .env ]; then echo 'Missing .env on the VM (copy .env.example and fill it in)'; exit 1; fi
sudo docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build --remove-orphans
for i in \$(seq 1 30); do
  if curl -fsS http://127.0.0.1:8000/api/health; then echo; echo 'Deployed.'; sudo docker image prune -f >/dev/null; exit 0; fi
  sleep 5
done
echo 'The backend did not become healthy in time.'
sudo docker compose -f docker-compose.yml -f docker-compose.prod.yml logs --tail 50 backend
exit 1
"
