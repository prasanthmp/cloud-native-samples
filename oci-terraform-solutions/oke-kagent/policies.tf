resource "oci_identity_policy" "oke_cluster" {
  provider       = oci.home
  count          = var.create_oke_workload_policy ? 1 : 0
  compartment_id = var.tenancy_ocid
  name           = "${var.cluster_name}-oke-workload-policy"
  description    = "Allows OKE cluster workloads to create and manage LoadBalancer resources."

  statements = [
    "Allow any-user to manage load-balancers in compartment id ${var.compartment_id} where all {request.principal.type = 'cluster', request.principal.compartment.id = '${var.compartment_id}'}",
    "Allow any-user to use subnets in compartment id ${var.compartment_id} where all {request.principal.type = 'cluster', request.principal.compartment.id = '${var.compartment_id}'}",
    "Allow any-user to manage vnics in compartment id ${var.compartment_id} where all {request.principal.type = 'cluster', request.principal.compartment.id = '${var.compartment_id}'}"
  ]
}
