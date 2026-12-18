"""Additional configuration checks for the OCI exposure inventory."""

import ipaddress
import json
import subprocess
from types import SimpleNamespace
from urllib.parse import urlsplit

import oci


REMOVED_STATES = {"DELETED", "DELETING", "TERMINATED", "TERMINATING"}


def current(resources):
    return (resource for resource in resources if resource.lifecycle_state not in REMOVED_STATES)


def inventory_managed_services(report, region, compartment, clients, public_balancers):
    def resources(operation):
        return current(report.query(region, compartment, operation, compartment))

    def add(kind, resource, endpoint=None, exposure="public_endpoint", **details):
        report.add(region, compartment, kind, resource, exposure, [endpoint], **details)

    for instance in resources(clients["analytics"].list_analytics_instances):
        endpoint = instance.network_endpoint_details
        if getattr(endpoint, "network_endpoint_type", None) == "PUBLIC":
            add("analytics_instance", instance, instance.service_url,
                ip_allowlist=endpoint.whitelisted_ips or [],
                vcn_allowlist=oci.util.to_dict(endpoint.whitelisted_vcns or []),
                service_allowlist=endpoint.whitelisted_services or [])

    for instance in resources(clients["integration"].list_integration_instances):
        endpoint = instance.network_endpoint_details
        if getattr(endpoint, "network_endpoint_type", None) in (None, "PUBLIC"):
            hosts = [entry.hostname for entry in instance.alternate_custom_endpoints or []]
            hosts.append(getattr(instance.custom_endpoint, "hostname", None))
            report.add(region, compartment, "integration_instance", instance, "public_endpoint",
                       [instance.instance_url, instance.instance_design_time_url, *hosts],
                       file_server_enabled=instance.is_file_server_enabled,
                       visual_builder_enabled=instance.is_visual_builder_enabled,
                       network_access=oci.util.to_dict(endpoint),
                       uses_default_network_access=endpoint is None)

    for deployment in resources(clients["data_science"].list_model_deployments):
        config = deployment.model_deployment_configuration_details
        infra = getattr(config, "infrastructure_configuration_details", None)
        model = getattr(config, "model_configuration_details", None)
        instance = (getattr(infra, "instance_configuration", None)
                    or getattr(model, "instance_configuration", None))
        if deployment.model_deployment_url and not getattr(instance, "private_endpoint_id", None):
            add("model_deployment", deployment, deployment.model_deployment_url,
                exposure="public_endpoint" if instance else "potential_public_endpoint",
                network_access_type=getattr(instance, "network_access_type", None))

    streaming = clients["streaming"]
    for pool in resources(streaming.list_stream_pools):
        if pool.is_private is False:
            detail = report.get(region, compartment, streaming.get_stream_pool, pool.id, resource_id=pool.id)
            add("stream_pool", pool, getattr(detail, "endpoint_fqdn", None))

    ai = clients["generative_ai"]
    for summary in resources(ai.list_hosted_applications):
        app = report.get(region, compartment, ai.get_hosted_application, summary.id, resource_id=summary.id)
        if not app:
            continue
        inbound = getattr(app.networking_config, "inbound_networking_config", None)
        mode = getattr(inbound, "endpoint_mode", None)
        if app.application_endpoint and mode in (None, "PUBLIC"):
            add("generative_ai_application", app, app.application_endpoint,
                authentication=getattr(app.inbound_auth_config, "inbound_auth_config_type", None),
                public_paths=app.public_access_path_patterns or [])

    for deployment in resources(clients["golden_gate"].list_deployments):
        if deployment.is_public:
            add("goldengate_deployment", deployment, deployment.deployment_url or deployment.fqdn,
                load_balancer_id=deployment.load_balancer_id, public_ip=deployment.public_ip_address)

    for firewall in resources(clients["waf"].list_web_app_firewalls):
        balancer = public_balancers.get(getattr(firewall, "load_balancer_id", None))
        if balancer:
            report.add(region, compartment, "regional_waf_attachment", firewall, "public_frontend_protection",
                       balancer["endpoints"], load_balancer_id=balancer["id"],
                       policy_id=firewall.web_app_firewall_policy_id)

    for channel in current(report.query(
        region, compartment, clients["media"].list_stream_distribution_channels, compartment_id=compartment
    )):
        if channel.domain_name:
            add("media_distribution_channel", channel, channel.domain_name,
                exposure="public_playback_endpoint")

    network = clients["network"]
    for connection in resources(network.list_ip_sec_connections):
        for tunnel in current(report.query(region, compartment, network.list_ip_sec_connection_tunnels,
                                           connection.id, resource_id=connection.id)):
            if tunnel.vpn_ip and ipaddress.ip_address(tunnel.vpn_ip).is_global:
                add("ipsec_vpn_tunnel", tunnel, tunnel.vpn_ip, exposure="public_vpn_endpoint",
                    connection_id=connection.id, tunnel_status=tunnel.status, ike_version=tunnel.ike_version)


