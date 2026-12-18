#!/usr/bin/env python3
"""Preview and apply approved OCI public IPv4 ingress changes."""
import argparse
from collections import Counter
from datetime import datetime, timezone
from html import escape
import ipaddress
import json
import os
from pathlib import Path
import socket
import sys
from tempfile import NamedTemporaryFile

import oci
from public_exposure import API_ERRORS, Inventory, connect
from report_page import report_page


PUBLIC = "0.0.0.0/0"
REMOVE = "remove_public_ipv4"
MODELS = oci.core.models
NO_RETRY = oci.retry.NoneRetryStrategy()


def atomic_write(path, content, *, durable=False):
    temporary = None
    try:
        with NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as file:
            temporary = Path(file.name)
            file.write(content)
            if durable:
                file.flush()
                os.fsync(file.fileno())
        temporary.replace(path)
        if durable and os.name != "nt":
            directory = os.open(path.parent, os.O_RDONLY)
            try:
                os.fsync(directory)
            finally:
                os.close(directory)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def source_cidr(value):
    if not isinstance(value, str):
        raise ValueError("An approved source must be an IPv4 address or CIDR.")
    network = ipaddress.IPv4Network(value)
    if network.prefixlen == 0:
        raise ValueError("The approved source cannot cover the entire IPv4 internet.")
    return str(network)


def ports(value):
    if (not isinstance(value, list) or len(value) != 2
            or any(type(port) is not int for port in value) or not 1 <= value[0] <= value[1] <= 65535):
        raise ValueError("Use an inclusive [first, last] port range between 1 and 65535.")
    return tuple(value)


def read_policy(path):
    policy = json.loads(path.read_text(encoding="utf-8"))
    if isinstance(policy, dict) and policy.get("action") == REMOVE:
        return read_removals(policy)
    controls = policy.get("controls") if isinstance(policy, dict) else None
    if not isinstance(controls, dict) or not controls:
        raise ValueError("Provide a controls mapping keyed by NSG or security-list OCID.")
    for identifier, entry in controls.items():
        if not identifier.startswith(("ocid1.networksecuritygroup.", "ocid1.securitylist.")):
            raise ValueError(f"Unsupported network control {identifier}")
        if not isinstance(entry, dict) or not isinstance(entry.get("workloads"), list) or not entry["workloads"]:
            raise ValueError(f"List the affected workloads for {identifier}.")
        if any(not isinstance(name, str) or not name.strip() for name in entry["workloads"]):
            raise ValueError(f"Invalid workload name for {identifier}.")
        if not isinstance(entry.get("flows"), list) or not entry["flows"]:
            raise ValueError(f"Provide approved flows for {identifier}.")
        for flow in entry["flows"]:
            if not isinstance(flow, dict) or flow.get("protocol") not in ("6", "17"):
                raise ValueError("Approved flows require protocol 6 (TCP) or 17 (UDP).")
            ports(flow.get("ports"))
            if not isinstance(flow.get("sources"), list) or not flow["sources"]:
                raise ValueError("Each flow requires approved sources.")
            sources = ipaddress.collapse_addresses(ipaddress.IPv4Network(source_cidr(value))
                                                    for value in flow["sources"])
            flow["sources"] = [source_cidr(str(network)) for network in sources]
        if not isinstance(entry.get("tcp_checks"), list) or not entry["tcp_checks"]:
            raise ValueError(f"Provide at least one TCP connectivity check for {identifier}.")
        for check in entry["tcp_checks"]:
            if not isinstance(check, dict) or not isinstance(check.get("host"), str) or not check["host"].strip():
                raise ValueError("TCP checks require a host and port.")
            ports([check.get("port")] * 2)
    return controls


