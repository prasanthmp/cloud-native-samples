# Cloud Surface Scanner

Scan Oracle Cloud Infrastructure (OCI) for public exposure across subscribed regions. Review findings, remove or restore internet-wide IPv4 and IPv6 ingress, and save reports from VS Code.

## Install or update

Cloud Surface Scanner requires VS Code 1.85 or newer. In the Extensions view, open the **…** menu, choose **Install from VSIX…**, and select `cloud-surface-scanner-0.1.39.vsix`. Open a trusted workspace to use the scanner.

## What’s new in 0.1.39

- The Explorer shows a spinner beside the scanner action currently running.
- **Restore Removed Ingress** shows progress after you submit the review and while OCI restores the rules. The rules, attachments, and control details use the same compact text size as the **Ingress Rules** report.

## Get started

1. Open **Cloud Surface Scanner** in the VS Code Explorer in a trusted workspace.
2. If the status bar shows **Local**, use **Settings → Setup OCI CLI** to install the CLI or select a profile as needed. Then choose **Settings → Connect to OCI**.
3. If prompted, choose **Install Scanner Runtime**. The scanner uses Python 3.10 or newer and the OCI Python SDK. Use **Settings → VS Code Settings** to adjust executable paths, the OCI config file, profile, region, or authentication.

## Scan and reopen reports

Use **Scan → OCI Services** for the broader exposure inventory or **Scan → Ingress Rules** to discover internet-wide IPv4 rules and their attachments. The Explorer displays the current operation in the **Cloud Surface Scanner** header and a spinner on the running action. Scanner actions become available again when the operation finishes.

Under **Reports**, **Show OCI Services**, **Show Ingress Rules**, and **Show Remediation** appear as results become available. These entries reopen the latest saved results. To run a new scan, use **Scan**.

### Scan OCI services

Choose **Scan → OCI Services**. The read-only scan covers the tenancy root and discovered active compartments across subscribed regions. It checks public IPs, compute, load balancers, API gateways, storage, DNS, and other OCI services. To include Kubernetes Services and Ingresses, map OKE cluster OCIDs to existing `kubectl` contexts in `ociExposure.okeContexts`.

Filter findings by severity and check **Scan errors** for gaps in coverage. The report shows configured exposure. Live reachability and application authentication remain unverified.

Select **Save as HTML** to export the report.

## Manage public ingress

### Remove all public ingress and restore it later

1. Choose **Remove Internet-Wide Ingress…** in the **Cloud Surface Scanner** Explorer panel. The extension discovers IPv4 `0.0.0.0/0` and IPv6 `::/0` ingress rules on OCI network security groups and security lists across subscribed regions. The operation requires complete discovery and an OCI profile with tenancy-wide network visibility and permission to update the affected controls.
2. Review the rules, affected attachments, and saved JSON path in the preview. Use **Jump to the end** in the banner or scroll to the bottom, choose **Review complete**, then confirm **Remove Rules**. Closing the preview before completing the review cancels the pending operation. Existing traffic that relies on the listed rules may lose access.
3. Choose **Restore Removed Ingress…** to preview restoration. Select **Confirm review and restore** at the bottom, then confirm **Restore Rules**. The extension uses the saved rule definitions, checks for equivalent live rules, and verifies attachments before reopening ingress. The report displays a completion message after successful recovery, and the Explorer action returns to **Remove Internet-Wide Ingress…**.

If the restoration preview offers **Confirm review and close recovery**, review the listed controls and confirm **Close Recovery**. This closes the recovery record when there are no rules left to restore and no blocked controls.

VS Code stores the JSON in the extension's local global storage, separately for each tenancy. The operation and its recovery state survive a VS Code or machine restart on the same extension host. Completed recovery files are archived alongside the active file. The preview shows the full path.

If removal or restoration stops partway through, choose **Review Partial Ingress Removal…** after reconnecting. The extension compares any interrupted request with live OCI state and previews the rules it can verify were removed. If changed attachments or conflicting live rules prevent safe recovery, consult the saved JSON and **View → Output → Cloud Surface Scanner** for the affected control.

The bulk workflow covers internet-wide ingress rules on NSGs and security lists. Use **Scan → OCI Services** to review other exposure paths, including service endpoints and public addresses.

### Remove selected IPv4 rules

1. Choose **Scan → Ingress Rules** and review the internet-wide IPv4 rules and their attachments.
2. Select the rules to remove and choose **Save List**.
3. Choose **Remove Rules** in the review page. The extension checks the saved rules and their attachments against live OCI before asking you to confirm.

Removing rules can interrupt traffic that depends on them. To share a saved list or open one from disk, use **Policy files → Export Saved Removal List…** or **Policy files → Remove Rules From File…**.

### Replace public access with approved sources

1. Choose **Policy files → Generate Policy Draft**. Edit the JSON to specify the workloads, required TCP or UDP ports, approved source CIDRs, and TCP connectivity checks. Review every workload that shares an affected network security group or security list.
2. Choose **Policy files → Use Approved Policy**. Review the proposed changes and affected resources before choosing **Apply Changes**.

## Reopen remediation results

Results open in VS Code after a removal or replacement run. Choose **Reports → Show Remediation** to reopen the latest result and **Save as HTML** to export it.
