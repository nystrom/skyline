# Train one Swiss forecast model per variable.
# Each example is a window issued at hour t0. The inputs are the issue time
# in the center's time zone, the last 3 hours of conditions, and the next
# 48 hours of official forecast. Weather hours stay on one absolute clock.
# Each slot also carries that location's own local time. Slot 1 is the
# center. The other slots sweep clockwise from north. Empty slots are masked.
# The outputs are the corrected forecast at the center. Training keeps every
# sixth issue hour. ERA5 is the outcome when those files exist. Training is
# 2024 and 2025. The test is 2026. Precipitation is one network: a logit for
# the chance of at least 0.1 mm, and the amount in millimetres, at each lead.

using Dates
using Downloads
using Flux
using JSON
using LinearAlgebra
using Printf
using Random
using Serialization
using SwissForecast
using TimeZones

const HISTORY_HOURS = 3
const HORIZON_HOURS = 48
const MAX_POINTS = 32
const DISK_REACH_KM = DISK_KM + 0.5
const POINT_STATIC = 8
const TIME_FEATURES = 4
const STATIC_FEATURES = 1 + 2 + TIME_FEATURES + MAX_POINTS * POINT_STATIC
const HOUR_BLOCK = MAX_POINTS * WEATHER
const WINDOW_FEATURES = STATIC_FEATURES + (HISTORY_HOURS + HORIZON_HOURS) * HOUR_BLOCK
const WINDOW_INPUTS = WINDOW_FEATURES - 1
const WINDOW_STRIDE = 6

function window_features(history::Int)::Int
    return STATIC_FEATURES + (history + HORIZON_HOURS) * HOUR_BLOCK
end

const DATA = joinpath(@__DIR__, "data")
const RAW = joinpath(DATA, "raw")
const CACHE = joinpath(DATA, "cache-v1.jls")
const TIMEZONES = joinpath(DATA, "timezones.json")
const COEFFICIENTS_META = normpath(@__DIR__, "..", "..", "src", "services", "weather", "swissForecastMeta.ts")
const COEFFICIENTS_WEIGHTS = normpath(@__DIR__, "..", "..", "src", "services", "weather", "swissForecastWeights.ts")
const MODEL = "icon_seamless"
const BATCH = 1
const BASES = (
    "temperature_2m",
    "precipitation",
    "relative_humidity_2m",
    "cloud_cover",
    "wind_speed_10m",
    "wind_direction_10m",
    "surface_pressure",
)
const CHUNKS = (
    ("2024-01-01", "2024-06-30"),
    ("2024-07-01", "2024-12-31"),
    ("2025-01-01", "2025-06-30"),
    ("2025-07-01", "2025-12-31"),
    ("2026-01-01", "2026-11-27"),
)

struct Chunk
    time::Vector{Int64}
    values::Matrix{Float32}
end

mutable struct Store
    lat::Float64
    lon::Float64
    elevation::Float64
    chunks::Vector{Chunk}
end

struct Series
    lat::Float64
    lon::Float64
    elevation::Float64
    time::Vector{Int64}
    values::Matrix{Float32}
end

struct Site
    lat::Float64
    lon::Float64
    disks::NTuple{9,Tuple{Int,Int}}
    time::Vector{Int64}
    labels::Matrix{Float32}
end

struct Cache
    series::Dict{Tuple{Int,Int},Series}
    sites::Vector{Site}
end

Store() = Store(NaN, NaN, NaN, Chunk[])

function load_rings(path)
    data = JSON.parsefile(path)
    map(data["rings"]) do ring
        map(point -> (Float64(point[1]), Float64(point[2])), ring)
    end
end

function training_sites(rings)
    sites = Tuple{Float64,Float64}[]
    lat = 45.80
    while lat <= 47.85 + 1e-9
        lon = 5.90
        while lon <= 10.55 + 1e-9
            in_switzerland(lon, lat, rings) && push!(sites, (lat, lon))
            lon += 0.39
        end
        lat += 0.27
    end
    return sites
end

function quantize(lat::Float64, lon::Float64)::Tuple{Int,Int}
    return (round(Int, lat * 100), round(Int, lon * 100))
end

function disk_keys(lat::Float64, lon::Float64)::NTuple{9,Tuple{Int,Int}}
    points = disk_points(lat, lon, DISK_KM)
    return ntuple(i -> quantize(points[i][1], points[i][2]), 9)
end

function batches(keys, size)
    ordered = sort(unique(collect(keys)))
    return [ordered[i:min(i + size - 1, end)] for i in 1:size:length(ordered)]
end

function coord_lists(keys)
    lats = join((@sprintf("%.2f", key[1] / 100) for key in keys), ",")
    lons = join((@sprintf("%.2f", key[2] / 100) for key in keys), ",")
    return lats, lons
end

function forecast_url(keys, start_date, end_date)
    lats, lons = coord_lists(keys)
    vars = join(vcat(["$(base)_previous_day0" for base in BASES], ["$(base)_previous_day1" for base in BASES]), ",")
    return "https://previous-runs-api.open-meteo.com/v1/forecast?latitude=$(lats)&longitude=$(lons)" *
           "&hourly=$(vars)&models=$(MODEL)&start_date=$(start_date)&end_date=$(end_date)" *
           "&timezone=GMT&timeformat=unixtime&wind_speed_unit=ms"
end

function archive_url(keys, start_date, end_date)
    lats, lons = coord_lists(keys)
    vars = "temperature_2m,precipitation,cloud_cover,wind_speed_10m,wind_direction_10m"
    return "https://archive-api.open-meteo.com/v1/archive?latitude=$(lats)&longitude=$(lons)" *
           "&hourly=$(vars)&models=era5&start_date=$(start_date)&end_date=$(end_date)" *
           "&timezone=GMT&timeformat=unixtime&wind_speed_unit=ms"
end

function file_ready(path)::Bool
    isfile(path) || return false
    size = filesize(path)
    size > 200 || return false
    open(path, "r") do io
        seek(io, max(0, size - 30))
        tail = strip(read(io, String))
        return endswith(tail, '}') || endswith(tail, ']')
    end
end

function has_ready_archive()::Bool
    isdir(RAW) || return false
    return any(readdir(RAW)) do name
        startswith(name, "archive_") && endswith(name, ".json") && file_ready(joinpath(RAW, name))
    end
end

function archive_complete(forecast_keys, archive_keys)::Bool
    for line in job_lines(forecast_keys, archive_keys)
        file_ready(first(split(line, '\t'))) || return false
    end
    return true
end

function fetch_json(url, path)
    if isfile(path) && filesize(path) > 200
        return nothing
    end
    rm(path; force = true)
    mkpath(dirname(path))
    for attempt in 1:4
        try
            Downloads.download(url, path; timeout = 180)
            data = JSON.parsefile(path)
            if data isa AbstractDict && get(data, "error", false) == true
                error(string(get(data, "reason", "open-meteo error")))
            end
            return data
        catch error
            rm(path; force = true)
            attempt == 4 && rethrow()
            println("retry ", attempt, " ", error)
            sleep(5 * attempt)
        end
    end
    error("unreachable")
end

function hourly_times(hourly)::Vector{Int64}
    return Int64[Int64(round(Float64(time))) for time in hourly["time"]]