def read_removals(policy):
    controls = policy.get("controls")
    if (not isinstance(policy.get("tenancy"), str) or not policy["tenancy"]
            or not isinstance(controls, dict) or not controls):
        raise ValueError("Select at least one public IPv4 ingress rule from a tenancy.")
    for identifier, entry in controls.items():
        if not identifier.startswith(("ocid1.networksecuritygroup.", "ocid1.securitylist.")):
            raise ValueError(f"Unsupported network control {identifier}")
        if (not isinstance(entry, dict) or not isinstance(entry.get("attachments"), list)
                or any(not isinstance(item, str) for item in entry["attachments"])
                or not isinstance(entry.get("rules"), list) or not entry["rules"]):
            raise ValueError(f"Provide the selected rules and discovered attachments for {identifier}.")
        for rule in entry["rules"]:
            if (not isinstance(rule, dict) or not wide(rule)
                    or not isinstance(rule.get("protocol"), str)
                    or any(key in rule and not isinstance(rule[key], dict)
                           for key in ("tcp_options", "udp_options", "icmp_options"))
                    or ("id" in rule and not isinstance(rule["id"], str))):
                raise ValueError("Only internet-wide IPv4 ingress rules can be selected for removal.")
    return policy


def rule_data(rule):
    return {key: value for key, value in oci.util.to_dict(rule).items() if value is not None}


def rule_spec(rule):
    return {key: value for key, value in rule.items() if key not in ("id", "is_valid", "time_created")}


def model(model_type, spec):
    values = dict(spec)
    for key, option_type in (("tcp_options", MODELS.TcpOptions), ("udp_options", MODELS.UdpOptions)):
        if values.get(key):
            options = {name: MODELS.PortRange(**value) for name, value in values[key].items() if value is not None}
            values[key] = option_type(**options)
    if values.get("icmp_options"):
        values["icmp_options"] = MODELS.IcmpOptions(**values["icmp_options"])
    return model_type(**values)


def canonical(rule):
    # SDK responses can include an empty TCP or UDP options model.
    spec = rule_spec(rule)
    for key in ("tcp_options", "udp_options", "icmp_options"):
        if key in spec:
            spec[key] = {name: value for name, value in spec[key].items() if value is not None}
            if not spec[key]:
                del spec[key]
    return json.dumps(spec, sort_keys=True)


def signature(rules):
    return Counter(canonical(rule) for rule in rules)


def wide(rule, source=PUBLIC):
    return rule.get("source_type") == "CIDR_BLOCK" and rule.get("source") == source


def selected_rules(rules, requested, kind):
    remaining = list(rules)
    selected = []
    for rule in requested:
        matches = [index for index, candidate in enumerate(remaining)
                   if canonical(candidate) == canonical(rule)
                   and ("id" not in rule or candidate.get("id") == rule["id"])]
        if not matches or (kind == "NSG" and len(matches) != 1):
            raise ValueError("A selected rule changed, disappeared, or matches multiple NSG rules. Refresh the list and select it again.")
        selected.append(remaining.pop(matches[0]))
    return selected, remaining


def replacements(broad, retained, flows):
    result = {}
    existing = signature(retained)
    for flow in flows:
        protocol = flow["protocol"]
        first, last = flow["ports"]
        key = "tcp_options" if protocol == "6" else "udp_options"
        matched = False
        for rule in broad:
            if rule["protocol"] not in ("all", protocol):
                continue
            options = rule.get(key) or {}
            destination = options.get("destination_port_range") or {"min": 1, "max": 65535}
            if not destination["min"] <= first <= last <= destination["max"]:
                continue
            matched = True
            for source in flow["sources"]:
                spec = rule_spec(rule)
                spec.update(source=source, protocol=protocol)
                spec[key] = dict(options, destination_port_range={"min": first, "max": last})
                if canonical(spec) not in existing:
                    result[canonical(spec)] = spec
        if not matched:
            raise ValueError(f"Approved protocol {protocol}, ports {first}–{last}, are outside the public rules.")
    return list(result.values())


def other_sources(retained, flows):
    unmatched = []
    for rule in retained:
        if rule.get("source_type") != "CIDR_BLOCK" or ":" in rule.get("source", ""):
            continue
        network = ipaddress.IPv4Network(rule["source"], strict=False)
        options = rule.get("tcp_options") or rule.get("udp_options") or {}
        destination = options.get("destination_port_range") or {"min": 1, "max": 65535}
        if not any(rule["protocol"] == flow["protocol"]
                   and flow["ports"][0] <= destination["min"] <= destination["max"] <= flow["ports"][1]
                   and any(network.subnet_of(ipaddress.IPv4Network(source)) for source in flow["sources"])
                   for flow in flows):
            unmatched.append(rule)
    return unmatched


