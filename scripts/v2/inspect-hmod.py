"""Run the pinned Registry scanner in a separate process with bounded resources."""
import json
import resource
import sys
import zipfile
from pathlib import Path

registry, validator, package, icon = sys.argv[1:]
resource.setrlimit(resource.RLIMIT_CPU, (60, 60))
resource.setrlimit(resource.RLIMIT_FSIZE, (80 << 20, 80 << 20))
resource.setrlimit(resource.RLIMIT_NOFILE, (64, 64))
if sys.platform != "darwin":
    resource.setrlimit(resource.RLIMIT_AS, (768 << 20, 768 << 20))
sys.path.insert(0, str(Path(registry) / "scripts"))
from nclr_registry.common import RegistryError
from nclr_registry.package import inspect_package

try:
    result = inspect_package(Path(package), Path(validator))
    with zipfile.ZipFile(package) as archive:
        if "icon.png" in archive.namelist():
            Path(icon).write_bytes(archive.read("icon.png"))
    print(json.dumps({"ok": True, "metadata": result}, ensure_ascii=False))
except RegistryError as error:
    print(json.dumps({"ok": False, "reason": " ".join(str(error).split())[:300]}))
