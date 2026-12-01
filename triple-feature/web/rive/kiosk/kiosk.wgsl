// The kiosk and its street: wet gunmetal body, neon tubes, poster covers, the screen, key legends and signs
// (sampled from the script's text atlas), the wet road with neon reflections, the building front, falling rain,
// a clean glass window, soft additive glows and distance fog.

struct Globals {
    viewProj: mat4x4<f32>,
    eye: vec4<f32>,          // xyz camera position, w time in seconds
    keyColor: vec4<f32>,     // magenta key light, top left
    rimColor: vec4<f32>,     // cyan rim light, right
    keyPress: array<vec4<f32>, 2>,   // how far each of the 8 keys is pushed in, 0..1
    keyActive: array<vec4<f32>, 2>,  // whether each key's legend is lit, 0..1
    params: vec4<f32>,       // x flicker, y screen boot, z picks mode, w walk-up 0..1
};

struct Obj {
    model: mat4x4<f32>,
    tint: vec4<f32>,     // rgb multiplier, a extra emission
    uvRect: vec4<f32>,   // xy offset, zw scale into the bound texture
    extra: vec4<f32>,    // x spotlight
};

@group(0) @binding(0) var<uniform> g: Globals;
@group(1) @binding(0) var<uniform> o: Obj;
@group(2) @binding(0) var tex: texture_2d<f32>;
@group(2) @binding(1) var samp: sampler;

struct VIn {
    @location(0) pos: vec3<f32>,
    @location(1) normal: vec3<f32>,
    @location(2) color: vec4<f32>,   // rgb albedo or emission, a intensity
    @location(3) uvt: vec4<f32>,     // uv, tag (key 1..8), material
};

struct VOut {
    @builtin(position) clip: vec4<f32>,
    @location(0) world: vec3<f32>,
    @location(1) normal: vec3<f32>,
    @location(2) color: vec4<f32>,
    @location(3) uv: vec2<f32>,
    @location(4) mat: f32,
    @location(5) glow: f32,
    @location(6) rawUv: vec2<f32>,
};

fn keyValue(arr: array<vec4<f32>, 2>, k: i32) -> f32 {
    let v = arr[k / 4];
    let i = k % 4;
    if (i == 0) { return v.x; }
    if (i == 1) { return v.y; }
    if (i == 2) { return v.z; }
    return v.w;
}

@vertex
fn vs_main(v: VIn) -> VOut {
    var p = v.pos;
    var glow = 0.0;
    if (i32(round(v.uvt.w)) == 12) {
        // a raindrop streak: normal.x carries its seed; it falls from the sky to the road and wraps
        let seed = v.normal.x;
        let fall = fract(seed + g.eye.w * (0.85 + 0.3 * fract(seed * 7.13)));
        p.y = FLOOR_Y + RAIN_H * (1.0 - fall) + v.pos.y;
        p.x = p.x + p.y * 0.06;
    }
    let tag = i32(round(v.uvt.z));
    if (tag >= 1 && tag <= 8) {
        let k = tag - 1;
        p.z = p.z - keyValue(g.keyPress, k) * 0.07;
        glow = keyValue(g.keyActive, k) + keyValue(g.keyPress, k) * 1.5;
    }
    let world = (o.model * vec4<f32>(p, 1.0)).xyz;
    var out: VOut;
    out.clip = g.viewProj * vec4<f32>(world, 1.0);
    out.world = world;
    out.normal = normalize((o.model * vec4<f32>(v.normal, 0.0)).xyz);
    out.color = v.color;
    out.uv = o.uvRect.xy + v.uvt.xy * o.uvRect.zw;
    out.rawUv = v.uvt.xy;
    out.mat = v.uvt.w;
    out.glow = glow;
    return out;
}

const FLOOR_Y: f32 = -3.36;
const RAIN_H: f32 = 22.0;
const FOG: vec3<f32> = vec3<f32>(0.012, 0.01, 0.03);

fn hash(p: vec2<f32>) -> f32 {
    return fract(sin(dot(p, vec2<f32>(127.1, 311.7))) * 43758.5453);
}

fn vnoise(p: vec2<f32>) -> f32 {
    let i = floor(p);
    let f = fract(p);
    let u = f * f * (3.0 - 2.0 * f);
    let a = mix(hash(i), hash(i + vec2<f32>(1.0, 0.0)), u.x);
    let b = mix(hash(i + vec2<f32>(0.0, 1.0)), hash(i + vec2<f32>(1.0, 1.0)), u.x);
    return mix(a, b, u.y);
}