def report_html(plan, title):
    if plan.get("action") == REMOVE:
        return removal_report_html(plan, title)

    def block(value):
        return f"<pre>{escape(json.dumps(value, indent=2, ensure_ascii=False))}</pre>"

    rows = []
    for row in plan["controls"]:
        details = {key: value for key, value in row.items() if key not in ("snapshot", "etag")}
        caption = " · ".join(filter(None, (row.get("region"), row.get("name") or row["id"], row["status"])))
        rows.append(f"<details open><summary>{escape(caption)}</summary>{block(details)}</details>")
    removed = sum(len(row.get("removed", [])) for row in plan["controls"] if row["status"] == "Applied and verified")
    summary = (f"<p>{removed} public IPv4 ingress rules removed and verified.</p>"
               if plan.get("apply_started") else "")
    content = (
        f"<div class='overview'><code>{escape(plan['tenancy'])}</code>"
        f"<span>Started {escape(plan.get('apply_started', plan['started']))}</span></div>"
        f"{summary}<section class='card report-card'><h2>Region coverage</h2>{block(plan['regions'])}</section>"
        f"<section class='card report-card'><h2>Network controls</h2>"
        f"{''.join(rows) or '<p>No matching controls found.</p>'}</section>"
        f"<section class='card report-card'><h2>Service allowlists requiring manual review</h2>"
        f"{block(plan['allowlists'])}</section>"
        f"<section class='card report-card'><h2>Discovery errors</h2>{block(plan['errors'])}</section>"
    )
    return report_page(title, content)


def removal_report_html(plan, title):
    def rule_row(rule):
        protocol = {"6": "TCP", "17": "UDP", "1": "ICMP", "all": "All protocols"}.get(
            rule["protocol"], rule["protocol"])
        options = rule.get("tcp_options") or rule.get("udp_options") or {}
        destination = options.get("destination_port_range")
        if destination:
            first, last = destination["min"], destination["max"]
            protocol += f" {first}" if first == last else f" {first}–{last}"
        identity = rule.get("id", "")
        description = rule.get("description") or ""
        full_rule = escape(json.dumps(rule_spec(rule), indent=2, ensure_ascii=False))
        description_html = f"<p>{escape(description)}</p>" if description else ""
        identity_html = f"<code>{escape(identity)}</code>" if identity else ""
        return (f"<tr><td>{escape(protocol)}</td><td><code class='source'>{escape(rule['source'])}</code></td>"
                f"<td>{description_html}{identity_html}"
                f"<details><summary>Rule definition</summary><pre>{full_rule}</pre></details></td></tr>")

    rows = []
    for row in plan["controls"]:
        name = escape(row.get("name") or row["id"])
        details = escape(" · ".join(filter(None, (row.get("kind"), row.get("region")))))
        affected = row.get("attachments")
        attachments_label = "VNIC attachments" if row.get("kind") == "NSG" else "subnet attachments"
        count = f"{len(affected)} {attachments_label}" if affected is not None else "Attachments unavailable"
        attachments_html = ""
        if affected:
            items = "".join(f"<li><code>{escape(item)}</code></li>" for item in affected)
            attachments_html = f"<ul>{items}</ul>"
        issues = {key: row[key] for key in ("failure", "rollback_error", "observed_ingress_after_failure") if key in row}
        item_details = f"<pre>{escape(json.dumps(issues, indent=2))}</pre>" if issues else ""
        selected = "".join(rule_row(rule) for rule in row["selected"])
        rows.append(f"<article class='card report-card'><h2>{name}</h2><p>{details}</p><code>{escape(row['id'])}</code>"
                    f"<p class='status'>{escape(row['status'])}</p>"
                    f"<details><summary>{count}</summary>{attachments_html}</details>"
                    '<div class="table report-table"><table><thead><tr><th scope="col">Protocol / destination</th>'
                    '<th scope="col">Source</th><th scope="col">Rule details</th></tr></thead>'
                    f"<tbody>{selected}</tbody></table></div>{item_details}</article>")
    applied = "apply_started" in plan
    if applied:
        count = sum(len(row.get("removed", [])) for row in plan["controls"]
                    if row["status"] == "Applied and verified")
        rules = "rule" if count == 1 else "rules"
        summary = f"{count} public IPv4 ingress {rules} removed and verified."
    else:
        count = sum(len(row["selected"]) for row in plan["controls"])
        rules = "rule" if count == 1 else "rules"
        summary = f"{count} {rules} selected for removal. Traffic using these rules may lose access."
    errors = escape(json.dumps(plan["errors"], indent=2))
    content = f"""
<div class="overview"><details><summary>Tenancy</summary><code>{escape(plan['tenancy'])}</code></details></div>
{''.join(rows)}
<details class="banner"><summary>Discovery errors ({len(plan['errors'])})</summary><pre>{errors}</pre></details>
"""
    return report_page(title, content, description=summary)


