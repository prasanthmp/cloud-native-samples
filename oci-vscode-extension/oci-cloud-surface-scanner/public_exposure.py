#!/usr/bin/env python3
"""Inventory configured public exposure using read-only OCI APIs.

Findings describe OCI configuration. The inventory covers the resource types
implemented here and does not test connectivity or evaluate effective ingress.
The default HTML report opens OCI Console links in a new tab.
"""

import argparse
import ipaddress
import json
from pathlib import Path
import sys
from tempfile import NamedTemporaryFile
from datetime import datetime, timezone

import oci

from exposure_checks import (
    current, inventory_api_routes, inventory_balancer_backends, inventory_managed_services,
    inventory_public_dns, inventory_network_context, inventory_oke_workloads,
)
from exposure_html import render_html


API_ERRORS = (oci.exceptions.ServiceError, oci.exceptions.RequestException, oci.exceptions.ConnectTimeout)


class Inventory:
    def __init__(self):
        self.findings = []
        self.errors = []

    def query(self, region, compartment, operation, *args, resource_id=None, **kwargs):
        try:
            for response in oci.pagination.list_call_get_all_results_generator(
                operation, "response", *args, **kwargs
            ):
                data = response.data
                yield from data if isinstance(data, list) else data.items
        except API_ERRORS as error:
            self.record_error(region, compartment, operation.__name__, error, resource_id)

    def get(self, region, compartment, operation, *args, resource_id=None, **kwargs):
        try:
            return operation(*args, **kwargs).data
        except API_ERRORS as error:
            self.record_error(region, compartment, operation.__name__, error, resource_id)
            return None

    def record_error(self, region, compartment, operation, error, resource_id=None):
        self.errors.append({
            "region": region,
            "compartment_id": compartment,
            "operation": operation,
            "resource_id": resource_id,
            "status": getattr(error, "status", None),
            "code": getattr(error, "code", type(error).__name__),
            "request_id": getattr(error, "request_id", None),
        })

    def add(self, region, compartment, kind, resource, exposure, endpoints=(), **details):
        finding = {
            "region": region,
            "compartment_id": compartment,
            "type": kind,
            "id": resource.id,
            "name": getattr(resource, "display_name", None) or getattr(resource, "name", None),
            "state": getattr(resource, "lifecycle_state", None),
            "exposure": exposure,
            "endpoints": sorted({endpoint for endpoint in endpoints if endpoint}),
            "details": details,
        }
        self.findings.append(finding)
        return finding


