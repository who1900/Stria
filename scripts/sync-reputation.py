"""Refresh mainnet reputation sources as one atomic snapshot (Python 3.11+, Git)."""

import csv
import gzip
import hashlib
import html
from html.parser import HTMLParser
import io
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
from datetime import datetime, timezone
from uuid import UUID
from urllib.request import urlopen
from urllib.parse import urlencode, urlsplit

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "data" / "reputation.json.gz"
CACHE = ROOT / ".stria" / "risk-sources"
ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
CLINKSINK = "https://cloud.google.com/blog/topics/threat-intelligence/solana-cryptocurrency-stolen-clinksink-drainer-campaigns"
ISSUES = "https://github.com/MetaMask/eth-phishing-detect/issues"
GIVEAWAYS = "double-and-nothing/double-and-nothing.github.io"
NPM_REPORT = "https://github.com/chartingshow/crypto-firewall/issues/1284"
AIKIDO = "https://www.aikido.dev/blog/npm-debug-and-chalk-packages-compromised"


class PublicPost(HTMLParser):
    """Read the public archive's message bodies, excluding replies and link previews."""

    def __init__(self):
        super().__init__()
        self.depth = 0
        self.parts = []
        self.posts = {}
        self.current = None
        self.before = None

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if attrs.get("data-post"):
            self.current = int(attrs["data-post"].removeprefix("investigations/"))
        if tag == "a" and "data-before" in attrs and "tme_messages_more" in attrs.get("class", "").split():
            self.before = int(attrs["data-before"])
        if tag == "div" and (self.depth or "tgme_widget_message_text" in attrs.get("class", "").split()):
            self.depth += 1
        if self.depth and tag == "br":
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if self.depth and tag == "div":
            self.depth -= 1
            if not self.depth:
                self.posts[self.current] = "".join(self.parts)
                self.parts.clear()

    def handle_data(self, data):
        if self.depth:
            self.parts.append(data)


def investigation_wallets():
    # Reviewed campaign and role headings. Telegram posts can mix chains,
    # victims and exchange accounts; only the contiguous theft list qualifies.
    cases = {
        187: ("WallStreetBets X phishing", "Theft address"),
        199: ("ACT · compromised X account", "Theft address:"),
        261: ("May 2025 Solana wallet drain", "Theft addresss"),
        296: ("Trust Wallet extension v2.68", "Solana"),
        313: ("Fake Ledger Live · App Store", "Theft addresses"),
    }
    archive = "https://t.me/s/investigations"
    before = None
    posts = {}
    while True:
        parser = PublicPost()
        url = archive + (f"?before={before}" if before else "")
        with urlopen(url, timeout=30) as res:
            parser.feed(res.read().decode())
        parser.close()
        if not parser.posts or (before and parser.before and parser.before >= before):
            raise ValueError("Incomplete investigations archive")
        posts.update(parser.posts)
        before = parser.before
        if not before:
            break
    feeds = {}
    for post, body in posts.items():
        source = f"https://t.me/investigations/{post}"
        lines = [s.strip() for s in body.splitlines()]
        if post in cases:
            campaign, heading = cases[post]
            status = "confirmed"
        else:
            # For unreviewed posts require an explicit Solana wallet drain and
            # an address-only theft section. A forwarded excerpt is not a report.
            if not re.search(r"\b(?:victim|wallets?)\b[^\n]{0,100}\bdrained on Solana\b", lines[0], re.I):
                continue
            headings = [s for s in lines if re.fullmatch(r"Theft address(?:es)?:?", s, re.I)]
            if len(headings) != 1:
                continue
            campaign, heading, status = f"Solana wallet drain · investigation {post}", headings[0], "research"
        if lines.count(heading) != 1:
            raise ValueError("Unexpected investigation post: " + source)
        start = lines.index(heading) + 1
        if post == 296 and "Theft addresses" not in lines[:start]:
            raise ValueError("Missing theft-address section: " + source)
        rows = {}
        for line in lines[start:]:
            if valid(line):
                rows[line] = [dict(status=status, subject="phishing-wallet", campaign=campaign,
                                   publisher="ZachXBT", title=campaign + " · theft recipient",
                                   source=source)]
            elif post == 313 and re.fullmatch(r"bc1[a-z0-9]{20,70}|0x[0-9a-fA-F]{40}|[Tr][a-zA-Z0-9]{25,40}", line):
                continue
            else:
                break
        if not rows and post in cases:
            raise ValueError("Empty theft-wallet section: " + source)
        if rows and post not in cases:
            witnesses = payment_witnesses(rows)
            rows = {a: [dict(rows[a][0], walletWitness=sig)] for a, sig in witnesses.items()}
        if rows:
            feeds[campaign] = wallet_feed(source, rows)
    return feeds