def snapshot(client, identifier, kind):
    if kind == "NSG":
        response = oci.pagination.list_call_get_all_results(
            client.list_network_security_group_security_rules, identifier, direction="INGRESS")
        return sorted((rule_data(rule) for rule in response.data), key=lambda rule: rule["id"]), None
    response = client.get_security_list(identifier)
    return [rule_data(rule) for rule in response.data.ingress_security_rules], response.headers["etag"]


def attachments(inventory, client, region, compartment, identifier, kind, subnets):
    if kind == "NSG":
        return sorted({item.vnic_id for item in inventory.query(
            region, compartment, client.list_network_security_group_vnics, identifier, resource_id=identifier)})
    return sorted(subnet.id for subnet in subnets if identifier in (subnet.security_list_ids or []))


def inspect_allowlists(inventory, config, options, region, compartments, result):
    analytics = oci.analytics.AnalyticsClient(config, **options)
    integration = oci.integration.IntegrationInstanceClient(config, **options)
    database = oci.database.DatabaseClient(config, **options)
    bastion = oci.bastion.BastionClient(config, **options)
    for compartment in compartments:
        for operation, kind in (
            (analytics.list_analytics_instances, "Analytics"),
            (integration.list_integration_instances, "Integration"),
            (database.list_autonomous_databases, "Autonomous Database"),
            (bastion.list_bastions, "Bastion"),
        ):
            for resource in inventory.query(region, compartment, operation, compartment):
                state = getattr(resource, "lifecycle_state", "")
                if state in ("DELETED", "DELETING", "TERMINATED", "TERMINATING"):
                    continue
                if kind in ("Analytics", "Integration"):
                    access = getattr(resource, "network_endpoint_details", None)
                    if access and getattr(access, "network_endpoint_type", None) == "PRIVATE":
                        continue
                    rules = oci.util.to_dict(access)
                elif kind == "Autonomous Database":
                    if not resource.public_endpoint and (resource.private_endpoint_label or resource.private_endpoint):
                        continue
                    detail = inventory.get(region, compartment, database.get_autonomous_database,
                                           resource.id, resource_id=resource.id)
                    if detail is None:
                        continue
                    rules = {"enabled": detail.is_access_control_enabled, "sources": detail.whitelisted_ips,
                             "standby_sources": detail.standby_whitelisted_ips}
                else:
                    detail = inventory.get(region, compartment, bastion.get_bastion,
                                           resource.id, resource_id=resource.id)
                    if detail is None:
                        continue
                    rules = {"sources": detail.client_cidr_block_allow_list}
                result.append({"region": region, "compartment": compartment, "service": kind,
                               "id": resource.id, "allowlist": rules})


