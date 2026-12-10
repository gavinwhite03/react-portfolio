import React, { useEffect, useRef } from 'react'

// Invisible, cursor-driven fluid simulation for every section below the hero.
//
// A small GPU "stable fluids" solver (advect -> vorticity -> divergence ->
// pressure solve -> project) runs on half-float textures. Moving the cursor
// injects velocity and pink dye; the dye fades out within a second or so, so
// the layer is completely invisible whenever nothing is moving.
//
// The canvas is a fixed, transparent, click-through overlay. Dye is drawn as
// translucent pink (alpha capped at MAX_ALPHA) so it reads on both the white
// and the navy sections without hiding the text underneath. Movement over the
// hero is ignored. Requires WebGL2 + EXT_color_buffer_float; otherwise it
// renders nothing.

const CONFIG = {
  SIM_RES: 128,
  DYE_RES: 512,
  DENSITY_DISSIPATION: 3.2,
  VELOCITY_DISSIPATION: 0.8,
  PRESSURE: 0.4,
  PRESSURE_ITERATIONS: 10,
  CURL: 14,
  SPLAT_RADIUS: 0.08,
  SPLAT_FORCE: 3000,
  IDLE_MS: 4000, // stop simulating this long after the last movement
}

// accent pink (#db2777) and a lighter rose, picked at random per stroke
const DYE_COLORS = [
  [0.86, 0.15, 0.47],
  [0.95, 0.35, 0.62],
]
const DYE_STRENGTH = 0.07

const BASE_VERT = `#version 300 es
precision highp float;
in vec2 aPos;
uniform vec2 texelSize;
out vec2 vUv, vL, vR, vT, vB;
void main() {
  vUv = aPos * 0.5 + 0.5;
  vL = vUv - vec2(texelSize.x, 0.0);
  vR = vUv + vec2(texelSize.x, 0.0);
  vT = vUv + vec2(0.0, texelSize.y);
  vB = vUv - vec2(0.0, texelSize.y);
  gl_Position = vec4(aPos, 0.0, 1.0);
}`

const HEADER = `#version 300 es
precision highp float;
precision highp sampler2D;
in vec2 vUv, vL, vR, vT, vB;
out vec4 o;
`