def npm_wallets():
    with urlopen("https://api.github.com/repos/chartingshow/crypto-firewall/issues/1284", timeout=45) as res:
        issue = json.load(res)
    if issue.get("state_reason") in ("duplicate", "not_planned"):
        return wallet_feed(NPM_REPORT, {})
    sections = re.findall(r"^Solana:[ \t]*\r?\n\s*`{3}\s*([^`]+?)`{3}", issue["body"], re.M)
    if len(sections) != 1:
        raise ValueError("Missing or ambiguous Solana section in npm incident")
    with urlopen(AIKIDO, timeout=45) as res:
        blocks = re.findall(r"<pre\b[^>]*>(.*?)</pre>", res.read().decode(), re.S | re.I)
    if not blocks:
        raise ValueError("Missing primary npm incident evidence")
    article = html.unescape(re.sub(r"<[^>]+>", "", "\n".join(blocks)))
    listed = sections[0].split()
    if not listed or not all(valid(a) for a in listed):
        raise ValueError("Malformed Solana wallet list in npm incident")
    rows = {}
    for addr in sorted(set(listed)):
        title = "Chalk / debug npm compromise · replacement payment address"
        refs = [dict(status="reported", publisher="Crypto Firewall", source=NPM_REPORT,
                     title=title, subject="phishing-wallet")]
        if re.search(r"(?<![A-Za-z0-9])" + addr + r"(?![A-Za-z0-9])", article):
            refs.insert(0, dict(status="confirmed", publisher="Aikido Security",
                                source=AIKIDO + "#:~:text=" + addr,
                                title=title, subject="phishing-wallet"))
        rows[addr] = refs
    return wallet_feed(NPM_REPORT, rows)


def wallet_feed(url, rows):
    revision = hashlib.sha256(json.dumps(rows, sort_keys=True).encode()).hexdigest()
    return dict(url=url, revision=revision, rows=rows)


def payment_witnesses(rows):
    return json.loads(subprocess.check_output(
        ["node", "--import", "tsx", "scripts/payment-wallet-witness.ts"],
        cwd=ROOT, input=json.dumps(sorted(rows)).encode(), timeout=360,
    ))


