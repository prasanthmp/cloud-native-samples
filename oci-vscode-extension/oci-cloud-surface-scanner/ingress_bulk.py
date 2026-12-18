#!/usr/bin/env python3
"""Save, remove, and restore internet-wide OCI ingress rules."""
import argparse
from contextlib import contextmanager
from datetime import datetime, timezone
from hashlib import sha256
import json
import os
from pathlib import Path
import sys
from uuid import uuid4

import oci
from ingress_remediation import (
    API_ERRORS, Inventory, add_nsg, atomic_write, canonical, connect, discovery_scope,
    error_details, live_attachments, preview, remove_nsg,
    rule_spec, signature, snapshot, wide, write_security_list,
)


@contextmanager
def operation_lock(path):
    # The OS releases this lock if the extension host or scanner exits.
    with path.open("a+b") as lock:
        lock.seek(0)
        try:
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            raise ValueError("Another window is managing bulk ingress for this tenancy.") from error
        yield


def timestamp():
    return datetime.now(timezone.utc).isoformat()


def save_json(path, data):
    atomic_write(path, json.dumps(data, indent=2) + "\n", durable=True)


def discover(connection):
    plan = preview(*connection, {}, draft=True, bulk=True)
    if (not plan["regions"] or plan["errors"]
            or any(row.get("attachment_discovery_incomplete") for row in plan["controls"])
            or any(region["subscription"] != "READY" for region in plan["regions"])):
        for error in plan["errors"]:
            print(json.dumps(error), file=sys.stderr)
        raise ValueError("Tenancy discovery is incomplete. Check region readiness and OCI read permissions.")
    controls = {}
    for row in plan["controls"]:
        if "attachments" not in row:
            continue
        rules = row["public_ipv4"] + row["public_ipv6"]
        if rules:
            controls[row["id"]] = {key: row[key] for key in ("name", "kind", "region", "compartment", "attachments")}
            controls[row["id"]]["rules"] = rules
    return controls, plan["compartments"]


def client_for(connection, row):
    _, client_config, signer_options, _, _ = connection
    return oci.core.VirtualNetworkClient(dict(client_config, region=row["region"]),
                                         timeout=(10, 30), **signer_options)


def fingerprint(rules, ids):
    if ids:
        return sorted((rule["id"], canonical(rule)) for rule in rules)
    return sorted(signature(rules).items())


def fingerprint_digest(rules, ids):
    return sha256(json.dumps(fingerprint(rules, ids)).encode()).hexdigest()


def finish_pending(operation, identifier, live, save):
    pending = operation.get("pending")
    if not pending or pending["control"] != identifier:
        return
    observed = fingerprint_digest(live, pending["ids"])
    if observed == pending["after"]:
        if pending["action"] == "remove":
            operation["removed"].setdefault(identifier, []).extend(pending["rules"])
    elif observed != pending["before"]:
        raise ValueError(f"OCI ingress changed during an interrupted request for {identifier}. "
                         "Review its live rules against the saved recovery file.")
    del operation["pending"]
    save()


def change(operation, identifier, action, rules, live, desired, client, etag, save):
    row = operation["controls"][identifier]
    is_nsg = row["kind"] == "NSG"
    ids = is_nsg and action == "remove"
    operation["pending"] = {
        "action": action, "control": identifier, "rules": rules, "ids": ids,
        "before": fingerprint_digest(live, ids), "after": fingerprint_digest(desired, ids),
    }
    save()
    if not is_nsg:
        write_security_list(client, identifier, [rule_spec(rule) for rule in desired], etag)
    elif action == "remove":
        remove_nsg(client, identifier, rules)
    else:
        add_nsg(client, identifier, [dict(rule_spec(rule), direction="INGRESS") for rule in rules])
    actual, etag = snapshot(client, identifier, row["kind"])
    if fingerprint_digest(actual, ids) != operation["pending"]["after"]:
        raise ValueError(f"OCI did not verify the expected ingress change for {identifier}.")
    finish_pending(operation, identifier, actual, save)
    return actual, etag


def missing_rules(wanted, live):
    remaining = signature(live)
    missing = []
    for rule in wanted:
        key = canonical(rule)
        if remaining[key]:
            remaining[key] -= 1
        else:
            missing.append(rule)
    return missing


def remove_all(connection, operation, save):
    controls, compartments = discover(connection)
    if not controls or controls != operation["controls"] or compartments != operation["compartments"]:
        raise ValueError("Public ingress or attachments changed after review. Generate a fresh removal file.")
    operation["state"] = "partial"
    save()
    for identifier, row in controls.items():
        client = client_for(connection, row)
        live, etag = snapshot(client, identifier, row["kind"])
        if live_attachments(client, identifier, row["kind"], compartments) != row["attachments"]:
            raise ValueError(f"Attachments changed after review for {identifier}.")
        public = [rule for rule in live if wide(rule) or wide(rule, "::/0")]
        if fingerprint(public, row["kind"] == "NSG") != fingerprint(row["rules"], row["kind"] == "NSG"):
            raise ValueError(f"Public ingress changed after review for {identifier}.")
        size = 25 if row["kind"] == "NSG" else len(public)
        for start in range(0, len(public), size):
            batch = public[start:start + size]
            desired = list(live)
            for rule in batch:
                desired.remove(rule)
            live, etag = change(operation, identifier, "remove", batch, live, desired, client, etag, save)
    operation["state"] = "removed"
    save()