// How much of the scene's colour is lost to the rainy air at this distance
fn fogAmount(world: vec3<f32>) -> f32 {
    let d = distance(world, g.eye.xyz);
    return 1.0 - exp(-max(d - 12.0, 0.0) * 0.024);
}

// Expanding rings where drops hit the road
fn ripple(xz: vec2<f32>, t: f32) -> f32 {
    let p = xz * 1.6;
    let id = floor(p);
    let f = fract(p) - 0.5;
    let ph = fract(t * 0.9 + hash(id + vec2<f32>(7.3, 1.0)));
    let c = (vec2<f32>(hash(id + vec2<f32>(1.1, 0.0)), hash(id + vec2<f32>(2.2, 0.0))) - 0.5) * 0.5;
    let d = length(f - c);
    return smoothstep(0.025, 0.0, abs(d - ph * 0.45)) * (1.0 - ph) * (1.0 - ph);
}

// A light's reflection on the wet road: a streak from the light's foot toward the viewer
fn lightStreak(w: vec3<f32>, lx: f32, lz: f32, width0: f32) -> f32 {
    let dz = w.z - lz;
    let k = clamp(dz / max(g.eye.z - lz, 0.01), 0.0, 1.0);
    let x = mix(lx, g.eye.x, k);
    let wd = width0 + 0.05 * max(dz, 0.0);
    let q = (w.x - x) / wd;
    return exp(-q * q) * exp(-max(dz, 0.0) * 0.07) * step(0.0, dz);
}

fn tonemap(c: vec3<f32>) -> vec3<f32> {
    let m = vec3<f32>(1.0) - exp(-c * 1.35);
    return pow(m, vec3<f32>(1.0 / 2.2));
}

// Rivulets running down the cabinet: thin vertical lines that scroll, on roughly half the columns
fn streaks(world: vec3<f32>, t: f32) -> f32 {
    let lane = world.x * 11.0 + world.z * 11.0;
    let col = floor(lane);
    let r = hash(vec2<f32>(col, 3.7));
    let y = world.y * 1.2 + t * (0.5 + r * 1.1) + r * 13.0;
    let seg = fract(y);
    let dx = abs(fract(lane) - 0.5 - (r - 0.5) * 0.4);
    let line = smoothstep(0.035 + 0.025 * r, 0.0, dx);
    let run = smoothstep(0.0, 0.25, seg) * (1.0 - smoothstep(0.55, 1.0, seg));
    return line * run * step(0.72, r);
}

fn shade(albedo: vec3<f32>, n: vec3<f32>, world: vec3<f32>, gloss: f32, shine: f32) -> vec3<f32> {
    let v = normalize(g.eye.xyz - world);
    let l1 = normalize(vec3<f32>(-0.55, 0.7, 0.65));
    let l2 = normalize(vec3<f32>(0.9, 0.1, 0.35));
    let amb = vec3<f32>(0.018, 0.016, 0.028);
    let d1 = max(dot(n, l1), 0.0);
    let d2 = max(dot(n, l2), 0.0);
    var c = albedo * (amb + d1 * g.keyColor.rgb * 0.5 + d2 * g.rimColor.rgb * 0.35);
    let s1 = pow(max(dot(n, normalize(l1 + v)), 0.0), shine);
    let s2 = pow(max(dot(n, normalize(l2 + v)), 0.0), shine * 0.7);
    c += (s1 * g.keyColor.rgb + s2 * g.rimColor.rgb) * gloss;
    let fres = pow(1.0 - max(dot(n, v), 0.0), 4.0);
    c += fres * mix(g.keyColor.rgb, g.rimColor.rgb, 0.5) * 0.15 * gloss;
    return c;
}

