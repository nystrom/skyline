module LocalNowcast

using ModelingToolkit
using ModelingToolkit: D_nounits as D, t_nounits as t
using OrdinaryDiffEq
using Printf

export N, CENTER, DX, LEADS, HOUR, STEP, STEPS, STEPS_PER_HOUR, WET_MM, LUGANO_LAT, LUGANO_LON,
    grid_axis, disk_mask, upwind, tendency, Dynamics, tendencies!,
    substep, advance!, center, idw_weights!, apply_idw!,
    check_arrival, check_relaxation, check_mtk, check_euler, compare_to_tsit5

const N = 61
const CENTER = 31
const DX = 1000.0f0
const LEADS = 48
const WET_MM = 0.1f0
const LUGANO_LAT = 46.0037
const LUGANO_LON = 8.9511
const HOUR = 3600.0f0
const STEP = 600.0f0
const STEPS_PER_HOUR = 6
const STEPS = LEADS * STEPS_PER_HOUR

function grid_axis()::Vector{Float32}
    return Float32.(1:N) .- Float32(CENTER)
end

function disk_mask(x::Vector{Float32}, y::Vector{Float32})::Matrix{Bool}
    mask = Matrix{Bool}(undef, N, N)
    radius = 30.0f0
    for j in 1:N, i in 1:N
        mask[i, j] = x[i]^2 + y[j]^2 <= radius^2
    end
    return mask
end

@inline function upwind(center::Float32, upstream::Float32, downstream::Float32, speed::Float32)::Float32
    return -(max(speed, 0.0f0) * (center - upstream) + min(speed, 0.0f0) * (downstream - center)) / DX
end

@inline function tendency(
    center::Float32,
    west::Float32,
    east::Float32,
    south::Float32,
    north::Float32,
    u::Float32,
    v::Float32,
    target::Float32,
    τ::Float32,
)::Float32
    return upwind(center, west, east, u) + upwind(center, south, north, v) + (target - center) / τ
end

struct Dynamics
    wind_u::Matrix{Float32}
    wind_v::Matrix{Float32}
    target::Array{Float32,4}
    τ::Float32
    mask::Matrix{Bool}
end

@inline function target_of(target::Array{Float32,4}, i::Int, j::Int, var::Int, t::Float32)::Float32
    hour = t / HOUR
    hour >= Float32(LEADS) && return target[i, j, var, LEADS + 1]
    slot = unsafe_trunc(Int, hour)
    α = hour - Float32(slot)
    left = target[i, j, var, slot + 1]
    right = target[i, j, var, slot + 2]
    return muladd(α, right - left, left)
end

@inline function sample(
    φ::AbstractArray{Float32,3},
    dyn::Dynamics,
    i::Int,
    j::Int,
    var::Int,
    t::Float32,
    di::Int,
    dj::Int,
)::Float32
    ii = i + di
    jj = j + dj
    if 1 <= ii <= N && 1 <= jj <= N && dyn.mask[ii, jj]
        return φ[ii, jj, var]
    elseif 1 <= ii <= N && 1 <= jj <= N
        return target_of(dyn.target, ii, jj, var, t)
    else
        return target_of(dyn.target, i, j, var, t)
    end
end

function tendencies!(dφ::AbstractArray{Float32,3}, φ::AbstractArray{Float32,3}, dyn::Dynamics, t::Float32)
    τ = dyn.τ
    wind_u = dyn.wind_u
    wind_v = dyn.wind_v
    mask = dyn.mask
    @inbounds for j in 1:N, i in 1:N
        if !mask[i, j]
            dφ[i, j, 1] = 0.0f0
            dφ[i, j, 2] = 0.0f0
            dφ[i, j, 3] = 0.0f0
            continue
        end
        u = wind_u[i, j]
        v = wind_v[i, j]
        for var in 1:3
            here = φ[i, j, var]
            dφ[i, j, var] = tendency(
                here,
                sample(φ, dyn, i, j, var, t, -1, 0),
                sample(φ, dyn, i, j, var, t, 1, 0),
                sample(φ, dyn, i, j, var, t, 0, -1),
                sample(φ, dyn, i, j, var, t, 0, 1),
                u,
                v,
                target_of(dyn.target, i, j, var, t),
                τ,
            )
        end
    end
    return dφ
end

