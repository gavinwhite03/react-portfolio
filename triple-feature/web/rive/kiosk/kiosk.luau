--!strict
-- A 3D movie vending kiosk in the rain, drawn on a GPU canvas.
--
-- The app drives it through the artboard's "Kiosk" view model: the question and its options go on the screen and the
-- keypad, six posters fill a 3x2 rack behind the glass, and bumping `shuffle` spins the rack's three columns like
-- slot reels onto the new posters. In picks mode (mode = 1) the reels land on p0..p2, one per column, centred and
-- lit. Key presses come back as `pressed` (1..7 an option, 8 back) plus a bumped `pressSeq`.

-- ------------------------------------------------------------------ geometry

local STRIDE = 56 -- pos 3, normal 3, color 4, uv + tag + material 4 (floats)

-- Materials (must match kiosk.wgsl)
local M_BODY, M_NEON, M_POSTER, M_SCREEN, M_KEY, M_WALL, M_PLASTIC = 0, 1, 2, 3, 4, 5, 6
local M_GROUND, M_FACADE = 8, 9
local M_STRIP, M_POOL, M_RAIN = 10, 11, 12
local FLOOR = -3.36 -- the road (matches FLOOR_Y in kiosk.wgsl)
local WALL_Z = -0.95 -- the building front the kiosk stands against

type Mesh = { buf: buffer, count: number, cap: number }
type Style = { r: number, g: number, b: number, a: number, mat: number, tag: number }
type Rect = { u0: number, v0: number, u1: number, v1: number }

local Geo = {}

function Geo.new(cap: number): Mesh
    return { buf = buffer.create(cap * STRIDE), count = 0, cap = cap }
end

function Geo.vert(m: Mesh, p: Vector, n: Vector, st: Style, u: number, v: number)
    assert(m.count < m.cap, 'mesh full')
    local b, o = m.buf, m.count * STRIDE
    buffer.writef32(b, o, p.x)
    buffer.writef32(b, o + 4, p.y)
    buffer.writef32(b, o + 8, p.z)
    buffer.writef32(b, o + 12, n.x)
    buffer.writef32(b, o + 16, n.y)
    buffer.writef32(b, o + 20, n.z)
    buffer.writef32(b, o + 24, st.r)
    buffer.writef32(b, o + 28, st.g)
    buffer.writef32(b, o + 32, st.b)
    buffer.writef32(b, o + 36, st.a)
    buffer.writef32(b, o + 40, u)
    buffer.writef32(b, o + 44, v)
    buffer.writef32(b, o + 48, st.tag)
    buffer.writef32(b, o + 52, st.mat)
    m.count += 1
end

-- Corners bottom-left, bottom-right, top-right, top-left; v = 0 is the top of a texture
function Geo.quad(m: Mesh, bl: Vector, br: Vector, tr: Vector, tl: Vector, n: Vector, st: Style, uv: Rect)
    Geo.vert(m, bl, n, st, uv.u0, uv.v1)
    Geo.vert(m, br, n, st, uv.u1, uv.v1)
    Geo.vert(m, tr, n, st, uv.u1, uv.v0)
    Geo.vert(m, bl, n, st, uv.u0, uv.v1)
    Geo.vert(m, tr, n, st, uv.u1, uv.v0)
    Geo.vert(m, tl, n, st, uv.u0, uv.v0)
end

local FULL: Rect = { u0 = 0, v0 = 0, u1 = 1, v1 = 1 }

-- An axis-aligned box; the front (+z) face can take its own uv rect, the rest use `side`
function Geo.box(m: Mesh, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, st: Style, front: Rect?, side: Rect?)
    local f = front or FULL
    local s = side or FULL
    local v = Vector.xyz
    Geo.quad(m, v(x0, y0, z1), v(x1, y0, z1), v(x1, y1, z1), v(x0, y1, z1), v(0, 0, 1), st, f)
    Geo.quad(m, v(x1, y0, z0), v(x0, y0, z0), v(x0, y1, z0), v(x1, y1, z0), v(0, 0, -1), st, s)
    Geo.quad(m, v(x1, y0, z1), v(x1, y0, z0), v(x1, y1, z0), v(x1, y1, z1), v(1, 0, 0), st, s)
    Geo.quad(m, v(x0, y0, z0), v(x0, y0, z1), v(x0, y1, z1), v(x0, y1, z0), v(-1, 0, 0), st, s)
    Geo.quad(m, v(x0, y1, z1), v(x1, y1, z1), v(x1, y1, z0), v(x0, y1, z0), v(0, 1, 0), st, s)
    Geo.quad(m, v(x0, y0, z0), v(x1, y0, z0), v(x1, y0, z1), v(x0, y0, z1), v(0, -1, 0), st, s)
end

-- A flat quad facing +z
function Geo.face(m: Mesh, x0: number, y0: number, x1: number, y1: number, z: number, st: Style, uv: Rect)
    local v = Vector.xyz
    Geo.quad(m, v(x0, y0, z), v(x1, y0, z), v(x1, y1, z), v(x0, y1, z), v(0, 0, 1), st, uv)
end

-- A glow halo around a strip; uv.x runs along the strip, uv.y across it
function Geo.halo(m: Mesh, x0: number, y0: number, x1: number, y1: number, z: number, st: Style, vertical: boolean)
    local v = Vector.xyz
    local n = v(0, 0, 1)
    if vertical then
        Geo.vert(m, v(x0, y0, z), n, st, 0, 0)
        Geo.vert(m, v(x1, y0, z), n, st, 0, 1)
        Geo.vert(m, v(x1, y1, z), n, st, 1, 1)
        Geo.vert(m, v(x0, y0, z), n, st, 0, 0)
        Geo.vert(m, v(x1, y1, z), n, st, 1, 1)
        Geo.vert(m, v(x0, y1, z), n, st, 1, 0)
    else
        Geo.quad(m, v(x0, y0, z), v(x1, y0, z), v(x1, y1, z), v(x0, y1, z), n, st, FULL)
    end
end

local function style(r: number, g: number, b: number, a: number, mat: number, tag: number?): Style
    return { r = r, g = g, b = b, a = a, mat = mat, tag = tag or 0 }
end

-- ------------------------------------------------------------------ the text atlas (screen, marquee, key legends, placeholder covers)

local AW, AH = 1024, 1408
local function px(x0: number, y0: number, x1: number, y1: number): Rect
    return { u0 = x0 / AW, v0 = y0 / AH, u1 = x1 / AW, v1 = y1 / AH }
end
local SCREEN_R = px(0, 0, 1024, 256)
local MARQUEE_R = px(0, 256, 1024, 416)
local BLANK_R = px(1016, 1144, 1020, 1148)
local SIGN_OPEN_R = px(0, 1152, 640, 1408)
local SIGN_VIDEO_R = px(640, 1152, 1024, 1312)
local function keyRect(k: number): Rect
    local col, row = (k - 1) % 2, (k - 1) // 2
    return px(col * 512, 416 + row * 96, col * 512 + 512, 416 + row * 96 + 96)