def restore_plan(connection, operation, save):
    config, client_config, _, identity_options, identity = connection
    inventory = Inventory()
    _, compartments = discovery_scope(config, client_config, identity_options, identity, inventory)
    if inventory.errors:
        raise ValueError("OCI compartments could not be verified for restoration.")
    pending = operation.get("pending")
    if pending:
        identifier = pending["control"]
        row = operation["controls"][identifier]
        live, _ = snapshot(client_for(connection, row), identifier, row["kind"])
        finish_pending(operation, identifier, live, save)
    entries = {}
    for identifier, removed in operation["removed"].items():
        if identifier in operation.get("restored_controls", []):
            continue
        row = operation["controls"][identifier]
        try:
            client = client_for(connection, row)
            live, etag = snapshot(client, identifier, row["kind"])
            # Preserve multiplicity without restoring more copies than the operation removed.
            wanted = signature(removed)
            missing = []
            for rule in missing_rules(row["rules"], live):
                key = canonical(rule)
                if wanted[key]:
                    missing.append(rule)
                    wanted[key] -= 1
            if missing and live_attachments(client, identifier, row["kind"], compartments) != row["attachments"]:
                raise ValueError("Attachments changed since removal.")
            entries[identifier] = {"rules": missing, "live": fingerprint_digest(live, row["kind"] == "NSG"),
                                   "etag": etag}
        except (*API_ERRORS, KeyError, ValueError) as error:
            detail = error_details(error)
            entries[identifier] = {"rules": [], "blocked": detail if isinstance(detail, str)
                                   else f'OCI could not verify this control ({detail["code"]}).'}
            print(f"Restore blocked for {identifier}: {detail}", file=sys.stderr)
    return {"entries": entries, "compartments": compartments}


def restore_all(connection, operation, save, approved):
    current = restore_plan(connection, operation, save)
    if current != approved:
        raise ValueError("Ingress changed after review. Generate a fresh restore preview.")
    operation["state"] = "partial"
    save()
    compartments = approved["compartments"]
    for identifier, entry in approved["entries"].items():
        if "blocked" in entry:
            continue
        if entry["rules"]:
            restore_control(connection, operation, save, identifier, entry, compartments)
        operation.setdefault("restored_controls", []).append(identifier)
        save()
    if any("blocked" in entry for entry in approved["entries"].values()):
        return False
    operation["state"] = "restored"
    operation["restored_at"] = timestamp()
    save()
    return True


def restore_control(connection, operation, save, identifier, entry, compartments):
    row = operation["controls"][identifier]
    client = client_for(connection, row)
    live, etag = snapshot(client, identifier, row["kind"])
    if (fingerprint_digest(live, row["kind"] == "NSG") != entry["live"] or etag != entry["etag"]
            or live_attachments(client, identifier, row["kind"], compartments) != row["attachments"]):
        raise ValueError(f"Ingress or attachments changed after review for {identifier}.")
    rules = entry["rules"]
    size = 25 if row["kind"] == "NSG" else len(rules)
    for start in range(0, len(rules), size):
        batch = rules[start:start + size]
        live, etag = change(operation, identifier, "restore", batch, live, live + batch, client, etag, save)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("plan", "remove", "restore-plan", "restore"))
    for name in ("config-file", "profile", "region", "auth", "tenancy", "approval"):
        parser.add_argument(f"--{name}", required=name != "approval")
    parser.add_argument("--storage", type=Path, required=True)
    args = parser.parse_args()
    try:
        connection = connect(args)
        tenancy = connection[0]["tenancy"]
        if tenancy != args.tenancy:
            raise ValueError("The current OCI profile belongs to a different tenancy.")
        directory = args.storage / sha256(tenancy.encode()).hexdigest()
        directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        active = directory / "active.json"
        with operation_lock(directory / "operation.lock"):
            operation = json.loads(active.read_text(encoding="utf-8")) if active.exists() else None
            if operation and (operation["version"] != 1 or operation["tenancy"] != tenancy):
                raise ValueError("The saved bulk ingress file is incompatible with this tenancy.")

            def save():
                save_json(active, operation)

            if args.action == "plan":
                if operation and operation["state"] not in ("planned", "restored"):
                    raise ValueError("Review or restore the active bulk ingress operation first.")
                if operation and operation["state"] == "restored":
                    active.replace(directory / f'{operation["id"]}.json')
                controls, compartments = discover(connection)
                operation = {"version": 1, "id": uuid4().hex, "tenancy": tenancy, "created_at": timestamp(),
                             "state": "planned", "controls": controls, "compartments": compartments, "removed": {}}
                save()
                review = controls
                approval = operation["id"]
            elif args.action == "remove" and operation and operation["state"] == "planned" and args.approval == operation["id"]:
                remove_all(connection, operation, save)
                return 0
            elif args.action == "restore-plan" and operation and operation["state"] in ("removed", "partial"):
                restore = restore_plan(connection, operation, save)
                approval = uuid4().hex
                operation["restore_preview"] = {"id": approval, "plan": restore}
                save()
                review = {identifier: dict(operation["controls"][identifier], rules=entry["rules"],
                                           blocked=entry.get("blocked"))
                          for identifier, entry in restore["entries"].items()}
            elif args.action == "restore" and operation and operation["state"] in ("removed", "partial"):
                approved = operation.get("restore_preview")
                if not approved or approved["id"] != args.approval:
                    raise ValueError("The restore preview expired. Review the current ingress rules again.")
                del operation["restore_preview"]
                if not restore_all(connection, operation, save, approved["plan"]):
                    return 2
                active.replace(directory / f'{operation["id"]}.json')
                return 0
            else:
                raise ValueError("The saved bulk ingress operation changed. Open a fresh preview.")
            save_json(Path("bulk-review.json"), {"approval": approval, "tenancy": tenancy,
                                                "controls": review, "file": str(active)})
        return 0
    except (ValueError, KeyError, OSError, oci.exceptions.ClientError, *API_ERRORS) as error:
        print(f"Bulk ingress: {error_details(error)}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