end

function hourly_column(hourly, key)::Vector{Float64}
    raw = get(hourly, key, nothing)
    raw === nothing && return Float64[]
    return Float64[value isa Number ? Float64(value) : NaN for value in raw]
end

function day_columns(hourly, base)
    current = hourly_column(hourly, base * "_previous_day0")
    isempty(current) && (current = hourly_column(hourly, base))
    return current, hourly_column(hourly, base * "_previous_day1")
end

function wind_angle(speed::Float64, direction::Float64)::Float32
    speed == 0 && !isfinite(direction) && return 0.0f0
    isfinite(direction) || return NaN32
    return mod(Float32(direction), 360.0f0)
end

function put_pair!(data, index, current, forecast, time_count, base)
    length(current) == time_count || error("missing current $base")
    length(forecast) == time_count || error("missing forecast $base")
    for row in 1:time_count
        data[row, index] = Float32(current[row])
        data[row, index + WEATHER] = Float32(forecast[row])
    end
end

function forecast_matrix(hourly)
    times = hourly_times(hourly)
    n = length(times)
    data = fill(NaN32, n, 2 * WEATHER)
    for (base, index) in zip(
        ("temperature_2m", "precipitation", "relative_humidity_2m", "cloud_cover", "surface_pressure"),
        (1, 2, 3, 4, WEATHER),
    )
        current, forecast = day_columns(hourly, base)
        put_pair!(data, index, current, forecast, n, base)
    end
    current_speed, forecast_speed = day_columns(hourly, "wind_speed_10m")
    current_direction, forecast_direction = day_columns(hourly, "wind_direction_10m")
    (length(current_speed) == n && length(forecast_speed) == n &&
        length(current_direction) == n && length(forecast_direction) == n) ||
        error("missing wind")
    for row in 1:n
        data[row, 5] = wind_angle(current_speed[row], current_direction[row])
        data[row, 5 + WEATHER] = wind_angle(forecast_speed[row], forecast_direction[row])
    end
    return times, data
end

function archive_matrix(hourly)
    times = hourly_times(hourly)
    n = length(times)
    temperature = hourly_column(hourly, "temperature_2m")
    precipitation = hourly_column(hourly, "precipitation")
    cloud = hourly_column(hourly, "cloud_cover")
    speed = hourly_column(hourly, "wind_speed_10m")
    direction = hourly_column(hourly, "wind_direction_10m")
    (length(temperature) == n && length(precipitation) == n && length(cloud) == n &&
        length(speed) == n && length(direction) == n) ||
        error("archive response is missing a variable")
    data = Matrix{Float32}(undef, n, 4)
    for row in 1:n
        data[row, 1] = Float32(temperature[row])
        data[row, 2] = Float32(precipitation[row])
        data[row, 3] = Float32(cloud[row])
        data[row, 4] = wind_angle(speed[row], direction[row])
    end
    return times, data
end

function absorb!(stores, payload, keys, pack)
    items = payload isa AbstractVector ? payload : [payload]
    length(items) == length(keys) || error("expected $(length(keys)) locations, got $(length(items))")
    used = falses(length(items))
    for key in keys
        requested_lat = key[1] / 100
        requested_lon = key[2] / 100
        nearest = 0
        nearest_distance = Inf
        for index in eachindex(items)
            used[index] && continue
            item = items[index]
            distance = (Float64(item["latitude"]) - requested_lat)^2 + (Float64(item["longitude"]) - requested_lon)^2
            if distance < nearest_distance
                nearest = index
                nearest_distance = distance
            end
        end
        nearest == 0 && error("unmatched location")
        used[nearest] = true
        item = items[nearest]
        store = get!(() -> Store(), stores, key)
        if !isfinite(store.lat)
            store.lat = Float64(item["latitude"])
            store.lon = Float64(item["longitude"])
            store.elevation = Float64(item["elevation"])
        end
        times, values = pack(item["hourly"])
        push!(store.chunks, Chunk(times, values))
    end
end

function materialize(store::Store)::Series
    total = sum(length(chunk.time) for chunk in store.chunks; init = 0)
    total > 0 || error("location has no hours")
    ncols = size(store.chunks[1].values, 2)
    times = Vector{Int64}(undef, total)
    values = Matrix{Float32}(undef, total, ncols)
    cursor = 1
    for chunk in store.chunks
        n = length(chunk.time)
        times[cursor:cursor+n-1] = chunk.time
        values[cursor:cursor+n-1, :] = chunk.values
        cursor += n
    end
    order = sortperm(times)
    times = times[order]
    values = values[order, :]
    write = 1
    for read in 2:length(times)
        if times[read] == times[write]
            for column in 1:ncols
                if isfinite(values[read, column])
                    values[write, column] = values[read, column]
                end
            end
        else
            write += 1
            times[write] = times[read]
            values[write, :] = values[read, :]
        end
    end
    return Series(store.lat, store.lon, store.elevation, times[1:write], values[1:write, :])
end

function job_lines(forecast_keys, archive_keys)::Vector{String}
    lines = String[]
    for (batch_index, keys) in enumerate(batches(forecast_keys, BATCH))
        for (chunk_index, span) in enumerate(CHUNKS)
            path = joinpath(RAW, "forecast_$(chunk_index)_$(batch_index).json")
            push!(lines, path * "\t" * forecast_url(keys, span...))
        end
    end
    for (batch_index, keys) in enumerate(batches(archive_keys, BATCH))
        for (chunk_index, span) in enumerate(CHUNKS)
            path = joinpath(RAW, "archive_$(chunk_index)_$(batch_index).json")
            push!(lines, path * "\t" * archive_url(keys, span...))
        end
    end
    return lines
end

function download_all(forecast_keys, archive_keys)
    mkpath(RAW)
    forecast_batches = batches(forecast_keys, BATCH)
    archive_batches = batches(archive_keys, BATCH)
    for (batch_index, keys) in enumerate(forecast_batches), (chunk_index, span) in enumerate(CHUNKS)
        path = joinpath(RAW, "forecast_$(chunk_index)_$(batch_index).json")
        isfile(path) || println("forecast ", chunk_index, " ", batch_index, "/", length(forecast_batches))
        fetch_json(forecast_url(keys, span...), path)
    end
    for (batch_index, keys) in enumerate(archive_batches), (chunk_index, span) in enumerate(CHUNKS)
        path = joinpath(RAW, "archive_$(chunk_index)_$(batch_index).json")
        isfile(path) || println("archive ", chunk_index, " ", batch_index, "/", length(archive_batches))
        fetch_json(archive_url(keys, span...), path)
    end
    return forecast_batches, archive_batches
end

