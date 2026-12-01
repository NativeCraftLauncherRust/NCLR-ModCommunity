"""Read, inspect and report a private submission from a bound GitHub-hosted validation run."""

import argparse
import json
import os
import re
import sys
import time
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

MAX_PACKAGE = 32 << 20
MAX_REPORT = 192 << 10
AUDIENCE = "nclr-mod-submission-validation"


class ValidationError(Exception):
    pass


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def https_url(value):
    url = urlsplit(value)
    if (url.scheme != "https" or not url.hostname or url.username or url.password or url.port
            or url.fragment or re.search(r"[\\\s\x00-\x1f\x7f]", value)):
        raise ValidationError("validation endpoints must use HTTPS")
    return url


def checked_response(url, *, token, method="GET", data=None, accept="application/json"):
    headers = {"Authorization": "Bearer " + token, "Accept": accept, "Accept-Encoding": "identity"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    return build_opener(NoRedirect()).open(Request(url, data=data, headers=headers, method=method), timeout=12)


def oidc_token():
    url = os.environ["ACTIONS_ID_TOKEN_REQUEST_URL"]
    host = https_url(url).hostname
    if not host or not host.endswith(".actions.githubusercontent.com"):
        raise ValidationError("unexpected GitHub Actions OIDC endpoint")
    query = ("&" if "?" in url else "?") + urlencode({"audience": AUDIENCE})
    with checked_response(url + query, token=os.environ["ACTIONS_ID_TOKEN_REQUEST_TOKEN"]) as response:
        if response.status != 200:
            raise ValidationError("GitHub did not issue an OIDC token")
        result = response.read(16385)
    if len(result) > 16384:
        raise ValidationError("OIDC response exceeds its size limit")
    token = json.loads(result)["value"]
    if not isinstance(token, str) or not token or len(token) > 8185 or not re.fullmatch(r"[A-Za-z0-9_.-]+", token):
        raise ValidationError("invalid GitHub Actions OIDC token")
    return token


def worker_path(operation):
    origin = https_url(os.environ["VALIDATION_ORIGIN"])
    if origin.path not in ("", "/") or origin.query or origin.netloc != origin.hostname:
        raise ValidationError("configure VALIDATION_ORIGIN as the HTTPS site origin")
    submission = os.environ["VALIDATION_SUBMISSION_ID"]
    validation = os.environ["VALIDATION_ATTEMPT_ID"]
    if (not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,95}", submission)
            or not re.fullmatch(r"[0-9a-f]{32,64}", validation)):
        raise ValidationError("invalid submission or attempt identity")
    return f"https://{origin.hostname}/api/internal/submission-validation/{submission}/{validation}/{operation}"


def download(destination):
    url = worker_path("package")
    token = oidc_token()
    for attempt in range(5):
        try:
            response = checked_response(url, token=token, accept="application/octet-stream, application/zip")
            break
        except HTTPError as error:
            with error:
                # The dispatch can start while the Worker is still recording the returned run ID.
                if error.code not in (409, 429, 502, 503, 504) or attempt == 4:
                    raise
            time.sleep(min(2 ** attempt, 6))
    with response, destination.open("xb") as output:
        length = response.headers.get("Content-Length")
        mime = response.headers.get_content_type()
        if response.status != 200 or mime not in ("application/octet-stream", "application/zip", "application/x-hmod") or (
            response.headers.get("Content-Encoding", "identity").lower() != "identity"
        ) or (length is not None and (not length.isdecimal() or not 22 <= int(length) <= MAX_PACKAGE)):
            raise ValidationError("the private package response is invalid")
        count = 0
        end = time.monotonic() + 30
        while chunk := response.read(64 << 10):
            count += len(chunk)
            if count > MAX_PACKAGE or time.monotonic() > end:
                raise ValidationError("the package exceeded its download limits")
            output.write(chunk)
        if count < 22 or (length is not None and count != int(length)):
            raise ValidationError("the package download was incomplete")


def scan(package, registry, dependencies):
    sys.path[:0] = [str(registry / "scripts"), str(dependencies)]
    from nclr_registry.common import RegistryError
    from nclr_registry.package import inspect_package

    try:
        inspected = inspect_package(package, registry / "tools" / "validator" / "nclr-registry-validator")
        if inspected["capabilities"] != ["registries"]:
            raise RegistryError("Registry v1 requires the Horizon registries capability declaration")
    except RegistryError as error:
        reason = " ".join(str(error).split())[:300]
        return {"ok": False, "reason": reason or "The package failed static validation."}

    manifest = {key: inspected[key] for key in ("name", "version", "description", "authors", "license", "capabilities", "dependencies", "conflicts")}
    wasm = dict(inspected["wasm"])
    manifest.update({"id": inspected["internalId"], "api": inspected["apiVersion"], "side": wasm.pop("side"), "wasm": wasm})
    return {"ok": True, **inspected["file"], "manifest": manifest}


def report(source):
    with source.open("rb") as prepared:
        body = prepared.read(MAX_REPORT + 1)
    if not body or len(body) > MAX_REPORT:
        raise ValidationError("the static validation report is invalid")
    destination = worker_path("result")
    token = oidc_token()
    for attempt in range(4):
        try:
            with checked_response(destination, token=token, method="POST", data=body) as response:
                if response.status not in (200, 201, 202, 204):
                    raise ValidationError("the Worker did not accept the validation result")
                return
        except HTTPError as error:
            with error:
                if error.code not in (429, 502, 503, 504) or attempt == 3:
                    raise
            time.sleep(2 ** attempt)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    subcommands = parser.add_subparsers(dest="operation", required=True)
    subcommands.add_parser("download").add_argument("destination", type=Path)
    subcommands.add_parser("report").add_argument("source", type=Path)
    runner = subcommands.add_parser("scan")
    runner.add_argument("package", type=Path)
    runner.add_argument("registry", type=Path)
    runner.add_argument("dependencies", type=Path)
    args = parser.parse_args()
    try:
        if args.operation == "download":
            download(args.destination)
        elif args.operation == "report":
            report(args.source)
        else:
            print(json.dumps(scan(args.package, args.registry, args.dependencies), ensure_ascii=False, separators=(",", ":")))
    except HTTPError as error:
        print(f"Validation transfer returned HTTP {error.code}.", file=sys.stderr)
        return 1
    except (ValidationError, OSError, ValueError, KeyError):
        print("The requested validation step could not be completed.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
