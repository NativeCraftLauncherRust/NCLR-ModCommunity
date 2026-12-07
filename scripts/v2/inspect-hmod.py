"""Run the pinned Registry scanner in a separate process with bounded resources."""
import json
import resource
import sys
import zipfile
from pathlib import Path

registry, validator, package, icon, max_package_bytes = sys.argv[1:]
resource.setrlimit(resource.RLIMIT_CPU, (60, 60))
resource.setrlimit(resource.RLIMIT_FSIZE, (80 << 20, 80 << 20))
resource.setrlimit(resource.RLIMIT_NOFILE, (64, 64))
if sys.platform != "darwin":
    resource.setrlimit(resource.RLIMIT_AS, (768 << 20, 768 << 20))
sys.path.insert(0, str(Path(registry) / "scripts"))
from nclr_registry.common import RegistryError
from nclr_registry import package as registry_package

# The pinned scanner defines its archive limit at module scope.
registry_package.MAX_PACKAGE_SIZE = int(max_package_bytes)

try:
    result = registry_package.inspect_package(Path(package), Path(validator))
    with zipfile.ZipFile(package) as archive:
        names = set(archive.namelist())
        candidates = ["icon.png", f"assets/{result['internalId']}/icon.png",
                      f"assets/{result['internalId']}/logo.png"]
        for name in candidates:
            if name in names:
                Path(icon).write_bytes(archive.read(name))
                break
    print(json.dumps({"ok": True, "metadata": result}, ensure_ascii=False))
except RegistryError as error:
    print(json.dumps({"ok": False, "reason": " ".join(str(error).split())[:300]}))
