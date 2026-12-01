"""Build Swiss training rows from the GFS extracts already on disk.

Each row is one Swiss site at 00Z. The current disk is that run's analysis,
the forecast disk is its +24 h field, and the label is the next day's analysis.
Analysis files have temperature, humidity, wind, and pressure. They have no
total precipitation and no total cloud, so those current inputs are stored as 0
and the trainer leaves their weights at 0. Forecast precipitation is the 6-hour
bucket ending at the valid time; its weights are also left at 0 because the
live forecast uses hourly amounts.
"""

import json
import math
import os
from datetime import datetime, timedelta, timezone

import numpy as np

ROOT = os.path.dirname(__file__)
GFS = os.path.join(ROOT, "data", "gfs")
OUT = os.path.join(ROOT, "data", "gfs_rows")
RINGS = os.path.join(ROOT, "data", "switzerland.json")
EARTH_KM = 6371.0
DISK_KM = 30.0
N_FEATURES = 138


def in_ring(lon, lat, ring):
    inside = False
    previous = len(ring) - 1
    for index, (xi, yi) in enumerate(ring):
        xj, yj = ring[previous]
        if (yi > lat) != (yj > lat) and lon < (xj - xi) * (lat - yi) / (yj - yi) + xi:
            inside = not inside
        previous = index
    return inside


def in_switzerland(lon, lat, rings):
    return any(in_ring(lon, lat, ring) for ring in rings)


def offset_point(lat, lon, bearing_deg, distance_km):
    distance = distance_km / EARTH_KM
    bearing = math.radians(bearing_deg)
    lat1 = math.radians(lat)
    lon1 = math.radians(lon)
    lat2 = math.asin(
        math.sin(lat1) * math.cos(distance) + math.cos(lat1) * math.sin(distance) * math.cos(bearing)
    )
    lon2 = lon1 + math.atan2(
        math.sin(bearing) * math.sin(distance) * math.cos(lat1),
        math.cos(distance) - math.sin(lat1) * math.sin(lat2),
    )
    return math.degrees(lat2), math.degrees(lon2)


def disk_points(lat, lon):
    points = [(lat, lon)]
    bearing = 0.0
    while bearing < 360.0:
        points.append(offset_point(lat, lon, bearing, DISK_KM))
        bearing += 45.0
    return points


def training_sites(rings):
    sites = []
    lat = 45.80
    while lat <= 47.85 + 1e-9:
        lon = 5.90
        while lon <= 10.55 + 1e-9:
            if in_switzerland(lon, lat, rings):
                sites.append((lat, lon))
            lon += 0.39
        lat += 0.27
    return sites


def direction(east, north):
    if not math.isfinite(east) or not math.isfinite(north):
        return math.nan
    if east * east + north * north == 0.0:
        return 0.0
    return (270.0 - math.degrees(math.atan2(north, east))) % 360.0


def bilinear(field, lat, lon, lats, lons):
    y = (lat - lats[0]) / (lats[1] - lats[0])
    x = (lon - lons[0]) / (lons[1] - lons[0])
    if y < 0.0 or x < 0.0 or y > lats.size - 1 or x > lons.size - 1:
        return math.nan
    i = int(math.floor(y))
    j = int(math.floor(x))
    i1 = min(i + 1, lats.size - 1)
    j1 = min(j + 1, lons.size - 1)
    wy = y - i
    wx = x - j
    return float(
        field[i, j] * (1.0 - wy) * (1.0 - wx)
        + field[i, j1] * (1.0 - wy) * wx
        + field[i1, j] * wy * (1.0 - wx)
        + field[i1, j1] * wy * wx
    )


def load_frame(path):
    with np.load(path) as data:
        return {
            "lat": data["lat"],
            "lon": data["lon"],
            "t2m": data["t2m"],
            "rh": data["rh"],
            "u10": data["u10"],
            "v10": data["v10"],
            "sp": data["sp"],
            "tp_bucket": data["tp_bucket"],
            "tcc": data["tcc"],
            "orog": data["orog"],
        }