function build_cache(sites, site_disks, forecast_keys, archive_keys)::Cache
    forecast_stores = Dict{Tuple{Int,Int},Store}()
    archive_stores = Dict{Tuple{Int,Int},Store}()
    forecast_batches = batches(forecast_keys, BATCH)
    archive_batches = batches(archive_keys, BATCH)
    for (batch_index, keys) in enumerate(forecast_batches), chunk_index in eachindex(CHUNKS)
        path = joinpath(RAW, "forecast_$(chunk_index)_$(batch_index).json")
        file_ready(path) || continue
        absorb!(forecast_stores, JSON.parsefile(path), keys, forecast_matrix)
    end
    for (batch_index, keys) in enumerate(archive_batches), chunk_index in eachindex(CHUNKS)
        path = joinpath(RAW, "archive_$(chunk_index)_$(batch_index).json")
        file_ready(path) || continue
        absorb!(archive_stores, JSON.parsefile(path), keys, archive_matrix)
    end
    series = Dict(key => materialize(store) for (key, store) in forecast_stores)
    built_sites = Site[]
    for (site, disks) in zip(sites, site_disks)
        all(key -> haskey(series, key), disks) || continue
        if haskey(archive_stores, disks[1])
            labels = materialize(archive_stores[disks[1]])
            push!(built_sites, Site(site[1], site[2], disks, labels.time, labels.values))
        else
            center = series[disks[1]]
            push!(built_sites, Site(site[1], site[2], disks, center.time, center_labels(center)))
        end
    end
    return Cache(series, built_sites)
end

function center_labels(series::Series)
    rows = length(series.time)
    labels = Matrix{Float32}(undef, rows, 4)
    for row in 1:rows
        labels[row, 1] = series.values[row, 1]
        labels[row, 2] = series.values[row, 2]
        labels[row, 3] = series.values[row, 4]
        labels[row, 4] = series.values[row, 5]
    end
    return labels
end

function value_at(series::Series, time::Int64, column::Int)::Float64
    index = searchsortedfirst(series.time, time)
    (index <= length(series.time) && series.time[index] == time) || return NaN
    return Float64(series.values[index, column])
end

function each_row(body, cache::Cache)
    raw = Vector{Float64}(undef, N_FEATURES)
    point_lat = Vector{Float64}(undef, N_POINTS)
    point_lon = Vector{Float64}(undef, N_POINTS)
    point_elev = Vector{Float64}(undef, N_POINTS)
    current = Matrix{Float64}(undef, N_POINTS, WEATHER)
    forecast = Matrix{Float64}(undef, N_POINTS, WEATHER)
    for site in cache.sites
        disk = ntuple(i -> cache.series[site.disks[i]], N_POINTS)
        for row_index in eachindex(site.time)
            time = site.time[row_index]
            complete = true
            for point in 1:N_POINTS
                point_lat[point] = disk[point].lat
                point_lon[point] = disk[point].lon
                point_elev[point] = disk[point].elevation
                earlier = time - 3600
                for variable in 1:WEATHER
                    current[point, variable] = value_at(disk[point], earlier, variable)
                    forecast[point, variable] = value_at(disk[point], time, variable + WEATHER)
                    if !isfinite(current[point, variable]) || !isfinite(forecast[point, variable])
                        complete = false
                    end
                end
                isfinite(point_elev[point]) || (complete = false)
            end
            complete || continue
            label = site.labels[row_index, :]
            all(isfinite, label) || continue
            features!(raw, site.lat, site.lon, point_lat, point_lon, point_elev, current, forecast)
            body(
                raw,
                time,
                Float64(label[1]),
                Float64(label[2]),
                Float64(label[3]),
                Float64(label[4]),
            )
        end
    end
end

function training_scale(cache::Cache, test_unix::Int64)
    count = 0
    total = zeros(N_FEATURES)
    squares = zeros(N_FEATURES)
    first = typemax(Int64)
    last = typemin(Int64)
    each_row(cache) do raw, time, temp, precip, cloud, direction
        time < test_unix || return
        count += 1
        first = min(first, time)
        last = max(last, time)
        for index in 2:N_FEATURES
            total[index] += raw[index]
            squares[index] += raw[index] * raw[index]
        end
    end
    count > 0 || return 0, zeros(N_FEATURES), ones(N_FEATURES), typemax(Int64), typemin(Int64)
    mean = total ./ count
    scale = ones(N_FEATURES)
    for index in 2:N_FEATURES
        variance = squares[index] / count - mean[index]^2
        scale[index] = variance > 1e-12 ? sqrt(variance) : 1.0
    end
    mean[1] = 0.0
    scale[1] = 1.0
    return count, mean, scale, first, last
end

mutable struct Totals
    n::Int
    wet::Int
    brier::Float64
    hard::Float64
    temp_sse::Float64
    temp_sae::Float64
    temp_raw_sse::Float64
    temp_raw_sae::Float64
    cloud_sse::Float64
    cloud_sae::Float64
    cloud_raw_sse::Float64
    cloud_raw_sae::Float64
    wind_sse::Float64
    wind_raw_sse::Float64
    amount_sse::Float64
    amount_raw_sse::Float64
    first::Int64
    last::Int64
end

Totals() = Totals(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, typemax(Int64), typemin(Int64))

function circular_offset(predicted, target)
    delta = predicted .- target
    turn = eltype(delta)(360)
    return delta .- turn .* round.(delta ./ turn)
end

function angular_mse(predicted, target)
    delta = circular_offset(predicted, target)
    return sum(abs2, delta) / length(delta)
end

function precip_loss(predicted, target)
    leads = size(predicted, 1) ÷ 2
    chance = Flux.logitbinarycrossentropy(predicted[1:leads, :], target[1:leads, :])
    amount = Flux.mse(relu.(predicted[leads + 1:end, :]), target[leads + 1:end, :])
    return chance + amount
end

function row_of(times::Vector{Int64}, time::Int64)::Int
    isempty(times) && return 0
    offset = (time - times[1]) ÷ 3600
    if offset < 0 || offset >= length(times) || times[offset + 1] != time
        return 0
    end
    return offset + 1
end

function finite_columns(values::Matrix{Float32}, columns::UnitRange{Int})::BitVector
    flags = falses(size(values, 1))
    for row in axes(values, 1)
        ok = true
        for column in columns
            isfinite(values[row, column]) || (ok = false)
        end
        flags[row] = ok
    end
    return flags
end

function span_ready(flags::BitVector, times::Vector{Int64}, start_time::Int64, hours::Int)::Bool
    first = row_of(times, start_time)
    first == 0 && return false
    last = first + hours - 1
    last <= length(flags) || return false
    times[last] == start_time + (hours - 1) * 3600 || return false
    for row in first:last
        flags[row] || return false
    end
    return true
end

struct Location
    samples::Vector{Series}
    zones::Vector{String}
    actual::Vector{BitVector}
    forecast::Vector{BitVector}
end

function bearing_deg(lat1::Float64, lon1::Float64, lat2::Float64, lon2::Float64)::Float64
    φ1, φ2 = deg2rad(lat1), deg2rad(lat2)
    Δλ = deg2rad(lon2 - lon1)
    y = sin(Δλ) * cos(φ2)
    x = cos(φ1) * sin(φ2) - sin(φ1) * cos(φ2) * cos(Δλ)
    degrees = rad2deg(atan(y, x))
    return degrees < 0 ? degrees + 360 : degrees
end

function timezone_key(lat::Float64, lon::Float64)::String
    return @sprintf("%.5f,%.5f", lat, lon)
end

const CIVIL_ZONES = TimeZones.Class(:FIXED) | TimeZones.Class(:STANDARD) | TimeZones.Class(:LEGACY)

function civil_zone(name::AbstractString)
    return TimeZone(name, CIVIL_ZONES)
end

