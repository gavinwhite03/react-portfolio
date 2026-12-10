import React, { useEffect, useRef } from 'react'

// Full-screen marbled "fluid" background: a WebGL fragment shader that layers
// domain-warped noise (fbm fed back into itself) and maps it onto the site's
// navy / blue / purple / pink palette. It ignores the cursor; FluidCursor
// layers the interactive simulation on top. Falls back to a CSS gradient
// without WebGL.

const VERT = `
attribute vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }
`

const FRAG = `
precision highp float;
uniform vec2 uRes;
uniform float uTime;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}

float fbm(vec2 p) {
  float v = 0.0, a = 0.5;
  mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
  for (int i = 0; i < 4; i++) { v += a * noise(p); p = rot * p * 1.9; a *= 0.45; }
  return v;
}

void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  vec2 p = (gl_FragCoord.xy - 0.5 * uRes) / uRes.y;

  // stretch horizontally so the warp reads as long flowing bands
  p *= vec2(1.0, 1.5);
  float t = uTime * 0.03;
  vec2 q = vec2(fbm(p + vec2(0.0, t)), fbm(p + vec2(5.2, 1.3) - t));
  vec2 r = vec2(fbm(p + 3.5 * q + vec2(1.7, 9.2) + t * 1.3),
                fbm(p + 3.5 * q + vec2(8.3, 2.8) - t * 0.9));
  float f = fbm(p + 3.5 * r);

  vec3 navy     = vec3(0.020, 0.050, 0.120);
  vec3 deepBlue = vec3(0.070, 0.190, 0.640);
  vec3 electric = vec3(0.330, 0.600, 1.000);
  vec3 purple   = vec3(0.380, 0.170, 0.680);
  vec3 pink     = vec3(0.860, 0.160, 0.470);

  vec3 col = mix(navy, deepBlue, smoothstep(0.2, 0.5, f));
  col = mix(col, electric, smoothstep(0.48, 0.72, f) * 0.85);
  col = mix(col, purple, smoothstep(0.5, 0.85, length(q)) * 0.7);
  col = mix(col, pink, smoothstep(0.55, 0.78, r.x) * 0.8);
  col = mix(col, navy, smoothstep(0.32, 0.12, f) * 0.7);

  // thin bright marbling ridges along the band edges
  float ridge = abs(sin(f * 12.0 + r.y * 4.0));
  col += vec3(0.7, 0.8, 1.0) * pow(1.0 - ridge, 22.0) * 0.35 * smoothstep(0.3, 0.55, f);

  // soft vignette so the centred text stays legible
  col *= 0.7 + 0.3 * smoothstep(1.1, 0.25, length(uv - 0.5));

  gl_FragColor = vec4(col, 1.0);
}
`

// Render at the screen's pixel density so the marbling stays crisp on
// high-DPI displays; capped at 2x so 3x phones don't pay for pixels nobody
// can see.
const MAX_PIXEL_RATIO = 2

const FluidBackground = ({ className = '' }) => {
  const canvasRef = useRef(null)

  useEffect(() => {
    const canvas = canvasRef.current
    const gl = canvas && canvas.getContext('webgl', { antialias: false, premultipliedAlpha: false })
    if (!gl) return

    const compile = (type, src) => {
      const s = gl.createShader(type)
      gl.shaderSource(s, src)
      gl.compileShader(s)
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        console.error(gl.getShaderInfoLog(s))
        return null
      }
      return s
    }
    const vs = compile(gl.VERTEX_SHADER, VERT)
    const fs = compile(gl.FRAGMENT_SHADER, FRAG)
    if (!vs || !fs) return
    const prog = gl.createProgram()
    gl.attachShader(prog, vs)
    gl.attachShader(prog, fs)
    gl.linkProgram(prog)
    gl.useProgram(prog)

    const buf = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buf)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    const aPos = gl.getAttribLocation(prog, 'aPos')
    gl.enableVertexAttribArray(aPos)
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0)

    const uRes = gl.getUniformLocation(prog, 'uRes')
    const uTime = gl.getUniformLocation(prog, 'uTime')

    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const speed = reduceMotion ? 0.15 : 1

    const resize = () => {
      const scale = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO)
      const w = Math.max(1, Math.floor(canvas.clientWidth * scale))
      const h = Math.max(1, Math.floor(canvas.clientHeight * scale))
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w
        canvas.height = h
        gl.viewport(0, 0, w, h)
      }
    }

    let visible = true
    const io = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting })
    io.observe(canvas)

    let raf
    const start = performance.now()
    const frame = (now) => {
      raf = requestAnimationFrame(frame)
      if (!visible || document.hidden) return
      resize()
      gl.uniform2f(uRes, canvas.width, canvas.height)
      gl.uniform1f(uTime, ((now - start) / 1000) * speed + 20.0)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    }
    raf = requestAnimationFrame(frame)

    return () => {
      cancelAnimationFrame(raf)
      io.disconnect()
    }
  }, [])

  return (
    <canvas
      ref={canvasRef}
      aria-hidden='true'
      className={`fluid-fallback block w-full h-full ${className}`}
    />
  )
}

export default FluidBackground