def sample(frame, lat, lon, analysis):
    lats = frame["lat"]
    lons = frame["lon"]
    values = {
        name: bilinear(frame[name], lat, lon, lats, lons)
        for name in ("t2m", "rh", "u10", "v10", "sp", "orog", "tp_bucket", "tcc")
    }
    wind = direction(values["u10"], values["v10"])
    precip = 0.0 if analysis else values["tp_bucket"]
    cloud = 0.0 if analysis else values["tcc"]
    weather = (values["t2m"], precip, values["rh"], cloud, wind, values["sp"])
    return values["orog"], weather


def finite_weather(weather):
    return all(math.isfinite(value) for value in weather)


def main():
    rings = json.load(open(RINGS))["rings"]
    sites = training_sites(rings)
    print(f"sites {len(sites)}", flush=True)
    dates = sorted(
        name.split("_")[1]
        for name in os.listdir(GFS)
        if name.startswith("gfs4_") and name.endswith("_f000.npz")
    )
    frames = {}

    def frame(ymd, lead):
        key = (ymd, lead)
        if key not in frames:
            path = os.path.join(GFS, f"gfs4_{ymd}_00_f{lead:03d}.npz")
            frames[key] = load_frame(path) if os.path.isfile(path) else None
        return frames[key]

    rows = []
    labels = []
    times = []
    for ymd in dates:
        issued = datetime.strptime(ymd, "%Y%m%d").replace(tzinfo=timezone.utc)
        valid = issued + timedelta(days=1)
        valid_ymd = valid.strftime("%Y%m%d")
        current = frame(ymd, 0)
        forecast = frame(ymd, 24)
        outcome = frame(valid_ymd, 0)
        if current is None or forecast is None or outcome is None:
            continue
        for lat, lon in sites:
            row = np.empty(N_FEATURES, np.float32)
            row[0] = 1.0
            row[1] = lat
            row[2] = lon
            column = 3
            complete = True
            for point_lat, point_lon in disk_points(lat, lon):
                current_elev, current_weather = sample(current, point_lat, point_lon, True)
                forecast_elev, forecast_weather = sample(forecast, point_lat, point_lon, False)
                if not finite_weather(current_weather) or not finite_weather(forecast_weather):
                    complete = False
                    break
                if not math.isfinite(current_elev):
                    complete = False
                    break
                block = (point_lat, point_lon, current_elev, *current_weather, *forecast_weather)
                row[column:column + 15] = block
                column += 15
            if not complete:
                continue
            _, label_weather = sample(outcome, lat, lon, True)
            if not math.isfinite(label_weather[0]) or not math.isfinite(label_weather[4]):
                continue
            rows.append(row)
            labels.append((label_weather[0], label_weather[4]))
            times.append(int(valid.timestamp()))
    features = np.vstack(rows)
    outcomes = np.asarray(labels, np.float32)
    when = np.asarray(times, np.int64)
    os.makedirs(OUT, exist_ok=True)
    features.tofile(os.path.join(OUT, "features.f32"))
    outcomes.tofile(os.path.join(OUT, "labels.f32"))
    when.tofile(os.path.join(OUT, "time.i64"))
    test = datetime(2020, 4, 1, tzinfo=timezone.utc).timestamp()
    train = when < test
    center_temp = features[:, 12]
    center_wind = features[:, 16]
    wind_error = (center_wind[train] - outcomes[train, 1] + 180.0) % 360.0 - 180.0
    print(
        f"rows {features.shape[0]}  train {int(train.sum())}  test {int((~train).sum())}",
        flush=True,
    )
    print(
        f"train forecast temp MAE {np.mean(np.abs(center_temp[train] - outcomes[train, 0])):.2f}"
        f"  wind MAE {np.mean(np.abs(wind_error)):.1f}",
        flush=True,
    )


if __name__ == "__main__":
    main()
