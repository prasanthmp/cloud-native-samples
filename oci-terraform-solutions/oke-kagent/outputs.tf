output "cluster_id" {
  description = "OKE cluster OCID"
  value       = oci_containerengine_cluster.oke.id
}

output "node_pool_id" {
  description = "OKE node pool OCID"
  value       = oci_containerengine_node_pool.default.id
}

output "kubeconfig_path" {
  description = "Path to generated kubeconfig"
  value       = local_sensitive_file.kubeconfig.filename
}

output "kagent_namespace" {
  description = "Kubernetes namespace where kagent is deployed"
  value       = var.kagent_namespace
}

output "kagent_release" {
  description = "Helm release name for kagent"
  value       = helm_release.kagent.name
}

output "kagent_ui_service_name" {
  description = "Service name for kagent UI"
  value       = "${var.kagent_release_name}-ui"
}

output "kagent_ui_url" {
  description = "Public URL for kagent UI when LoadBalancer is provisioned"
  value       = "bash -lc 'IP=$(kubectl -n ${var.kagent_namespace} get svc ${var.kagent_release_name}-ui -o jsonpath=\"{.status.loadBalancer.ingress[0].ip}\" 2>/dev/null); HOST=$(kubectl -n ${var.kagent_namespace} get svc ${var.kagent_release_name}-ui -o jsonpath=\"{.status.loadBalancer.ingress[0].hostname}\" 2>/dev/null); if [ -n \"$IP\" ]; then echo http://$IP; elif [ -n \"$HOST\" ]; then echo http://$HOST; else echo LoadBalancer-pending; fi'"
}