def discovery_scope(config, client_config, identity_options, identity, inventory):
    tenancy = config["tenancy"]
    subscriptions = sorted(inventory.query(config["region"], tenancy, identity.list_region_subscriptions, tenancy),
                           key=lambda sub: sub.region_name)
    home = next((sub.region_name for sub in subscriptions if sub.is_home_region), config["region"])
    if home != config["region"]:
        identity = oci.identity.IdentityClient(dict(client_config, region=home), **identity_options)
    compartments = {tenancy} | {item.id for item in inventory.query(
        home, tenancy, identity.list_compartments, tenancy, access_level="ANY", compartment_id_in_subtree=True)
        if item.lifecycle_state == "ACTIVE"}
    return subscriptions, sorted(compartments)


def preview(config, client_config, signer_options, identity_options, identity, policy, *, draft=False, removal=False,
            bulk=False):
    inventory = Inventory()
    tenancy = config["tenancy"]
    subscriptions, compartments = discovery_scope(config, client_config, identity_options, identity, inventory)
    discovery_incomplete = bool(inventory.errors)
    result = {"tenancy": tenancy, "started": datetime.now(timezone.utc).isoformat(), "regions": [],
              "controls": [], "allowlists": [], "errors": inventory.errors,
              "compartments": sorted(compartments)}
    if removal:
        result.update(action=REMOVE, requested_controls=len(policy))
    seen = set()
    for subscription in subscriptions:
        region = subscription.region_name
        print(f"Checking {region} ({len(compartments)} compartments)", file=sys.stderr, flush=True)
        coverage = {"region": region, "subscription": subscription.status}
        result["regions"].append(coverage)
        error_count = len(inventory.errors)
        try:
            regional = dict(client_config, region=region)
            options = {"retry_strategy": oci.retry.DEFAULT_RETRY_STRATEGY, "timeout": (10, 30), **signer_options}
            client = oci.core.VirtualNetworkClient(regional, **options)
            subnets = [subnet for compartment in sorted(compartments) for subnet in inventory.query(
                region, compartment, client.list_subnets, compartment) if subnet.lifecycle_state != "TERMINATED"]
            incomplete_subnets = discovery_incomplete or len(inventory.errors) != error_count
            for compartment in sorted(compartments):
                for operation, kind in ((client.list_network_security_groups, "NSG"),
                                        (client.list_security_lists, "Security list")):
                    for control in inventory.query(region, compartment, operation, compartment_id=compartment):
                        if control.lifecycle_state != "AVAILABLE":
                            continue
                        identifier = control.id
                        entry = policy.get(identifier)
                        if removal and entry is None:
                            continue
                        try:
                            rules, etag = snapshot(client, identifier, kind)
                        except (*API_ERRORS, KeyError) as error:
                            inventory.record_error(region, compartment, "read_ingress", error, identifier)
                            continue
                        seen.add(identifier)
                        broad = [rule for rule in rules if wide(rule)]
                        ipv6 = [rule for rule in rules if wide(rule, "::/0")]
                        if not (broad or ipv6 or entry):
                            continue
                        row = {"region": region, "compartment": compartment, "id": identifier,
                               "name": control.display_name, "kind": kind, "public_ipv4": broad, "public_ipv6": ipv6,
                               "status": "No public IPv4 rules" if not broad else "No approved policy"}
                        result["controls"].append(row)
                        if not bulk and not removal and (not broad or (not entry and not draft)):
                            continue
                        before = len(inventory.errors)
                        affected = attachments(inventory, client, region, compartment, identifier, kind, subnets)
                        row["attachments"] = affected
                        incomplete = (len(inventory.errors) != before
                                      or (kind == "Security list" and incomplete_subnets))
                        if draft:
                            row["attachment_discovery_incomplete"] = incomplete
                            continue
                        if removal:
                            row["selected"] = entry["rules"]
                            try:
                                if incomplete:
                                    raise ValueError("The affected attachments could not be verified.")
                                if affected != sorted(entry["attachments"]):
                                    raise ValueError("Attachments changed since selection. Refresh the list and select again.")
                                selected, _ = selected_rules(broad, entry["rules"], kind)
                                if kind == "NSG" and len(selected) > 25:
                                    raise ValueError("OCI accepts up to 25 NSG removals per request. Approve a smaller batch.")
                                row.update(status="Ready", selected=selected, replacements=[], tcp_checks=[],
                                           snapshot=rules, etag=etag)
                            except ValueError as error:
                                row["status"] = f"Blocked. {error}"
                            continue
                        row.update(workloads=entry["workloads"], tcp_checks=entry["tcp_checks"])
                        if incomplete:
                            row["status"] = "Blocked because attachment discovery is incomplete"
                            continue
                        retained = [rule for rule in rules if not wide(rule)]
                        try:
                            proposed = replacements([rule for rule in broad if rule.get("is_valid") is not False],
                                                    retained, entry["flows"])
                        except ValueError as error:
                            row["status"] = f"Blocked. {error}"
                            continue
                        row.update(status="Ready", replacements=proposed,
                                   other_ipv4_sources=other_sources(retained, entry["flows"]),
                                   snapshot=rules, etag=etag)
            if not draft and not removal:
                inspect_allowlists(inventory, regional, options, region, sorted(compartments), result["allowlists"])
        except (oci.exceptions.ClientError, ValueError) as error:
            inventory.record_error(region, tenancy, "initialize_or_check_region", error)
        coverage["status"] = "Checked" if len(inventory.errors) == error_count and not discovery_incomplete else "Incomplete"
    for identifier in sorted(policy.keys() - seen):
        row = {"id": identifier, "status": "Approved control was not discovered"}
        if removal:
            row["selected"] = policy[identifier]["rules"]
        result["controls"].append(row)
    return result