function substep(dyn::Dynamics)::Float32
    speed = 0.0f0
    @inbounds for j in 1:N, i in 1:N
        dyn.mask[i, j] || continue
        speed = max(speed, abs(dyn.wind_u[i, j]), abs(dyn.wind_v[i, j]))
    end
    return min(0.5f0 * DX / max(speed, 1.0f-3), 60.0f0)
end

function advance!(φ::Array{Float32,3}, dyn::Dynamics, t0::Float32, duration::Float32, scratch::Array{Float32,3})
    dt = min(substep(dyn), duration)
    steps = max(1, ceil(Int, duration / dt))
    dt = duration / steps
    t = t0
    @inbounds for _ in 1:steps
        tendencies!(scratch, φ, dyn, t)
        for idx in eachindex(φ)
            φ[idx] = muladd(dt, scratch[idx], φ[idx])
        end
        t += dt
    end
    return φ
end

function rhs!(du::Vector{Float32}, u::Vector{Float32}, dyn::Dynamics, time::Real)
    tendencies!(reshape(du, N, N, 3), reshape(u, N, N, 3), dyn, Float32(time))
    return nothing
end

function compare_to_tsit5(state::Array{Float32,3}, dyn::Dynamics)::NTuple{3,Float32}
    euler = copy(state)
    scratch = similar(euler)
    for step in 1:STEPS
        advance!(euler, dyn, STEP * (step - 1), STEP, scratch)
    end
    problem = ODEProblem(rhs!, vec(copy(state)), (0.0f0, LEADS * HOUR), dyn)
    solved = solve(problem, Tsit5(); save_everystep = false, abstol = 1.0f-4, reltol = 1.0f-4)
    reference = reshape(solved.u[end], N, N, 3)
    return ntuple(var -> abs(center(euler, var) - Float32(reference[CENTER, CENTER, var])), 3)
end

center(φ::AbstractArray{Float32,3}, var::Int)::Float32 = φ[CENTER, CENTER, var]

function idw_weights!(weights::Array{Float32,3}, x::Vector{Float32}, y::Vector{Float32}, east::Vector{Float32}, north::Vector{Float32})
    for j in 1:N, i in 1:N
        total = 0.0f0
        for point in 1:9
            distance = (x[i] - east[point])^2 + (y[j] - north[point])^2
            weight = distance < 1.0f-6 ? 1.0f6 : inv(distance)
            weights[point, i, j] = weight
            total += weight
        end
        for point in 1:9
            weights[point, i, j] /= total
        end
    end
    return weights
end

function apply_idw!(dest::AbstractMatrix{Float32}, weights::Array{Float32,3}, values::AbstractVector{Float32})
    fill!(dest, 0.0f0)
    for point in 1:9
        value = values[point]
        @inbounds for j in 1:N, i in 1:N
            dest[i, j] = muladd(weights[point, i, j], value, dest[i, j])
        end
    end
    return dest
end

function check_relaxation()
    mask = disk_mask(grid_axis(), grid_axis())
    state = fill(5.0f0, N, N, 3)
    target = fill(5.0f0, N, N, 3, LEADS + 1)
    wind = zeros(Float32, N, N)
    dyn = Dynamics(wind, wind, target, 3600.0f0, mask)
    advance!(state, dyn, 0.0f0, LEADS * HOUR, similar(state))
    maximum(abs, state .- 5.0f0) < 1.0f-3 || error("a uniform field drifted")
    println("uniform field stays put")
    return nothing
end

function check_arrival()
    x = grid_axis()
    mask = disk_mask(x, x)
    state = zeros(Float32, N, N, 3)
    state[1, CENTER, 2] = 10.0f0
    target = zeros(Float32, N, N, 3, LEADS + 1)
    wind_u = fill(10.0f0, N, N)
    wind_v = zeros(Float32, N, N)
    dyn = Dynamics(wind_u, wind_v, target, 1.0f7, mask)
    scratch = similar(state)
    dt = substep(dyn)
    steps = ceil(Int, 4500.0f0 / dt)
    dt = 4500.0f0 / steps
    best_t = 0.0f0
    best = 0.0f0
    t = 0.0f0
    for _ in 1:steps
        tendencies!(scratch, state, dyn, t)
        @inbounds for idx in eachindex(state)
            scratch[idx] = muladd(dt, scratch[idx], state[idx])
        end
        copyto!(state, scratch)
        t += dt
        rain = center(state, 2)
        if rain > best
            best = rain
            best_t = t
        end
    end
    expected = 30_000.0f0 / 10.0f0
    println(@sprintf("rain peak at the center %.0f s, expected %.0f s, amount %.2f mm", best_t, expected, best))
    best > 0.2f0 || error("upwind rain did not reach the center")
    abs(best_t - expected) / expected < 0.15f0 || error("rain arrival time is off")
    return nothing