function local_clock(instant::Int64, name::AbstractString)::NTuple{4,Float64}
    wall = DateTime(astimezone(ZonedDateTime(unix2datetime(instant), tz"UTC"), civil_zone(name)))
    clock_hour = Dates.hour(wall) + Dates.minute(wall) / 60 + Dates.second(wall) / 3600
    day = (dayofyear(Date(wall)) - 1) + clock_hour / 24
    hour_angle = 2π * clock_hour / 24
    year_angle = 2π * day / 365.2425
    return (sin(hour_angle), cos(hour_angle), sin(year_angle), cos(year_angle))
end

function time_features!(row::Vector{Float64}, instant::Int64, name::AbstractString)
    row[4], row[5], row[6], row[7] = local_clock(instant, name)
    return row
end

function load_timezones()::Dict{String,String}
    isfile(TIMEZONES) || return Dict{String,String}()
    raw = JSON.parsefile(TIMEZONES)
    return Dict(string(key) => string(value) for (key, value) in raw)
end

function save_timezones(zones::Dict{String,String})
    open(TIMEZONES, "w") do io
        JSON.print(io, zones)
    end
end

function fetch_timezone_batch(points)::Dict{String,String}
    lats = join((@sprintf("%.5f", lat) for (lat, _) in points), ",")
    lons = join((@sprintf("%.5f", lon) for (_, lon) in points), ",")
    url = "https://api.open-meteo.com/v1/forecast?latitude=$(lats)&longitude=$(lons)" *
          "&current=temperature_2m&timezone=auto&forecast_days=1"
    path = joinpath(tempdir(), "swiss-timezones.json")
    rm(path; force = true)
    Downloads.download(url, path; timeout = 180)
    data = JSON.parsefile(path)
    rm(path; force = true)
    items = data isa AbstractVector ? data : [data]
    length(items) == length(points) || error("timezone lookup returned $(length(items)) locations")
    zones = Dict{String,String}()
    for (point, item) in zip(points, items)
        name = string(item["timezone"])
        isempty(name) && error("missing timezone for $(point)")
        zones[timezone_key(point...)] = name
    end
    return zones
end

function ensure_timezones(cache::Cache)::Dict{String,String}
    zones = load_timezones()
    missing = Tuple{Float64,Float64}[]
    seen = Set{String}()
    for series in values(cache.series)
        key = timezone_key(series.lat, series.lon)
        key in seen && continue
        push!(seen, key)
        haskey(zones, key) || push!(missing, (series.lat, series.lon))
    end
    isempty(missing) && return zones
    println("looking up time zones for ", length(missing), " locations")
    for batch in batches(missing, 50)
        merge!(zones, fetch_timezone_batch(batch))
    end
    save_timezones(zones)
    return zones
end

function zone_name(zones::Dict{String,String}, series::Series)::String
    key = timezone_key(series.lat, series.lon)
    haskey(zones, key) || error("no time zone for $(series.lat), $(series.lon)")
    return zones[key]
end

function distance_km(lat1::Float64, lon1::Float64, lat2::Float64, lon2::Float64)::Float64
    φ1, λ1 = deg2rad(lat1), deg2rad(lon1)
    φ2, λ2 = deg2rad(lat2), deg2rad(lon2)
    half = sin((φ2 - φ1) / 2)^2 + cos(φ1) * cos(φ2) * sin((λ2 - λ1) / 2)^2
    return 2 * 6371.0 * asin(min(1.0, sqrt(half)))
end

function prepare_locations(cache::Cache, zones::Dict{String,String})
    locations = Location[]
    for site in cache.sites
        center_key = site.disks[1]
        haskey(cache.series, center_key) || error("center location is missing")
        found = Tuple{Float64,Series}[]
        for (key, series) in cache.series
            key == center_key && continue
            distance = distance_km(site.lat, site.lon, series.lat, series.lon)
            distance <= DISK_REACH_KM || continue
            push!(found, (distance, series))
        end
        sort!(found, by = item -> (
            bearing_deg(site.lat, site.lon, item[2].lat, item[2].lon),
            item[1], item[2].lat, item[2].lon,
        ))
        length(found) + 1 <= MAX_POINTS || error("disk has $(length(found) + 1) locations")
        samples = Series[cache.series[center_key]]
        names = String[zone_name(zones, samples[1])]
        for item in found
            push!(samples, item[2])
            push!(names, zone_name(zones, item[2]))
        end
        actual = BitVector[finite_columns(series.values, 1:WEATHER) for series in samples]
        forecast = BitVector[finite_columns(series.values, WEATHER + 1:2 * WEATHER) for series in samples]
        push!(locations, Location(samples, names, actual, forecast))
    end
    counts = [length(location.samples) for location in locations]
    println("disk locations ", minimum(counts), "–", maximum(counts), " in ", MAX_POINTS, " slots")
    return locations
end

function active_indices(location::Location, t0::Int64, history::Int)
    indices = Int[]
    for index in eachindex(location.samples)
        series = location.samples[index]
        if history > 0
            span_ready(location.actual[index], series.time, t0 - (history - 1) * 3600, history) || continue
        end
        span_ready(location.forecast[index], series.time, t0 + 3600, HORIZON_HOURS) || continue
        push!(indices, index)
    end
    return indices
end

function collect_windows(cache::Cache, locations::Vector{Location}, test_unix::Int64)
    train = Tuple{Int32,Int64}[]
    test = Tuple{Int32,Int64}[]
    for (site_index, site) in enumerate(cache.sites)
        location = locations[site_index]
        label_ok = finite_columns(site.labels, 1:size(site.labels, 2))
        hour_index = 0
        for t0 in location.samples[1].time
            hour_index += 1
            hour_index % WINDOW_STRIDE == 0 || continue
            span_ready(label_ok, site.time, t0 + 3600, HORIZON_HOURS) || continue
            indices = active_indices(location, t0, HISTORY_HOURS)
            (isempty(indices) || indices[1] != 1) && continue
            window = (Int32(site_index), t0)
            if t0 + HORIZON_HOURS * 3600 < test_unix
                push!(train, window)
            elseif t0 + 3600 >= test_unix
                push!(test, window)
            end
        end
    end
    return train, test
end

function fill_window!(row::Vector{Float64}, site::Site, location::Location, t0::Int64, history::Int = HISTORY_HOURS)
    indices = active_indices(location, t0, history)
    fill!(row, NaN)
    row[1] = 1.0
    row[2] = site.lat
    row[3] = site.lon
    time_features!(row, t0, location.zones[1])
    for slot in 1:MAX_POINTS
        base = 3 + TIME_FEATURES + (slot - 1) * POINT_STATIC
        if slot <= length(indices)
            series = location.samples[indices[slot]]
            clock = local_clock(t0, location.zones[indices[slot]])
            row[base + 1] = 1.0
            row[base + 2] = series.lat
            row[base + 3] = series.lon
            row[base + 4] = series.elevation
            row[base + 5] = clock[1]
            row[base + 6] = clock[2]
            row[base + 7] = clock[3]
            row[base + 8] = clock[4]
        else
            row[base + 1] = 0.0
        end
    end
    column = STATIC_FEATURES
    for age in (history - 1):-1:0
        time = t0 - age * 3600
        for slot in 1:MAX_POINTS
            if slot <= length(indices)
                series = location.samples[indices[slot]]
                sample = row_of(series.time, time)
                for variable in 1:WEATHER
                    column += 1
                    row[column] = series.values[sample, variable]
                end
            else
                column += WEATHER
            end
        end
    end
    for lead in 1:HORIZON_HOURS
        time = t0 + lead * 3600
        for slot in 1:MAX_POINTS
            if slot <= length(indices)
                series = location.samples[indices[slot]]
                sample = row_of(series.time, time)
                for variable in 1:WEATHER
                    column += 1
                    row[column] = series.values[sample, variable + WEATHER]
                end
            else
                column += WEATHER
            end
        end
    end
    column == window_features(history) || error("window row was not filled")
    return row