def inventory_public_dns(report, region, compartments, dns):
    endpoint_index = {}
    for row in report.findings:
        if row["exposure"] in {"unassigned_public_ipv4", "outbound_only_public_ipv4"}:
            continue
        for endpoint in row["endpoints"]:
            host = urlsplit(endpoint).hostname if "://" in endpoint else endpoint
            if host:
                endpoint_index.setdefault(host.rstrip(".").lower(), set()).add(row["id"])

    for compartment in compartments:
        for zone in current(report.query(region, compartment, dns.list_zones, compartment, scope="GLOBAL")):
            report.add(region, compartment, "public_dns_zone", zone, "public_dns_configuration", [zone.name])
            for record in report.query(region, compartment, dns.get_zone_records, zone.id,
                                       scope="GLOBAL", resource_id=zone.id):
                if record.rtype not in {"A", "AAAA", "CNAME"}:
                    continue
                matching = sorted(endpoint_index.get(record.rdata.rstrip(".").lower(), ()))
                identity = SimpleNamespace(id=f"{zone.id}/{record.domain}/{record.rtype}/{record.rdata}",
                                           name=record.domain)
                report.add(region, compartment, "public_dns_record", identity, "public_dns_configuration",
                           [record.domain], zone=zone.name, record_type=record.rtype, target=record.rdata,
                           matching_resource_ids=matching)


def inventory_api_routes(report, region, compartment, client, deployment):
    detail = report.get(region, compartment, client.get_deployment, deployment.id, resource_id=deployment.id)
    if not detail or not detail.specification:
        return
    policies = detail.specification.request_policies
    auth = getattr(policies, "authentication", None)
    dynamic = getattr(policies, "dynamic_authentication", None)
    dynamic_allows_anonymous = any(
        getattr(server.authentication_server_detail, "is_anonymous_access_allowed", False) is True
        for server in getattr(dynamic, "authentication_servers", None) or []
    )
    for route in detail.specification.routes or []:
        authorization = getattr(route.request_policies, "authorization", None)
        anonymous = getattr(authorization, "type", None) == "ANONYMOUS"
        if dynamic:
            if not (anonymous and dynamic_allows_anonymous):
                continue
        elif auth and not (anonymous and auth.is_anonymous_access_allowed):
            continue
        methods = sorted(route.methods or [])
        identity = SimpleNamespace(id=f"{deployment.id}/{route.path}/{','.join(methods)}",
                                   name=f"{', '.join(methods)} {route.path}")
        endpoint = deployment.endpoint.rstrip("/") + "/" + route.path.lstrip("/") if deployment.endpoint else None
        report.add(region, compartment, "api_route", identity,
                   "conditional_anonymous_gateway_access" if dynamic else "no_gateway_authentication", [endpoint],
                   gateway_id=deployment.gateway_id, deployment_id=deployment.id,
                   mutual_tls_configured=bool(getattr(policies, "mutual_tls", None)),
                   usage_plan_configured=bool(getattr(policies, "usage_plans", None)))


def inventory_balancer_backends(report, region, compartment, balancer, endpoints):
    reachable_sets = {}
    for listener in (balancer.listeners or {}).values():
        names = {listener.default_backend_set_name}
        path_set = (getattr(balancer, "path_route_sets", None) or {}).get(
            getattr(listener, "path_route_set_name", None))
        names.update(route.backend_set_name for route in getattr(path_set, "path_routes", None) or [])
        policy = (getattr(balancer, "routing_policies", None) or {}).get(
            getattr(listener, "routing_policy_name", None))
        names.update(action.backend_set_name for rule in getattr(policy, "rules", None) or []
                     for action in (rule.actions or []) if getattr(action, "backend_set_name", None))
        for name in names:
            if name:
                reachable_sets.setdefault(name, []).append(f"{listener.protocol}/{listener.port}")
    for name, listeners in reachable_sets.items():
        backend_set = (balancer.backend_sets or {}).get(name)
        for backend in getattr(backend_set, "backends", None) or []:
            target = getattr(backend, "target_id", None)
            address = backend.ip_address
            offline = getattr(backend, "offline", False) or getattr(backend, "is_offline", False)
            if offline or not (address or target):
                continue
            identity = SimpleNamespace(id=f"{balancer.id}/{name}/{backend.name}", name=backend.name)
            report.add(region, compartment, "load_balancer_backend", identity, "public_frontend_path", endpoints,
                       load_balancer_id=balancer.id, backend_set=name, target_id=target,
                       backend_ip=address, backend_port=backend.port, listeners=sorted(set(listeners)))