end
local function placeholderRect(i: number): Rect -- i = 1..6
    local x = 16 + (i - 1) * 168
    return px(x, 880, x + 160, 1120)
end

-- ------------------------------------------------------------------ layout of the machine (world units, front face at z = 0.7)

local FRONT = 0.7
local WIN_X0, WIN_X1, WIN_Y0, WIN_Y1 = -1.5, 1.5, 0.2, 2.45
local KEY_COLS = { -0.76, 0.76 }
local KEY_ROWS = { -1.12, -1.5, -1.88, -2.26 }
local KEY_HW, KEY_HH, KEY_Z = 0.7, 0.15, 0.8
local COL_X = { -1.0, 0.0, 1.0 }
local CASE_Z = 0.42
local PERIOD = 1.12
local ROW_TOP = 1.885 -- centre of the upper rack row

local function keyCenter(k: number): (number, number)
    return KEY_COLS[(k - 1) % 2 + 1], KEY_ROWS[(k - 1) // 2 + 1]
end

local function buildCabinet(): Mesh
    local m = Geo.new(4000)
    local body = style(0.075, 0.075, 0.09, 1, M_BODY)
    local dark = style(0.03, 0.03, 0.038, 1, M_BODY)
    local magenta = style(1.0, 0.16, 0.82, 3.2, M_NEON)
    local cyan = style(0.12, 0.9, 1.0, 3.2, M_NEON)
    local led = style(0.75, 0.95, 1.0, 2.4, M_NEON)

    -- shell: a back block and a front frame around the window opening
    Geo.box(m, -1.7, -3.1, -0.7, 1.7, 2.6, 0.3, body)
    Geo.box(m, -1.7, WIN_Y1, 0.3, 1.7, 2.6, FRONT, body)
    Geo.box(m, -1.7, WIN_Y0, 0.3, WIN_X0, WIN_Y1, FRONT, body)
    Geo.box(m, WIN_X1, WIN_Y0, 0.3, 1.7, WIN_Y1, FRONT, body)
    Geo.box(m, -1.7, -3.1, 0.3, 1.7, WIN_Y0, FRONT, body)

    -- inside the window: back wall and the LED strip that lights the rack
    Geo.face(m, WIN_X0, WIN_Y0, WIN_X1, WIN_Y1, 0.301, style(0.025, 0.022, 0.032, 1, M_WALL), FULL)
    Geo.box(m, -1.45, 2.39, 0.32, 1.45, 2.43, 0.66, led)

    -- window trim
    Geo.box(m, -1.56, WIN_Y1, FRONT, 1.56, WIN_Y1 + 0.06, 0.76, dark)
    Geo.box(m, -1.56, WIN_Y0 - 0.06, FRONT, 1.56, WIN_Y0, 0.76, dark)
    Geo.box(m, -1.56, WIN_Y0, FRONT, WIN_X0, WIN_Y1, 0.76, dark)
    Geo.box(m, WIN_X1, WIN_Y0, FRONT, 1.56, WIN_Y1, 0.76, dark)

    -- marquee
    Geo.box(m, -1.8, 2.6, -0.6, 1.8, 3.3, 0.9, body)
    Geo.face(m, -1.65, 2.68, 1.65, 3.22, 0.902, style(0.3, 0.05, 0.25, 2.2, M_SCREEN), MARQUEE_R)
    Geo.box(m, -1.72, 3.22, 0.88, 1.72, 3.25, 0.93, magenta)
    Geo.box(m, -1.72, 2.65, 0.88, 1.72, 2.68, 0.93, magenta)

    -- screen
    Geo.box(m, -1.56, -0.86, FRONT, 1.56, 0.06, 0.78, dark)
    Geo.face(m, -1.46, -0.78, 1.46, -0.02, 0.782, style(0.05, 0.25, 0.3, 2.0, M_SCREEN), SCREEN_R)

    -- keypad: a recessed plate and eight wide keys (tag = key number moves and lights them in the shader)
    Geo.box(m, -1.56, -2.5, FRONT, 1.56, -0.92, 0.72, dark)
    for k = 1, 8 do
        local cx, cy = keyCenter(k)
        Geo.box(m, cx - KEY_HW, cy - KEY_HH, 0.72, cx + KEY_HW, cy + KEY_HH, KEY_Z, style(0.035, 0.035, 0.045, 1, M_KEY, k), keyRect(k), BLANK_R)
    end

    -- dispense slot with a glowing lip
    Geo.box(m, -1.2, -3.0, FRONT, 1.2, -2.6, 0.8, dark)
    Geo.face(m, -1.05, -2.9, 1.05, -2.72, 0.802, style(0.0, 0.0, 0.0, 1, M_BODY), FULL)
    Geo.box(m, -1.05, -2.72, 0.8, 1.05, -2.7, 0.83, magenta)

    -- neon edges, plinth
    Geo.box(m, -1.75, -3.0, 0.62, -1.67, 2.55, 0.75, magenta)
    Geo.box(m, 1.67, -3.0, 0.62, 1.75, 2.55, 0.75, cyan)
    Geo.box(m, -1.86, -3.36, -0.8, 1.86, -3.1, 0.86, dark)
    Geo.box(m, -1.8, -3.12, 0.84, 1.8, -3.09, 0.88, cyan)
    return m
end

local function buildGlows(): Mesh
    local m = Geo.new(200)
    local mg = style(1.0, 0.16, 0.82, 0.9, M_STRIP)
    local cy = style(0.12, 0.85, 1.0, 0.9, M_STRIP)
    Geo.halo(m, -2.15, -3.0, -1.27, 2.55, 0.76, mg, true)
    Geo.halo(m, 1.27, -3.0, 2.15, 2.55, 0.76, cy, true)
    Geo.halo(m, -1.3, -2.86, 1.3, -2.56, 0.84, style(1.0, 0.2, 0.85, 1.1, M_STRIP), false)
    Geo.halo(m, -1.9, 3.08, 1.9, 3.4, 0.94, mg, false)
    Geo.halo(m, -1.9, 2.53, 1.9, 2.8, 0.94, mg, false)
    Geo.halo(m, -2.1, -3.3, 2.1, -2.9, 0.9, style(0.12, 0.85, 1.0, 0.7, M_STRIP), false)
    -- a pool of colour on the wet ground and a haze behind the machine, so it stands out from the rain
    local v = Vector.xyz
    local up = v(0, 1, 0)
    local function groundPool(x0: number, z0: number, x1: number, z1: number, st: Style)
        Geo.quad(m, v(x0, FLOOR, z1), v(x1, FLOOR, z1), v(x1, FLOOR, z0), v(x0, FLOOR, z0), up, st, FULL)
    end
    groundPool(-4.2, -1.6, 4.2, 3.2, style(0.9, 0.2, 0.8, 0.55, M_POOL))
    Geo.face(m, -4.5, -3.6, 4.5, 4.4, WALL_Z + 0.04, style(0.55, 0.15, 0.6, 0.45, M_POOL), FULL)
    -- the signs wash the wall around them; the street lamp throws a cold pool on the road
    Geo.face(m, -8.6, -0.8, -2.0, 4.2, WALL_Z + 0.03, style(1.0, 0.2, 0.7, 0.4, M_POOL), FULL)
    Geo.face(m, 2.4, 2.6, 8.8, 7.6, WALL_Z + 0.03, style(0.15, 0.8, 1.0, 0.35, M_POOL), FULL)
    groundPool(-8.4, 5.6, -0.8, 12.4, style(0.5, 0.7, 1.0, 0.5, M_POOL))
    groundPool(-8.0, -1.2, -2.6, 2.6, style(1.0, 0.2, 0.7, 0.35, M_POOL))
    Geo.halo(m, -5.2, 8.7, -4.0, 9.35, 9.25, style(0.6, 0.8, 1.0, 1.2, M_STRIP), false)
    -- the cyan strip under the awning
    Geo.halo(m, -3.0, 3.7, 3.0, 4.2, 1.42, style(0.12, 0.85, 1.0, 0.8, M_STRIP), false)
    return m
end

-- The street: the road, the building front behind the kiosk (shutters, lit windows), an awning over the kiosk,
-- two neon signs and a street lamp nearer the camera, which the walk-up passes
local function buildEnv(): Mesh
    local m = Geo.new(1200)
    local v = Vector.xyz
    local dark = style(0.03, 0.03, 0.038, 1, M_BODY)
    local road = style(1, 1, 1, 1, M_GROUND)
    Geo.quad(m, v(-60, FLOOR - 0.02, 50), v(60, FLOOR - 0.02, 50), v(60, FLOOR - 0.02, WALL_Z), v(-60, FLOOR - 0.02, WALL_Z), v(0, 1, 0), road, FULL)
    Geo.face(m, -60, FLOOR - 0.1, 60, 40, WALL_Z, style(0.03, 0.028, 0.035, 1, M_FACADE), FULL)
    -- a drainpipe and a ledge break up the wall
    Geo.box(m, 2.5, FLOOR, WALL_Z, 2.72, 40, WALL_Z + 0.22, dark)
    Geo.box(m, -60, 4.3, WALL_Z, 60, 4.45, WALL_Z + 0.3, dark)

    -- awning over the kiosk, lit underneath
    Geo.box(m, -3.1, 4.0, WALL_Z, 3.1, 4.25, 1.4, style(0.05, 0.05, 0.06, 1, M_BODY))
    Geo.box(m, -2.9, 3.95, 1.3, 2.9, 4.0, 1.36, style(0.12, 0.9, 1.0, 2.6, M_NEON))

    -- "OPEN 24H" on the wall to the left
    local magenta = style(1.0, 0.16, 0.7, 3.0, M_NEON)
    Geo.box(m, -7.5, 0.7, WALL_Z, -3.1, 2.7, -0.62, dark)
    Geo.face(m, -7.35, 0.85, -3.25, 2.55, -0.618, style(0.4, 0.05, 0.3, 2.6, M_SCREEN), SIGN_OPEN_R)
    Geo.box(m, -7.55, 2.7, -0.66, -3.05, 2.76, -0.58, magenta)
    Geo.box(m, -7.55, 0.64, -0.66, -3.05, 0.7, -0.58, magenta)
    Geo.box(m, -7.55, 0.7, -0.66, -7.49, 2.7, -0.58, magenta)
    Geo.box(m, -3.11, 0.7, -0.66, -3.05, 2.7, -0.58, magenta)

    -- "VIDEO" hung from the ledge on the right
    local cyan = style(0.12, 0.9, 1.0, 3.0, M_NEON)
    Geo.box(m, 3.5, 4.4, -0.5, 3.58, 4.9, -0.42, dark)
    Geo.box(m, 7.6, 4.4, -0.5, 7.68, 4.9, -0.42, dark)
    Geo.box(m, 3.3, 2.6, -0.62, 7.9, 4.4, -0.3, dark)
    Geo.face(m, 3.45, 2.75, 7.75, 4.25, -0.298, style(0.05, 0.3, 0.4, 2.6, M_SCREEN), SIGN_VIDEO_R)
    Geo.box(m, 3.25, 4.4, -0.34, 7.95, 4.46, -0.26, cyan)
    Geo.box(m, 3.25, 2.54, -0.34, 7.95, 2.6, -0.26, cyan)

    -- street lamp, out by the road
    Geo.box(m, -6.12, FLOOR, 8.88, -5.88, 9.5, 9.12, dark)
    Geo.box(m, -6.0, 9.3, 8.94, -4.5, 9.45, 9.06, dark)
    Geo.box(m, -5.0, 9.0, 8.8, -4.2, 9.3, 9.2, dark)
    Geo.quad(m, v(-4.95, 8.99, 9.15), v(-4.25, 8.99, 9.15), v(-4.25, 8.99, 8.85), v(-4.95, 8.99, 8.85), v(0, -1, 0), style(0.8, 0.9, 1.0, 3.0, M_NEON), FULL)
    -- a bollard and a bin on the pavement, for something to walk past
    Geo.box(m, 4.6, FLOOR, 6.0, 4.9, -2.3, 6.3, dark)
    Geo.box(m, 4.62, -2.6, 6.31, 4.88, -2.5, 6.32, style(1.0, 0.5, 0.1, 2.0, M_NEON))
    Geo.box(m, -3.9, FLOOR, 0.2, -2.9, -1.9, 1.1, style(0.04, 0.05, 0.045, 1, M_BODY))
    return m
end

-- Falling rain: thin streaks spread through the street, animated in the vertex shader (normal.x is each drop's seed)
local function buildRain(count: number): Mesh
    local m = Geo.new(count * 6)
    for _ = 1, count do
        local x = math.random() * 30 - 15
        local z = WALL_Z + 0.2 + math.random() * 42
        local len = 0.5 + math.random() * 0.45
        local hw = 0.012
        local seed = math.random()
        local st = style(0.55, 0.65, 0.85, 0.32, M_RAIN)
        local n = Vector.xyz(seed, 0, 1)
        local a, b = Vector.xyz(x - hw, 0, z), Vector.xyz(x + hw, 0, z)
        local c, d = Vector.xyz(x + hw, len, z), Vector.xyz(x - hw, len, z)
        Geo.vert(m, a, n, st, 0, 0)
        Geo.vert(m, b, n, st, 0, 1)
        Geo.vert(m, c, n, st, 1, 1)
        Geo.vert(m, a, n, st, 0, 0)
        Geo.vert(m, c, n, st, 1, 1)
        Geo.vert(m, d, n, st, 1, 0)
    end
    return m
end

local function buildGlass(): Mesh
    local m = Geo.new(6)
    Geo.face(m, WIN_X0, WIN_Y0, WIN_X1, WIN_Y1, 0.69, style(1, 1, 1, 1, 7), FULL)
    return m
end

local function buildCase(): Mesh
    local m = Geo.new(48)
    Geo.box(m, -0.36, -0.52, -0.06, 0.36, 0.52, 0.06, style(0.05, 0.05, 0.065, 1, M_PLASTIC))
    Geo.face(m, -0.33, -0.49, 0.33, 0.49, 0.0605, style(1, 1, 1, 0, M_POSTER), FULL)
    return m
end

local function upload(m: Mesh): GPUBuffer
    local size = m.count * STRIDE
    local data = buffer.create(size)
    buffer.copy(data, 0, m.buf, 0, size)
    return GPUBuffer.new({ size = size, usage = 'vertex', data = data, immutable = true })
end

-- ------------------------------------------------------------------ state

local GLOBALS_SIZE, OBJ_SIZE = 192, 112
local CASES = 12 -- 3 columns x 4 slots in view

type Reel = {
    pos: number,      -- reel position in slots
    from: number,
    to: number,
    t: number,        -- seconds into the current spin, < 0 when idle
    dur: number,
    ring: { number }, -- texture ids for the 4 positions around the reel
    nextRing: { number },
    swapped: boolean,
}

type TexEntry = { image: Image?, bg: GPUBindGroup? }

type Kiosk = {
    context: Context?,
    ready: boolean,
    vm: ViewModel?,
    canvas: GPUCanvas?,
    msaa: GPUTexture?,
    msaaView: GPUTextureView?,
    depth: GPUTexture?,
    depthView: GPUTextureView?,
    samples: number,
    scale: number,
    size: Vector,
    opaque: GPUPipeline?,
    glass: GPUPipeline?,
    glow: GPUPipeline?,
    l0: GPUBindGroupLayout?,
    l1: GPUBindGroupLayout?,
    l2: GPUBindGroupLayout?,
    sampler: GPUSampler?,
    globals: GPUBuffer?,
    bgGlobals: GPUBindGroup?,
    objStatic: GPUBuffer?,
    bgStatic: GPUBindGroup?,
    caseBufs: { GPUBuffer },
    caseBgs: { GPUBindGroup },
    cabinet: GPUBuffer?,
    cabinetCount: number,
    glows: GPUBuffer?,
    glowCount: number,
    glassVb: GPUBuffer?,
    caseVb: GPUBuffer?,
    caseCount: number,
    env: GPUBuffer?,
    envCount: number,
    rain: GPUBuffer?,
    rainCount: number,
    walk: number,       -- 0 at the far end of the street, 1 at the kiosk (moves toward the `approach` property)
    stride: number,     -- distance walked, for the step bob
    moving: number,     -- 0..1, how much the camera is walking right now
    atlas: Canvas?,
    atlasBg: GPUBindGroup?,
    atlasDirty: boolean,
    atlasClock: number,
    font: Font?,
    tex: { TexEntry },
    scratch: buffer,
    time: number,
    flicker: number,
    boot: number,
    reels: { Reel },
    picks: number,      -- 0..1, eases toward the mode
    mode: number,
    shuffleSeen: number,
    question: string,
    options: { string },
    canBack: boolean,
    status: string,
    press: { number },
    pointer: Vector,
    viewProj: Mat4,
}

-- ------------------------------------------------------------------ helpers

local K = {}

function K.vm(self: Kiosk): ViewModel?
    return self.vm
end

function K.str(self: Kiosk, name: string): string
    local vm = self.vm
    local p = if vm then vm:getString(name) else nil
    return if p then p.value else ''
end

function K.num(self: Kiosk, name: string): number
    local vm = self.vm
    local p = if vm then vm:getNumber(name) else nil
    return if p then p.value else 0
end

function K.setNum(self: Kiosk, name: string, value: number)
    local vm = self.vm
    local p = if vm then vm:getNumber(name) else nil
    if p then
        p.value = value
    end
end

-- Texture ids: 1..6 are the view model posters p0..p5, 7..12 the placeholder covers in the atlas
function K.image(self: Kiosk, id: number): Image?
    local vm = self.vm
    if id < 1 or id > 6 or not vm then
        return nil
    end
    local p = vm:getImage('p' .. tostring(id - 1))
    local img = if p then p.value else nil
    if img and img.width > 0 then
        return img
    end
    return nil
end

-- The bind group and uv rect to draw a texture id with (posters fall back to a placeholder until loaded)
function K.texture(self: Kiosk, id: number): (GPUBindGroup?, Rect)
    if id >= 1 and id <= 6 then
        local img = K.image(self, id)
        local entry = self.tex[id]
        if img then
            if entry.image ~= img or entry.bg == nil then
                local l2, smp = self.l2, self.sampler
                if l2 and smp then
                    entry.image = img
                    entry.bg = GPUBindGroup.new({ layout = l2, textures = { { slot = 0, view = img:view() } }, samplers = { { slot = 1, sampler = smp } } })
                end
            end
            if entry.bg then
                return entry.bg, FULL
            end
        end
        return self.atlasBg, placeholderRect(id)
    end
    return self.atlasBg, placeholderRect(math.clamp(id - 6, 1, 6))
end

local function easeOutBack(t: number): number
    local c1 = 0.9
    local c3 = c1 + 1
    local x = t - 1
    return 1 + c3 * x * x * x + c1 * x * x
end

-- Start every reel spinning toward a ring holding the new posters
function K.spin(self: Kiosk)
    for c = 1, 3 do
        local r = self.reels[c]
        local base = math.floor(r.pos / 4) * 4
        r.from = r.pos
        r.to = base + 12 + (c - 1) * 4
        r.t = 0
        r.dur = 1.15 + (c - 1) * 0.32
        r.swapped = false
        if self.mode == 1 then
            -- one pick per column, the old posters around it
            r.nextRing = { c, 3 + c, 3 + (c % 3) + 1, c % 3 + 1 }
        else
            -- upper row p0..p2, lower row p3..p5 (the lower row is the slot before the upper one)
            r.nextRing = { c, 3 + ((c + 1) % 3) + 1, 3 + (c % 3) + 1, 3 + c }
        end
    end
end

function K.readVm(self: Kiosk)
    local q = K.str(self, 'question')
    local opts = string.split(K.str(self, 'options'), '|')
    local list: { string } = {}
    for _, o in opts do
        if #o > 0 and #list < 7 then
            table.insert(list, o)
        end
    end
    local canBack = K.num(self, 'canBack') > 0.5
    local status = K.str(self, 'status')
    local mode = math.clamp(math.round(K.num(self, 'mode')), 0, 2) -- 0 questions, 1 picks, 2 attract (before any history)
    local changed = q ~= self.question or canBack ~= self.canBack or status ~= self.status or mode ~= self.mode or #list ~= #self.options
    if not changed then
        for i, o in list do
            if o ~= self.options[i] then
                changed = true
                break
            end
        end
    end
    if changed then
        self.question, self.options, self.canBack, self.status, self.mode = q, list, canBack, status, mode
        self.atlasDirty = true
        self.boot = 0
    end
    local sh = K.num(self, 'shuffle')
    if sh ~= self.shuffleSeen then
        self.shuffleSeen = sh
        K.spin(self)
    end
end

-- ------------------------------------------------------------------ atlas drawing

local function rectPath(p: Path, x0: number, y0: number, x1: number, y1: number)
    p:moveTo(Vector.xy(x0, y0))
    p:lineTo(Vector.xy(x1, y0))
    p:lineTo(Vector.xy(x1, y1))
    p:lineTo(Vector.xy(x0, y1))
    p:close()
end

local function fillRect(r: Renderer, x0: number, y0: number, x1: number, y1: number, color: Color)
    local p = Path.new()
    rectPath(p, x0, y0, x1, y1)
    r:drawPath(p, Paint.with({ color = color }))
end

local function text(font: Font, s: string, size: number, color: Color, width: number, align: TextAlign, wrap: boolean, spacing: number?): Text
    local t = Text.new()
    t:append(s, { font = font, size = size, paint = Paint.with({ color = color }), letterSpacing = spacing or 0 })
    t.sizing = if wrap then 'autoHeight' else 'fixed'
    t.wrap = if wrap then 'wrap' else 'noWrap'
    t.overflow = 'ellipsis'
    t.origin = 'top'
    t.maxWidth = width
    t.maxHeight = size * 1.4
    t.align = align
    return t
end

local function drawText(r: Renderer, t: Text, x: number, y: number)
    r:save()
    r:transform(Mat2D.withTranslation(x, y))
    t:draw(r)
    r:restore()
end

function K.drawAtlas(self: Kiosk)
    local atlas, font = self.atlas, self.font
    if not atlas or not font then
        return
    end
    local r = atlas:beginFrame({ clearColor = 0 })
    local white = Color.rgb(235, 250, 255)
    local cyan = Color.rgb(90, 235, 255)
    local magenta = Color.rgb(255, 70, 215)
    local blink = math.floor(self.time * 2) % 2 == 0

    -- screen: a header line, then the question (or the result) in big type
    if self.mode == 2 then
        local head = '> INSERT YOUR LETTERBOXD HISTORY' .. (if blink then ' _' else '')
        drawText(r, text(font, head, 26, magenta, 960, 'left', false, 3), 34, 22)
        local t = text(font, 'THREE FILMS FOR TONIGHT', 60, white, 960, 'center', true)
        local _, mx = t:bounds()
        drawText(r, t, 32, 150 - mx.y / 2 + 12)
    elseif self.mode == 1 then
        drawText(r, text(font, '> DISPENSING COMPLETE', 26, magenta, 960, 'left', false, 3), 34, 22)
        local line = if #self.status > 0 then self.status else 'YOUR THREE ARE READY'
        local t = text(font, line, 58, white, 960, 'center', true)
        local _, mx = t:bounds()
        drawText(r, t, 32, 150 - mx.y / 2 + 12)
    else
        local head = '> SELECT AN OPTION ON THE KEYPAD' .. (if blink then ' _' else '')
        drawText(r, text(font, head, 26, magenta, 960, 'left', false, 3), 34, 22)
        local t = text(font, self.question, 56, white, 960, 'center', true)
        local _, mx = t:bounds()
        drawText(r, t, 32, 150 - mx.y / 2 + 12)
    end

    -- marquee: title with chase lights around it
    local mt = text(font, 'NOW SHOWING', 96, Color.rgb(255, 210, 245), 1000, 'center', false, 14)
    drawText(r, mt, 12, 256 + 20)
    local phase = math.floor(self.time * 6)
    for i = 0, 31 do
        local x = 20 + i * 31.5
        local on = (i + phase) % 3 == 0
        local col = if on then Color.rgb(255, 235, 140) else Color.rgb(90, 40, 70)
        fillRect(r, x, 262, x + 12, 272, col)
        fillRect(r, x, 400, x + 12, 410, col)
    end

    -- key legends: number badge + option label
    for k = 1, 8 do
        local cell = keyRect(k)
        local x0, y0 = cell.u0 * AW, cell.v0 * AH
        if k == 8 then
            local p = Path.new()
            p:moveTo(Vector.xy(x0 + 40, y0 + 48))
            p:lineTo(Vector.xy(x0 + 74, y0 + 26))
            p:lineTo(Vector.xy(x0 + 74, y0 + 70))
            p:close()
            r:drawPath(p, Paint.with({ color = cyan }))
            drawText(r, text(font, 'BACK', 40, white, 380, 'left', false, 6), x0 + 100, y0 + 24)
        else
            drawText(r, text(font, tostring(k), 46, cyan, 60, 'center', false), x0 + 26, y0 + 20)
            fillRect(r, x0 + 96, y0 + 18, x0 + 99, y0 + 78, Color.rgb(120, 120, 140))
            local label = self.options[k] or ''
            if self.mode ~= 0 then
                label = ''
            end
            drawText(r, text(font, label, 34, white, 390, 'left', false), x0 + 116, y0 + 28)
        end
    end

    -- the street's signs
    local sign1 = text(font, 'OPEN 24H', 92, Color.rgb(255, 120, 225), 620, 'center', false, 4)
    drawText(r, sign1, 10, 1152 + 72)
    local sign2 = text(font, 'VIDEO', 90, Color.rgb(140, 245, 255), 370, 'center', false, 8)
    drawText(r, sign2, 647, 1152 + 26)

    -- placeholder covers (until real posters load)
    local hues = { Color.rgb(120, 30, 110), Color.rgb(30, 70, 130), Color.rgb(100, 40, 160), Color.rgb(25, 100, 120), Color.rgb(140, 40, 80), Color.rgb(60, 50, 140) }
    for i = 1, 6 do
        local cell = placeholderRect(i)
        local x0, y0, x1, y1 = cell.u0 * AW, cell.v0 * AH, cell.u1 * AW, cell.v1 * AH
        fillRect(r, x0, y0, x1, y1, hues[i])
        for s = 0, 5 do
            local yy = y0 + 20 + s * 38
            fillRect(r, x0, yy, x1, yy + 6, Color.rgba(255, 255, 255, 18))
        end
        drawText(r, text(font, '?', 120, Color.rgba(255, 255, 255, 150), 160, 'center', false), x0, y0 + 50)
    end
    atlas:endFrame()
    self.atlasDirty = false
end

-- ------------------------------------------------------------------ lifecycle

local function makeTargets(self: Kiosk)
    local canvas = self.canvas
    if not canvas or canvas.width <= 0 then
        return
    end
    local w, h = canvas.width, canvas.height
    if self.samples > 1 then
        local msaa = GPUTexture.new({ width = w, height = h, format = canvas.format, renderTarget = true, sampleCount = self.samples })
        self.msaa = msaa
        self.msaaView = msaa:view()
    end
    local depth = GPUTexture.new({ width = w, height = h, format = 'depth24plus-stencil8', renderTarget = true, sampleCount = self.samples })
    self.depth = depth
    self.depthView = depth:view()
end

function init(self: Kiosk, context: Context): boolean
    self.context = context
    self.vm = context:viewModel()
    local shader = context:shader('kiosk')
    if not shader then
        print('kiosk: shader missing')
        return false
    end
    self.font = context:font('Geist')
    self.samples = if context:features().maxSamples >= 4 then 4 else 1
    self.canvas = context:gpuCanvas()

    local l0 = GPUBindGroupLayout.new({ shader = shader, groupIndex = 0 })
    local l1 = GPUBindGroupLayout.new({ shader = shader, groupIndex = 1 })
    local l2 = GPUBindGroupLayout.new({ shader = shader, groupIndex = 2 })
    self.l0, self.l1, self.l2 = l0, l1, l2
    local layout = {
        {
            stride = STRIDE,
            attributes = {
                { format = 'float32x3', slot = 0, offset = 0 },
                { format = 'float32x3', slot = 1, offset = 12 },
                { format = 'float32x4', slot = 2, offset = 24 },
                { format = 'float32x4', slot = 3, offset = 40 },
            },
        },
    } :: { VertexBufferLayout }
    local fmt = 'rgba8unorm' :: ColorFormat
    self.opaque = GPUPipeline.new({
        vertex = { module = shader, entryPoint = 'vs_main' },
        fragment = { module = shader, entryPoint = 'fs_main' },
        vertexLayout = layout,
        bindGroupLayouts = { l0, l1, l2 },
        colorTargets = { { format = fmt } },
        depthStencil = { format = 'depth24plus-stencil8', compare = 'less', write = true },
        cullMode = 'none',
        sampleCount = self.samples,
    })
    self.glass = GPUPipeline.new({
        vertex = { module = shader, entryPoint = 'vs_main' },
        fragment = { module = shader, entryPoint = 'fs_glass' },
        vertexLayout = layout,
        bindGroupLayouts = { l0, l1, l2 },
        colorTargets = { { format = fmt, blend = { srcColor = 'one', dstColor = 'one-minus-src-alpha', srcAlpha = 'one', dstAlpha = 'one-minus-src-alpha' } } },
        depthStencil = { format = 'depth24plus-stencil8', compare = 'less', write = false },
        cullMode = 'none',
        sampleCount = self.samples,
    })
    self.glow = GPUPipeline.new({
        vertex = { module = shader, entryPoint = 'vs_main' },
        fragment = { module = shader, entryPoint = 'fs_glow' },
        vertexLayout = layout,
        bindGroupLayouts = { l0, l1, l2 },
        colorTargets = { { format = fmt, blend = { srcColor = 'one', dstColor = 'one', srcAlpha = 'zero', dstAlpha = 'one' } } },
        depthStencil = { format = 'depth24plus-stencil8', compare = 'less', write = false },
        cullMode = 'none',
        sampleCount = self.samples,
    })

    local smp = GPUSampler.new({ min = 'linear', mag = 'linear', mipmap = 'linear' })
    self.sampler = smp

    local globals = GPUBuffer.new({ size = GLOBALS_SIZE, usage = 'uniform' })
    self.globals = globals
    self.bgGlobals = GPUBindGroup.new({ layout = l0, ubos = { { slot = 0, buffer = globals } } })
    local objStatic = GPUBuffer.new({ size = OBJ_SIZE, usage = 'uniform' })
    self.objStatic = objStatic
    self.bgStatic = GPUBindGroup.new({ layout = l1, ubos = { { slot = 0, buffer = objStatic } } })
    for i = 1, CASES do
        local b = GPUBuffer.new({ size = OBJ_SIZE, usage = 'uniform' })
        self.caseBufs[i] = b
        self.caseBgs[i] = GPUBindGroup.new({ layout = l1, ubos = { { slot = 0, buffer = b } } })
    end

    local atlas = context:canvas({ width = AW, height = AH })
    self.atlas = atlas
    self.atlasBg = GPUBindGroup.new({ layout = l2, textures = { { slot = 0, view = atlas.image:view() } }, samplers = { { slot = 1, sampler = smp } } })

    local cab = buildCabinet()
    self.cabinet, self.cabinetCount = upload(cab), cab.count
    local gl = buildGlows()
    self.glows, self.glowCount = upload(gl), gl.count
    self.glassVb = upload(buildGlass())
    local cs = buildCase()
    self.caseVb, self.caseCount = upload(cs), cs.count
    local env = buildEnv()
    self.env, self.envCount = upload(env), env.count
    local rain = buildRain(2600)
    self.rain, self.rainCount = upload(rain), rain.count
    self.walk = math.clamp(K.num(self, 'approach'), 0, 1)

    for c = 1, 3 do
        self.reels[c] = { pos = 0, from = 0, to = 0, t = -1, dur = 1, ring = { 6 + c, 9 + c, 6 + c, 9 + c }, nextRing = {}, swapped = true }
    end
    K.readVm(self)
    self.shuffleSeen = K.num(self, 'shuffle')
    -- start on the rack's own posters
    for c = 1, 3 do
        self.reels[c].ring = if self.mode == 1 then { c, 3 + c, 3 + (c % 3) + 1, c % 3 + 1 } else { c, 3 + ((c + 1) % 3) + 1, 3 + (c % 3) + 1, 3 + c }
    end
    self.picks = self.mode
    self.atlasDirty = true
    self.ready = true
    return true
end

function resize(self: Kiosk, size: Vector, scale: number)
    self.size = size
    self.scale = math.min(scale, 2)
    local canvas = self.canvas
    if canvas and size.x > 0 and size.y > 0 then
        canvas:resize(math.floor(size.x * self.scale), math.floor(size.y * self.scale))
        makeTargets(self)
    end
end

function advance(self: Kiosk, seconds: number): boolean
    if not self.ready then
        return false
    end
    local dt = math.min(seconds, 0.1)
    self.time += dt
    self.boot = math.min(self.boot + dt * 3, 1)
    K.readVm(self)

    -- walking up the street (about three seconds end to end)
    local function ease(a: number): number
        return a * a * (3 - 2 * a)
    end
    local before = self.walk
    local goal = math.clamp(K.num(self, 'approach'), 0, 1)
    if self.walk < goal then
        self.walk = math.min(self.walk + dt / 3.0, goal)
    elseif self.walk > goal then
        self.walk = math.max(self.walk - dt / 3.0, goal)
    end
    local moved = math.abs(ease(self.walk) - ease(before)) * 20
    self.stride += moved
    self.moving += ((if moved > 0 then 1 else 0) - self.moving) * math.min(dt * 5, 1)

    -- reels
    for _, r in self.reels do
        if r.t >= 0 then
            r.t += dt
            if not r.swapped and r.t > 0.12 then
                r.ring = r.nextRing
                r.swapped = true
            end
            local k = math.min(r.t / r.dur, 1)
            r.pos = r.from + (r.to - r.from) * easeOutBack(k)
            if k >= 1 then
                r.pos = r.to
                r.t = -1
            end
        end
    end
    local spinning = false
    for _, r in self.reels do
        if r.t >= 0 then
            spinning = true
        end
    end
    -- picks slide forward only once every reel has landed
    local target = if self.mode == 1 and not spinning then 1 else (if self.mode == 1 then self.picks else 0)
    self.picks += (target - self.picks) * math.min(dt * 4, 1)

    for k = 1, 8 do
        self.press[k] = math.max(self.press[k] - dt * 4, 0)
    end
    -- the occasional neon stutter
    if math.random() < 0.004 then
        self.flicker = 1
    end
    self.flicker = math.max(self.flicker - dt * 9, 0)

    self.atlasClock += dt
    if self.atlasClock > 0.16 then
        self.atlasClock = 0
        self.atlasDirty = true
    end
    return true
end

-- The camera walks from the far end of the street up to the kiosk; close up it frames the whole machine for the screen's shape
function K.camera(self: Kiosk): (Mat4, Vector)
    local w, h = math.max(self.size.x, 1), math.max(self.size.y, 1)
    local aspect = w / h
    local fov = math.rad(33)
    local th = math.tan(fov / 2)
    local near = math.max(4.0 / th, 2.15 / (th * aspect))
    local a = self.walk
    local e = a * a * (3 - 2 * a)

    local yawNear = 0.2 + math.sin(self.time * 0.21) * 0.05 + self.pointer.x * 0.07
    local yawFar = 0.05 + math.sin(self.time * 0.15) * 0.03 + self.pointer.x * 0.04
    local yaw = yawFar + (yawNear - yawFar) * e
    local dist = 36 + (near - 36) * e
    local pitch = 0.05 + math.sin(self.time * 0.17) * 0.02 - self.pointer.y * 0.03
    local eyeY = 1.4 + ((0.4 + pitch * near) - 1.4) * e

    -- a step every ~2.3 units: the head bobs and sways a little while walking
    local step = self.stride * math.pi / 2.3
    eyeY += math.abs(math.sin(step)) * 0.16 * self.moving
    local sway = math.sin(step * 0.5) * 0.1 * self.moving

    local eye = Vector.xyz(math.sin(yaw) * dist + sway, eyeY, math.cos(yaw) * dist)
    local target = Vector.xyz(0, 0.9 + (-0.05 - 0.9) * e, 0.2 * e)
    local view = Mat4.lookAt(eye, target, Vector.xyz(0, 1, 0))
    local proj = Mat4.perspective(fov, aspect, 0.5, 120)
    return proj * view, eye
end

local function writeObj(buf: buffer, model: Mat4, tr: number, tg: number, tb: number, ta: number, uv: Rect, spot: number)
    model:writeToBuffer(buf, 0)
    buffer.writef32(buf, 64, tr)
    buffer.writef32(buf, 68, tg)
    buffer.writef32(buf, 72, tb)
    buffer.writef32(buf, 76, ta)
    buffer.writef32(buf, 80, uv.u0)
    buffer.writef32(buf, 84, uv.v0)
    buffer.writef32(buf, 88, uv.u1 - uv.u0)
    buffer.writef32(buf, 92, uv.v1 - uv.v0)
    buffer.writef32(buf, 96, spot)
    buffer.writef32(buf, 100, 0)
    buffer.writef32(buf, 104, WIN_Y1)
    buffer.writef32(buf, 108, WIN_Y0)
end

function draw(self: Kiosk, renderer: Renderer)
    local canvas, depthView = self.canvas, self.depthView
    local opaque, glassP, glowP = self.opaque, self.glass, self.glow
    local globals, bgG, objStatic, bgStatic = self.globals, self.bgGlobals, self.objStatic, self.bgStatic
    local cabinet, glows, glassVb, caseVb = self.cabinet, self.glows, self.glassVb, self.caseVb
    local env, rain = self.env, self.rain
    local atlasBg = self.atlasBg
    if not self.ready or not canvas or canvas.width <= 0 or not depthView or not opaque or not glassP or not glowP
        or not globals or not bgG or not objStatic or not bgStatic or not cabinet or not glows or not glassVb or not caseVb or not atlasBg
        or not env or not rain then
        return
    end
    if self.atlasDirty then
        K.drawAtlas(self)
    end

    -- globals
    local vp, eye = K.camera(self)
    self.viewProj = vp
    local g = self.scratch
    vp:writeToBuffer(g, 0)
    buffer.writef32(g, 64, eye.x)
    buffer.writef32(g, 68, eye.y)
    buffer.writef32(g, 72, eye.z)
    buffer.writef32(g, 76, self.time)
    local keyR, keyG, keyB = 1.0, 0.22, 0.85
    local rimR, rimG, rimB = 0.18, 0.85, 1.0
    buffer.writef32(g, 80, keyR)
    buffer.writef32(g, 84, keyG)
    buffer.writef32(g, 88, keyB)
    buffer.writef32(g, 92, 1)
    buffer.writef32(g, 96, rimR)
    buffer.writef32(g, 100, rimG)
    buffer.writef32(g, 104, rimB)
    buffer.writef32(g, 108, 1)
    for k = 1, 8 do
        buffer.writef32(g, 112 + (k - 1) * 4, self.press[k])
        local active = 0
        if self.mode == 0 then
            if k == 8 then
                active = if self.canBack then 1 else 0
            elseif k <= #self.options then
                active = 1
            end
        end
        buffer.writef32(g, 144 + (k - 1) * 4, active * self.boot)
    end
    buffer.writef32(g, 176, self.flicker)
    buffer.writef32(g, 180, self.boot)
    buffer.writef32(g, 184, self.picks)
    buffer.writef32(g, 188, self.walk)
    globals:write(g, 0, 0, GLOBALS_SIZE)

    writeObj(g, Mat4.identity(), 1, 1, 1, 0, FULL, 0)
    objStatic:write(g, 0, 0, OBJ_SIZE)

    -- cases: each column shows the slots around its reel position
    type Draw = { bg: GPUBindGroup, obj: GPUBindGroup }
    local draws: { Draw } = {}
    local shift = self.picks * 0.5
    local idx = 0
    for c = 1, 3 do
        local r = self.reels[c]
        local first = math.floor(r.pos) - 1
        for s = first, first + 3 do
            idx += 1
            local y = ROW_TOP + (s - r.pos - shift) * PERIOD
            local texId = r.ring[(s % 4) + 1]
            local bg, uv = K.texture(self, texId)
            -- how close this case is to the window centre in picks mode (the pick itself)
            local centre = 1 - math.min(math.abs(y - (ROW_TOP - 0.5 * PERIOD)) / PERIOD, 1)
            local hero = self.picks * centre * centre
            local scale = 1 + hero * 0.14
            local z = CASE_Z + hero * 0.16
            local model = Mat4.fromTranslation(COL_X[c], y, z) * Mat4.fromScale(scale, scale, scale)
            local dim = 1 - self.picks * (1 - centre) * 0.8
            local buf = self.caseBufs[idx]
            writeObj(g, model, dim, dim, dim, 0, uv, hero)
            buf:write(g, 0, 0, OBJ_SIZE)
            if bg then
                table.insert(draws, { bg = bg, obj = self.caseBgs[idx] })
            end
        end
    end

    local color: ColorAttachment = if self.msaaView
        then { view = self.msaaView, resolveTarget = canvas:colorView(), loadOp = 'clear', storeOp = 'discard', clearColor = { 0.01, 0.008, 0.02, 1 } }
        else { loadOp = 'clear', storeOp = 'store', clearColor = { 0.01, 0.008, 0.02, 1 } }
    local pass = canvas:beginRenderPass({
        color = { color },
        depthStencil = { view = depthView, depthLoadOp = 'clear', depthStoreOp = 'discard', depthClearValue = 1 },
    })
    pass:setPipeline(opaque)
    pass:setBindGroup(0, bgG)
    pass:setBindGroup(1, bgStatic)
    pass:setBindGroup(2, atlasBg)
    pass:setVertexBuffer(0, cabinet)
    pass:draw(self.cabinetCount)
    pass:setVertexBuffer(0, env)
    pass:draw(self.envCount)
    pass:setVertexBuffer(0, caseVb)
    for _, d in draws do
        pass:setBindGroup(1, d.obj)
        pass:setBindGroup(2, d.bg)
        pass:draw(self.caseCount)
    end
    pass:setBindGroup(1, bgStatic)
    pass:setBindGroup(2, atlasBg)
    pass:setPipeline(glassP)
    pass:setVertexBuffer(0, glassVb)
    pass:draw(6)
    pass:setPipeline(glowP)
    pass:setVertexBuffer(0, glows)
    pass:draw(self.glowCount)
    pass:setVertexBuffer(0, rain)
    pass:draw(self.rainCount)
    pass:finish()

    renderer:save()
    renderer:transform(Mat2D.withScale(1 / self.scale, 1 / self.scale))
    renderer:drawImage(canvas.image, ImageSampler('clamp', 'clamp', 'bilinear'), 'srcOver', 1)
    renderer:restore()
end

-- ------------------------------------------------------------------ input: which key is under the pointer

local function project(vp: Mat4, x: number, y: number, z: number, w: number, h: number): Vector
    local cx, cy, _, cw = vp:transformVec4(x, y, z, 1)
    return Vector.xy((cx / cw * 0.5 + 0.5) * w, (0.5 - cy / cw * 0.5) * h)
end

local function inQuad(p: Vector, a: Vector, b: Vector, c: Vector, d: Vector): boolean
    local function side(u: Vector, v: Vector): number
        return (v.x - u.x) * (p.y - u.y) - (v.y - u.y) * (p.x - u.x)
    end
    local s1, s2, s3, s4 = side(a, b), side(b, c), side(c, d), side(d, a)
    return (s1 >= 0 and s2 >= 0 and s3 >= 0 and s4 >= 0) or (s1 <= 0 and s2 <= 0 and s3 <= 0 and s4 <= 0)
end

function K.keyAt(self: Kiosk, p: Vector): number
    local w, h = self.size.x, self.size.y
    local vp = self.viewProj
    for k = 1, 8 do
        local cx, cy = keyCenter(k)
        local a = project(vp, cx - KEY_HW, cy - KEY_HH, KEY_Z, w, h)
        local b = project(vp, cx + KEY_HW, cy - KEY_HH, KEY_Z, w, h)
        local c = project(vp, cx + KEY_HW, cy + KEY_HH, KEY_Z, w, h)
        local d = project(vp, cx - KEY_HW, cy + KEY_HH, KEY_Z, w, h)
        if inQuad(p, a, b, c, d) then
            return k
        end
    end
    return 0
end

function pointerDown(self: Kiosk, event: PointerEvent)
    if not self.ready or self.mode ~= 0 then
        return
    end
    local k = K.keyAt(self, event.position)
    local valid = (k >= 1 and k <= #self.options) or (k == 8 and self.canBack)
    if valid then
        self.press[k] = 1
        K.setNum(self, 'pressed', k)
        K.setNum(self, 'pressSeq', K.num(self, 'pressSeq') + 1)
        event:hit()
    end
end

function pointerMove(self: Kiosk, event: PointerEvent)
    local w, h = math.max(self.size.x, 1), math.max(self.size.y, 1)
    self.pointer = Vector.xy(math.clamp(event.position.x / w * 2 - 1, -1, 1), math.clamp(event.position.y / h * 2 - 1, -1, 1))
end

return function(context: Context): Layout<Kiosk>
    return {
        context = nil,
        ready = false,
        vm = nil,
        canvas = nil,
        msaa = nil,
        msaaView = nil,
        depth = nil,
        depthView = nil,
        samples = 1,
        scale = 1,
        size = Vector.xy(0, 0),
        opaque = nil,
        glass = nil,
        glow = nil,
        l0 = nil,
        l1 = nil,
        l2 = nil,
        sampler = nil,
        globals = nil,
        bgGlobals = nil,
        objStatic = nil,
        bgStatic = nil,
        caseBufs = {},
        caseBgs = {},
        cabinet = nil,
        cabinetCount = 0,
        glows = nil,
        glowCount = 0,
        glassVb = nil,
        caseVb = nil,
        caseCount = 0,
        env = nil,
        envCount = 0,
        rain = nil,
        rainCount = 0,
        walk = 0,
        stride = 0,
        moving = 0,
        atlas = nil,
        atlasBg = nil,
        atlasDirty = true,
        atlasClock = 0,
        font = nil,
        tex = { {}, {}, {}, {}, {}, {} },
        scratch = buffer.create(256),
        time = 0,
        flicker = 0,
        boot = 0,
        reels = {},
        picks = 0,
        mode = 0,
        shuffleSeen = 0,
        question = '',
        options = {},
        canBack = false,
        status = '',
        press = { 0, 0, 0, 0, 0, 0, 0, 0 },
        pointer = Vector.xy(0, 0),
        viewProj = Mat4.identity(),
        init = init,
        resize = resize,
        advance = advance,
        draw = draw,
        pointerDown = pointerDown,
        pointerMove = pointerMove,
    }
end
