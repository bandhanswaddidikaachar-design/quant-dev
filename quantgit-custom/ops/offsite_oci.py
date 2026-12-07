"""QuantGit off-VM backup: OCI side, run on the laptop with profile [oci-key].

Never prints PAR URLs, keys or OCIDs. Subcommands:
  provision            buckets (private, Standard, quant-mail), read-only IAM check,
                       lifecycle (only if the service policy exists), PARs -> .secrets
  list [bucket]        object names and sizes
  delete NAME...       delete objects from quantgit-backups (only works before retention)
  drill NAME           download NAME + NAME.hmac, verify HMAC, decrypt, zip test, sha256
  retention            add the 7-day unlocked retention rule to quantgit-backups
  status               print bucket settings, rules and PAR names/expiry
"""
import datetime as dt
import hashlib
import hmac
import io
import os
import re
import sys
import zipfile

import oci

SECRETS = r"C:\antigravity\quant-os\.secrets"
PAR_FILE = os.path.join(SECRETS, "quantgit-backup-par.txt")
KEY_FILE = os.path.join(SECRETS, "quantgit-backup-keys.txt")
BK = "quantgit-backups"
ST = "quantgit-backups-status"
REGION_SVC = "objectstorage-ap-mumbai-1"

cfg = oci.config.from_file(profile_name="oci-key")
osc = oci.object_storage.ObjectStorageClient(cfg)
idc = oci.identity.IdentityClient(cfg)
NS = osc.get_namespace().data
M = oci.object_storage.models


def compartment_id():
    comps = oci.pagination.list_call_get_all_results(
        idc.list_compartments, cfg["tenancy"], compartment_id_in_subtree=True,
        access_level="ANY", lifecycle_state="ACTIVE").data
    hits = [c for c in comps if c.name == "quant-mail"]
    if len(hits) != 1:
        sys.exit(f"expected 1 quant-mail compartment, found {len(hits)}")
    return hits[0].id, comps


def ensure_bucket(name, comp):
    try:
        b = osc.get_bucket(NS, name).data
        print(f"bucket {name}: exists")
    except oci.exceptions.ServiceError as e:
        if e.status != 404:
            raise
        b = osc.create_bucket(NS, M.CreateBucketDetails(
            name=name, compartment_id=comp, public_access_type="NoPublicAccess",
            storage_tier="Standard", versioning="Disabled")).data
        print(f"bucket {name}: created")
    ok = (b.compartment_id == comp and b.public_access_type == "NoPublicAccess"
          and b.storage_tier == "Standard")
    print(f"  in quant-mail={b.compartment_id == comp} access={b.public_access_type} "
          f"tier={b.storage_tier} versioning={b.versioning}")
    if not ok:
        sys.exit(f"bucket {name} settings wrong; stop")


def service_policy_count(comps):
    ids = [cfg["tenancy"]] + [c.id for c in comps]
    n = 0
    for cid in ids:
        for p in oci.pagination.list_call_get_all_results(idc.list_policies, cid).data:
            for s in p.statements:
                low = s.lower()
                if "allow service" in low and REGION_SVC in low:
                    n += 1
    return n


HOST = "https://objectstorage.ap-mumbai-1.oraclecloud.com"  # SDK endpoint is a template


def par_url(p):
    url = HOST + p.access_uri
    if not re.fullmatch(r"https://objectstorage\.ap-mumbai-1\.oraclecloud\.com/p/[A-Za-z0-9:/._~%+=-]+", url):
        sys.exit("PAR URL has an unexpected shape; stop (not printed)")
    return url


def provision():
    comp, comps = compartment_id()
    ensure_bucket(BK, comp)
    ensure_bucket(ST, comp)
    n = service_policy_count(comps)
    print(f"IAM: object storage service policy statements found: {n} (read-only check)")
    if n:
        osc.put_object_lifecycle_policy(NS, BK, M.PutObjectLifecyclePolicyDetails(items=[
            M.ObjectLifecycleRule(name="delete-after-30d", action="DELETE", time_amount=30,
                                  time_unit="DAYS", is_enabled=True, target="objects")]))
        print("lifecycle: delete-after-30d applied")
    else:
        print("lifecycle: SKIPPED, pending owner IAM approval")
    if os.path.exists(PAR_FILE):
        print("PARs: secrets file exists, not recreating")
        return
    exp = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(days=365)).replace(microsecond=0)
    w = osc.create_preauthenticated_request(NS, BK, M.CreatePreauthenticatedRequestDetails(
        name="quantgit-offsite-write", access_type="AnyObjectWrite", time_expires=exp,
        bucket_listing_action="Deny")).data
    sw = osc.create_preauthenticated_request(NS, ST, M.CreatePreauthenticatedRequestDetails(
        name="quantgit-status-write", access_type="ObjectWrite", object_name="latest.txt",
        time_expires=exp)).data
    sr = osc.create_preauthenticated_request(NS, ST, M.CreatePreauthenticatedRequestDetails(
        name="quantgit-status-read", access_type="ObjectRead", object_name="latest.txt",
        time_expires=exp)).data
    wu = par_url(w)
    if not wu.endswith("/o/"):
        sys.exit("write PAR does not end in /o/; stop")
    lines = [
        "# QuantGit off-VM backup PARs. Secret. Copy of /etc/quantgit/offsite.env on the VM.",
        f"# created {dt.datetime.now(dt.timezone.utc):%Y-%m-%dT%H:%M:%SZ}, expires {exp:%Y-%m-%dT%H:%M:%SZ}",
        f"# par ids: write={w.id} status_write={sw.id} status_read={sr.id}",
        f"WRITE_PAR='{wu}'",
        f"STATUS_WRITE_PAR='{par_url(sw)}'",
        f"STATUS_READ_PAR='{par_url(sr)}'",
        f"PAR_EXPIRES_EPOCH={int(exp.timestamp())}",
    ]
    with open(PAR_FILE, "w", newline="\n") as f:
        f.write("\n".join(lines) + "\n")
    print(f"PARs: 3 created (AnyObjectWrite+listing Deny on {BK}; ObjectWrite and ObjectRead "
          f"on {ST}/latest.txt), expire {exp:%Y-%m-%d}, saved to .secrets")