def draft_policy(plan, *, include_ids=False):
    controls = {}
    for row in plan["controls"]:
        if not row["public_ipv4"]:
            continue
        candidates = set()
        for rule in row["public_ipv4"]:
            protocol = rule["protocol"]
            if rule.get("is_valid") is False or protocol not in ("6", "17"):
                continue
            options = rule.get("tcp_options" if protocol == "6" else "udp_options") or {}
            destination = options.get("destination_port_range")
            if destination:
                candidates.add((protocol, destination["min"], destination["max"]))
        controls[row["id"]] = {
            "workloads": [],
            "flows": [
                {"protocol": protocol, "ports": [first, last], "sources": []}
                for protocol, first, last in sorted(candidates)
            ],
            "tcp_checks": [],
            "discovery": {
                "name": row["name"], "kind": row["kind"], "region": row["region"],
                "compartment": row["compartment"], "attachments": row["attachments"],
                "attachment_discovery_incomplete": row["attachment_discovery_incomplete"],
                "public_ipv4_rules": [dict(rule_spec(rule), id=rule["id"])
                                      if include_ids and "id" in rule else rule_spec(rule)
                                      for rule in row["public_ipv4"]],
            },
        }
    return {"controls": controls, "discovery": {
        "tenancy": plan["tenancy"], "started": plan["started"],
        "regions": plan["regions"], "errors": plan["errors"],
    }}


def check_connectivity(row):
    for check in row["tcp_checks"]:
        try:
            with socket.create_connection((check["host"], check["port"]), timeout=5):
                pass
        except OSError as error:
            raise ValueError(f"TCP check failed for {check['host']} port {check['port']}.") from error


def write_security_list(client, identifier, rules, etag):
    client.update_security_list(identifier, MODELS.UpdateSecurityListDetails(
        ingress_security_rules=[model(MODELS.IngressSecurityRule, rule) for rule in rules]),
        if_match=etag, retry_strategy=NO_RETRY)


def add_nsg(client, identifier, specs):
    if specs:
        client.add_network_security_group_security_rules(identifier, MODELS.AddNetworkSecurityGroupSecurityRulesDetails(
            security_rules=[model(MODELS.AddSecurityRuleDetails, rule_spec(rule)) for rule in specs]),
            retry_strategy=NO_RETRY)


def remove_nsg(client, identifier, rules):
    if rules:
        client.remove_network_security_group_security_rules(identifier,
            MODELS.RemoveNetworkSecurityGroupSecurityRulesDetails(security_rule_ids=[rule["id"] for rule in rules]),
            retry_strategy=NO_RETRY)


