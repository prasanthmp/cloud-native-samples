variable "tenancy_ocid" {
  type        = string
  description = "OCI tenancy OCID"
}

variable "user_ocid" {
  type        = string
  description = "OCI user OCID"
}

variable "fingerprint" {
  type        = string
  description = "OCI API key fingerprint"
}

variable "private_key_path" {
  type        = string
  description = "Path to OCI API private key PEM file"
}

variable "region" {
  type        = string
  description = "OCI region, for example us-ashburn-1"
}

variable "home_region" {
  type        = string
  description = "OCI tenancy home region used for IAM policy create/update/delete operations"
  default     = "us-ashburn-1"
}

variable "compartment_id" {
  type        = string
  description = "Compartment OCID where OKE and networking resources are created"
}

variable "cluster_name" {
  type        = string
  description = "OKE cluster name"
  default     = "oke-kagent"
}

variable "kubernetes_version" {
  type        = string
  description = "Optional OKE Kubernetes version. If null, latest available is selected."
  default     = null
  nullable    = true
}

variable "node_image_ocid" {
  type        = string
  description = "OCI image OCID for OKE worker nodes"
}

variable "node_shape" {
  type        = string
  description = "Compute shape for OKE worker nodes"
  default     = "VM.Standard.E4.Flex"
}

variable "node_ocpus" {
  type        = number
  description = "OCPUs per worker node"
  default     = 2
}

variable "node_memory_gb" {
  type        = number
  description = "Memory in GB per worker node"
  default     = 16
}

variable "node_pool_size" {
  type        = number
  description = "Number of nodes in the OKE node pool"
  default     = 1
}

variable "ssh_public_key_path" {
  type        = string
  description = "Path to SSH public key file injected into worker nodes"
}

variable "vcn_cidr" {
  type        = string
  description = "VCN CIDR"
  default     = "10.0.0.0/16"
}

variable "api_subnet_cidr" {
  type        = string
  description = "Subnet CIDR for OKE API endpoint"
  default     = "10.0.0.0/24"
}

variable "nodes_subnet_cidr" {
  type        = string
  description = "Subnet CIDR for OKE worker nodes"
  default     = "10.0.1.0/24"
}

variable "lb_subnet_cidr" {
  type        = string
  description = "Subnet CIDR for Kubernetes LoadBalancer services"
  default     = "10.0.2.0/24"
}

variable "kagent_namespace" {
  type        = string
  description = "Kubernetes namespace for kagent"
  default     = "kagent"
}

variable "kagent_release_name" {
  type        = string
  description = "Helm release name for kagent"
  default     = "kagent"
}

variable "kagent_chart_version" {
  type        = string
  description = "kagent Helm chart version"
  default     = "0.8.6"
}

variable "kagent_model" {
  type        = string
  description = "Model name configured for kagent provider"
  default     = "xai.grok-3"
}

variable "kagent_genai_base_url" {
  type        = string
  description = "OCI Generative AI OpenAI-compatible base URL used by kagent provider"

  validation {
    condition     = can(regex("^https://inference\\.generativeai\\..*\\.oci\\.oraclecloud\\.com/20231130/actions/v1$", var.kagent_genai_base_url))
    error_message = "kagent_genai_base_url must be an OCI Generative AI endpoint like https://inference.generativeai.<region>.oci.oraclecloud.com/20231130/actions/v1."
  }
}

variable "kagent_api_key_secret_ocid" {
  type        = string
  description = "OCI Vault secret OCID containing the Generative AI API key"
}

variable "kagent_api_key_secret_name" {
  type        = string
  description = "Kubernetes secret name created for kagent provider API key"
  default     = "kagent-oci-genai"
}

variable "create_oke_workload_policy" {
  type        = bool
  description = "If true, creates IAM policy required for OKE LoadBalancer service operations"
  default     = true
}
