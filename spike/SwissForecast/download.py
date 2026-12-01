"""Download the Open-Meteo files listed in a jobs TSV."""

import os
import sys
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed

JOBS = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(__file__), "data", "jobs.tsv")
WORKERS = int(os.environ.get("SWISS_WORKERS", "2"))
BURST = int(os.environ.get("SWISS_BURST", "120"))
REST = int(os.environ.get("SWISS_REST", "600"))
GATE = threading.Lock()
STATE = {"sent": 0, "cool_until": 0.0}


def finished(path):
    if not os.path.isfile(path) or os.path.getsize(path) < 200:
        return False
    with open(path, "rb") as handle:
        handle.seek(0, os.SEEK_END)
        handle.seek(max(0, handle.tell() - 30))
        tail = handle.read().strip()
    return tail.endswith(b"}") or tail.endswith(b"]")


def wait_for_turn():
    while True:
        with GATE:
            now = time.time()
            if now < STATE["cool_until"]:
                delay = STATE["cool_until"] - now
            else:
                STATE["sent"] += 1
                if STATE["sent"] >= BURST:
                    STATE["sent"] = 0
                    STATE["cool_until"] = now + REST
                    print(f"pausing {REST}s after {BURST} requests", flush=True)
                    delay = REST
                else:
                    return
        time.sleep(min(delay, 30))


def cool_down(seconds):
    with GATE:
        STATE["cool_until"] = max(STATE["cool_until"], time.time() + seconds)
    print(f"rate limit, cooling down {seconds}s", flush=True)


def fetch(path, url):
    if finished(path):
        return "skip"
    os.makedirs(os.path.dirname(path), exist_ok=True)
    temporary = path + ".part"
    error = None
    for _attempt in range(6):
        wait_for_turn()
        try:
            with urllib.request.urlopen(url, timeout=120) as response:
                payload = response.read()
            if payload.lstrip().startswith(b'{"error"'):
                raise RuntimeError(payload[:180].decode())
            with open(temporary, "wb") as handle:
                handle.write(payload)
            os.replace(temporary, path)
            return "ok"
        except urllib.error.HTTPError as exc:
            error = exc
            exc.close()
            if exc.code == 429:
                cool_down(900)
            else:
                time.sleep(3)
        except Exception as exc:
            error = exc
            time.sleep(3)
    return f"fail {error}"


def main():
    jobs = []
    with open(JOBS) as handle:
        for line in handle:
            path, url = line.rstrip("\n").split("\t", 1)
            jobs.append((path, url))
    counts = {"ok": 0, "skip": 0, "fail": 0}
    print(f"jobs {len(jobs)}", flush=True)
    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        futures = [pool.submit(fetch, path, url) for path, url in jobs]
        for index, future in enumerate(as_completed(futures), 1):
            result = future.result()
            kind = "fail" if result.startswith("fail") else result
            counts[kind] = counts.get(kind, 0) + 1
            if result.startswith("fail") or index % 10 == 0 or index == len(jobs):
                print(f"{index}/{len(jobs)} {counts} {result if result.startswith('fail') else ''}", flush=True)
    if counts["fail"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