def keys():
    vals = {}
    for line in open(KEY_FILE):
        if "=" in line and not line.startswith("#"):
            k, v = line.strip().split("=", 1)
            vals[k] = v
    return vals["OFFSITE_KEY"], bytes.fromhex(vals["OFFSITE_MAC_KEY"])


def openssl_decrypt(data, password):
    from cryptography.hazmat.primitives import hashes, padding
    from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
    from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC
    if data[:8] != b"Salted__":
        sys.exit("not an OpenSSL salted file")
    d = PBKDF2HMAC(hashes.SHA256(), 48, data[8:16], 200000).derive(password.encode())
    dec = Cipher(algorithms.AES(d[:32]), modes.CBC(d[32:])).decryptor()
    padded = dec.update(data[16:]) + dec.finalize()
    un = padding.PKCS7(128).unpadder()
    return un.update(padded) + un.finalize()


def drill(name):
    enc_key, mac_key = keys()
    data = osc.get_object(NS, BK, name).data.content
    tag = osc.get_object(NS, BK, name + ".hmac").data.content.decode().strip()
    h = hmac.new(mac_key, (name + "\n").encode(), hashlib.sha256)
    h.update(data)
    if not hmac.compare_digest(h.hexdigest(), tag):
        sys.exit(f"DRILL FAIL: HMAC mismatch for {name}")
    print(f"drill: downloaded {len(data)} bytes, HMAC ok")
    plain = openssl_decrypt(data, enc_key)
    print(f"drill: decrypted {len(plain)} bytes, sha256={hashlib.sha256(plain).hexdigest()}")
    if name.endswith(".zip.enc"):
        z = zipfile.ZipFile(io.BytesIO(plain))
        bad = z.testzip()
        names = z.namelist()
        print(f"drill: zip entries={len(names)} testzip={'ok' if bad is None else 'BAD ' + bad} "
              f"gitea-db.sql={'gitea-db.sql' in names} app.ini={'app.ini' in names}")
        if bad is not None or "gitea-db.sql" not in names:
            sys.exit("DRILL FAIL: zip check")
    del plain


def list_objects(bucket):
    r = oci.pagination.list_call_get_all_results(osc.list_objects, NS, bucket, fields="name,size")
    for o in r.data.objects:
        print(f"{o.name}\t{o.size}")
    print(f"{len(r.data.objects)} objects in {bucket}")


def status():
    for b in (BK, ST):
        d = osc.get_bucket(NS, b, fields=["approximateSize", "approximateCount"]).data
        print(f"{b}: access={d.public_access_type} tier={d.storage_tier} "
              f"objects~{d.approximate_count} bytes~{d.approximate_size}")
        for r in osc.list_retention_rules(NS, b).data.items:
            print(f"  retention: {r.display_name} {r.duration.time_amount} {r.duration.time_unit} "
                  f"locked={r.time_rule_locked is not None}")
        try:
            lp = osc.get_object_lifecycle_policy(NS, b).data
            for it in lp.items:
                print(f"  lifecycle: {it.name} {it.action} {it.time_amount} {it.time_unit}")
        except oci.exceptions.ServiceError as e:
            if e.status != 404:
                raise
            print("  lifecycle: none")
        for p in osc.list_preauthenticated_requests(NS, b).data:
            print(f"  par: {p.name} {p.access_type} object={p.object_name} "
                  f"expires={p.time_expires:%Y-%m-%d}")


def retention():
    for r in osc.list_retention_rules(NS, BK).data.items:
        print(f"retention already present: {r.display_name}")
        return
    r = osc.create_retention_rule(NS, BK, M.CreateRetentionRuleDetails(
        display_name="quantgit-7d", duration=M.Duration(time_amount=7, time_unit="DAYS"))).data
    print(f"retention: {r.display_name} {r.duration.time_amount} {r.duration.time_unit} "
          f"locked={r.time_rule_locked is not None}")


if __name__ == "__main__":
    cmd = sys.argv[1]
    if cmd == "provision":
        provision()
    elif cmd == "list":
        list_objects(sys.argv[2] if len(sys.argv) > 2 else BK)
    elif cmd == "delete":
        for n in sys.argv[2:]:
            osc.delete_object(NS, BK, n)
            print(f"deleted {n}")
    elif cmd == "drill":
        drill(sys.argv[2])
    elif cmd == "retention":
        retention()
    elif cmd == "status":
        status()
    else:
        sys.exit(__doc__)