@fragment
fn fs_main(in: VOut) -> @location(0) vec4<f32> {
    let n = normalize(in.normal);
    let t = g.eye.w;
    let mat = i32(round(in.mat));
    var c = vec3<f32>(0.0);
    // sampled once, up front: WGSL only allows textureSample in uniform control flow
    let s = textureSample(tex, samp, in.uv);

    if (mat == 0) {
        // wet gunmetal: rain streaks darken the paint and catch the lights
        let wet = streaks(in.world, t);
        let albedo = in.color.rgb * o.tint.rgb * (1.0 - wet * 0.2);
        c = shade(albedo, n, in.world, 0.3 + wet * 1.2, 70.0);
    } else if (mat == 1) {
        // neon tube, with the odd flicker
        c = in.color.rgb * in.color.a * (1.0 - g.params.x * 0.6);
    } else if (mat == 2) {
        if (in.world.y > o.extra.z || in.world.y < o.extra.w) { discard; }
        // a poster cover under plastic wrap
        let lin = pow(s.rgb, vec3<f32>(2.2));
        let lit = shade(lin, n, in.world, 0.55, 90.0);
        c = (lit * 1.7 + lin * (0.25 + in.color.a + o.extra.x * 1.2)) * o.tint.rgb;
    } else if (mat == 3) {
        // the screen and the marquee: emissive text over dark glass, with scanlines
        let scan = 0.82 + 0.18 * sin(in.rawUv.y * 520.0 + t * 3.0);
        let base = in.color.rgb * 0.05;
        let txt = pow(s.rgb, vec3<f32>(2.2)) * in.color.a * scan * (1.0 - g.params.x * 0.3);
        c = base + txt + shade(vec3<f32>(0.0), n, in.world, 0.6, 120.0);
    } else if (mat == 4) {
        // a selection key: dark cap with a legend that lights when the option exists
        let cap = shade(in.color.rgb, n, in.world, 0.5, 80.0);
        let legendCol = mix(g.keyColor.rgb, vec3<f32>(1.0), 0.55);
        let lit = clamp(in.glow, 0.0, 2.5);
        let edgeDist = min(min(in.rawUv.x, 1.0 - in.rawUv.x) * 4.6, min(in.rawUv.y, 1.0 - in.rawUv.y));
        let rim = 1.0 - smoothstep(0.0, 0.06, edgeDist);
        let front = step(0.9, n.z);
        c = cap + legendCol * s.a * (0.05 + lit * 1.7) + g.keyColor.rgb * rim * front * lit * 0.6;
    } else if (mat == 5) {
        // inside the window: a dark back wall washed by an LED strip above
        let wash = smoothstep(0.0, 1.0, in.rawUv.y);
        c = shade(in.color.rgb, n, in.world, 0.08, 30.0) + g.rimColor.rgb * wash * wash * 0.05 + g.keyColor.rgb * (1.0 - wash) * 0.015;
    } else if (mat == 8) {
        // the wet road: dark asphalt, puddles, rings from the rain and the neon smeared across it
        let w = in.world;
        let puddle = smoothstep(0.42, 0.6, vnoise(w.xz * 0.35) * 0.7 + vnoise(w.xz * 1.3) * 0.3);
        let rip = ripple(w.xz, t) + ripple(w.xz * 1.7 + vec2<f32>(3.1, 0.0), t * 1.2);
        let wx = vec3<f32>(w.x + rip * 0.08, w.y, w.z);
        var refl = g.keyColor.rgb * lightStreak(wx, -1.71, 0.7, 0.12) * 1.2;
        refl += g.rimColor.rgb * lightStreak(wx, 1.71, 0.7, 0.12) * 1.2;
        refl += vec3<f32>(1.0, 0.3, 0.8) * lightStreak(wx, 0.0, 0.9, 0.9) * 0.45;
        refl += vec3<f32>(1.0, 0.25, 0.65) * lightStreak(wx, -5.3, -0.6, 0.8) * 0.55;
        refl += vec3<f32>(0.2, 0.85, 1.0) * lightStreak(wx, 5.6, -0.3, 0.7) * 0.55;
        refl += vec3<f32>(0.6, 0.8, 1.0) * lightStreak(wx, -4.6, 9.0, 0.35) * 0.6;
        let base = vec3<f32>(0.012, 0.012, 0.016) * (0.7 + 0.6 * vnoise(w.xz * 6.0));
        c = shade(base, n, w, 0.12, 40.0) + refl * (0.22 + 0.78 * puddle) + vec3<f32>(0.6, 0.7, 1.0) * rip * 0.035;
    } else if (mat == 9) {
        // the building front: concrete, rolled shutters by the street, lit windows above
        let w = in.world;
        var albedo = in.color.rgb * (0.8 + 0.4 * vnoise(w.xy * vec2<f32>(0.8, 0.5)));
        var em = vec3<f32>(0.0);
        if (w.y > 4.6) {
            let p = (w.xy - vec2<f32>(0.0, 4.6)) / vec2<f32>(2.4, 2.8);
            let id = floor(p);
            let f = fract(p);
            let inWin = step(0.18, f.x) * step(f.x, 0.82) * step(0.22, f.y) * step(f.y, 0.85);
            let r = hash(id + vec2<f32>(0.5, 0.5));
            let r2 = hash(id + vec2<f32>(9.1, 2.0));
            var col = vec3<f32>(1.0, 0.62, 0.32);
            if (r2 > 0.6) { col = vec3<f32>(0.45, 0.75, 1.0); }
            if (r2 > 0.88) { col = vec3<f32>(1.0, 0.3, 0.75); }
            let on = step(0.64, r) * (0.85 + 0.15 * sin(t * (1.0 + r * 3.0) + r * 40.0));
            let blind = (0.82 + 0.18 * step(0.5, fract(f.y * 9.0))) * (0.3 + 0.7 * hash(id + vec2<f32>(4.4, 8.8))) * (0.55 + 0.45 * smoothstep(0.22, 0.85, f.y));
            em = col * inWin * on * blind * 0.9 * step(0.9, n.z);
            albedo = mix(albedo, vec3<f32>(0.008, 0.009, 0.014), inWin);
        } else if (abs(w.x) > 2.6 && abs(w.x) < 11.0 && w.y < 3.4) {
            albedo = vec3<f32>(0.05, 0.05, 0.06) * (0.75 + 0.25 * step(0.5, fract(w.y * 7.0)));
        }
        let wet = streaks(vec3<f32>(w.x * 0.45, w.y, w.z * 0.45), t);
        c = shade(albedo * (1.0 - wet * 0.2), n, w, 0.08 + wet * 0.5, 40.0) + em;
    } else {
        // plain plastic (the cases)
        if (in.world.y > o.extra.z || in.world.y < o.extra.w) { discard; }
        c = shade(in.color.rgb * o.tint.rgb, n, in.world, 0.45, 60.0);
    }
    c = mix(c, FOG, fogAmount(in.world));
    return vec4<f32>(tonemap(c), 1.0);
}

