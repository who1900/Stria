"""Mainnet-only service directories used by the bulk address catalog."""

import gzip
import json
import re
from urllib.parse import urlencode, urlsplit
from urllib.request import Request, urlopen

NETWORKS = ("solana", "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp")
KEY = r"[1-9A-HJ-NP-Za-km-z]{32,44}"


def import_services(source, add):
    for name, host in [
        ("PayAI", "facilitator.payai.network"),
        ("Ultravioleta DAO", "facilitator.ultravioletadao.xyz"),
    ]:
        idx, body = source(f"https://{host}/supported")
        for kind in json.loads(body)["kinds"]:
            key = (kind.get("extra") or {}).get("feePayer")
            if kind["network"] in NETWORKS and key:
                add(idx, key, name + " x402", "facilitator")

    packages = [
        (
            "@tiplink/api@0.3.1/dist/escrow/constants.js",
            "TipLink",
            "payment",
            r'exports\.(ESCROW_PROGRAM_ID|TREASURY_PUBLIC_KEY) = new web3_js_1.PublicKey\("('
            + KEY
            + r')"',
        ),
        (
            "@mean-dao/money-streaming@1.8.0/lib/constants.js",
            "Mean",
            "payment",
            r'"(MSP_PROGRAM)", \{[^}]*?PublicKey\(\'(' + KEY + r")'",
        ),
        (
            "@zebec-protocol/stream@1.8.0/src/config/constants.ts",
            "Zebec",
            "payment",
            r"(ZEBEC_PROGRAM_ID) = new PublicKey\('(" + KEY + r")'",
        ),
        (
            "@mayanfinance/swap-sdk@16.0.0/dist/index.js",
            "Mayan",
            "bridge",
            r'"((?:MAYAN|AUCTION|MCTP|FAST_MCTP|SWIFT|SWIFT_V2|FEE_MANAGER)_PROGRAM_ID)": "('
            + KEY
            + r')"',
        ),
        (
            "@mayanfinance/swap-sdk@16.0.0/dist/index.js",
            "Circle",
            "bridge",
            r'"(CCTPV?2?_(?:CORE|TOKEN)_PROGRAM_ID)": "(' + KEY + r')"',
        ),
        (
            "@tensor-hq/tensor-common@8.3.2/dist/esm/tensor/constants.js",
            "Tensor",
            "marketplace",
            r"const ((?:TSWAP|TLIST|TBID|TCOMP|TPAIR)_PROGRAM_ID) = new PublicKey\('("
            + KEY
            + r")'",
        ),
        (
            "@tensor-hq/tensor-common@8.3.2/dist/esm/programs/hadeswap/constants.js",
            "Hadeswap",
            "marketplace",
            r"const (HADESWAP_ADDR) = new PublicKey\('(" + KEY + r")'",
        ),
    ]
    documents = {}
    for path, name, category, pattern in packages:
        if path not in documents:
            documents[path] = source("https://unpkg.com/" + path)
        idx, body = documents[path]
        matches = re.findall(pattern, body)
        if not matches:
            raise ValueError(f"No {name} deployment in {path}")
        for field, address in matches:
            add(idx, address, name + " " + field.replace("_", " ").lower(), category)

    idx, body = source(
        "https://gist.githubusercontent.com/tribixbite/9a7f0a45e41c2f9cf64428f900a25c5b/raw/35cb2e3604ff685ebd4712283c16d07258ee5f7d"
    )
    for addr, label in json.loads(body)["program"].items():
        if not isinstance(label, str):
            continue
        if "marketplace" in label.lower():
            add(idx, addr, label, "marketplace")
        elif "bridge" in label.lower():
            add(idx, addr, label, "bridge")

    idx, body = source("https://registry.saber.so/data/pools-info.mainnet.json")
    for pool in json.loads(body)["pools"]:
        swap = pool["swap"]
        if not swap["state"]["isInitialized"]:
            continue
        name = "Saber " + pool["name"]
        add(idx, swap["config"]["swapAccount"], name + " pool", "pool")
        add(idx, swap["config"]["authority"], name + " pool authority", "pool")
        for token in ("tokenA", "tokenB"):
            add(
                idx,
                swap["state"][token]["reserve"],
                name + " reserve " + token[-1],
                "pool",
            )

    # A published payTo is a merchant's advertised destination, never proof of wallet ownership.
    seen = set()
    for network in NETWORKS:
        offset = 0
        end = None
        while end is None or offset < end:
            url = "https://facilitator.payai.network/discovery/resources?" + urlencode(
                {"network": network, "limit": 500, "offset": offset}
            )
            with urlopen(
                Request(url, headers={"Accept-Encoding": "gzip"}), timeout=60
            ) as r:
                raw = r.read()
                if r.headers.get("Content-Encoding") == "gzip":
                    raw = gzip.decompress(raw)
            page = json.loads(raw)
            if end is None:
                end = page["pagination"]["total"]
            entries = []
            for item in page["items"]:
                host = urlsplit(item.get("resource") or "").hostname
                if not host:
                    continue
                for offer in item.get("accepts", []):
                    address = offer.get("payTo")
                    pair = (host, address)
                    if (
                        offer.get("network") in NETWORKS
                        and isinstance(address, str)
                        and re.fullmatch(KEY, address)
                        and pair not in seen
                    ):
                        seen.add(pair)
                        entries.append(pair)
            if entries:
                idx, _ = source(url, raw)
                for host, address in entries:
                    add(idx, address, host, "merchant")
            if not page["items"]:
                break
            offset += len(page["items"])
    if not seen:
        raise ValueError("No Solana mainnet payTo entries in the discovery feed")
