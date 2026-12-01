# Lugano 1 km nowcast. Reads the Swiss spike's lugano_jobs.tsv files and does not download them.

using Dates
using JSON
using Printf
using LocalNowcast

const TAU_HOURS = (1, 2, 3, 6, 12, 24)
const JOBS = normpath(@__DIR__, "..", "SwissForecast", "data", "lugano_jobs.tsv")

module SwissFit
    source = read(normpath(@__DIR__, "..", "SwissForecast", "fit.jl"), String)
    source = replace(source, "@__DIR__" => "raw\"" * escape_string(dirname(normpath(@__DIR__, "..", "SwissForecast", "fit.jl"))) * "\"")
    source = replace(source, "\nusing Flux\n" => "\n")
    source = replace(source, r"\nmain\(\)\s*$" => "\n")
    endswith(strip(source), "main()") && error("failed to strip the Swiss training entry point")
    include_string(@__MODULE__, source)
end

struct Download
    path::String
    key::Tuple{Int,Int}
    archive::Bool
end

function quantize(lat::Float64, lon::Float64)::Tuple{Int,Int}
    return (round(Int, lat * 100), round(Int, lon * 100))
end

function parse_jobs(path)::Vector{Download}
    jobs = Download[]
    for line in eachline(path)
        isempty(strip(line)) && continue
        file, url = split(line, '\t')
        lat = parse(Float64, match(r"latitude=(-?\d+(?:\.\d+)?)", url).captures[1])
        lon = parse(Float64, match(r"longitude=(-?\d+(?:\.\d+)?)", url).captures[1])
        push!(jobs, Download(String(file), quantize(lat, lon), occursin("archive-api", url)))
    end
    return jobs
end

function disk_keys(radius::Float64)::Vector{Tuple{Int,Int}}
    return [quantize(lat, lon) for (lat, lon) in SwissForecast.disk_points(LUGANO_LAT, LUGANO_LON, radius)]
end

function ready(path)::Bool
    isfile(path) || return false
    size = filesize(path)
    size > 200 || return false
    tail = open(path) do io
        seek(io, max(0, size - 30))
        strip(read(io, String))
    end
    return endswith(tail, '}') || endswith(tail, ']')
end

function wait_for_jobs(jobs)
    paths = [job.path for job in jobs]
    while true
        done = count(ready, paths)
        println("lugano files ", done, "/", length(paths))
        done == length(paths) && return
        sleep(30)
    end
end

function payload_item(path)
    payload = JSON.parsefile(path)
    return payload isa AbstractVector ? only(payload) : payload
end

function load_forecast(jobs)
    store = SwissFit.Store()
    for job in jobs
        item = payload_item(job.path)
        if !isfinite(store.lat)
            store.lat = Float64(item["latitude"])
            store.lon = Float64(item["longitude"])
            store.elevation = Float64(get(item, "elevation", NaN))
        end
        hourly = item["hourly"]
        times, data = SwissFit.forecast_matrix(hourly)
        speed_now, speed_forecast = SwissFit.day_columns(hourly, "wind_speed_10m")
        (length(speed_now) == length(times) && length(speed_forecast) == length(times)) ||
            error("wind speed length does not match $(job.path)")
        wide = Matrix{Float32}(undef, length(times), size(data, 2) + 2)
        wide[:, 1:end-2] = data
        wide[:, end-1] = Float32.(speed_now)
        wide[:, end] = Float32.(speed_forecast)
        push!(store.chunks, SwissFit.Chunk(times, wide))
    end
    return SwissFit.materialize(store)
end

function load_archive(jobs)
    store = SwissFit.Store()
    for job in jobs
        item = payload_item(job.path)
        if !isfinite(store.lat)
            store.lat = Float64(item["latitude"])
            store.lon = Float64(item["longitude"])
            store.elevation = Float64(get(item, "elevation", NaN))
        end
        times, data = SwissFit.archive_matrix(item["hourly"])
        push!(store.chunks, SwissFit.Chunk(times, data))
    end
    return SwissFit.materialize(store)
end

function value_at(series, time::Int64, column::Int)::Float32
    index = searchsortedfirst(series.time, time)
    (index <= length(series.time) && series.time[index] == time) || return NaN32
    return series.values[index, column]
end

function kilometers(lat::Float64, lon::Float64)::Tuple{Float32,Float32}
    north = (lat - LUGANO_LAT) * (π / 180) * 6371.0
    east = (lon - LUGANO_LON) * (π / 180) * 6371.0 * cos(deg2rad(LUGANO_LAT))
    return (Float32(east), Float32(north))
end

