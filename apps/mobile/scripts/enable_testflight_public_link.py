#!/usr/bin/env python3
import base64
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request


def make_jwt(key_id: str, issuer_id: str, key_path: str) -> str:
    b64u = lambda b: base64.urlsafe_b64encode(b).rstrip(b"=").decode()
    hdr = b64u(json.dumps({"alg": "ES256", "kid": key_id, "typ": "JWT"}, separators=(",", ":")).encode())
    now = int(time.time())
    pld = b64u(json.dumps({"iss": issuer_id, "iat": now, "exp": now + 900, "aud": "appstoreconnect-v1"}, separators=(",", ":")).encode())
    der = subprocess.check_output(["openssl", "dgst", "-sha256", "-sign", key_path], input=f"{hdr}.{pld}".encode())
    i = 2 + (der[1] & 0x7F if der[1] & 0x80 else 0)
    rlen = der[i + 1]
    r = der[i + 2 : i + 2 + rlen]
    i += 2 + rlen
    slen = der[i + 1]
    s = der[i + 2 : i + 2 + slen]
    sig = r[-32:].rjust(32, b"\x00") + s[-32:].rjust(32, b"\x00")
    return f"{hdr}.{pld}.{b64u(sig)}"


def asc_call(tok: str, method: str, path: str, body=None):
    data = json.dumps(body).encode() if body is not None else None
    headers = {"Authorization": f"Bearer {tok}"}
    if data:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(f"https://api.appstoreconnect.apple.com{path}", data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            raw = resp.read().decode()
            return resp.status, (json.loads(raw) if raw else {})
    except urllib.error.HTTPError as e:
        raw = e.read().decode()
        try:
            return e.code, json.loads(raw)
        except Exception:
            return e.code, {"raw": raw[:400]}


def main() -> int:
    bundle_id = os.environ.get("IOS_BUNDLE_ID", "dev.islee.gild")
    group_name = os.environ.get("TF_PUBLIC_GROUP_NAME", "External Public Beta")
    tok = make_jwt(os.environ["ASC_KEY_ID"], os.environ["ASC_ISSUER_ID"], os.environ["ASC_KEY_PATH"])

    st, apps = asc_call(tok, "GET", f"/v1/apps?filter[bundleId]={bundle_id}")
    data = apps.get("data") or []
    if st != 200 or not data:
        print(json.dumps({"ok": False, "error": "app_not_found_in_asc", "bundleId": bundle_id, "status": st}))
        return 2
    app_id = data[0]["id"]

    _, groups = asc_call(tok, "GET", f"/v1/apps/{app_id}/betaGroups?limit=50")
    ext_group = next((g for g in (groups.get("data") or []) if not g.get("attributes", {}).get("isInternalGroup")), None)

    if not ext_group:
        st, created = asc_call(tok, "POST", "/v1/betaGroups", {
            "data": {
                "type": "betaGroups",
                "attributes": {
                    "name": group_name,
                    "publicLinkEnabled": True,
                    "publicLinkLimitEnabled": False,
                    "feedbackEnabled": True,
                },
                "relationships": {"app": {"data": {"type": "apps", "id": app_id}}},
            }
        })
        if st not in (200, 201):
            print(json.dumps({"ok": False, "error": "create_group_failed", "status": st, "detail": created}))
            return 1
        ext_group = created["data"]
    elif not ext_group.get("attributes", {}).get("publicLinkEnabled"):
        st, patched = asc_call(tok, "PATCH", f"/v1/betaGroups/{ext_group['id']}", {
            "data": {
                "type": "betaGroups",
                "id": ext_group["id"],
                "attributes": {"publicLinkEnabled": True, "publicLinkLimitEnabled": False},
            }
        })
        if st == 200 and patched.get("data"):
            ext_group = patched["data"]

    _, builds = asc_call(tok, "GET", f"/v1/builds?filter[app]={app_id}&sort=-uploadedDate&limit=5")
    valid_build = next((b for b in (builds.get("data") or []) if b.get("attributes", {}).get("processingState") == "VALID"), None)
    attached = False
    review_state = "no_valid_build"
    if valid_build:
        bid = valid_build["id"]
        st_add, _ = asc_call(tok, "POST", f"/v1/betaGroups/{ext_group['id']}/relationships/builds", {
            "data": [{"type": "builds", "id": bid}]
        })
        attached = st_add in (200, 204)
        st_rev, rev = asc_call(tok, "POST", "/v1/betaAppReviewSubmissions", {
            "data": {"type": "betaAppReviewSubmissions", "relationships": {"build": {"data": {"type": "builds", "id": bid}}}}
        })
        review_state = rev.get("data", {}).get("attributes", {}).get("betaReviewState", f"http_{st_rev}")
        _, refreshed = asc_call(tok, "GET", f"/v1/betaGroups/{ext_group['id']}")
        if refreshed.get("data"):
            ext_group = refreshed["data"]

    attrs = ext_group.get("attributes", {})
    print(json.dumps({
        "ok": True,
        "appId": app_id,
        "bundleId": bundle_id,
        "groupId": ext_group["id"],
        "groupName": attrs.get("name"),
        "publicLinkEnabled": attrs.get("publicLinkEnabled"),
        "publicLink": attrs.get("publicLink"),
        "buildAttached": attached,
        "latestBuild": valid_build.get("attributes", {}).get("version") if valid_build else None,
        "betaReviewState": review_state,
    }, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