const FRAG = {
  splat: `${HEADER}
uniform sampler2D uTarget;
uniform float aspectRatio, radius;
uniform vec3 color;
uniform vec2 point;
void main() {
  vec2 p = vUv - point;
  p.x *= aspectRatio;
  vec3 splat = exp(-dot(p, p) / radius) * color;
  o = vec4(texture(uTarget, vUv).xyz + splat, 1.0);
}`,
  advection: `${HEADER}
uniform sampler2D uVelocity, uSource;
uniform vec2 texelSize;
uniform float dt, dissipation;
void main() {
  vec2 coord = vUv - dt * texture(uVelocity, vUv).xy * texelSize;
  o = texture(uSource, coord) / (1.0 + dissipation * dt);
}`,
  divergence: `${HEADER}
uniform sampler2D uVelocity;
void main() {
  float L = texture(uVelocity, vL).x;
  float R = texture(uVelocity, vR).x;
  float T = texture(uVelocity, vT).y;
  float B = texture(uVelocity, vB).y;
  vec2 C = texture(uVelocity, vUv).xy;
  if (vL.x < 0.0) L = -C.x;
  if (vR.x > 1.0) R = -C.x;
  if (vT.y > 1.0) T = -C.y;
  if (vB.y < 0.0) B = -C.y;
  o = vec4(0.5 * (R - L + T - B), 0.0, 0.0, 1.0);
}`,
  curl: `${HEADER}
uniform sampler2D uVelocity;
void main() {
  float L = texture(uVelocity, vL).y;
  float R = texture(uVelocity, vR).y;
  float T = texture(uVelocity, vT).x;
  float B = texture(uVelocity, vB).x;
  o = vec4(0.5 * (R - L - T + B), 0.0, 0.0, 1.0);
}`,
  vorticity: `${HEADER}
uniform sampler2D uVelocity, uCurl;
uniform float curl, dt;
void main() {
  float L = texture(uCurl, vL).x;
  float R = texture(uCurl, vR).x;
  float T = texture(uCurl, vT).x;
  float B = texture(uCurl, vB).x;
  float C = texture(uCurl, vUv).x;
  vec2 force = 0.5 * vec2(abs(T) - abs(B), abs(R) - abs(L));
  force /= length(force) + 0.0001;
  force *= curl * C;
  force.y *= -1.0;
  vec2 vel = texture(uVelocity, vUv).xy + force * dt;
  o = vec4(clamp(vel, -1000.0, 1000.0), 0.0, 1.0);
}`,
  pressure: `${HEADER}
uniform sampler2D uPressure, uDivergence;
void main() {
  float L = texture(uPressure, vL).x;
  float R = texture(uPressure, vR).x;
  float T = texture(uPressure, vT).x;
  float B = texture(uPressure, vB).x;
  float div = texture(uDivergence, vUv).x;
  o = vec4((L + R + B + T - div) * 0.25, 0.0, 0.0, 1.0);
}`,
  gradientSubtract: `${HEADER}
uniform sampler2D uPressure, uVelocity;
void main() {
  float L = texture(uPressure, vL).x;
  float R = texture(uPressure, vR).x;
  float T = texture(uPressure, vT).x;
  float B = texture(uPressure, vB).x;
  vec2 vel = texture(uVelocity, vUv).xy - vec2(R - L, T - B);
  o = vec4(vel, 0.0, 1.0);
}`,
  clear: `${HEADER}
uniform sampler2D uTexture;
uniform float value;
void main() { o = value * texture(uTexture, vUv); }`,
  display: `${HEADER}
uniform sampler2D uTexture;
void main() {
  vec3 c = texture(uTexture, vUv).rgb;
  float i = max(c.r, max(c.g, c.b));
  vec3 hue = c / max(i, 0.0001);
  // soft tone-map to an opacity, capped so text underneath stays readable
  float a = min(i / (1.0 + i) * 1.6, 0.22);
  o = vec4(hue * a, a);   // premultiplied alpha
}`,
}

