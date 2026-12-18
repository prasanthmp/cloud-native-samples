"""Render an OCI inventory as a standalone HTML report."""

from collections import Counter, defaultdict
from html import escape
import json
import re
from urllib.parse import quote, urlencode

from report_page import report_page


SEVERITY_ORDER = {"High": 0, "Medium": 1, "Informational": 2}
OCID_PATTERN = re.compile(r"\bocid1\.[A-Za-z0-9_.-]+")
HIGH_PRIORITY = {
    "compute_instance": "Compute host with a public address or potential public IPv6.",
    "oke_cluster": "Public Kubernetes control-plane endpoint.",
    "autonomous_database": "Public database endpoint. Effective access depends on its access controls.",
}
DETAIL_PATHS = {
    "compute_instance": "/compute/instances",
    "load_balancer": "/networking/load-balancers",
    "network_load_balancer": "/networking/network-load-balancers",
    "api_gateway": "/api-gateway/gateways",
    "oke_cluster": "/containers/clusters",
    "autonomous_database": "/db/adb",
}


def classify(row, endpoint_records):
    kind = row["type"]
    exposure = row["exposure"]
    if exposure in {"public_dns_configuration", "public_frontend_protection", "public_vpn_endpoint"}:
        return "Informational", {
            "public_dns_configuration": "Public DNS configuration.",
            "public_frontend_protection": "Regional WAF attached to a public load balancer.",
            "public_vpn_endpoint": "Public IPsec tunnel endpoint.",
        }[exposure]
    if exposure == "no_gateway_authentication":
        return "High", "Route allows requests without gateway token authentication."
    if exposure == "conditional_anonymous_gateway_access":
        return "Medium", "A dynamic authentication option permits anonymous requests on this route."
    if exposure == "public_frontend_path":
        return "Medium", "Configured backend of a public load balancer."
    if kind in HIGH_PRIORITY:
        return "High", HIGH_PRIORITY[kind]
    if exposure == "outbound_only_public_ipv4":
        return "Informational", "Outbound-only NAT address."
    if exposure == "unassigned_public_ipv4":
        return "Informational", "Unassigned public IPv4 address."
    if kind == "public_ipv4":
        if row["details"].get("instance_id") or any(
            (row["region"], address) in endpoint_records for address in row["endpoints"]
        ):
            return "Informational", "Address also appears on a resource finding."
        return "Medium", "Public address assignment without a matching endpoint record."
    if kind == "preauthenticated_request":
        access_type = row["details"].get("access_type") or ""
        if "Write" in access_type:
            return "High", "Unexpired bearer link configured to allow writes."
        return "Medium", "Unexpired bearer link."
    if kind in {"container_repository", "object_storage_bucket"}:
        return "Medium", "Resource configured for unauthenticated access."
    return "Medium", "Public or potentially public service configuration."


def console_link(row):
    kind = row["type"]
    details = row["details"]
    params = {"region": row["region"], "compartmentId": row["compartment_id"]}
    resource_id = row["id"] or ""
    if kind in DETAIL_PATHS and resource_id.startswith("ocid1."):
        path = f"{DETAIL_PATHS[kind]}/{quote(resource_id, safe='')}"
        label = "Open resource"
    elif kind in {"api_deployment", "api_route"} and details.get("gateway_id"):
        path = f"/api-gateway/gateways/{quote(details['gateway_id'], safe='')}"
        label = "Open parent gateway"
    elif kind in {"object_storage_bucket", "preauthenticated_request"} and details.get("namespace"):
        bucket = details.get("bucket") or row["name"]
        namespace = quote(details["namespace"], safe="")
        path = f"/object-storage/buckets/{namespace}/{quote(bucket, safe='')}/objects"
        label = "Open bucket"
    elif kind in {"public_ipv4", "ipv6_address"}:
        path = "/networking/ip-management/"
        label = "Open IP management"
    else:
        path = "/search/"
        label = "Find in Resource Explorer"
    return f"https://cloud.oracle.com{path}?{urlencode(params)}", label