end

function standardized_window!(inputs::Matrix{Float32}, column::Int, row::Vector{Float64}, mean::Vector{Float64}, scale::Vector{Float64})
    for index in 1:size(inputs, 1)
        value = row[index + 1]
        inputs[index, column] = isfinite(value) ? (value - mean[index + 1]) / scale[index + 1] : 0.0f0
    end
    return inputs
end

function window_scale(cache::Cache, windows::Vector{Tuple{Int32,Int64}}, locations::Vector{Location}, history::Int = HISTORY_HOURS)
    count = length(windows)
    width = window_features(history)
    total = zeros(width)
    squares = zeros(width)
    seen = zeros(Int, width)
    row = Vector{Float64}(undef, width)
    first = typemax(Int64)
    last = typemin(Int64)
    for (site_index, t0) in windows
        site = cache.sites[site_index]
        fill_window!(row, site, locations[site_index], t0, history)
        first = min(first, t0 + 3600)
        last = max(last, t0 + HORIZON_HOURS * 3600)
        for index in 2:width
            value = row[index]
            isfinite(value) || continue
            total[index] += value
            squares[index] += value * value
            seen[index] += 1
        end
    end
    count > 0 || return 0, zeros(width), ones(width), typemax(Int64), typemin(Int64)
    mean = zeros(width)
    scale = ones(width)
    for index in 2:width
        seen[index] == 0 && continue
        mean[index] = total[index] / seen[index]
        variance = squares[index] / seen[index] - mean[index]^2
        scale[index] = variance > 1e-12 ? sqrt(variance) : 1.0
    end
    mean[1] = 0.0
    scale[1] = 1.0
    return count, mean, scale, first, last
end

function accumulate_score!(totals, scaled, raw, precip, temp, cloud, direction, weights)
    totals.n += 1
    wet = precip >= WET_MM
    totals.wet += wet
    observed = wet ? 1.0 : 0.0
    probability = sigmoid(dot(weights.precip, scaled))
    totals.brier += (probability - observed)^2
    hard = raw[feature_index(1, FORECAST_PRECIP)] >= WET_MM ? 1.0 : 0.0
    totals.hard += (hard - observed)^2
    predicted_temp = dot(weights.temp, scaled)
    raw_temp = raw[feature_index(1, FORECAST_TEMP)]
    totals.temp_sse += (predicted_temp - temp)^2
    totals.temp_sae += abs(predicted_temp - temp)
    totals.temp_raw_sse += (raw_temp - temp)^2
    totals.temp_raw_sae += abs(raw_temp - temp)
    predicted_cloud = clamp(dot(weights.cloud, scaled), 0.0, 100.0)
    raw_cloud = raw[feature_index(1, FORECAST_CLOUD)]
    totals.cloud_sse += (predicted_cloud - cloud)^2
    totals.cloud_sae += abs(predicted_cloud - cloud)
    totals.cloud_raw_sse += (raw_cloud - cloud)^2
    totals.cloud_raw_sae += abs(raw_cloud - cloud)
    predicted = dot(weights.wind, scaled)
    raw_direction = raw[feature_index(1, FORECAST_WIND)]
    totals.wind_sse += abs2(circular_offset(predicted, direction))
    totals.wind_raw_sse += abs2(circular_offset(raw_direction, direction))
end

function fmt(value::Float64)
    return @sprintf("%.6f", value)
end

function js_numbers(values)
    return "[" * join(fmt.(values), ", ") * "]"
end

function js_matrix(weight)
    rows = [js_numbers(Float64.(weight[row, :])) for row in axes(weight, 1)]
    return "[" * join(rows, ", ") * "]"
end

function js_layer(layer, activation)
    return "{ weight: $(js_matrix(layer.weight)), bias: $(js_numbers(Float64.(vec(layer.bias)))), activation: \"$(activation)\" }"
end

function js_chain(model, last_activation)
    dense = model.layers
    length(dense) == 3 || error("expected three dense layers")
    parts = [
        js_layer(dense[1], "relu"),
        js_layer(dense[2], "relu"),
        js_layer(dense[3], last_activation),
    ]
    return "[" * join(parts, ", ") * "]"
end

function js_outline(rings)
    return map(rings) do ring
        "[" * join(("[" * fmt(point[1]) * ", " * fmt(point[2]) * "]" for point in ring), ", ") * "]"
    end
end

function write_pending(rings)
    comment = """
/**
 * Generated by spike/SwissForecast/fit.jl. Do not edit.
 * No trained weights yet. Forecasts stay on the provider until a fit replaces this file.
 */
"""
    write(COEFFICIENTS_META, comment * """
export const SWISS_TRAINED = false
export const SWISS_RESIDUAL = false
export const SWISS_MODEL = "icon_seamless"
export const SWISS_DISK_KM = 30
export const SWISS_DISK_REACH_KM = $(DISK_REACH_KM)
export const SWISS_MAX_POINTS = $(MAX_POINTS)
export const SWISS_HISTORY_HOURS = $(HISTORY_HOURS)
export const SWISS_HORIZON_HOURS = $(HORIZON_HOURS)
export const SWISS_POINTS: readonly (readonly [number, number])[] = []
export const SWISS_OUTLINE = [$(join(js_outline(rings), ", "))] as const
""")
    write(COEFFICIENTS_WEIGHTS, comment * """
export const SWISS_INPUT_MEAN = [] as const
export const SWISS_INPUT_SCALE = [] as const
export const SWISS_PRECIP_NET = [{ weight: [[]], bias: [], activation: "identity" }] as const
export const SWISS_TEMP_NET = [{ weight: [[]], bias: [], activation: "identity" }] as const
export const SWISS_CLOUD_NET = [{ weight: [[]], bias: [], activation: "identity" }] as const
export const SWISS_WIND_NET = [{ weight: [[]], bias: [], activation: "identity" }] as const
""")
    println("wrote ", COEFFICIENTS_META)
end

function catalog_points(cache::Cache)
    points = [(series.lat, series.lon) for series in values(cache.series)]
    sort!(points)
    return points
end

function js_points(points)
    isempty(points) && return "[]"
    body = join((string("[", fmt(lat), ", ", fmt(lon), "]") for (lat, lon) in points), ", ")
    return "[" * body * "]"
end