def inventory_network(report, region, compartments, tenancy, identity, network, compute, containers):
    addresses = []
    ipv6_subnets = []
    attachments = {}
    instances = {}
    container_owners = {}
    network_context = {}
    domains = list(report.query(region, tenancy, identity.list_availability_domains, tenancy))

    for compartment in compartments:
        for instance in current(report.query(region, compartment, compute.list_instances, compartment)):
            instances[instance.id] = instance
        for attachment in report.query(region, compartment, compute.list_vnic_attachments, compartment):
            if attachment.lifecycle_state == "ATTACHED":
                attachments[attachment.vnic_id] = attachment.instance_id

        for summary in current(report.query(region, compartment, containers.list_container_instances, compartment)):
            instance = report.get(region, compartment, containers.get_container_instance, summary.id,
                                  resource_id=summary.id)
            if instance:
                container_owners.update({vnic.vnic_id: instance for vnic in instance.vnics or []})

        for lifetime in ("RESERVED", "EPHEMERAL"):
            addresses.extend(report.query(
                region, compartment, network.list_public_ips, "REGION", compartment, lifetime=lifetime
            ))
        for domain in domains:
            addresses.extend(report.query(
                region, compartment, network.list_public_ips, "AVAILABILITY_DOMAIN", compartment,
                availability_domain=domain.name, lifetime="EPHEMERAL"
            ))
        ipv6_subnets.extend(
            subnet for subnet in current(report.query(region, compartment, network.list_subnets, compartment))
            if (subnet.ipv6_cidr_blocks or subnet.ipv6_cidr_block) and subnet.prohibit_internet_ingress is not True
        )

    for address in current({address.id: address for address in addresses}.values()):
        compartment = address.compartment_id
        assigned = address.assigned_entity_id or address.private_ip_id
        instance_id = None
        vnic_id = None
        private_ip_route_table = None
        if assigned and assigned.startswith("ocid1.privateip."):
            private_ip = report.get(region, compartment, network.get_private_ip, assigned, resource_id=assigned)
            if private_ip:
                vnic_id = private_ip.vnic_id
                private_ip_route_table = private_ip.route_table_id
                instance_id = attachments.get(vnic_id)
        instance = instances.get(instance_id)
        exposure = "public_ipv4_assignment" if assigned else "unassigned_public_ipv4"
        if assigned and assigned.startswith("ocid1.natgateway."):
            exposure = "outbound_only_public_ipv4"
        context = inventory_network_context(report, region, compartment, network, network_context, vnic_id, 4,
                                            private_ip_route_table)
        container = container_owners.get(vnic_id)
        report.add(region, compartment, "public_ipv4", address, exposure, [address.ip_address],
                   assigned_entity_id=assigned, instance_id=instance_id, lifetime=address.lifetime,
                   container_instance_id=getattr(container, "id", None), **context)
        if container:
            report.add(region, container.compartment_id, "container_instance", container, exposure,
                       [address.ip_address], address_id=address.id, **context)
        if instance:
            report.add(region, instance.compartment_id, "compute_instance", instance, "public_ipv4_assignment",
                       [address.ip_address], address_id=address.id, **context)

    for subnet in ipv6_subnets:
        # A global IPv6 in a public subnet identifies a candidate. OCI's list
        # result does not establish whether internet ingress reaches that IP.
        for address in report.query(
            region, subnet.compartment_id, network.list_ipv6s, subnet_id=subnet.id, ip_state="ASSIGNED",
            resource_id=subnet.id
        ):
            if not address.ip_address or not ipaddress.IPv6Address(address.ip_address).is_global:
                continue
            instance_id = attachments.get(address.vnic_id)
            instance = instances.get(instance_id)
            container = container_owners.get(address.vnic_id)
            context = inventory_network_context(report, region, subnet.compartment_id, network, network_context,
                                                address.vnic_id, 6)
            if container:
                report.add(region, container.compartment_id, "container_instance", container, "potential_public_ipv6",
                           [address.ip_address], address_id=address.id, **context)
            report.add(region, address.compartment_id, "ipv6_address", address, "potential_public_ipv6",
                       [address.ip_address], instance_id=instance_id, subnet_id=subnet.id,
                       container_instance_id=getattr(container, "id", None), **context)
            if instance:
                report.add(region, instance.compartment_id, "compute_instance", instance, "potential_public_ipv6",
                           [address.ip_address], address_id=address.id, **context)


def inventory_storage(report, region, compartment, storage, namespace, scan_time):
    for summary in report.query(region, compartment, storage.list_buckets, namespace, compartment):
        bucket = report.get(region, compartment, storage.get_bucket, namespace, summary.name,
                            resource_id=summary.name)
        if bucket and bucket.public_access_type in {"ObjectRead", "ObjectReadWithoutList"}:
            report.add(region, compartment, "object_storage_bucket", bucket, "anonymous_object_access",
                       access_type=bucket.public_access_type, namespace=namespace)

        for request in report.query(
            region, compartment, storage.list_preauthenticated_requests, namespace, summary.name,
            resource_id=summary.name
        ):
            if request.time_expires > scan_time:
                report.add(region, compartment, "preauthenticated_request", request, "bearer_link_access",
                           access_type=request.access_type, bucket=summary.name, namespace=namespace,
                           expires_at=request.time_expires.isoformat())