function wind_components(speed::Float32, direction::Float32)::Tuple{Float32,Float32}
    isfinite(speed) || return (NaN32, NaN32)
    speed == 0 && return (0.0f0, 0.0f0)
    isfinite(direction) || return (NaN32, NaN32)
    radians = deg2rad(direction)
    return (-speed * sin(radians), -speed * cos(radians))
end

mutable struct Totals
    n::Vector{Int}
    now::Matrix{Float64}
    icon::Matrix{Float64}
    persist::Matrix{Float64}
    wet::Vector{Int}
    hit_now::Vector{Int}
    hit_icon::Vector{Int}
    hit_persist::Vector{Int}
end

Totals() = Totals(zeros(Int, LEADS), zeros(3, LEADS), zeros(3, LEADS), zeros(3, LEADS), zeros(Int, LEADS), zeros(Int, LEADS), zeros(Int, LEADS), zeros(Int, LEADS))

function accumulate!(totals::Totals, lead::Int, observed, predicted, forecast, persistence)
    totals.n[lead] += 1
    for variable in 1:3
        totals.now[variable, lead] += abs(Float64(predicted[variable] - observed[variable]))
        totals.icon[variable, lead] += abs(Float64(forecast[variable] - observed[variable]))
        totals.persist[variable, lead] += abs(Float64(persistence[variable] - observed[variable]))
    end
    if observed[2] >= WET_MM
        totals.wet[lead] += 1
        predicted[2] >= WET_MM && (totals.hit_now[lead] += 1)
        forecast[2] >= WET_MM && (totals.hit_icon[lead] += 1)
        persistence[2] >= WET_MM && (totals.hit_persist[lead] += 1)
    end
    return totals
end

function mae(totals::Totals, field::Matrix{Float64}, variable::Int, leads)
    count = sum(lead -> totals.n[lead], leads)
    count == 0 && return NaN
    return sum(lead -> field[variable, lead], leads) / count
end

function fill_values!(dest::Vector{Float32}, series, time::Int64, column::Int)::Bool
    for point in eachindex(series)
        value = value_at(series[point], time, column)
        isfinite(value) || return false
        dest[point] = value
    end
    return true
end

function disk_ready(points, archive, time::Int64, samples::Vector{Float32})::Bool
    weather = SwissForecast.WEATHER
    for column in (1, 2, 4, 5, 2 * weather + 1)
        fill_values!(samples, points, time, column) || return false
    end
    for lead in 0:LEADS
        valid = time + lead * 3600
        for column in (weather + 1, weather + 2, weather + 4)
            fill_values!(samples, points, valid, column) || return false
        end
        for column in 1:3
            isfinite(value_at(archive, valid, column)) || return false
        end
    end
    return true
end

function usable_times(points, archive)::Vector{Int64}
    samples = zeros(Float32, 9)
    archive_times = archive.time
    times = Int64[]
    for time in archive_times
        time + LEADS * 3600 <= archive_times[end] || continue
        disk_ready(points, archive, time, samples) || continue
        push!(times, time)
    end
    return times
end

function test_boundary(times::Vector{Int64})::Int64
    isempty(times) && error("no complete hours")
    year = Int64(round(datetime2unix(DateTime(2024, 1, 1))))
    times[1] < year || return Int64(round(datetime2unix(SwissForecast.TEST_START)))
    cut = clamp(floor(Int, 0.75 * length(times)), 1, length(times) - 1)
    return times[cut + 1]
end

function print_split(times::Vector{Int64}, test_unix::Int64)
    year = Int64(round(datetime2unix(DateTime(2024, 1, 1))))
    train_n = count(<(test_unix), times)
    println("usable hours ", unix2datetime(times[1]), " through ", unix2datetime(times[end]), "  ", length(times))
    if times[1] < year
        println("series starts before 2024; training ", train_n, " hours, test from ", unix2datetime(test_unix), " (", length(times) - train_n, " hours)")
    else
        println("ICON previous runs start in 2024, so every available hour is used; test from ", unix2datetime(test_unix), " (", length(times) - train_n, " hours)")
    end
end