function createSim(gl) {
  const compile = (type, src) => {
    const s = gl.createShader(type)
    gl.shaderSource(s, src)
    gl.compileShader(s)
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s))
    return s
  }
  const vert = compile(gl.VERTEX_SHADER, BASE_VERT)

  const programs = {}
  for (const [name, src] of Object.entries(FRAG)) {
    const prog = gl.createProgram()
    gl.attachShader(prog, vert)
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, src))
    gl.bindAttribLocation(prog, 0, 'aPos')
    gl.linkProgram(prog)
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog))
    const uniforms = {}
    const n = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS)
    for (let i = 0; i < n; i++) {
      const uName = gl.getActiveUniform(prog, i).name
      uniforms[uName] = gl.getUniformLocation(prog, uName)
    }
    programs[name] = { prog, uniforms }
  }

  // full-screen quad
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)
  gl.enableVertexAttribArray(0)
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)

  const createFBO = (w, h, filter) => {
    const texture = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null)
    const fbo = gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0)
    gl.viewport(0, 0, w, h)
    gl.clearColor(0, 0, 0, 1)
    gl.clear(gl.COLOR_BUFFER_BIT)
    return {
      fbo,
      texture,
      width: w,
      height: h,
      texel: [1 / w, 1 / h],
      attach(unit) {
        gl.activeTexture(gl.TEXTURE0 + unit)
        gl.bindTexture(gl.TEXTURE_2D, texture)
        return unit
      },
    }
  }
  const createDoubleFBO = (w, h, filter) => {
    let a = createFBO(w, h, filter)
    let b = createFBO(w, h, filter)
    return {
      get read() { return a },
      get write() { return b },
      swap() { [a, b] = [b, a] },
    }
  }

  let fb = null
  const resolution = (base) => {
    const aspect = gl.drawingBufferWidth / gl.drawingBufferHeight
    const min = Math.round(base)
    const max = Math.round(base * (aspect < 1 ? 1 / aspect : aspect))
    return aspect > 1 ? [max, min] : [min, max]
  }
  const initFramebuffers = () => {
    const [sw, sh] = resolution(CONFIG.SIM_RES)
    const [dw, dh] = resolution(CONFIG.DYE_RES)
    fb = {
      velocity: createDoubleFBO(sw, sh, gl.LINEAR),
      dye: createDoubleFBO(dw, dh, gl.LINEAR),
      divergence: createFBO(sw, sh, gl.NEAREST),
      curl: createFBO(sw, sh, gl.NEAREST),
      pressure: createDoubleFBO(sw, sh, gl.NEAREST),
    }
  }

  const use = (name) => {
    const p = programs[name]
    gl.useProgram(p.prog)
    return p.uniforms
  }
  const blit = (target) => {
    if (target) {
      gl.viewport(0, 0, target.width, target.height)
      gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo)
    } else {
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight)
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
  }

  const splat = (x, y, dx, dy, color) => {
    const aspect = gl.drawingBufferWidth / gl.drawingBufferHeight
    let radius = CONFIG.SPLAT_RADIUS / 100
    if (aspect > 1) radius *= aspect
    const { velocity, dye } = fb

    let u = use('splat')
    gl.uniform2f(u.texelSize, ...velocity.read.texel)
    gl.uniform1i(u.uTarget, velocity.read.attach(0))
    gl.uniform1f(u.aspectRatio, aspect)
    gl.uniform2f(u.point, x, y)
    gl.uniform3f(u.color, dx, dy, 0)
    gl.uniform1f(u.radius, radius)
    blit(velocity.write)
    velocity.swap()

    gl.uniform1i(u.uTarget, dye.read.attach(0))
    gl.uniform3f(u.color, ...color)
    blit(dye.write)
    dye.swap()
  }

  const step = (dt) => {
    const { velocity, dye, divergence, curl, pressure } = fb
    const texel = velocity.read.texel
    let u

    u = use('curl')
    gl.uniform2f(u.texelSize, ...texel)
    gl.uniform1i(u.uVelocity, velocity.read.attach(0))
    blit(curl)

    u = use('vorticity')
    gl.uniform2f(u.texelSize, ...texel)
    gl.uniform1i(u.uVelocity, velocity.read.attach(0))
    gl.uniform1i(u.uCurl, curl.attach(1))
    gl.uniform1f(u.curl, CONFIG.CURL)
    gl.uniform1f(u.dt, dt)
    blit(velocity.write)
    velocity.swap()

    u = use('divergence')
    gl.uniform2f(u.texelSize, ...texel)
    gl.uniform1i(u.uVelocity, velocity.read.attach(0))
    blit(divergence)

    u = use('clear')
    gl.uniform2f(u.texelSize, ...texel)
    gl.uniform1i(u.uTexture, pressure.read.attach(0))
    gl.uniform1f(u.value, CONFIG.PRESSURE)
    blit(pressure.write)
    pressure.swap()

    u = use('pressure')
    gl.uniform2f(u.texelSize, ...texel)
    gl.uniform1i(u.uDivergence, divergence.attach(0))
    for (let i = 0; i < CONFIG.PRESSURE_ITERATIONS; i++) {
      gl.uniform1i(u.uPressure, pressure.read.attach(1))
      blit(pressure.write)
      pressure.swap()
    }

    u = use('gradientSubtract')
    gl.uniform2f(u.texelSize, ...texel)
    gl.uniform1i(u.uPressure, pressure.read.attach(0))
    gl.uniform1i(u.uVelocity, velocity.read.attach(1))
    blit(velocity.write)
    velocity.swap()

    u = use('advection')
    gl.uniform2f(u.texelSize, ...texel)
    gl.uniform1i(u.uVelocity, velocity.read.attach(0))
    gl.uniform1i(u.uSource, velocity.read.attach(0))
    gl.uniform1f(u.dt, dt)
    gl.uniform1f(u.dissipation, CONFIG.VELOCITY_DISSIPATION)
    blit(velocity.write)
    velocity.swap()

    gl.uniform1i(u.uVelocity, velocity.read.attach(0))
    gl.uniform1i(u.uSource, dye.read.attach(1))
    gl.uniform1f(u.dissipation, CONFIG.DENSITY_DISSIPATION)
    blit(dye.write)
    dye.swap()
  }

  const render = () => {
    const u = use('display')
    gl.uniform2f(u.texelSize, 0, 0)
    gl.uniform1i(u.uTexture, fb.dye.read.attach(0))
    blit(null)
  }

  const clearScreen = () => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
  }

  return { initFramebuffers, splat, step, render, clearScreen }
}