def inventory_services(report, region, compartment, clients, public_gateways, public_balancers, kube_contexts, regional_kube_contexts):
    for kind, (list_balancers, get_balancer) in clients["balancers"].items():
        for balancer in current(report.query(region, compartment, list_balancers, compartment)):
            if balancer.is_private is False:
                endpoints = [address.ip_address for address in balancer.ip_addresses or [] if address.is_public]
                public_balancers[balancer.id] = report.add(
                    region, compartment, kind, balancer, "public_endpoint", endpoints)
                detail = report.get(region, compartment, get_balancer, balancer.id, resource_id=balancer.id)
                if detail:
                    inventory_balancer_backends(report, region, compartment, detail, endpoints)

    for gateway in current(report.query(region, compartment, clients["gateway"].list_gateways, compartment)):
        if gateway.endpoint_type == "PUBLIC":
            report.add(region, compartment, "api_gateway", gateway, "public_endpoint", [gateway.hostname])
            public_gateways.add(gateway.id)

    for cluster in current(report.query(region, compartment, clients["oke"].list_clusters, compartment)):
        if cluster.id in kube_contexts:
            regional_kube_contexts[cluster.id] = (cluster, kube_contexts.pop(cluster.id))
        endpoint = getattr(cluster.endpoints, "public_endpoint", None)
        if endpoint or getattr(cluster.endpoint_config, "is_public_ip_enabled", False):
            report.add(region, compartment, "oke_cluster", cluster, "public_endpoint", [endpoint])

    for database in current(report.query(
        region, compartment, clients["database"].list_autonomous_databases, compartment
    )):
        if database.public_endpoint or not (database.private_endpoint_label or database.private_endpoint):
            report.add(region, compartment, "autonomous_database", database, "public_endpoint",
                       [database.public_endpoint], acl_enabled=database.is_access_control_enabled)

    for policy in current(report.query(region, compartment, clients["waas"].list_waas_policies, compartment)):
        report.add(region, compartment, "edge_waf_policy", policy, "public_edge_configuration", [policy.domain])

    for bastion in current(report.query(region, compartment, clients["bastion"].list_bastions, compartment)):
        report.add(region, compartment, "bastion", bastion, "restricted_public_access")

    for repository in report.query(
        region, compartment, clients["registry"].list_container_repositories, compartment, is_public=True
    ):
        if repository.is_public:
            report.add(region, compartment, "container_repository", repository, "anonymous_image_access")


def inventory_region(report, config, region, compartments, scan_time, signer_options, kube_contexts):
    regional_config = dict(config, region=region)
    options = {"retry_strategy": oci.retry.DEFAULT_RETRY_STRATEGY, "timeout": (10, 30), **signer_options}
    identity = oci.identity.IdentityClient(regional_config, **options)
    network = oci.core.VirtualNetworkClient(regional_config, **options)
    compute = oci.core.ComputeClient(regional_config, **options)
    storage = oci.object_storage.ObjectStorageClient(regional_config, **options)
    lb = oci.load_balancer.LoadBalancerClient(regional_config, **options)
    nlb = oci.network_load_balancer.NetworkLoadBalancerClient(regional_config, **options)
    clients = {
        "balancers": {
            "load_balancer": (lb.list_load_balancers, lb.get_load_balancer),
            "network_load_balancer": (nlb.list_network_load_balancers, nlb.get_network_load_balancer),
        },
        "network": network,
        "analytics": oci.analytics.AnalyticsClient(regional_config, **options),
        "integration": oci.integration.IntegrationInstanceClient(regional_config, **options),
        "data_science": oci.data_science.DataScienceClient(regional_config, **options),
        "streaming": oci.streaming.StreamAdminClient(regional_config, **options),
        "generative_ai": oci.generative_ai.GenerativeAiClient(regional_config, **options),
        "golden_gate": oci.golden_gate.GoldenGateClient(regional_config, **options),
        "waf": oci.waf.WafClient(regional_config, **options),
        "media": oci.media_services.MediaServicesClient(regional_config, **options),
        "gateway": oci.apigateway.GatewayClient(regional_config, **options),
        "deployment": oci.apigateway.DeploymentClient(regional_config, **options),
        "oke": oci.container_engine.ContainerEngineClient(regional_config, **options),
        "database": oci.database.DatabaseClient(regional_config, **options),
        "waas": oci.waas.WaasClient(regional_config, **options),
        "bastion": oci.bastion.BastionClient(regional_config, **options),
        "registry": oci.artifacts.ArtifactsClient(regional_config, **options),
    }
    tenancy = config["tenancy"]
    namespace = report.get(region, tenancy, storage.get_namespace)
    containers = oci.container_instances.ContainerInstanceClient(regional_config, **options)
    inventory_network(report, region, compartments, tenancy, identity, network, compute, containers)
    public_gateways = set()
    public_balancers = {}
    regional_kube_contexts = {}
    for compartment in compartments:
        inventory_services(report, region, compartment, clients, public_gateways, public_balancers, kube_contexts,
                           regional_kube_contexts)
        if namespace:
            inventory_storage(report, region, compartment, storage, namespace, scan_time)

    for compartment in compartments:
        inventory_managed_services(report, region, compartment, clients, public_balancers)
    for cluster, context in regional_kube_contexts.values():
        inventory_oke_workloads(report, region, cluster.compartment_id, cluster, context, public_balancers)

    if public_gateways:
        for compartment in compartments:
            for deployment in current(report.query(
                region, compartment, clients["deployment"].list_deployments, compartment
            )):
                if deployment.gateway_id in public_gateways:
                    report.add(region, compartment, "api_deployment", deployment, "public_gateway_deployment",
                               [deployment.endpoint], gateway_id=deployment.gateway_id)
                    inventory_api_routes(report, region, compartment, clients["deployment"], deployment)