def community_drainers():
    # A domain complaint can also name a victim, mint, program and lookup table.
    # Require both a wallet-role field and an explorer link to that exact key.
    role = re.compile(
        r"^\s*[-*]?\s*\**(operator wallet|drainer wallet|phishing wallet|"
        r"drainer payout wallet)(?: \([^()\n]*\))?\s*:\**\s*`?"
        r"([1-9A-HJ-NP-Za-km-z]{32,44})(?![a-zA-Z0-9])", re.I | re.ASCII
    )
    rows = {}
    page = 1
    seen = set()
    while True:
        params = dict(q='repo:MetaMask/eth-phishing-detect is:issue "solscan.io/account"',
                      sort="created", order="asc", per_page=100, page=page)
        with urlopen("https://api.github.com/search/issues?" + urlencode(params), timeout=45) as res:
            result = json.load(res)
        if result["incomplete_results"] or result["total_count"] > 1000:
            raise ValueError("Incomplete public complaint search")
        for issue in result["items"]:
            seen.add(issue["id"])
            if (not re.match(r"blocklist addition\b", issue["title"], re.I)
                    or not re.search(r"\bsolana\b", issue["title"], re.I)
                    or not re.search(r"drainer|phishing", issue["title"], re.I)
                    or issue.get("state_reason") in ("not_planned", "duplicate")):
                continue
            lines = (issue["body"] or "").splitlines()
            for i, line in enumerate(lines):
                m = role.match(line)
                if not m or not valid(m[2]):
                    continue
                link = r"https://solscan\.io/account/" + m[2] + r"(?![A-Za-z0-9])"
                if re.search(link, "\n".join(lines[i:i + 2])):
                    ref = dict(status="reported", subject="phishing-wallet",
                               title="Reported " + m[1].lower(), publisher="Community report on GitHub",
                               source=issue["html_url"])
                    refs = rows.setdefault(m[2], [])
                    if ref not in refs:
                        refs.append(ref)
        if len(seen) == result["total_count"]:
            return wallet_feed(ISSUES, rows)
        if len(result["items"]) < 100:
            raise ValueError("Incomplete public complaint pagination")
        page += 1


def clinksink_feed():
    with urlopen(CLINKSINK, timeout=45) as response:
        page = response.read().decode("utf-8")

    def plain(fragment):
        return " ".join(html.unescape(re.sub(r"<[^>]+>", " ", fragment)).split())

    tables = [t for t in re.findall(r"<table\b[^>]*>(.*?)</table>", page, re.S | re.I)
              if "Affiliate Solana Addresses" in plain(t)]
    if len(tables) != 1:
        raise ValueError("Missing or ambiguous CLINKSINK affiliate table")
    rows = {}

    def record(address, status, title):
        if not valid(address):
            raise ValueError("Invalid wallet in CLINKSINK evidence")
        rows.setdefault(address, []).append(dict(
            status=status, title=title, publisher="Mandiant",
            subject="phishing-wallet", source=CLINKSINK + "#:~:text=" + address,
        ))

    for i, row in enumerate(re.findall(r"<tr\b[^>]*>(.*?)</tr>", tables[0], re.S | re.I)):
        cells = [plain(c) for c in re.findall(r"<t[dh]\b[^>]*>(.*?)</t[dh]>", row, re.S | re.I)]
        if i == 0:
            if cells != ["Affiliate ID", "Chat ID", "Affiliate Solana Addresses"]:
                raise ValueError("Unexpected CLINKSINK column order")
            continue
        if len(cells) != 3 or not cells[2]:
            raise ValueError("Incomplete CLINKSINK affiliate record")
        for address in cells[2].split():
            record(address, "confirmed", "CLINKSINK affiliate payout wallet")
    if not rows:
        raise ValueError("Empty CLINKSINK affiliate table")

    prose = plain(page)
    for phrase, status, title in [
        ("associated with the DaaS operator", "confirmed", "CLINKSINK operator payout wallet"),
        ("different suspected operator address", "research", "Suspected CLINKSINK operator wallet"),
    ]:
        matches = set(re.findall(re.escape(phrase) + r": ([1-9A-HJ-NP-Za-km-z]+)\.", prose))
        if len(matches) != 1:
            raise ValueError("Unexpected CLINKSINK operator evidence")
        record(matches.pop(), status, title)
    return wallet_feed(CLINKSINK, rows)


def git(*args):
    return subprocess.check_output(["git", *map(str, args)], timeout=300)


def valid(address):
    if not isinstance(address, str) or not re.fullmatch(
        r"[1-9A-HJ-NP-Za-km-z]{32,44}", address
    ):
        return False
    n = 0
    for char in address:
        n = n * 58 + ALPHABET.index(char)
    return (n.bit_length() + 7) // 8 + len(address) - len(address.lstrip("1")) == 32


