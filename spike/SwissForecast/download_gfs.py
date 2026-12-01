"""Download the NCEI GFS forecasts that are actually online and keep Switzerland.

THREDDS only has the full lead series (past +6 h) for Aug 2019–15 May 2020
at 0.5° (`gfs_4` on model-gfs-004-files-old) and January 2025 at 1°
(`gfs_3` 00Z on model-gfs-004-files). Other months stop at +6 h.
Each global file is about 100 MB, so this keeps one 00Z run's analysis
and the next day's 3-hourly forecasts, cut to a box around Switzerland.
"""

import os
import re
import shutil
import time
import urllib.error
import urllib.request
from concurrent.futures import ProcessPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone

import eccodes
import numpy as np

ROOT = os.path.dirname(__file__)
OUT = os.path.join(ROOT, "data", "gfs")
SOUTH, NORTH, WEST, EAST = 45.0, 48.5, 5.0, 11.5
LEADS = (0, 24, 27, 30, 33, 36, 39, 42, 45)
WORKERS = int(os.environ.get("GFS_WORKERS", "2"))
ATTEMPTS = 4

# Months whose catalogs contained a +24 h file on 2026-11-29.
SOURCES = (
    ("gfs4", "model-gfs-004-files-old", "gfs_4",
     [f"{year}{month:02d}" for year, months in ((2019, range(8, 13)), (2020, range(1, 6))) for month in months]),
    ("gfs3", "model-gfs-004-files", "gfs_3", ["202501"]),
)

FIELDS = {
    ("2t", "heightAboveGround", 2): "t2m",
    ("2r", "heightAboveGround", 2): "rh",
    ("10u", "heightAboveGround", 10): "u10",
    ("10v", "heightAboveGround", 10): "v10",
    ("sp", "surface", 0): "sp",
    ("orog", "surface", 0): "orog",
    ("tcc", "atmosphere", 0): "tcc",
}


def file_url(catalog, prefix, ymd, lead):
    month = ymd[:6]
    name = f"{prefix}_{ymd}_0000_{lead:03d}.grb2"
    return f"https://www.ncei.noaa.gov/thredds/fileServer/{catalog}/{month}/{ymd}/{name}"


def out_path(tag, ymd, lead):
    return os.path.join(OUT, f"{tag}_{ymd}_00_f{lead:03d}.npz")


def ready(path):
    return os.path.isfile(path) and os.path.getsize(path) > 200


def catalog_days(catalog, month):
    url = f"https://www.ncei.noaa.gov/thredds/catalog/{catalog}/{month}/catalog.xml"
    request = urllib.request.Request(url, headers={"User-Agent": "skyline-gfs/1.0"})
    with urllib.request.urlopen(request, timeout=60) as response:
        xml = response.read().decode("utf-8", "replace")
    return sorted(set(re.findall(r'name="(\d{8})', xml)))


def jobs():
    pending = []
    for tag, catalog, prefix, months in SOURCES:
        for month in months:
            days = catalog_days(catalog, month)
            print(f"{tag} {month} {len(days)} days", flush=True)
            for ymd in days:
                for lead in LEADS:
                    dest = out_path(tag, ymd, lead)
                    if not ready(dest):
                        pending.append((tag, catalog, prefix, ymd, lead, dest))
    return pending


def subset(gid):
    ni = eccodes.codes_get(gid, "Ni")
    nj = eccodes.codes_get(gid, "Nj")
    lat = np.linspace(
        eccodes.codes_get(gid, "latitudeOfFirstGridPointInDegrees"),
        eccodes.codes_get(gid, "latitudeOfLastGridPointInDegrees"),
        nj,
    )
    lon = np.linspace(
        eccodes.codes_get(gid, "longitudeOfFirstGridPointInDegrees"),
        eccodes.codes_get(gid, "longitudeOfLastGridPointInDegrees"),
        ni,
    )
    rows = np.flatnonzero((lat >= SOUTH) & (lat <= NORTH))
    cols = np.flatnonzero((lon >= WEST) & (lon <= EAST))
    values = eccodes.codes_get_values(gid).reshape(nj, ni)[rows][:, cols]
    lat, lon = lat[rows], lon[cols]
    if lat[0] > lat[-1]:
        lat = lat[::-1]
        values = values[::-1, :]
    return lat, lon, values


def convert(name, values, units):
    if name == "t2m" and units == "K":
        return values - 273.15
    if name == "sp" and units == "Pa":
        return values / 100.0
    return values