def live_attachments(client, identifier, kind, compartments):
    if kind == "NSG":
        members = oci.pagination.list_call_get_all_results(client.list_network_security_group_vnics, identifier)
        return sorted({member.vnic_id for member in members.data})
    security_list = client.get_security_list(identifier).data
    subnets = []
    for compartment in compartments:
        response = oci.pagination.list_call_get_all_results(
            client.list_subnets, compartment, vcn_id=security_list.vcn_id)
        subnets.extend(subnet.id for subnet in response.data
                       if identifier in (subnet.security_list_ids or []) and subnet.lifecycle_state != "TERMINATED")
    return sorted(subnets)


def apply_control(client, row, compartments, save):
    identifier, kind = row["id"], row["kind"]
    original, etag = snapshot(client, identifier, kind)
    if original != row["snapshot"] or etag != row["etag"]:
        raise ValueError("Ingress changed after preview. Generate a fresh preview.")
    attached = live_attachments(client, identifier, kind, compartments)
    if attached != row["attachments"]:
        raise ValueError("Network control attachments changed after preview.")
    if kind == "Security list" and not attached and "selected" not in row:
        raise ValueError("No attached subnet was found for this security list.")
    if "selected" in row:
        broad, _ = selected_rules([rule for rule in original if wide(rule)], row["selected"], kind)
        retained = list(original)
        for rule in broad:
            retained.remove(rule)
    else:
        broad = [rule for rule in original if wide(rule)]
        retained = [rule for rule in original if not wide(rule)]
    additions = row["replacements"]
    if kind == "NSG" and max(len(additions), len(broad)) > 25:
        raise ValueError("The change exceeds the OCI NSG limit of 25 rules per request.")
    check_connectivity(row)
    staged, staged_etag = original, etag
    try:
        row["status"] = "Staging approved rules"
        save()
        if additions:
            if kind == "NSG":
                add_nsg(client, identifier, additions)
            else:
                write_security_list(client, identifier, original + additions, etag)
            staged, staged_etag = snapshot(client, identifier, kind)
            if signature(staged) != signature(original + additions):
                raise ValueError("Live rules differ from the expected staged rules.")
        live, live_etag = snapshot(client, identifier, kind)
        if live != staged or live_etag != staged_etag:
            raise ValueError("Ingress changed while staging approved rules.")
        check_connectivity(row)
        row["status"] = "Removing public IPv4 rules"
        save()
        if kind == "NSG":
            remove_nsg(client, identifier, broad)
        else:
            write_security_list(client, identifier, retained + additions, live_etag)
        final, _ = snapshot(client, identifier, kind)
        if "selected" in row and kind == "NSG" and final != retained:
            raise ValueError("Live NSG rule IDs or contents differ from the expected final rules.")
        if signature(final) != signature(retained + additions):
            raise ValueError("Live rules differ from the expected final rules.")
        row["removed"] = broad
        save()
        check_connectivity(row)
        row["status"] = "Applied and verified"
    except (ValueError, OSError, *API_ERRORS) as error:
        row["failure"] = error_details(error)
        try:
            live, live_etag = snapshot(client, identifier, kind)
            row["observed_ingress_after_failure"] = live
            if "selected" in row and kind == "NSG" and live not in (original, retained):
                raise ValueError("Concurrent or partial NSG change detected. Review live rules before restoring.")
            if signature(live) == signature(original):
                row["status"] = "Failed. Original ingress verified"
                return
            if signature(live) not in (signature(original + additions), signature(retained + additions)):
                raise ValueError("Concurrent or partial change detected. Review live rules before restoring.")
            removed = signature(live) == signature(retained + additions)
            if removed:
                row["removed"] = broad
            if kind == "NSG":
                if removed:
                    add_nsg(client, identifier, broad)
                staged_ids = {rule["id"] for rule in original}
                extra = [rule for rule in live if rule["id"] not in staged_ids]
                if signature(extra) != signature(additions):
                    raise ValueError("NSG rule IDs changed. Review staged rules before removing them.")
                remove_nsg(client, identifier, extra)
            else:
                write_security_list(client, identifier, original, live_etag)
            restored, _ = snapshot(client, identifier, kind)
            if signature(restored) != signature(original):
                raise ValueError("Original ingress could not be verified after rollback.")
            row["status"] = "Rolled back. Original ingress verified"
        except (ValueError, OSError, *API_ERRORS) as rollback_error:
            row.update(status="Rollback requires review", rollback_error=error_details(rollback_error))