const FluidCursor = ({ className = '' }) => {
  const canvasRef = useRef(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
    })
    if (!gl || !gl.getExtension('EXT_color_buffer_float')) return

    let sim
    try {
      sim = createSim(gl)
    } catch (err) {
      console.error('FluidCursor disabled:', err)
      return
    }

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5)
      const w = Math.max(1, Math.floor(canvas.clientWidth * dpr))
      const h = Math.max(1, Math.floor(canvas.clientHeight * dpr))
      if (canvas.width === w && canvas.height === h) return false
      canvas.width = w
      canvas.height = h
      return true
    }
    resize()
    sim.initFramebuffers()
    sim.clearScreen()

    const pointer = { x: 0, y: 0, dx: 0, dy: 0, moved: false, has: false, color: DYE_COLORS[0] }
    let lastMove = -Infinity
    let idle = true

    const hero = document.querySelector('[name="home"]')
    const overHero = (clientY) => hero && clientY < hero.getBoundingClientRect().bottom

    const onMove = (e) => {
      const rect = canvas.getBoundingClientRect()
      if (overHero(e.clientY)) {
        pointer.has = false
        return
      }
      const x = (e.clientX - rect.left) / rect.width
      const y = 1 - (e.clientY - rect.top) / rect.height
      if (!pointer.has) {
        // first sample of a stroke: start from here so we don't streak across the screen
        pointer.has = true
        pointer.x = x
        pointer.y = y
        pointer.color = DYE_COLORS[Math.floor(Math.random() * DYE_COLORS.length)]
        return
      }
      const aspect = rect.width / rect.height
      pointer.dx += (x - pointer.x) * (aspect < 1 ? aspect : 1)
      pointer.dy += (y - pointer.y) * (aspect > 1 ? 1 / aspect : 1)
      pointer.x = x
      pointer.y = y
      pointer.moved = true
      lastMove = performance.now()
    }
    const onLeave = () => { pointer.has = false }
    window.addEventListener('pointermove', onMove, { passive: true })
    document.addEventListener('pointerleave', onLeave)

    let raf
    let last = performance.now()
    const frame = (now) => {
      raf = requestAnimationFrame(frame)
      const dt = Math.min((now - last) / 1000, 1 / 60)
      last = now
      if (document.hidden) return
      // once the dye has faded there is nothing to draw, so wipe and stay idle
      if (now - lastMove > CONFIG.IDLE_MS && !pointer.moved) {
        if (!idle) {
          sim.clearScreen()
          idle = true
        }
        return
      }
      idle = false

      if (resize()) sim.initFramebuffers()
      if (pointer.moved) {
        const c = pointer.color.map((v) => v * DYE_STRENGTH)
        sim.splat(pointer.x, pointer.y, pointer.dx * CONFIG.SPLAT_FORCE, pointer.dy * CONFIG.SPLAT_FORCE, c)
        pointer.dx = pointer.dy = 0
        pointer.moved = false
      }
      sim.step(dt)
      sim.render()
    }
    raf = requestAnimationFrame(frame)

    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('pointermove', onMove)
      document.removeEventListener('pointerleave', onLeave)
    }
  }, [])

  return (
    <canvas
      ref={canvasRef}
      aria-hidden='true'
      className={`fixed inset-0 z-10 w-full h-full pointer-events-none ${className}`}
    />
  )
}

export default FluidCursor