def extract(path):
    found = {}
    steps = {}
    grid = None
    with open(path, "rb") as handle:
        while True:
            gid = eccodes.codes_grib_new_from_file(handle)
            if gid is None:
                break
            try:
                short = eccodes.codes_get(gid, "shortName")
                level_type = eccodes.codes_get(gid, "typeOfLevel")
                level = eccodes.codes_get(gid, "level")
                name = FIELDS.get((short, level_type, level))
                if short == "tp" and level_type == "surface":
                    step = eccodes.codes_get(gid, "stepRange")
                    name = "tp" if str(step).split("-")[0] == "0" else "tp_bucket"
                if name is None or name in found:
                    continue
                lat, lon, values = subset(gid)
                units = eccodes.codes_get(gid, "units")
                found[name] = convert(name, values, units).astype(np.float32)
                steps[name] = str(eccodes.codes_get(gid, "stepRange"))
                grid = (lat.astype(np.float32), lon.astype(np.float32))
            finally:
                eccodes.codes_release(gid)
    if grid is None or "t2m" not in found:
        return None
    lat, lon = grid
    empty = np.full((lat.size, lon.size), np.nan, np.float32)
    names = ("t2m", "rh", "u10", "v10", "sp", "tp", "tp_bucket", "tcc", "orog")
    return lat, lon, {name: found.get(name, empty) for name in names}, steps


def save_npz(dest, tag, ymd, lead, extracted):
    lat, lon, fields, steps = extracted
    init = datetime.strptime(ymd, "%Y%m%d").replace(tzinfo=timezone.utc)
    valid = init + timedelta(hours=lead)
    part = dest + ".part"
    np.savez_compressed(
        part,
        lat=lat,
        lon=lon,
        init=np.array(ymd + "00"),
        lead=np.int16(lead),
        valid=np.int64(valid.timestamp()),
        tag=np.array(tag),
        tp_step=np.array(steps.get("tp", "")),
        tcc_step=np.array(steps.get("tcc", "")),
        **fields,
    )
    os.replace(part + ".npz", dest)


def download(url, dest):
    request = urllib.request.Request(url, headers={"User-Agent": "skyline-gfs/1.0"})
    with urllib.request.urlopen(request, timeout=300) as response, open(dest, "wb") as handle:
        shutil.copyfileobj(response, handle, length=1024 * 1024)


def fetch_one(job):
    tag, catalog, prefix, ymd, lead, dest = job
    if ready(dest):
        return "skip", f"{tag} {ymd} f{lead:03d}"
    url = file_url(catalog, prefix, ymd, lead)
    tmp = f"{dest}.{os.getpid()}.grb2"
    try:
        for attempt in range(1, ATTEMPTS + 1):
            try:
                download(url, tmp)
                with open(tmp, "rb") as handle:
                    if handle.read(4) != b"GRIB":
                        raise RuntimeError("not a GRIB file")
                extracted = extract(tmp)
                if extracted is None:
                    raise RuntimeError("no 2 m temperature")
                save_npz(dest, tag, ymd, lead, extracted)
                return "ok", f"{tag} {ymd} f{lead:03d}"
            except urllib.error.HTTPError as exc:
                code = exc.code
                exc.close()
                if code == 404:
                    return "missing", f"{tag} {ymd} f{lead:03d}"
                if code == 429 and attempt < ATTEMPTS:
                    time.sleep(120)
                    continue
                if attempt == ATTEMPTS:
                    return f"fail {code}", f"{tag} {ymd} f{lead:03d}"
                time.sleep(5 * attempt)
            except Exception as exc:
                if attempt == ATTEMPTS:
                    return f"fail {exc}", f"{tag} {ymd} f{lead:03d}"
                time.sleep(5 * attempt)
        return "fail", f"{tag} {ymd} f{lead:03d}"
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)


def main():
    os.makedirs(OUT, exist_ok=True)
    pending = jobs()
    print(f"{len(pending)} files to fetch", flush=True)
    counts = {}
    if not pending:
        return
    with ProcessPoolExecutor(max_workers=WORKERS) as pool:
        futures = [pool.submit(fetch_one, job) for job in pending]
        done = 0
        for future in as_completed(futures):
            status, label = future.result()
            kind = status.split()[0]
            counts[kind] = counts.get(kind, 0) + 1
            done += 1
            if done % 10 == 0 or kind != "ok":
                print(f"{done}/{len(pending)} {status} {label} {counts}", flush=True)
    print(counts, flush=True)
    if counts.get("fail"):
        raise SystemExit(1)


if __name__ == "__main__":
    main()