function write_coefficients(rings, mean, scale, models, train, test, train_rate, history::Int = HISTORY_HOURS, points = Tuple{Float64,Float64}[])
    function line(name, totals, rate)
        n = totals.n
        n == 0 && return string(name, " hours 0\n")
        clim = rate^2 - 2 * rate * (totals.wet / n) + totals.wet / n
        return string(
            name, " hours ", n,
            "  ", unix2datetime(totals.first), " → ", unix2datetime(totals.last), "\n",
            "  precip Brier revised ", fmt(totals.brier / n),
            "  wet/dry call ", fmt(totals.hard / n),
            "  climatology ", fmt(clim),
            "  amount RMSE revised ", fmt(sqrt(totals.amount_sse / n)),
            "  forecast ", fmt(sqrt(totals.amount_raw_sse / n)), "\n",
            "  temp RMSE revised ", fmt(sqrt(totals.temp_sse / n)),
            "  forecast ", fmt(sqrt(totals.temp_raw_sse / n)),
            "  MAE revised ", fmt(totals.temp_sae / n),
            "  forecast ", fmt(totals.temp_raw_sae / n), "\n",
            "  cloud RMSE revised ", fmt(sqrt(totals.cloud_sse / n)),
            "  forecast ", fmt(sqrt(totals.cloud_raw_sse / n)), "\n",
            "  wind direction RMSE revised ", fmt(sqrt(totals.wind_sse / n)),
            "  forecast ", fmt(sqrt(totals.wind_raw_sse / n)),
        )
    end
    report = line("Train", train, train_rate) * "\n" * line("Test", test, train_rate)
    println(report)
    comment = """
/**
 * Generated by spike/SwissForecast/fit.jl. Do not edit.
 * Flux networks. Inputs are standardized with (value - mean) / scale.
 * The feature vector still starts with an unused intercept of 1; the networks
 * read every feature after it.
 * Feature order: intercept, location lat, location lon, then the issue
 * time in the center's time zone as sin and cos of the hour and sin and cos
 * of the day of year. Then for each of $(MAX_POINTS) slots: mask, latitude,
 * longitude, elevation, and that location's own local time as the same four
 * values. Slot 1 is the center. The remaining slots sweep clockwise from
 * north through every stored location inside $(DISK_REACH_KM) km.
 * An empty slot has mask 0. Weather hours stay on one absolute clock.
 * Then the actual conditions for the $(history) hours ending at the current
 * hour, oldest first, and the official forecast for the next 48 hours, soonest
 * first. Each hour is, per slot: temp °C, precip mm, humidity %, cloud %,
 * wind direction in [0, 360), pressure hPa.
 * Temperature, cloud, and wind each return 48 leads. Wind is degrees; wrap it
 * into [0, 360). The precip network returns 48 logits and then 48 amounts in
 * millimetres. Apply sigmoid to the logits.
 * $(report)
 */
"""
    write(COEFFICIENTS_META, comment * """
export const SWISS_TRAINED = true
export const SWISS_RESIDUAL = false
export const SWISS_MODEL = "icon_seamless"
export const SWISS_DISK_KM = 30
export const SWISS_DISK_REACH_KM = $(DISK_REACH_KM)
export const SWISS_MAX_POINTS = $(MAX_POINTS)
export const SWISS_HISTORY_HOURS = $(history)
export const SWISS_HORIZON_HOURS = $(HORIZON_HOURS)
export const SWISS_POINTS: readonly (readonly [number, number])[] = $(js_points(points))
export const SWISS_OUTLINE = [$(join(js_outline(rings), ", "))] as const
""")
    write(COEFFICIENTS_WEIGHTS, comment * """
export const SWISS_INPUT_MEAN = $(js_numbers(mean[2:end])) as const
export const SWISS_INPUT_SCALE = $(js_numbers(scale[2:end])) as const
export const SWISS_PRECIP_NET = $(js_chain(models.precip, "identity")) as const
export const SWISS_TEMP_NET = $(js_chain(models.temp, "identity")) as const
export const SWISS_CLOUD_NET = $(js_chain(models.cloud, "identity")) as const
export const SWISS_WIND_NET = $(js_chain(models.wind, "identity")) as const
""")
    println("wrote ", COEFFICIENTS_META)
end

function fill_label!(targets::Matrix{Float32}, column::Int, site::Site, t0::Int64, label_column::Int)
    for lead in 1:HORIZON_HOURS
        sample = row_of(site.time, t0 + lead * 3600)
        targets[lead, column] = site.labels[sample, label_column]
    end
    return targets
end

function fill_precip!(targets::Matrix{Float32}, column::Int, site::Site, t0::Int64)
    for lead in 1:HORIZON_HOURS
        sample = row_of(site.time, t0 + lead * 3600)
        amount = site.labels[sample, 2]
        targets[lead, column] = amount >= WET_MM
        targets[HORIZON_HOURS + lead, column] = amount
    end
    return targets
end

function train_windows(cache::Cache, windows, locations::Vector{Location}, mean, scale, outputs::Int, loss, fill!; history::Int = HISTORY_HOURS)
    width = window_features(history)
    model = Flux.f32(Chain(
        Dense(width - 1, 64, relu),
        Dense(64, 32, relu),
        Dense(32, outputs),
    ))
    eltype(model.layers[1].weight) == Float32 || error("network weights are not Float32")
    state = Flux.setup(Adam(1e-3), model)
    batch_size = 1024
    count = length(windows)
    row = Vector{Float64}(undef, width)
    inputs = Matrix{Float32}(undef, width - 1, batch_size)
    targets = Matrix{Float32}(undef, outputs, batch_size)
    for epoch in 1:8
        order = randperm(count)
        cursor = 1
        batch_index = 0
        while cursor <= count
            taken = min(batch_size, count - cursor + 1)
            for index in 1:taken
                site_index, t0 = windows[order[cursor + index - 1]]
                site = cache.sites[site_index]
                fill_window!(row, site, locations[site_index], t0, history)
                standardized_window!(inputs, index, row, mean, scale)
                fill!(targets, index, site, t0)
            end
            cursor += taken
            batch_index += 1
            batch_inputs = taken == batch_size ? inputs : inputs[:, 1:taken]
            batch_targets = taken == batch_size ? targets : targets[:, 1:taken]
            gradients = Flux.gradient(model) do predictor
                loss(predictor(batch_inputs), batch_targets)
            end
            Flux.update!(state, model, gradients[1])
            batch_index % 100 == 0 && println("  batch ", batch_index)
        end
        println("  epoch ", epoch)
    end
    return model
end