def ingest(repo, directory, rev):
    rows = {}

    def add(addr, status, title, publisher, source):
        if valid(addr):
            row = dict(status=status, title=title, publisher=publisher, source=source)
            refs = rows.setdefault(addr, [])
            if row not in refs:
                refs.append(row)

    def read(path):
        return git("-C", directory, "show", rev + ":" + path).decode("utf-8-sig")

    def link(path, line):
        return f"https://github.com/{repo}/blob/{rev}/{path}#L{line}"

    if repo == GIVEAWAYS:
        path = "paper/dan_dataset.csv"
        reader = csv.DictReader(io.StringIO(read(path)), skipinitialspace=True)
        for row in reader:
            addr = row["crypto_address"].strip()
            site = urlsplit("//" + row["website"].strip())
            denomination = row["detected_crypto_type"].strip().lower()
            if not valid(addr) or denomination not in ("", "sol", "solana"):
                continue
            if not (denomination or re.search(r"solana|(?:^|[^a-z])sol(?:[^a-z]|$)",
                                              (site.hostname or "") + site.path, re.I)):
                continue
            ref = dict(status="research", publisher="CryptoScamTracker",
                       title="Fake SOL giveaway · payment address on " + (site.hostname or ""),
                       source=link(path, reader.line_num), subject="phishing-wallet")
            rows.setdefault(addr, []).append(ref)
        witnesses = payment_witnesses(rows)
        rows = {addr: [dict(ref, walletWitness=sig) for ref in rows[addr]]
                for addr, sig in witnesses.items()}
    elif repo == "kumar-myself/chainabuse":
        # Each collection writes cumulative checkpoints. Use the latest of every collection.
        paths = (
            git("-C", directory, "ls-tree", "-r", "--name-only", rev)
            .decode()
            .splitlines()
        )
        latest = {}
        for path in paths:
            m = re.fullmatch(r"(chainabuse_data[^/]*)/checkpoint_(\d+)\.json", path)
            if m and int(m[2]) > latest.get(m[1], (0, None))[0]:
                latest[m[1]] = (int(m[2]), path)
        for _, path in sorted(latest.values(), reverse=True):
            for report in json.loads(read(path))["reports"]:
                for target in report["addresses"]:
                    addr = target.get("address")
                    if target.get("blockchain") != "Solana" or not valid(addr):
                        continue
                    if report.get("report_id"):
                        url = "https://www.chainabuse.com/report/" + str(
                            UUID(report["report_id"])
                        )
                    else:
                        url = "https://www.chainabuse.com/address/" + addr
                    add(
                        addr,
                        "reported",
                        "Address named in complaint",
                        "Chainabuse",
                        url,
                    )
        # Suppress redundant address-page links when an individual report is available.
        for addr, refs in rows.items():
            reports = [r for r in refs if "/report/" in r["source"]]
            if reports:
                rows[addr] = reports
    elif repo == "liziwei1/SolPhishHunter":
        path = "final_results.csv"
        reader = csv.DictReader(io.StringIO(read(path)))
        for row in reader:
            for addr in row["phishers"].split(","):
                if addr.strip() not in rows:
                    add(
                        addr.strip(),
                        "research",
                        "Phishing detection",
                        "SolPhishHunter",
                        link(path, reader.line_num),
                    )
    elif repo == "jup-ag/token-list":
        path = "banned-tokens.csv"
        reader = csv.DictReader(io.StringIO(read(path)))
        for row in reader:
            reason = row["Reasons"].strip()
            if re.search(r"\b(scam|fake|phishing|impersonat\w*)\b", reason, re.I):
                add(
                    row["Mint"],
                    "blocklist",
                    reason,
                    "Jupiter",
                    link(path, reader.line_num),
                )
    elif repo == "solana-foundation/explorer":
        path = "app/providers/accounts/flagged-accounts.tsx"
        for line, text in enumerate(read(path).splitlines(), 1):
            m = re.fullmatch(
                r"""\s*['"]?([1-9A-HJ-NP-Za-km-z]{32,44})['"]?:\s*['"]known-scam['"],?\s*""",
                text,
            )
            if m:
                add(
                    m[1], "confirmed", "Known scam", "Solana Explorer", link(path, line)
                )
    else:
        phantom = repo == "phantom/blocklist"
        path = "nft-blocklist.yaml" if phantom else "lists/nft-blocklist.yaml"
        for line, text in enumerate(read(path).splitlines(), 1):
            match = re.fullmatch(
                r"\s*-\s+(mint|tree):\s*([1-9A-HJ-NP-Za-km-z]{32,44})(?:\s+#.*)?\s*",
                text,
            )
            if match:
                add(
                    match[2],
                    "blocklist",
                    "Blocked NFT " + match[1],
                    "Phantom" if phantom else "Solflare",
                    link(path, line),
                )
    if not rows:
        raise ValueError(f"No mainnet records parsed from {repo}")
    return rows


