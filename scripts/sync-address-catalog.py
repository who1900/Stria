"""Build the offline mainnet address catalog. Python 3.11+, git, no API credentials."""

import csv
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import tomllib
import urllib.request
import tarfile
from datetime import datetime, timezone

OUT = Path(__file__).resolve().parents[1] / "data" / "address-catalog.json.gz"
alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
pattern = re.compile(r"[1-9A-HJ-NP-Za-km-z]{32,44}")
revisions, sources, rows = {}, [], {}
notices = {}


def fetch(url):
    req = urllib.request.Request(url, headers={"User-Agent": "Stria-registry-sync"})
    with urllib.request.urlopen(req, timeout=90) as response:
        return response.read()


def source(url, raw=None):
    print("Reading", url, flush=True)
    if raw is None:
        raw = fetch(url)
    sources.append(
        dict(url=url, sha256=hashlib.sha256(raw).hexdigest(), accepted=0, rejected=0)
    )
    return len(sources) - 1, raw.decode("utf-8-sig")


def github(repo, path):
    if repo not in revisions:
        revisions[repo] = subprocess.check_output(
            ["git", "ls-remote", "https://github.com/" + repo + ".git", "HEAD"],
            text=True,
            timeout=60,
        ).split()[0]
    base = "https://raw.githubusercontent.com/" + repo + "/" + revisions[repo] + "/"
    if repo not in notices:
        try:
            notices[repo] = fetch(base + "LICENSE").decode()
        except urllib.error.HTTPError as error:
            if error.code != 404:
                raise
            notices[repo] = "Source facts only; see upstream repository for terms."
    return source(base + path)


def add(idx, addr, name, category, line=0):
    if (
        not isinstance(addr, str)
        or not pattern.fullmatch(addr)
        or not isinstance(name, str)
        or not name.strip()
    ):
        sources[idx]["rejected"] += 1
        return
    n = 0
    for c in addr:
        n = n * 58 + alphabet.index(c)
    if (n.bit_length() + 7) // 8 + len(addr) - len(addr.lstrip("1")) != 32:
        sources[idx]["rejected"] += 1
        return
    label = " ".join(name.split())[:80]
    rec = [label, category, idx, line]
    records = rows.setdefault(addr, [])
    if rec not in records:
        records.append(rec)
    sources[idx]["accepted"] += 1


# Read every generated program declaration from the versioned Metaplex NFT SDKs.
for module in [
    "mpl-core",
    "mpl-token-metadata",
    "mpl-bubblegum",
    "mpl-candy-machine",
    "mpl-core-candy-machine",
    "mpl-token-auth-rules",
    "mpl-auction-house",
    "mpl-hybrid",
]:
    package = "@metaplex-foundation/" + module
    meta = json.loads(fetch("https://registry.npmjs.org/" + package + "/latest"))
    archive = fetch(meta["dist"]["tarball"])
    with tarfile.open(fileobj=io.BytesIO(archive)) as tar:
        for member in tar:
            if not (
                "/generated/programs/" in member.name
                or member.name.endswith("/generated/index.js")
            ) or not member.name.endswith((".js", ".mjs")):
                continue
            body = tar.extractfile(member).read()
            declarations = re.findall(
                r"(?:exports\.|const )([A-Z_0-9]+)_PROGRAM_ID = ['\"]([1-9A-HJ-NP-Za-km-z]{32,44})['\"]",
                body.decode(),
            )
            if module == "mpl-auction-house":
                declarations.extend(
                    ("Auction House", addr)
                    for addr in re.findall(
                        r"exports\.PROGRAM_ADDRESS = '([^']+)'", body.decode()
                    )
                )
            if not declarations:
                continue
            url = (
                "https://unpkg.com/"
                + package
                + "@"
                + meta["version"]
                + "/"
                + member.name.removeprefix("package/")
            )
            idx, _ = source(url, body)
            for name, addr in declarations:
                add(idx, addr, name.replace("_", " ").title(), "nft")
package = "@wormhole-foundation/sdk-base"
meta = json.loads(fetch("https://registry.npmjs.org/" + package + "/latest"))
with tarfile.open(fileobj=io.BytesIO(fetch(meta["dist"]["tarball"]))) as tar:
    for member in tar:
        if "/constants/contracts/" not in member.name or not member.name.endswith(
            ".js"
        ):
            continue
        body = tar.extractfile(member).read()
        code = body.decode()
        if '"Mainnet"' not in code:
            continue
        mainnet = (
            code.split('"Mainnet"', 1)[1]
            .split('"Testnet"', 1)[0]
            .split('"Devnet"', 1)[0]
        )
        addresses = re.findall(
            r'\[\s*"Solana",\s*"([1-9A-HJ-NP-Za-km-z]{32,44})"', mainnet
        )
        if addresses:
            idx, _ = source(
                "https://unpkg.com/"
                + package
                + "@"
                + meta["version"]
                + "/"
                + member.name.removeprefix("package/"),
                body,
            )
            for addr in addresses:
                add(idx, addr, "Wormhole " + Path(member.name).stem, "bridge")