def render_html(report):
    endpoint_records = {
        (row["region"], endpoint.split(":")[0])
        for row in report["findings"] if row["type"] != "public_ipv4"
        for endpoint in row["endpoints"]
    }
    grouped = defaultdict(list)
    totals = Counter()
    names = report.get("compartment_paths", {})
    for row in report["findings"]:
        severity, rationale = classify(row, endpoint_records)
        severity = row.get("severity", severity)
        rationale = row.get("severity_rationale", rationale)
        totals[severity] += 1
        grouped[row["region"], row["compartment_id"]].append((severity, rationale, row))

    description = (
        "Review public-facing OCI resources and potential exposure across subscribed regions. "
        "Severity reflects configured exposure and review priority. "
        "Live reachability, firewall effectiveness, and authentication remain unverified."
    )
    lines = []
    status = report["status"].replace("_", " ")
    lines.append(f"<div class='overview'><span>Scan started <time>{escape(report['started_at'])}</time>"
                 f" · {escape(status)}</span></div>")
    lines.append("<div class='summary'>" + "".join(
        f"<span class='badge {level.lower()}'>{totals[level]} {level}</span>" for level in SEVERITY_ORDER
    ) + "</div>")
    count = sum(totals.values())
    lines.append(f"""<div class="filters card">
<label for="severity-filter">Show severity</label>
<select id="severity-filter">
  <option value="all">All severities</option>
  <option value="high">High</option>
  <option value="medium">Medium</option>
  <option value="informational">Informational</option>
</select>
<output id="visible-count" aria-live="polite">{count} of {count} findings</output>
</div>
<p id="copy-status" role="status"></p>
<p id="filter-empty" hidden>No findings match this severity.</p>""")

    by_region = defaultdict(list)
    for region, compartment in grouped:
        by_region[region].append(compartment)
    regions = set(by_region) | {subscription["region"] for subscription in report["subscriptions"]}
    for region in sorted(regions):
        lines.append(f'<section data-region><h2>{escape(region)}</h2>')
        if not by_region[region]:
            lines.append("<p>No findings recorded.</p>")
        for compartment in sorted(by_region[region], key=lambda cid: (names.get(cid, cid), cid)):
            title = names.get(compartment, "Tenancy root" if compartment == report["tenancy_id"] else "Unnamed compartment")
            lines.append(f'<section data-compartment><h3>{escape(title)}</h3>')
            lines.append("<div class='table report-table'><table><thead><tr>"
                         "<th scope='col'>Severity</th><th scope='col'>Resource</th>"
                         "<th scope='col'>Endpoint</th><th scope='col'>Finding</th><th scope='col'>OCI Console</th>"
                         "</tr></thead><tbody>")
            for severity, rationale, row in sorted(
                grouped[region, compartment],
                key=lambda item: (SEVERITY_ORDER.get(item[0], 3), item[2]["type"], item[2]["name"] or ""),
            ):
                url, label = console_link(row)
                kind = escape(row["type"].replace("_", " "))
                name = escape(OCID_PATTERN.sub("", row["name"] or "").strip(" :")) or kind
                endpoints = "<br>".join(escape(OCID_PATTERN.sub("", endpoint)) for endpoint in row["endpoints"]) or "—"
                identifier = row["id"] or ""
                copy_button = (
                    f'<button type="button" class="copy-ocid" data-ocid="{escape(identifier)}" '
                    f'aria-label="Copy OCID for {name}">Copy OCID</button>'
                    if OCID_PATTERN.fullmatch(identifier) else ""
                )
                detail_values = {key: value for key, value in row["details"].items() if value is not None}
                details = (
                    "<details><summary>Configuration details</summary><pre>"
                    + escape(json.dumps(detail_values, ensure_ascii=False, indent=2))
                    + "</pre></details>"
                    if detail_values else ""
                )
                color = severity.lower() if severity in SEVERITY_ORDER else "informational"
                lines.append(
                    f"<tr data-severity='{color}'><td><span class='badge {color}'>{escape(severity)}</span></td>"
                    f"<th scope='row'>{name}<small>{kind}</small>{copy_button}</th>"
                    f"<td>{endpoints}</td><td>{escape(rationale)}{details}</td>"
                    f"<td><a href='{escape(url)}' target='_blank' rel='noopener noreferrer'>{escape(label)}</a></td></tr>"
                )
            lines.append("</tbody></table></div></section>")
        lines.append("</section>")

    if report["errors"]:
        lines.append(f"<h2>Scan errors ({len(report['errors'])})</h2><ul>")
        for error in report["errors"]:
            location = names.get(error["compartment_id"], "Unnamed compartment")
            details = " · ".join(str(value) for value in
                                 (error["region"], location, error["operation"], error["code"], error["request_id"])
                                 if value)
            lines.append(f"<li>{escape(details)}</li>")
        lines.append("</ul>")
    script = """<script>
const severityFilter = document.querySelector("#severity-filter");
const findingRows = [...document.querySelectorAll("tr[data-severity]")];
const regions = document.querySelectorAll("[data-region]");
const visibleCount = document.querySelector("#visible-count");
const emptyMessage = document.querySelector("#filter-empty");

function applySeverityFilter() {
  const selected = severityFilter.value;
  let visible = 0;
  for (const row of findingRows) {
    row.hidden = selected !== "all" && row.dataset.severity !== selected;
    if (!row.hidden) visible += 1;
  }
  for (const region of regions) {
    for (const compartment of region.querySelectorAll("[data-compartment]")) {
      compartment.hidden = !compartment.querySelector("tr[data-severity]:not([hidden])");
    }
    region.hidden = selected !== "all" && !region.querySelector("tr[data-severity]:not([hidden])");
  }
  visibleCount.textContent = visible + " of " + findingRows.length + " findings";
  emptyMessage.hidden = selected === "all" || visible > 0;
}

severityFilter.addEventListener("change", applySeverityFilter);
applySeverityFilter();

const copyStatus = document.querySelector("#copy-status");
for (const button of document.querySelectorAll(".copy-ocid")) {
  button.addEventListener("click", async () => {
    try {
      try {
        await navigator.clipboard.writeText(button.dataset.ocid);
      } catch {
        // Support standalone reports in browsers that restrict the Clipboard API.
        const field = document.createElement("textarea");
        field.value = button.dataset.ocid;
        field.style.position = "fixed";
        field.style.opacity = "0";
        document.body.append(field);
        try {
          field.select();
          if (!document.execCommand("copy")) throw new Error("Copy unavailable");
        } finally {
          field.remove();
          button.focus();
        }
      }
      copyStatus.textContent = "OCID copied.";
    } catch {
      copyStatus.textContent = "Clipboard access is unavailable in this browser.";
    }
  });
}
</script>"""
    return report_page("Tenancy Public Exposure Report", "\n".join(lines),
                       description=description, script=script)