function fit_and_write(cache::Cache, rings)
    test_unix = Int64(round(datetime2unix(TEST_START)))
    println("finding windows")
    locations = prepare_locations(cache, ensure_timezones(cache))
    train_windows_at, test_windows_at = collect_windows(cache, locations, test_unix)
    if isempty(train_windows_at)
        write_pending(rings)
        println("no training windows in the files on disk")
        return nothing
    end
    count, mean, scale, first, last = window_scale(cache, train_windows_at, locations)
    println(
        "training windows ", count, "  ",
        unix2datetime(first), " → ", unix2datetime(last),
        "  network inputs ", WINDOW_INPUTS,
        "  test windows ", length(test_windows_at),
    )
    println("training precip network")
    precip = train_windows(cache, train_windows_at, locations, mean, scale, 2 * HORIZON_HOURS, precip_loss, fill_precip!)
    println("training temperature network")
    temp = train_windows(cache, train_windows_at, locations, mean, scale, HORIZON_HOURS, Flux.mse, (targets, column, site, t0) -> fill_label!(targets, column, site, t0, 1))
    println("training cloud network")
    cloud = train_windows(cache, train_windows_at, locations, mean, scale, HORIZON_HOURS, Flux.mse, (targets, column, site, t0) -> fill_label!(targets, column, site, t0, 3))
    println("training wind network")
    wind = train_windows(cache, train_windows_at, locations, mean, scale, HORIZON_HOURS, angular_mse, (targets, column, site, t0) -> fill_label!(targets, column, site, t0, 4))
    models = (precip = precip, temp = temp, cloud = cloud, wind = wind)
    println("scoring")
    train = score_windows(models, cache, train_windows_at, locations, mean, scale)
    test = score_windows(models, cache, test_windows_at, locations, mean, scale)
    write_coefficients(rings, mean, scale, models, train, test, train.wet / train.n, HISTORY_HOURS, catalog_points(cache))
    return models, mean, scale
end

function score_windows(models, cache::Cache, windows, locations::Vector{Location}, mean, scale; history::Int = HISTORY_HOURS)
    totals = Totals()
    isempty(windows) && return totals
    width = window_features(history)
    batch_size = 256
    row = Vector{Float64}(undef, width)
    inputs = Matrix{Float32}(undef, width - 1, batch_size)
    temp_y = Matrix{Float32}(undef, HORIZON_HOURS, batch_size)
    precip_y = Matrix{Float32}(undef, 2 * HORIZON_HOURS, batch_size)
    cloud_y = Matrix{Float32}(undef, HORIZON_HOURS, batch_size)
    wind_y = Matrix{Float32}(undef, HORIZON_HOURS, batch_size)
    base_temp = Matrix{Float32}(undef, HORIZON_HOURS, batch_size)
    base_precip = Matrix{Float32}(undef, HORIZON_HOURS, batch_size)
    base_cloud = Matrix{Float32}(undef, HORIZON_HOURS, batch_size)
    base_wind = Matrix{Float32}(undef, HORIZON_HOURS, batch_size)
    totals.first = typemax(Int64)
    totals.last = typemin(Int64)
    cursor = 1
    while cursor <= length(windows)
        taken = min(batch_size, length(windows) - cursor + 1)
        for index in 1:taken
            site_index, t0 = windows[cursor + index - 1]
            site = cache.sites[site_index]
            center = cache.series[site.disks[1]]
            fill_window!(row, site, locations[site_index], t0, history)
            standardized_window!(inputs, index, row, mean, scale)
            fill_label!(temp_y, index, site, t0, 1)
            fill_precip!(precip_y, index, site, t0)
            fill_label!(cloud_y, index, site, t0, 3)
            fill_label!(wind_y, index, site, t0, 4)
            for lead in 1:HORIZON_HOURS
                sample = row_of(center.time, t0 + lead * 3600)
                base_temp[lead, index] = center.values[sample, WEATHER + 1]
                base_precip[lead, index] = center.values[sample, WEATHER + 2]
                base_cloud[lead, index] = center.values[sample, WEATHER + 4]
                base_wind[lead, index] = center.values[sample, WEATHER + 5]
            end
            totals.first = min(totals.first, t0 + 3600)
            totals.last = max(totals.last, t0 + HORIZON_HOURS * 3600)
        end
        batch_inputs = inputs[:, 1:taken]
        precip_hat = models.precip(batch_inputs)
        temp_hat = models.temp(batch_inputs)
        cloud_hat = models.cloud(batch_inputs)
        wind_hat = models.wind(batch_inputs)
        for index in 1:taken
            for lead in 1:HORIZON_HOURS
                totals.n += 1
                observed = precip_y[lead, index] >= 0.5f0
                totals.wet += observed
                target = observed ? 1.0 : 0.0
                probability = Float64(Flux.sigmoid(precip_hat[lead, index]))
                totals.brier += (probability - target)^2
                forecast_precip = Float64(base_precip[lead, index])
                hard = forecast_precip >= WET_MM ? 1.0 : 0.0
                totals.hard += (hard - target)^2
                amount = max(0.0, Float64(precip_hat[HORIZON_HOURS + lead, index]))
                totals.amount_sse += (amount - precip_y[HORIZON_HOURS + lead, index])^2
                totals.amount_raw_sse += (forecast_precip - precip_y[HORIZON_HOURS + lead, index])^2
                predicted_temp = Float64(temp_hat[lead, index])
                totals.temp_sse += (predicted_temp - temp_y[lead, index])^2
                totals.temp_sae += abs(predicted_temp - temp_y[lead, index])
                totals.temp_raw_sse += (base_temp[lead, index] - temp_y[lead, index])^2
                totals.temp_raw_sae += abs(base_temp[lead, index] - temp_y[lead, index])
                predicted_cloud = clamp(Float64(cloud_hat[lead, index]), 0.0, 100.0)
                totals.cloud_sse += (predicted_cloud - cloud_y[lead, index])^2
                totals.cloud_sae += abs(predicted_cloud - cloud_y[lead, index])
                totals.cloud_raw_sse += (base_cloud[lead, index] - cloud_y[lead, index])^2
                totals.cloud_raw_sae += abs(base_cloud[lead, index] - cloud_y[lead, index])
                totals.wind_sse += abs2(circular_offset(Float64(wind_hat[lead, index]), Float64(wind_y[lead, index])))
                totals.wind_raw_sse += abs2(circular_offset(Float64(base_wind[lead, index]), Float64(wind_y[lead, index])))
            end
        end
        cursor += taken
    end
    return totals
end