end

function rect_rhs!(du::Vector{Float32}, u::Vector{Float32}, p::NTuple{4,Any}, time::Real)
    wind_u, wind_v, τ, target = p
    φ = reshape(u, 5, 5)
    dφ = reshape(du, 5, 5)
    @inbounds for j in 1:5, i in 1:5
        west = i == 1 ? target[i, j] : φ[i - 1, j]
        east = i == 5 ? target[i, j] : φ[i + 1, j]
        south = j == 1 ? target[i, j] : φ[i, j - 1]
        north = j == 5 ? target[i, j] : φ[i, j + 1]
        dφ[i, j] = tendency(φ[i, j], west, east, south, north, wind_u, wind_v, target[i, j], τ)
    end
    return nothing
end

function check_euler()
    target = Float32[i + 2j for i in 1:5, j in 1:5]
    initial = Float32[0.2f0 * i * j for i in 1:5, j in 1:5]
    wind_u = 3.0f0
    wind_v = -1.5f0
    τ = 3600.0f0
    duration = 3600.0f0
    ode = ODEProblem(rect_rhs!, vec(copy(initial)), (0.0f0, duration), (wind_u, wind_v, τ, target))
    solved = solve(ode, Tsit5(); save_everystep = false, abstol = 1.0f-5, reltol = 1.0f-5)
    reference = reshape(solved.u[end], 5, 5)
    state = copy(initial)
    scratch = similar(state)
    dt = min(0.5f0 * DX / max(abs(wind_u), abs(wind_v)), 60.0f0)
    steps = max(1, ceil(Int, duration / dt))
    dt = duration / steps
    t = 0.0f0
    for _ in 1:steps
        rect_rhs!(vec(scratch), vec(state), (wind_u, wind_v, τ, target), t)
        scratch .= state .+ dt .* scratch
        copyto!(state, scratch)
        t += dt
    end
    gap = maximum(abs, state .- reference)
    println(@sprintf("euler and Tsit5 differ by %.4f on the tiny grid", gap))
    gap < 0.05f0 || error("hourly Euler step drifted from Tsit5")
    return reference
end

function check_mtk(reference::Matrix{Float32})
    @variables φ(t)[1:5, 1:5]
    @parameters u v τ dx
    @parameters target[1:5, 1:5]
    equations = Equation[]
    for j in 1:5, i in 1:5
        west = i == 1 ? target[i, j] : φ[i - 1, j]
        east = i == 5 ? target[i, j] : φ[i + 1, j]
        south = j == 1 ? target[i, j] : φ[i, j - 1]
        north = j == 5 ? target[i, j] : φ[i, j + 1]
        advected = -(max(u, 0.0) * (φ[i, j] - west) + min(u, 0.0) * (east - φ[i, j])) / dx
        advected -= (max(v, 0.0) * (φ[i, j] - south) + min(v, 0.0) * (north - φ[i, j])) / dx
        push!(equations, D(φ[i, j]) ~ advected + (target[i, j] - φ[i, j]) / τ)
    end
    @mtkcompile sys = System(equations, t)
    assignments = Pair[]
    for j in 1:5, i in 1:5
        push!(assignments, φ[i, j] => 0.2f0 * i * j)
        push!(assignments, target[i, j] => Float32(i + 2j))
    end
    append!(assignments, [u => 3.0f0, v => -1.5f0, τ => 3600.0f0, dx => DX])
    problem = ODEProblem(sys, assignments, (0.0f0, 3600.0f0))
    solved = solve(problem, Tsit5(); save_everystep = false, abstol = 1.0f-5, reltol = 1.0f-5)
    gap = 0.0f0
    for j in 1:5, i in 1:5
        gap = max(gap, abs(reference[i, j] - Float32(solved[φ[i, j]][end])))
    end
    println(@sprintf("mtk and the loop rhs differ by %.4f", gap))
    gap < 0.02f0 || error("the MTK stencil does not match the loop")
    return nothing
end

end
