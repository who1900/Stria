"""Check the public deployment through TLS and the reverse proxy."""
import json
import re
import sys
import time
from urllib.request import Request, urlopen

base = "https://stria.baqbaq.world"

def read(path, mime):
    with urlopen(Request(base + path, headers={"Cache-Control": "no-cache"}), timeout=10) as response:
        if response.geturl() != base + path or response.headers.get_content_type() not in mime:
            raise ValueError(f"Unexpected response for {path}")
        return response.read()

for attempt in range(4):
    try:
        health = json.loads(read("/api/health", {"application/json"}))
        if health.get("ok") is not True or health.get("release") != sys.argv[1]:
            raise ValueError("Incorrect public API status or revision")
        page = read("/", {"text/html"}).decode()
        for extension, mime in (("js", {"application/javascript", "text/javascript"}), ("css", {"text/css"})):
            path = re.search(r'["\'](/assets/[\w.-]+\.' + extension + r')["\']', page)
            if not path or not read(path[1], mime):
                raise ValueError(f"Missing {extension} bundle")
        break
    except (OSError, ValueError) as error:
        if attempt == 3:
            sys.exit(str(error))
        time.sleep(3)
