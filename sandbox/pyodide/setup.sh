#!/usr/bin/env bash
# Prepares the Python sandbox once, and again after a change to the package lists.
# Runs never reach the network: everything they can import is fetched here.
set -euo pipefail
cd "$(dirname "$0")"

# 1. Pyodide itself, pinned in package.json.
npm ci --no-audit --no-fund

# 2. Pyodide's own packages (built for WebAssembly), into its package cache in node_modules/pyodide.
deno run --no-prompt --allow-read=. --allow-write=node_modules/pyodide --allow-net=cdn.jsdelivr.net prefetch.ts

# 3. Pure-Python packages that Pyodide does not ship, unpacked into vendor/ (read-only at run time).
rm -rf vendor
uv pip install --quiet --target vendor --no-deps --python-version 3.14 --only-binary=:all: \
	openpyxl==3.1.5 et-xmlfile==2.0.0 seaborn==0.13.2 dill==0.4.0 tabulate==0.9.0 python-docx==1.2.0

# 4. Pack pure-.py vendor packages into vendor/vendor.zip so runner.ts loads them in one read via zipimport.
# Packages with non-.py data files (such as python-docx's templates) stay unpacked under vendor/ for lazy copy.
python3 - <<'PY'
import os, zipfile

vendor = "vendor"
skip_roots = {"bin", "__pycache__"}
zip_path = os.path.join(vendor, "vendor.zip")
packed = []

with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_STORED) as zf:
    for entry in sorted(os.listdir(vendor)):
        if entry in skip_roots or entry.startswith(".") or entry.endswith(".dist-info") or entry == "vendor.zip":
            continue
        full = os.path.join(vendor, entry)
        if os.path.isfile(full) and entry.endswith(".py"):
            zf.write(full, entry)
            packed.append(entry[:-3])
        elif os.path.isdir(full):
            files = []
            pure_py = True
            for root, dirs, names in os.walk(full):
                dirs[:] = sorted(d for d in dirs if d != "__pycache__" and d != "tests")
                for name in sorted(names):
                    path = os.path.join(root, name)
                    if not name.endswith(".py"):
                        pure_py = False
                        break
                    files.append((path, os.path.relpath(path, vendor)))
                if not pure_py:
                    break
            if pure_py:
                for path, arcname in files:
                    zf.write(path, arcname)
                packed.append(entry)

print(f"Packed {len(packed)} vendor package(s) into {zip_path}: {', '.join(packed)}")
PY
echo "Python sandbox ready."