function score_disk(points, archive, weights, mask, test_unix)
    weather = SwissForecast.WEATHER
    temp0, precip0, cloud0, dir0 = 1, 2, 4, 5
    speed0 = 2 * weather + 1
    temp1, precip1, cloud1 = weather + 1, weather + 2, weather + 4
    wind_u = zeros(Float32, N, N)
    wind_v = zeros(Float32, N, N)
    target = zeros(Float32, N, N, 3, LEADS + 1)
    initial = zeros(Float32, N, N, 3)
    states = [similar(initial) for _ in TAU_HOURS]
    scratches = [similar(initial) for _ in TAU_HOURS]
    layer = zeros(Float32, N, N)
    samples = zeros(Float32, 9)
    speeds = zeros(Float32, 9)
    northward = zeros(Float32, 9)
    dynamics = [Dynamics(wind_u, wind_v, target, Float32(hours * 3600), mask) for hours in TAU_HOURS]
    train = [Totals() for _ in TAU_HOURS]
    test = [Totals() for _ in TAU_HOURS]
    site = points[1]
    inits = 0
    skipped = 0
    probes = Int64[]
    times = archive.time
    for time in times
        time + LEADS * 3600 <= times[end] || continue
        disk_ready(points, archive, time, samples) || (skipped += 1; continue)
        inits += 1
        fill_values!(samples, points, time, temp0)
        apply_idw!(layer, weights, samples)
        initial[:, :, 1] = layer
        fill_values!(samples, points, time, precip0)
        apply_idw!(layer, weights, samples)
        initial[:, :, 2] = layer
        fill_values!(samples, points, time, cloud0)
        apply_idw!(layer, weights, samples)
        initial[:, :, 3] = layer
        fill_values!(speeds, points, time, speed0)
        fill_values!(northward, points, time, dir0)
        for point in 1:9
            eastward, north = wind_components(speeds[point], northward[point])
            samples[point] = eastward
            northward[point] = north
        end
        apply_idw!(wind_u, weights, samples)
        apply_idw!(wind_v, weights, northward)
        for lead in 0:LEADS
            valid = time + lead * 3600
            fill_values!(samples, points, valid, temp1)
            apply_idw!(layer, weights, samples)
            target[:, :, 1, lead + 1] = layer
            fill_values!(samples, points, valid, precip1)
            apply_idw!(layer, weights, samples)
            target[:, :, 2, lead + 1] = layer
            fill_values!(samples, points, valid, cloud1)
            apply_idw!(layer, weights, samples)
            target[:, :, 3, lead + 1] = layer
        end
        observed = ntuple(var -> value_at(archive, time, var), 3)
        persistence = (
            value_at(site, time, temp0),
            value_at(site, time, precip0),
            value_at(site, time, cloud0),
        )
        bucket = time < test_unix ? train : test
        time < test_unix || length(probes) >= 3 || (isempty(probes) || observed[2] >= WET_MM || length(probes) == 2) && push!(probes, time)
        truths = ntuple(LEADS) do lead
            valid = time + lead * 3600
            ntuple(var -> value_at(archive, valid, var), 3)
        end
        forecasts = ntuple(LEADS) do lead
            valid = time + lead * 3600
            (
                value_at(site, valid, temp1),
                value_at(site, valid, precip1),
                value_at(site, valid, cloud1),
            )
        end
        Threads.@threads for index in eachindex(dynamics)
            copyto!(states[index], initial)
            for step in 1:STEPS
                advance!(states[index], dynamics[index], STEP * (step - 1), STEP, scratches[index])
                step % STEPS_PER_HOUR == 0 || continue
                lead = step ÷ STEPS_PER_HOUR
                predicted = ntuple(var -> center(states[index], var), 3)
                accumulate!(bucket[index], lead, truths[lead], predicted, forecasts[lead], persistence)
            end
        end
        inits % 500 == 0 && println("inits ", inits)
    end
    println("inits ", inits, "  skipped ", skipped)
    return train, test, probes
end

function relative(now::Float64, forecast::Float64)::Float64
    forecast == 0 && return now == 0 ? 0.0 : Inf
    return now / forecast
end

function objective(totals::Totals)::Float64
    leads = 1:3
    temperature = relative(mae(totals, totals.now, 1, leads), mae(totals, totals.icon, 1, leads))
    rain = relative(mae(totals, totals.now, 2, leads), mae(totals, totals.icon, 2, leads))
    return temperature + rain
end

function print_choice(train)
    println("training leads 1-3, MAE relative to the day-ahead forecast")
    best = 1
    for (index, hours) in enumerate(TAU_HOURS)
        score = objective(train[index])
        @printf("  τ %2d h  temp %.3f  precip %.3f  objective %.3f\n",
            hours,
            mae(train[index], train[index].now, 1, 1:3),
            mae(train[index], train[index].now, 2, 1:3),
            score,
        )
        objective(train[index]) < objective(train[best]) && (best = index)
    end
    println("chosen τ ", TAU_HOURS[best], " h")
    return best
end