def error_details(error):
    if isinstance(error, ValueError):
        return str(error)
    return {"code": getattr(error, "code", type(error).__name__),
            "request_id": getattr(error, "request_id", None)}


def apply(config, client_config, signer_options, plan, save):
    if plan["tenancy"] != config["tenancy"]:
        raise ValueError("The active tenancy differs from the approved preview.")
    if plan.get("action") == REMOVE and (
            len(plan["controls"]) != plan["requested_controls"]
            or any(row["status"] != "Ready" for row in plan["controls"])):
        raise ValueError("Every selected control must be ready before applying the removal list.")
    plan["apply_started"] = datetime.now(timezone.utc).isoformat()
    save()
    stopped = False
    for row in plan["controls"]:
        if row["status"] != "Ready":
            continue
        if stopped:
            row["status"] = "Skipped after a prior failure"
            continue
        try:
            client = oci.core.VirtualNetworkClient(dict(client_config, region=row["region"]),
                                                   timeout=(10, 30), **signer_options)
            apply_control(client, row, plan["compartments"], save)
        except (ValueError, KeyError, *API_ERRORS) as error:
            row.update(status="Failed before change", failure=error_details(error))
        stopped = row["status"] != "Applied and verified"
        save()
    save()
    return not stopped


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("draft", "discover", "preview", "apply"))
    parser.add_argument("--config-file", required=True)
    parser.add_argument("--profile", required=True)
    parser.add_argument("--region", required=True)
    parser.add_argument("--auth", choices=("api_key", "security_token"), required=True)
    parser.add_argument("--policy", type=Path)
    parser.add_argument("--report", type=Path)
    args = parser.parse_args()
    plan_path = Path("plan.json")
    try:
        config, client_config, signer_options, identity_options, identity = connect(args)
        if args.action in ("draft", "discover"):
            plan = preview(config, client_config, signer_options, identity_options, identity, {}, draft=True)
            filename = "ingress-discovery.json" if args.action == "discover" else "policy-draft.json"
            atomic_write(Path(filename), json.dumps(draft_policy(plan, include_ids=args.action == "discover"), indent=2) + "\n")
        elif args.action == "preview":
            if args.policy is None:
                raise ValueError("Select an approved ingress policy JSON file.")
            policy = read_policy(args.policy)
            removal = policy.get("action") == REMOVE
            if removal and policy["tenancy"] != config["tenancy"]:
                raise ValueError("The removal list belongs to a different OCI tenancy.")
            plan = preview(config, client_config, signer_options, identity_options, identity,
                           policy["controls"] if removal else policy, removal=removal)
            atomic_write(plan_path, json.dumps(plan, indent=2))
            atomic_write(Path("preview.html"), report_html(plan, "Public Ingress Preview"))
        else:
            plan = json.loads(plan_path.read_text(encoding="utf-8"))
            stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
            output = args.report or Path(f"public-ingress-remediation-{stamp}.html")

            def save():
                title = "Ingress Removal Results" if plan.get("action") == REMOVE else "Public Ingress Remediation"
                atomic_write(output, report_html(plan, title))

            success = apply(config, client_config, signer_options, plan, save)
            if plan.get("action") == REMOVE:
                verified = [row["id"] for row in plan["controls"] if row["status"] == "Applied and verified"]
                atomic_write(Path("verified-controls.json"), json.dumps(verified))
            return 0 if success else 2
        return 0
    except (ValueError, KeyError, OSError, oci.exceptions.ClientError, *API_ERRORS) as error:
        print(f"Remediation failed. {error_details(error)}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