package = "@streamflow/stream"
meta = json.loads(fetch("https://registry.npmjs.org/" + package + "/latest"))
idx, code = source(
    "https://unpkg.com/" + package + "@" + meta["version"] + "/dist/cjs/index.cjs"
)
for match in re.finditer(
    r'\[common.ICluster.Mainnet\]: "([1-9A-HJ-NP-Za-km-z]{32,44})"', code
):
    role = re.findall(r"var (\w+) = \{", code[: match.start()])[-1]
    add(idx, match[1], "Streamflow " + role.replace("_", " ").lower(), "payment")

rpc = "https://api.mainnet-beta.solana.com"
request = urllib.request.Request(
    rpc,
    data=json.dumps(
        {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "getVoteAccounts",
            "params": [{"commitment": "finalized"}],
        }
    ).encode(),
    headers={"Content-Type": "application/json"},
)
with urllib.request.urlopen(request, timeout=90) as response:
    idx, body = source(rpc, response.read())
votes = json.loads(body)["result"]
for v in votes["current"] + votes["delinquent"]:
    add(idx, v["votePubkey"], "Validator vote account", "staking")
    add(idx, v["nodePubkey"], "Validator identity", "staking")

# Prefer named roles from the publisher, then corroborating community records.
s, t = github("solana-labs/governance-ui", "public/realms/mainnet-beta.json")
for realm in json.loads(t):
    name = realm.get("displayName") or realm["symbol"]
    add(s, realm.get("realmId"), name + " realm", "governance")
    if realm.get("programId"):
        add(s, realm["programId"], "Realm governance program", "governance")
s, t = github("igneous-labs/sanctum-lst-list", "sanctum-lst-list.toml")
for lst in tomllib.loads(t)["sanctum_lst_list"]:
    name = lst["symbol"]
    pool = lst.get("pool", {})
    if pool.get("program") == "ReservePool":
        add(s, lst["mint"], "Wrapped SOL", "token")
    else:
        add(s, lst["mint"], name + " · liquid staking mint", "staking")
    for key, role in [
        ("pool", "stake pool"),
        ("validator_list", "validator list"),
        ("vote_account", "validator vote account"),
    ]:
        if pool.get(key):
            add(s, pool[key], name + " · " + role, "staking")
s, t = source("https://lite-api.jup.ag/swap/v1/program-id-to-label")
for addr, name in json.loads(t).items():
    add(s, addr, name, "dex")
s, t = github(
    "solana-foundation/explorer", "app/providers/accounts/flagged-accounts.tsx"
)
flags = t.split("const FLAGGED_ACCOUNTS:", 1)[1].split("};", 1)[0]
for addr, incident in re.findall(
    r"['\"]?([1-9A-HJ-NP-Za-km-z]{32,44})['\"]?:\s*'([^']+)'", flags
):
    add(s, addr, "Explorer advisory · " + incident, "advisory")
s, t = github("solana-foundation/explorer", "public/verified-programs.json")
for program in json.loads(t):
    add(s, program["address"], program["name"], "program")
repo = "apostleoffinance/Solana-Forensic-Analysis-Tool"
for file, default in [
    ("cex_labels", "cex"),
    ("defi_labels", "defi"),
    ("dapp_labels", "application"),
    ("chadmin", "infrastructure"),
]:
    s, t = github(repo, "data/raw/solana_" + file + ".csv")
    reader = csv.DictReader(io.StringIO(t))
    for r in reader:
        subtype = r["LABEL_SUBTYPE"]
        project = (r["PROJECT_NAME"] or "").strip().lower()
        category = {
            "governance": "governance",
            "staking_contract": "staking",
            "validator": "staking",
            "bridge": "bridge",
            "oracle": "infrastructure",
        }.get(subtype, default)
        if default != "cex" and category == default:
            if project in {
                "helio",
                "tiplink",
                "request finance",
                "streamflow",
                "sphere",
                "solana pay",
            }:
                category = "payment"
            elif project in {
                "metaplex",
                "magic eden",
                "tensor",
                "candy machine",
                "solanart",
                "hyperspace",
            }:
                category = "nft"
        name = r["ADDRESS_NAME"] or project
        if project and project not in name.lower():
            name = project + " · " + name
        add(s, r["ADDRESS"], name, category, reader.line_num)
s, t = github("solana-labs/token-list", "src/tokens/solana.tokenlist.json")
for token in json.loads(t)["tokens"]:
    if token.get("chainId") == 101:
        add(
            s,
            token["address"],
            token.get("symbol", "") + " · " + token.get("name", ""),
            "token",
        )
from service_catalog import import_services

import_services(source, add)

if not sources or any(not v["accepted"] for v in sources):
    raise ValueError("An enabled catalog source produced no valid records")
catalog = {
    "version": 1,
    "checked": datetime.now(timezone.utc).date().isoformat(),
    "sources": sources,
    "licenses": notices,
    "rows": rows,
}
payload = gzip.compress(
    json.dumps(catalog, separators=(",", ":"), ensure_ascii=False).encode(), mtime=0
)
with tempfile.NamedTemporaryFile(dir=OUT.parent, delete=False) as tmp:
    tmp.write(payload)
os.replace(tmp.name, OUT)
print("Unique mainnet addresses:", len(rows), "· compressed bytes:", len(payload))
for cat in sorted({r[1] for refs in rows.values() for r in refs}):
    print(cat, sum(any(r[1] == cat for r in refs) for refs in rows.values()))
for src in sources:
    print(src["accepted"], "accepted,", src["rejected"], "rejected:", src["url"])