function print_score(totals::Totals)
    println("lead  n  temp now/icon/persist  precip now/icon/persist  cloud now/icon/persist  wet hit now/icon/persist")
    for lead in 1:LEADS
        function triple(field, variable)
            totals.n[lead] == 0 && return " nan"
            return @sprintf(" %6.3f", field[variable, lead] / totals.n[lead])
        end
        function hit(count)
            totals.wet[lead] == 0 && return "  n/a"
            return @sprintf(" %5.3f", count[lead] / totals.wet[lead])
        end
        println(
            lpad(lead, 4),
            lpad(totals.n[lead], 6),
            triple(totals.now, 1), triple(totals.icon, 1), triple(totals.persist, 1),
            triple(totals.now, 2), triple(totals.icon, 2), triple(totals.persist, 2),
            triple(totals.now, 3), triple(totals.icon, 3), triple(totals.persist, 3),
            hit(totals.hit_now), hit(totals.hit_icon), hit(totals.hit_persist),
            "  wet ", totals.wet[lead],
        )
    end
end

function rebuild(points, weights, mask, time, τ)
    weather = SwissForecast.WEATHER
    wind_u = zeros(Float32, N, N)
    wind_v = zeros(Float32, N, N)
    target = zeros(Float32, N, N, 3, LEADS + 1)
    initial = zeros(Float32, N, N, 3)
    layer = zeros(Float32, N, N)
    samples = zeros(Float32, 9)
    columns = ((1, 1), (2, 2), (4, 3))
    for (column, variable) in columns
        fill_values!(samples, points, time, column)
        apply_idw!(layer, weights, samples)
        initial[:, :, variable] = layer
    end
    speeds = zeros(Float32, 9)
    dirs = zeros(Float32, 9)
    fill_values!(speeds, points, time, 2 * weather + 1)
    fill_values!(dirs, points, time, 5)
    for point in 1:9
        eastward, northward = wind_components(speeds[point], dirs[point])
        samples[point] = eastward
        dirs[point] = northward
    end
    apply_idw!(wind_u, weights, samples)
    apply_idw!(wind_v, weights, dirs)
    for lead in 0:LEADS
        valid = time + lead * 3600
        for (column, variable) in ((weather + 1, 1), (weather + 2, 2), (weather + 4, 3))
            fill_values!(samples, points, valid, column)
            apply_idw!(layer, weights, samples)
            target[:, :, variable, lead + 1] = layer
        end
    end
    return initial, Dynamics(wind_u, wind_v, target, τ, mask)
end

function main()
    println("threads ", Threads.nthreads())
    println("checking the stencil")
    check_relaxation()
    check_arrival()
    reference = check_euler()
    check_mtk(reference)
    jobs = parse_jobs(JOBS)
    println("waiting for the Swiss spike download")
    wait_for_jobs(jobs)
    keys30 = disk_keys(SwissForecast.DISK_KM)
    forecasts = [job for job in jobs if !job.archive]
    points = [load_forecast(filter(job -> job.key == key, forecasts)) for key in keys30]
    archive = load_archive([job for job in jobs if job.archive])
    length(points) == 9 || error("the 30 km disk does not have 9 points")
    east = Float32[]
    north = Float32[]
    for point in points
        e, n = kilometers(point.lat, point.lon)
        push!(east, e)
        push!(north, n)
    end
    axis = grid_axis()
    weights = zeros(Float32, 9, N, N)
    idw_weights!(weights, axis, axis, east, north)
    mask = disk_mask(axis, axis)
    times = usable_times(points, archive)
    test_unix = test_boundary(times)
    print_split(times, test_unix)
    train, test, probes = score_disk(points, archive, weights, mask, test_unix)
    chosen = print_choice(train)
    println("test from ", unix2datetime(test_unix), ", scored on the hour from a trajectory saved every 10 minutes")
    print_score(test[chosen])
    τ = Float32(TAU_HOURS[chosen] * 3600)
    for time in probes
        initial, dyn = rebuild(points, weights, mask, time, τ)
        gaps = compare_to_tsit5(initial, dyn)
        @printf("tsit5 check %s  temp %.4f  precip %.4f  cloud %.4f\n", unix2datetime(time), gaps...)
        gaps[1] < 0.2f0 && gaps[2] < 0.2f0 && gaps[3] < 1.0f0 || error("hourly step drifted from Tsit5")
    end
    temperature = mae(test[chosen], test[chosen].now, 1, 1:3)
    forecast_temperature = mae(test[chosen], test[chosen].icon, 1, 1:3)
    rain = mae(test[chosen], test[chosen].now, 2, 1:3)
    forecast_rain = mae(test[chosen], test[chosen].icon, 2, 1:3)
    println(@sprintf("test leads 1-3 from %s  temp %.3f vs forecast %.3f  precip %.3f vs forecast %.3f",
        unix2datetime(test_unix), temperature, forecast_temperature, rain, forecast_rain))
    if temperature < forecast_temperature && rain < forecast_rain
        println("the nowcast beats the day-ahead forecast on temperature and precipitation")
    else
        println("the nowcast does not beat the day-ahead forecast on both temperature and precipitation")
    end
end

main()