def connect(args):
    signer_options = {}
    identity_options = {"retry_strategy": oci.retry.DEFAULT_RETRY_STRATEGY, "timeout": (10, 30)}
    config = oci.config.from_file(args.config_file, args.profile)
    if args.region:
        config["region"] = args.region
    if args.auth == "security_token":
        token = Path(config["security_token_file"]).expanduser().read_text(encoding="utf-8").strip()
        key_file = str(Path(config["key_file"]).expanduser())
        key = oci.signer.load_private_key_from_file(key_file, config.get("pass_phrase"))
        signer_options["signer"] = oci.auth.signers.SecurityTokenSigner(token, key)
        # Session profiles can omit the API-key fingerprint and user.
        client_config = {"region": config["region"]}
    else:
        client_config = config
    identity_options.update(signer_options)
    identity = oci.identity.IdentityClient(client_config, **identity_options)
    return config, client_config, signer_options, identity_options, identity


def main():
    parser = argparse.ArgumentParser(
        description=__doc__,
        epilog="Saves public-exposure.html by default. An explicit format writes to stdout. "
               "Exit codes: 0 for completed checks, 1 for input or output errors, "
               "2 for incomplete inventory.",
    )
    parser.add_argument("--config-file", default="~/.oci/config")
    parser.add_argument("--profile", default="DEFAULT")
    parser.add_argument("--region", help="initial region for tenancy discovery")
    parser.add_argument("--auth", choices=("api_key", "security_token"), default="api_key")
    parser.add_argument("--format", choices=("json", "html"), help="write the selected format to stdout")
    parser.add_argument("--from-json", help="render an existing inventory without calling OCI")
    parser.add_argument("--oke-context", action="append", default=[], metavar="CLUSTER_OCID=CONTEXT",
                        help="inspect Services and Ingresses using an existing kubectl context")
    args = parser.parse_args()
    kube_contexts = {}
    for entry in args.oke_context:
        cluster_id, sep, context = entry.partition("=")
        if not sep or not cluster_id.startswith("ocid1.cluster.") or not context:
            parser.error("--oke-context requires CLUSTER_OCID=CONTEXT")
        kube_contexts[cluster_id] = context

    if args.from_json:
        try:
            with open(args.from_json, encoding="utf-8") as source:
                result = json.load(source)
        except (OSError, ValueError) as error:
            print(f"Cannot read inventory: {error}", file=sys.stderr)
            return 1
        return write_report(result, args.format)

    try:
        config, client_config, signer_options, identity_options, identity = connect(args)
    except (oci.exceptions.ClientError, KeyError, OSError, ValueError) as error:
        print(f"Cannot initialize OCI configuration: {type(error).__name__}", file=sys.stderr)
        return 1

    report = Inventory()
    tenancy = config["tenancy"]
    scan_time = datetime.now(timezone.utc)
    subscriptions = sorted(
        report.query(config["region"], tenancy, identity.list_region_subscriptions, tenancy),
        key=lambda subscription: subscription.region_name,
    )
    home = next((subscription.region_name for subscription in subscriptions if subscription.is_home_region),
                config["region"])
    if home != config["region"]:
        identity = oci.identity.IdentityClient(dict(client_config, region=home), **identity_options)
    discovered = list(report.query(
        home, tenancy, identity.list_compartments, tenancy, access_level="ANY", compartment_id_in_subtree=True
    ))
    compartments = sorted({tenancy} | {
        compartment.id for compartment in discovered if compartment.lifecycle_state == "ACTIVE"
    })
    compartment_index = {compartment.id: compartment for compartment in discovered}
    compartment_paths = {tenancy: "Tenancy root"}
    for compartment_id in compartments:
        if compartment_id == tenancy:
            continue
        ancestors = []
        current_id = compartment_id
        while current_id != tenancy and current_id in compartment_index:
            compartment = compartment_index[current_id]
            ancestors.append(compartment.name)
            current_id = compartment.compartment_id
        compartment_paths[compartment_id] = " / ".join(reversed(ancestors))
    for subscription in subscriptions:
        region = subscription.region_name
        print(f"Checking {region} ({len(compartments)} compartments)", file=sys.stderr)
        try:
            inventory_region(report, dict(client_config, tenancy=tenancy), region, compartments, scan_time,
                             signer_options, kube_contexts)
        except (oci.exceptions.MissingEndpointForNonRegionalServiceClientError, ValueError) as error:
            report.record_error(region, tenancy, "initialize_regional_clients", error)

    for cluster_id in kube_contexts:
        report.record_error(home, tenancy, "discover_oke_cluster", LookupError(), cluster_id)
    if subscriptions and oci.regions.get_realm_from_region(home) == "oc1":
        try:
            dns = oci.dns.DnsClient(dict(client_config, region=home), **identity_options)
            inventory_public_dns(report, home, compartments, dns)
        except (oci.exceptions.MissingEndpointForNonRegionalServiceClientError, ValueError) as error:
            report.record_error(home, tenancy, "initialize_dns_client", error)

    result = {
        "started_at": scan_time.isoformat(),
        "status": "complete_for_supported_checks" if subscriptions and not report.errors else "incomplete",
        "tenancy_id": tenancy,
        "subscriptions": [{"region": sub.region_name, "status": sub.status} for sub in subscriptions],
        "compartment_ids": compartments,
        "compartment_paths": compartment_paths,
        "findings": sorted(report.findings, key=lambda row: (
            row["region"], row["compartment_id"], row["type"], row["id"], row["endpoints"]
        )),
        "errors": report.errors,
    }
    return write_report(result, args.format)


def write_report(result, report_format):
    if report_format is None:
        output = Path.cwd() / "public-exposure.html"
        temp_path = None
        try:
            html = render_html(result)
            with NamedTemporaryFile(mode="w", encoding="utf-8", dir=output.parent, delete=False) as temp:
                temp_path = Path(temp.name)
                temp.write(html + "\n")
            temp_path.replace(output)
        except OSError as error:
            print(f"Cannot save HTML report: {error}", file=sys.stderr)
            return 1
        finally:
            if temp_path is not None:
                temp_path.unlink(missing_ok=True)
        print(f"Saved {output}")
    elif report_format == "html":
        print(render_html(result))
    else:
        json.dump(result, sys.stdout, indent=2)
        print()
    return 0 if result["status"] == "complete_for_supported_checks" else 2


if __name__ == "__main__":
    sys.exit(main())