def refresh():
    CACHE.mkdir(parents=True, exist_ok=True)
    previous = (
        json.loads(gzip.decompress(OUT.read_bytes()))["feeds"] if OUT.exists() else {}
    )
    feeds = {}
    for repo in [
        "kumar-myself/chainabuse",
        "phantom/blocklist",
        "solflare-wallet/blocklist",
        "jup-ag/token-list",
        "liziwei1/SolPhishHunter",
        "solana-foundation/explorer",
        GIVEAWAYS,
    ]:
        url = "https://github.com/" + repo + ".git"
        rev = git("ls-remote", url, "HEAD").decode().split()[0]
        if previous.get(repo, {}).get("revision") == rev and not os.getenv(
            "STRIA_REPARSE_REPUTATION"
        ):
            feeds[repo] = previous[repo]
        else:
            directory = CACHE / repo.replace("/", "-")
            if not directory.exists():
                git(
                    "clone",
                    "--quiet",
                    "--depth=1",
                    "--no-checkout",
                    "--filter=blob:none",
                    url,
                    directory,
                )
            git(
                "-C",
                directory,
                "fetch",
                "--quiet",
                "--depth=1",
                "--filter=blob:none",
                "origin",
                rev,
            )
            feeds[repo] = dict(revision=rev, rows=ingest(repo, directory, rev))
        print(repo, len(feeds[repo]["rows"]), flush=True)
    feeds["Mandiant · CLINKSINK"] = clinksink_feed()
    feeds["Community drainer reports"] = community_drainers()
    feeds["Chalk / debug npm compromise"] = npm_wallets()
    feeds.update(investigation_wallets())
    cases = json.loads((ROOT / "data/wallet-campaigns.json").read_text(encoding="utf-8"))
    for case in cases:
        rows = {}
        for addr in case["addresses"]:
            if not valid(addr):
                raise ValueError("Invalid address in " + case["campaign"])
            rows[addr] = [dict(status=case["status"], subject="phishing-wallet",
                               publisher=case["publisher"], title=case["campaign"] + " · " + case["role"],
                               source=case["source"] + "#:~:text=" + addr)]
        feeds[case["campaign"]] = wallet_feed(case["source"], rows)
    doc = dict(checkedAt=datetime.now(timezone.utc).isoformat(), feeds=feeds)
    with tempfile.NamedTemporaryFile(dir=OUT.parent, delete=False) as f:
        f.write(gzip.compress(json.dumps(doc, separators=(",", ":")).encode(), mtime=0))
    os.replace(f.name, OUT)


if __name__ == "__main__":
    CACHE.mkdir(parents=True, exist_ok=True)
    with (CACHE / "sync.lock").open("a+b") as lock:
        if os.name == "nt":
            import msvcrt

            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl

            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        refresh()