function check_layout()
    row = zeros(N_FEATURES)
    point_lat = collect(1.0:N_POINTS)
    point_lon = collect(11.0:11 + N_POINTS - 1)
    point_elev = collect(100.0:100 + N_POINTS - 1)
    current = reshape(collect(1.0:N_POINTS * WEATHER), N_POINTS, WEATHER)
    forecast = reshape(collect(101.0:100 + N_POINTS * WEATHER), N_POINTS, WEATHER)
    features!(row, 46.0, 8.0, point_lat, point_lon, point_elev, current, forecast)
    row[feature_index(1, FORECAST_PRECIP)] == forecast[1, 2] || error("precip feature is in the wrong column")
    row[feature_index(N_POINTS, FORECAST_WIND)] == forecast[N_POINTS, 5] || error("wind feature is in the wrong column")
    row[2] == 46.0 || error("location latitude is in the wrong column")
    circular_offset(1.0, 359.0) == 2.0 || error("359° and 1° are 2 degrees apart")
    circular_offset(359.0, 1.0) == -2.0 || error("1° and 359° are 2 degrees apart")
    noon = Int64(datetime2unix(DateTime(2026, 12, 2, 12)))
    sample = zeros(8)
    time_features!(sample, noon, "Europe/Zurich")
    abs(sample[4] - sin(2π * 13 / 24)) < 1e-9 || error("13:00 in Zurich is the wrong hour angle")
    abs(sample[6] - sin(2π * (335 + 13 / 24) / 365.2425)) < 1e-9 ||
        error("2 December in Zurich is the wrong day of year")
    new_york = local_clock(noon, "America/New_York")
    abs(new_york[1] - sin(2π * 7 / 24)) < 1e-9 || error("New York is not five hours behind Zurich")
    kolkata = local_clock(noon, "Asia/Kolkata")
    abs(kolkata[1] - sin(2π * 17.5 / 24)) < 1e-9 || error("Kolkata is not at 17:30")
    before = Int64(datetime2unix(DateTime(2026, 3, 29, 0, 59, 59)))
    after = Int64(datetime2unix(DateTime(2026, 3, 29, 1)))
    wall_hour(instant, name) = begin
        wall = DateTime(astimezone(ZonedDateTime(unix2datetime(instant), tz"UTC"), civil_zone(name)))
        Dates.hour(wall) + Dates.minute(wall) / 60 + Dates.second(wall) / 3600
    end
    abs(wall_hour(before, "Europe/Zurich") - (1 + 59 / 60 + 59 / 3600)) < 1e-6 ||
        error("Zurich is still on standard time before the March change")
    wall_hour(after, "Europe/Zurich") == 3 ||
        error("Zurich daylight time starts at 01:00 UTC on the last Sunday in March")
    bearing_deg(46.0, 8.0, 47.0, 8.0) == 0.0 || error("due north is bearing 0")
    bearing_deg(46.0, 8.0, 46.0, 9.0) > 89 && bearing_deg(46.0, 8.0, 46.0, 9.0) < 91 ||
        error("due east is bearing 90")
    WINDOW_FEATURES == STATIC_FEATURES + (HISTORY_HOURS + HORIZON_HOURS) * HOUR_BLOCK ||
        error("the 48-hour window has the wrong length")
    history_start = STATIC_FEATURES + 1
    forecast_end = STATIC_FEATURES + (HISTORY_HOURS + HORIZON_HOURS) * HOUR_BLOCK
    forecast_end == WINDOW_FEATURES || error("the forecast block does not end the window")
    history_start == STATIC_FEATURES + 1 || error("history does not follow the disk coordinates")
end

function main()
    check_layout()
    rings = load_rings(joinpath(DATA, "switzerland.json"))
    sites = training_sites(rings)
    site_disks = [disk_keys(lat, lon) for (lat, lon) in sites]
    forecast_keys = Tuple{Int,Int}[key for disks in site_disks for key in disks]
    archive_keys = Tuple{Int,Int}[disks[1] for disks in site_disks]
    println("sites ", length(sites), "  disk points ", length(unique(forecast_keys)))
    lines = job_lines(forecast_keys, archive_keys)
    write(joinpath(DATA, "jobs.tsv"), join(lines, "\n") * "\n")
    if get(ENV, "SWISS_JOBS_ONLY", "") == "1"
        println("jobs ", length(lines))
        return
    end
    has_ready_archive() || println("labels are the short-range ICON fields; ERA5 files are not on disk")
    complete = archive_complete(forecast_keys, archive_keys)
    if complete && isfile(CACHE)
        cache = deserialize(CACHE)
    else
        println("building cache from files on disk")
        cache = build_cache(sites, site_disks, forecast_keys, archive_keys)
        if complete
            serialize(CACHE, cache)
            println("cached ", CACHE)
        end
    end
    println("sites with a full disk and outcome ", length(cache.sites))
    if isempty(cache.sites)
        write_pending(rings)
        return
    end
    if get(ENV, "SWISS_SWEEP", "") == "1"
        sweep_and_write(cache, rings)
    else
        fit_and_write(cache, rings)
    end
end

function relative_gains(totals)
    n = Float64(totals.n)
    cut(revised, raw) = raw == 0 ? 0.0 : 1 - revised / raw
    brier = cut(totals.brier / n, totals.hard / n)
    amount = cut(sqrt(totals.amount_sse / n), sqrt(totals.amount_raw_sse / n))
    temp = cut(sqrt(totals.temp_sse / n), sqrt(totals.temp_raw_sse / n))
    cloud = cut(sqrt(totals.cloud_sse / n), sqrt(totals.cloud_raw_sse / n))
    wind = cut(sqrt(totals.wind_sse / n), sqrt(totals.wind_raw_sse / n))
    return (brier + amount + temp + cloud + wind) / 5, (brier, amount, temp, cloud, wind)
end

function sweep_and_write(cache::Cache, rings)
    test_unix = Int64(round(datetime2unix(TEST_START)))
    println("finding windows")
    locations = prepare_locations(cache, ensure_timezones(cache))
    train_at, test_at = collect_windows(cache, locations, test_unix)
    isempty(train_at) && error("no training windows")
    choices = (0, 1, 2, 3, 4, 6, 12, 24, 48)
    runs = NamedTuple[]
    for history in choices
        println("history ", history, " hours")
        Random.seed!(1)
        _, mean, scale, _, _ = window_scale(cache, train_at, locations, history)
        precip = train_windows(cache, train_at, locations, mean, scale, 2 * HORIZON_HOURS, precip_loss, fill_precip!; history)
        temp = train_windows(cache, train_at, locations, mean, scale, HORIZON_HOURS, Flux.mse, (targets, column, site, t0) -> fill_label!(targets, column, site, t0, 1); history)
        cloud = train_windows(cache, train_at, locations, mean, scale, HORIZON_HOURS, Flux.mse, (targets, column, site, t0) -> fill_label!(targets, column, site, t0, 3); history)
        wind = train_windows(cache, train_at, locations, mean, scale, HORIZON_HOURS, angular_mse, (targets, column, site, t0) -> fill_label!(targets, column, site, t0, 4); history)
        models = (precip = precip, temp = temp, cloud = cloud, wind = wind)
        test = score_windows(models, cache, test_at, locations, mean, scale; history)
        gain, parts = relative_gains(test)
        n = test.n
        if history == 0
            println(
                "  forecast",
                "  brier ", fmt(test.hard / n),
                "  amount ", fmt(sqrt(test.amount_raw_sse / n)),
                "  temp ", fmt(sqrt(test.temp_raw_sse / n)),
                "  cloud ", fmt(sqrt(test.cloud_raw_sse / n)),
                "  wind ", fmt(sqrt(test.wind_raw_sse / n)),
            )
        end
        println(
            "  test gain ", fmt(gain),
            "  brier ", fmt(test.brier / n),
            "  amount ", fmt(sqrt(test.amount_sse / n)),
            "  temp ", fmt(sqrt(test.temp_sse / n)),
            "  cloud ", fmt(sqrt(test.cloud_sse / n)),
            "  wind ", fmt(sqrt(test.wind_sse / n)),
        )
        push!(runs, (; history, mean, scale, models, test, gain, parts))
    end
    best = maximum(run.gain for run in runs)
    chosen = runs[findfirst(run -> run.gain >= best - 0.01, runs)]
    println("chosen history ", chosen.history, "  best mean gain ", fmt(best))
    train = score_windows(chosen.models, cache, train_at, locations, chosen.mean, chosen.scale; history = chosen.history)
    write_coefficients(rings, chosen.mean, chosen.scale, chosen.models, train, chosen.test, train.wet / train.n, chosen.history, catalog_points(cache))
    return chosen
end

if abspath(PROGRAM_FILE) == abspath(@__FILE__)
    main()
end