def inventory_network_context(report, region, compartment, network, cache, vnic_id, family,
                              private_ip_route_table=None):
    if not vnic_id:
        return {}

    def get(operation, identifier):
        key = (operation.__name__, identifier)
        if identifier and key not in cache:
            cache[key] = report.get(region, compartment, operation, identifier, resource_id=identifier)
        return cache.get(key)

    vnic = get(network.get_vnic, vnic_id)
    if not vnic:
        return {}
    subnet = get(network.get_subnet, vnic.subnet_id)
    if not subnet:
        return {}

    source = {4: "0.0.0.0/0", 6: "::/0"}[family]
    ingress = []
    security_lists = subnet.security_list_ids or []
    nsgs = vnic.nsg_ids or []

    def add_rules(rules, resource_id):
        for rule in rules:
            if rule.source_type != "CIDR_BLOCK" or rule.source != source:
                continue
            options = rule.tcp_options or rule.udp_options
            ports = getattr(options, "destination_port_range", None)
            ingress.append({
                "rule_resource_id": resource_id, "source": source, "protocol": rule.protocol,
                "destination_port_range": [ports.min, ports.max] if ports else None,
                "stateless": rule.is_stateless,
            })

    for security_list_id in security_lists:
        security_list = get(network.get_security_list, security_list_id)
        if security_list:
            add_rules(security_list.ingress_security_rules or [], security_list_id)
    for nsg_id in nsgs:
        key = ("list_nsg_ingress", nsg_id)
        if key not in cache:
            cache[key] = list(report.query(region, compartment, network.list_network_security_group_security_rules,
                                          nsg_id, direction="INGRESS", resource_id=nsg_id))
        add_rules((rule for rule in cache[key] if rule.is_valid is not False), nsg_id)

    route_table_id = private_ip_route_table or vnic.route_table_id or subnet.route_table_id
    route_table = get(network.get_route_table, route_table_id)
    internet_gateways = []
    for rule in getattr(route_table, "route_rules", None) or []:
        gateway_id = rule.network_entity_id or ""
        if (rule.destination or rule.cidr_block) == source and gateway_id.startswith("ocid1.internetgateway."):
            gateway = get(network.get_internet_gateway, gateway_id)
            if gateway and gateway.is_enabled:
                internet_gateways.append(gateway.id)

    return {"network_configuration": {
        "subnet_id": subnet.id, "security_list_ids": security_lists, "network_security_group_ids": nsgs,
        "route_table_id": route_table_id, "enabled_default_internet_gateways": sorted(set(internet_gateways)),
        "internet_wide_ingress_rules": ingress,
    }}


def inventory_oke_workloads(report, region, compartment, cluster, context, public_balancers):
    try:
        output = subprocess.run(
            ["kubectl", "--context", context, "--request-timeout=30s",
             "get", "services,ingresses", "--all-namespaces", "-o", "json"],
            check=True, capture_output=True, text=True, timeout=45,
        )
        resources = json.loads(output.stdout)["items"]
    except (OSError, subprocess.SubprocessError, ValueError, KeyError) as error:
        report.record_error(region, compartment, "list_oke_services_and_ingresses", error, cluster.id)
        return

    for resource in resources:
        kind = resource["kind"]
        if kind == "Service" and resource.get("spec", {}).get("type") != "LoadBalancer":
            continue
        ingress = resource.get("status", {}).get("loadBalancer", {}).get("ingress") or []
        endpoints = {entry.get("ip") or entry.get("hostname") for entry in ingress}
        matching = [row["id"] for row in public_balancers.values() if endpoints.intersection(row["endpoints"])]
        public_ips = set()
        for entry in ingress:
            if entry.get("ip") and ipaddress.ip_address(entry["ip"]).is_global:
                public_ips.add(entry["ip"])
        if not (matching or public_ips):
            continue
        metadata = resource["metadata"]
        name = f"{metadata['namespace']}/{metadata['name']}"
        identity = SimpleNamespace(id=f"{cluster.id}/{metadata['uid']}", name=name)
        report.add(region, compartment, f"oke_{kind.lower()}", identity, "public_workload_frontend",
                   endpoints, cluster_id=cluster.id, load_balancer_ids=sorted(matching))
