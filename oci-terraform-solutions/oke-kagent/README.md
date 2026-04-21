# OKE kagent with OCI Generative AI (Terraform)

This repository contains a focused Terraform implementation to deploy kagent on Oracle Kubernetes Engine (OKE) with OCI Generative AI as the model backend. It provisions OKE, installs kagent with Helm, pulls the OCI Generative AI API key securely from OCI Vault, configures kagent to call the OCI Generative AI inference endpoint, and exposes the kagent UI externally through a Kubernetes LoadBalancer service.

This project provisions only the components required for that workflow:

- OKE cluster and worker node pool
- kagent installation via Helm
- kagent provider API key loaded from OCI Vault
- kagent UI exposed externally via Kubernetes `LoadBalancer` Service

All unrelated MLflow, DevOps, and Data Science functionality has been intentionally removed to keep the stack minimal and production-focused.

## Prerequisites

- Terraform >= 1.6
- OCI API key auth configured
- OCI permissions to create networking, OKE, and IAM policy resources
- OCI Vault secret containing your Generative AI API key (for example `sk-...`)
- `kubectl` for post-deploy verification

## Create Generative AI API Key

Create the API key in the same region where you will call OCI Generative AI inference (for example `us-chicago-1`).

1. In OCI Console, switch to your target region (top-right region selector).
2. Go to `Generative AI` and open `API Keys`.
3. Click `Create API Key`.
4. Choose the target compartment and provide a name.
5. Create the key and copy the generated value (for example `sk-...`) immediately.

Important:
- Treat this as a secret; do not commit it to source control.
- If you lose it, create a new key.

## Store API Key in OCI Vault

This Terraform stack expects `kagent_api_key_secret_ocid` to point to a Vault secret that contains the API key value.

Console method:
1. Go to `Security` -> `Vault`.
2. Create/select a vault and master encryption key.
3. Create a secret.
4. For secret content, paste the API key value (`sk-...`) as text.
5. Save and copy the secret OCID.
6. Set `kagent_api_key_secret_ocid` in your `terraform.tfvars`.

CLI method (base64 payload):
```bash
GENAI_API_KEY='sk-xxxxxxxx'
SECRET_CONTENT_BASE64=$(printf '%s' "$GENAI_API_KEY" | base64)

oci vault secret create-base64 \
  --compartment-id <COMPARTMENT_OCID> \
  --vault-id <VAULT_OCID> \
  --key-id <KEY_OCID> \
  --secret-name kagent-oci-genai-api-key \
  --secret-content-content "$SECRET_CONTENT_BASE64"
```

Then set the returned secret OCID as:
```hcl
kagent_api_key_secret_ocid = "ocid1.vaultsecret..."
```

## Required Inputs

Set these in `terraform.tfvars`:

- `tenancy_ocid`
- `user_ocid`
- `fingerprint`
- `private_key_path`
- `region`
- `home_region` (tenancy home region for IAM policy operations)
- `compartment_id`
- `node_image_ocid`
- `ssh_public_key_path`
- `kagent_api_key_secret_ocid`
- `kagent_genai_base_url`

Optional key overrides:

- `kagent_model` (default `xai.grok-3`)
- `kagent_chart_version` (default `0.8.6`)
- `kagent_namespace` (default `kagent`)

## Deploy

```bash
terraform init
terraform apply -var-file=terraform.tfvars
```

## Verify

1. Confirm kagent pods and service:

```bash
kubectl -n kagent get pods
kubectl -n kagent get svc kagent-ui
```

2. Get UI URL from Terraform output:

```bash
eval "$(terraform output -raw kagent_ui_url)"
```

Or directly:

```bash
kubectl -n kagent get svc kagent-ui -o wide
```

## Get kagent URL

Use Terraform output helper:

```bash
eval "$(terraform output -raw kagent_ui_url)"
```

Or get it directly from Kubernetes:

```bash
kubectl -n kagent get svc kagent-ui \
  -o jsonpath='{.status.loadBalancer.ingress[0].ip}{"\n"}{.status.loadBalancer.ingress[0].hostname}{"\n"}'
```

If an IP is returned, open:

```text
http://<EXTERNAL_IP>/
```

If a hostname is returned, open:

```text
http://<EXTERNAL_HOSTNAME>/
```

## Use k8s-agent

After opening the kagent UI:

1. Select the `k8s-agent` from the available agents list.
2. Ask cluster-operation questions in natural language.
3. Review the suggested actions and responses in the chat output.

Example prompts:

- `List pods in namespace kagent with wide output.`
- `Show recent warning events in namespace kagent.`
- `Describe service kagent-ui in namespace kagent.`
- `Check why a pod is not ready in namespace kagent.`

Useful supporting CLI commands:

```bash
kubectl -n kagent get agents
kubectl -n kagent get pods
kubectl -n kagent logs -l app.kubernetes.io/component=controller --tail=200
```

## Notes

- kagent Helm values are managed in Terraform (`helm_release.kagent`) and include:
  - Provider: OpenAI-compatible
  - Model: `xai.grok-3` (configurable)
  - Base URL: from `kagent_genai_base_url` in `terraform.tfvars`
  - Endpoint validation: Terraform enforces that `kagent_genai_base_url` is an OCI Generative AI inference URL
  - API key secret: Kubernetes secret created from OCI Vault secret value
- UI exposure is handled by setting `ui.service.type = LoadBalancer` in Helm values.
