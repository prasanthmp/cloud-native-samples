data "oci_containerengine_cluster_kube_config" "oke" {
  cluster_id    = oci_containerengine_cluster.oke.id
  token_version = "2.0.0"
}

resource "local_sensitive_file" "kubeconfig" {
  content         = data.oci_containerengine_cluster_kube_config.oke.content
  filename        = abspath("${path.module}/kubeconfig")
  file_permission = "0600"
}

provider "kubernetes" {
  config_path = local_sensitive_file.kubeconfig.filename
}

provider "helm" {
  kubernetes {
    config_path = local_sensitive_file.kubeconfig.filename
  }
}

data "oci_secrets_secretbundle" "kagent_api_key" {
  secret_id = var.kagent_api_key_secret_ocid
}

locals {
  kagent_api_key_plaintext = base64decode(data.oci_secrets_secretbundle.kagent_api_key.secret_bundle_content[0].content)
}

resource "kubernetes_namespace_v1" "kagent" {
  metadata {
    name = var.kagent_namespace
  }

  depends_on = [oci_containerengine_node_pool.default]
}

resource "kubernetes_secret_v1" "kagent_oci_genai" {
  metadata {
    name      = var.kagent_api_key_secret_name
    namespace = kubernetes_namespace_v1.kagent.metadata[0].name
  }

  type = "Opaque"
  data = {
    OPENAI_API_KEY = local.kagent_api_key_plaintext
  }
}

resource "helm_release" "kagent" {
  name             = var.kagent_release_name
  namespace        = kubernetes_namespace_v1.kagent.metadata[0].name
  create_namespace = false
  repository       = "oci://ghcr.io/kagent-dev/kagent/helm"
  chart            = "kagent"
  version          = var.kagent_chart_version

  values = [
    yamlencode({
      providers = {
        default = "openAI"
        openAI = {
          provider        = "OpenAI"
          model           = var.kagent_model
          apiKeySecretRef = var.kagent_api_key_secret_name
          apiKeySecretKey = "OPENAI_API_KEY"
          config = {
            baseUrl = var.kagent_genai_base_url
          }
        }
      }
      ui = {
        service = {
          type = "LoadBalancer"
          ports = {
            port       = 80
            targetPort = 8080
          }
        }
      }
      tools = {
        "grafana-mcp" = {
          enabled = false
        }
      }
      agents = {
        "observability-agent" = {
          enabled = false
        }
      }
    })
  ]

  depends_on = [helm_release.kagent_crds, kubernetes_secret_v1.kagent_oci_genai]
}

resource "helm_release" "kagent_crds" {
  name             = "${var.kagent_release_name}-crds"
  namespace        = kubernetes_namespace_v1.kagent.metadata[0].name
  create_namespace = false
  repository       = "oci://ghcr.io/kagent-dev/kagent/helm"
  chart            = "kagent-crds"
  version          = var.kagent_chart_version

  depends_on = [kubernetes_namespace_v1.kagent]
}
