module SwissForecast

using Dates
using LinearAlgebra

"""
Revised Swiss forecast from the raw current conditions and the raw forecast
on a 30 km disk. Wind direction is one angle in [0, 360).
"""

export DISK_KM, N_POINTS, N_FEATURES, PER_POINT, WEATHER, WET_MM, RIDGE, TEST_START,
    FORECAST_TEMP, FORECAST_PRECIP, FORECAST_CLOUD, FORECAST_WIND,
    disk_points, in_switzerland, features!, standardize!,
    fit_linear, fit_logistic, sigmoid, feature_index

const DISK_KM = 30.0
const N_POINTS = 9
const WEATHER = 6
const PER_POINT = 3 + 2 * WEATHER
const N_FEATURES = 1 + 2 + N_POINTS * PER_POINT
const WET_MM = 0.1
const RIDGE = 100.0
const TEST_START = DateTime(2026, 1, 1)
const EARTH_KM = 6371.0

# Within each disk point, after lat, lon, elevation:
# current temp, precip, humidity, cloud, wind direction degrees in [0, 360), pressure,
# then the same six forecast values.
const FORECAST_TEMP = 2 + WEATHER + 1
const FORECAST_PRECIP = FORECAST_TEMP + 1
const FORECAST_CLOUD = FORECAST_TEMP + 3
const FORECAST_WIND = FORECAST_TEMP + 4

function feature_index(point::Int, offset::Int)::Int
    return 4 + (point - 1) * PER_POINT + offset
end

function sigmoid(z::Float64)::Float64
    z > 20 && return 1.0
    z < -20 && return 0.0
    return 1 / (1 + exp(-z))
end

"""Center, then eight compass points on the radius. Each point is (lat, lon)."""
function disk_points(lat::Float64, lon::Float64, radius_km::Float64 = DISK_KM)::Vector{Tuple{Float64,Float64}}
    points = Tuple{Float64,Float64}[(lat, lon)]
    for bearing in 0.0:45.0:315.0
        push!(points, offset_point(lat, lon, bearing, radius_km))
    end
    return points
end

function offset_point(lat::Float64, lon::Float64, bearing_deg::Float64, distance_km::Float64)::Tuple{Float64,Float64}
    distance = distance_km / EARTH_KM
    bearing = deg2rad(bearing_deg)
    φ1 = deg2rad(lat)
    λ1 = deg2rad(lon)
    φ2 = asin(sin(φ1) * cos(distance) + cos(φ1) * sin(distance) * cos(bearing))
    λ2 = λ1 + atan(sin(bearing) * sin(distance) * cos(φ1), cos(distance) - sin(φ1) * sin(φ2))
    return rad2deg(φ2), rad2deg(λ2)
end

function in_ring(lon::Float64, lat::Float64, ring)::Bool
    inside = false
    j = length(ring)
    for i in eachindex(ring)
        xi, yi = ring[i]
        xj, yj = ring[j]
        if (yi > lat) != (yj > lat) && lon < (xj - xi) * (lat - yi) / (yj - yi) + xi
            inside = !inside
        end
        j = i
    end
    return inside
end

function in_switzerland(lon::Float64, lat::Float64, rings)::Bool
    return any(in_ring(lon, lat, ring) for ring in rings)
end

"""
Intercept, location lat, location lon, then per disk point: lat, lon, elevation,
current temp °C, precip mm, humidity %, cloud %, wind direction in [0, 360), pressure hPa,
and those same six forecast values.
"""
function features!(
    row::AbstractVector{Float64},
    location_lat::Float64,
    location_lon::Float64,
    point_lat::AbstractVector{Float64},
    point_lon::AbstractVector{Float64},
    point_elev::AbstractVector{Float64},
    current::AbstractMatrix{Float64},
    forecast::AbstractMatrix{Float64},
)
    length(row) == N_FEATURES || throw(ArgumentError("feature row has the wrong length"))
    n = N_POINTS
    (length(point_lat) == n && length(point_lon) == n && length(point_elev) == n &&
        size(current) == (n, WEATHER) && size(forecast) == (n, WEATHER)) ||
        throw(ArgumentError("disk inputs must have $n points"))
    row[1] = 1.0
    row[2] = location_lat
    row[3] = location_lon
    column = 4
    for i in 1:n
        row[column] = point_lat[i]
        row[column + 1] = point_lon[i]
        row[column + 2] = point_elev[i]
        for j in 1:WEATHER
            row[column + 2 + j] = current[i, j]
            row[column + 2 + WEATHER + j] = forecast[i, j]
        end
        column += PER_POINT
    end
    return row
end

function standardize!(row::AbstractVector{Float64}, mean::AbstractVector{Float64}, scale::AbstractVector{Float64})
    row[1] = 1.0
    for i in 2:length(row)
        row[i] = (row[i] - mean[i]) / scale[i]
    end
    return row
end

function fit_linear(xtx::Matrix{Float64}, xty::AbstractVector{Float64}, ridge::Float64 = RIDGE)::Vector{Float64}
    hessian = copy(xtx)
    for i in 2:size(hessian, 1)
        hessian[i, i] += ridge
    end
    return hessian \ xty
end

function fit_logistic(visit, n_features::Int = N_FEATURES, ridge::Float64 = RIDGE; iterations::Int = 8)::Vector{Float64}
    weights = zeros(n_features)
    hessian = zeros(n_features, n_features)
    gradient = zeros(n_features)
    for iteration in 1:iterations
        fill!(hessian, 0.0)
        fill!(gradient, 0.0)
        visit() do x, wet
            probability = sigmoid(dot(weights, x))
            weight = probability * (1 - probability)
            mul!(hessian, x, transpose(x), weight, 1.0)
            error = probability - wet
            for i in eachindex(gradient)
                gradient[i] += error * x[i]
            end
        end
        for i in 2:n_features
            hessian[i, i] += ridge
        end
        weights .-= hessian \ gradient
        println("  newton ", iteration, "  |gradient| ", round(norm(gradient); digits = 3))
    end
    return weights
end

end