// ------------------------------------------------------------------ the window glass: clear, with a faint sheen

@fragment
fn fs_glass(in: VOut) -> @location(0) vec4<f32> {
    let uv = in.rawUv;
    let band = 1.0 - abs(uv.x * 0.8 + uv.y * 0.6 - 0.95) * 3.0;
    let sheen = smoothstep(0.3, 0.9, band) * 0.02;
    let light = mix(g.keyColor.rgb, g.rimColor.rgb, uv.x);
    let col = light * sheen * 2.0;
    return vec4<f32>(tonemap(col) * 0.9, clamp(0.03 + sheen, 0.0, 0.2));
}

// ------------------------------------------------------------------ glows (additive)

@fragment
fn fs_glow(in: VOut) -> @location(0) vec4<f32> {
    let uv = in.rawUv;
    var k = 0.0;
    let m = i32(round(in.mat));
    let d = distance(in.world, g.eye.xyz);
    if (m == 12) {
        // a raindrop streak: thin across, soft at the ends, faded right by the camera and far away
        let across = (uv.y - 0.5) * 2.0;
        let k2 = exp(-across * across * 4.0) * smoothstep(0.0, 0.4, uv.x) * (1.0 - smoothstep(0.7, 1.0, uv.x));
        let near = smoothstep(1.0, 4.0, d);
        return vec4<f32>(in.color.rgb * in.color.a * k2 * near * (1.0 - fogAmount(in.world) * 0.8), 0.0);
    }
    if (m == 11) {
        // round pool of light
        let d = length(uv - vec2<f32>(0.5)) * 2.0;
        k = exp(-d * d * 3.5) * (1.0 - smoothstep(0.85, 1.0, d));
    } else {
        // halo around a strip: falls off across it, softens at the ends
        let across = (uv.y - 0.5) * 2.0;
        k = exp(-across * across * 6.0) * smoothstep(0.0, 0.15, uv.x) * (1.0 - smoothstep(0.85, 1.0, uv.x));
    }
    let c = in.color.rgb * in.color.a * k * (1.0 - g.params.x * 0.5) * o.tint.rgb * (1.0 - fogAmount(in.world));
    return vec4<f32>(c, 0.0);
}
