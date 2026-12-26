import { CHARGE_PILL } from './charging';

const VERTEX = `#version 300 es
void main() {
  vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  gl_Position = vec4(p, 0.0, 1.0);
}`;

// Everything is light laid over whatever is on screen, so nothing has to be captured.
const FRAGMENT = `#version 300 es
precision highp float;
uniform vec2 u_size;    // canvas, in pixels
uniform vec4 u_pill;    // centre and half size, in pixels
uniform float u_front;  // how far the edge has come, in pixels
uniform float u_ring;
uniform float u_fill;
uniform float u_spark;
uniform float u_time;
uniform float u_speck;  // side of one sparkle, in whole pixels
out vec4 color;

float random(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

void lay(vec3 c, float a) {
  color = vec4(c * a, a) + color * (1.0 - a);
}

void main() {
  vec2 at = vec2(gl_FragCoord.x, u_size.y - gl_FragCoord.y);
  vec2 q = abs(at - u_pill.xy) - u_pill.zw + u_pill.w;
  float x = max(0.0, length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - u_pill.w) / u_front;
  float disc = 1.0 - smoothstep(0.62, 1.2, x);
  float edge = disc * smoothstep(0.2, 0.95, x);
  color = vec4(0.0);
  // A trace of shade first, so the edge also shows on white pages.
  lay(vec3(0.2, 0.24, 0.32), edge * u_ring * 0.05);
  float glow = max(disc * u_fill, edge * u_ring) * 0.24;
  lay(vec3(0.9, 0.94, 1.0), max(0.0, glow + (random(at) - 0.5) / 255.0 * step(0.001, glow)));

  vec2 cell = floor(gl_FragCoord.xy / u_speck);
  float phase = random(cell + 19.1);
  float kind = random(cell + 53.7);
  float band = smoothstep(0.55, 0.92, x) * (1.0 - smoothstep(0.98, 1.3, x));
  float lit = step(1.0 - 0.06 * band, random(cell)) * u_spark
    * pow(abs(sin(3.1416 * (phase + u_time * (2.2 + 2.0 * kind)))), 2.0);
  // White sparkles cannot show on white, so some are grey.
  if (kind < 0.72) lay(vec3(1.0), lit * (0.18 + 0.75 * phase * phase));
  else lay(vec3(0.12, 0.15, 0.22), lit * 0.24);
}`;

const ramp = (from: number, to: number, v: number) => Math.min(1, Math.max(0, (v - from) / (to - from)));

/** Android's standard easing, cubic-bezier(0.2, 0, 0, 1): bursts out, then settles. */
function settle(p: number): number {
  let low = 0;
  let high = 1;
  for (let i = 0; i < 20; i++) {
    const mid = (low + high) / 2;
    if (0.6 * (1 - mid) ** 2 * mid + mid ** 3 < p) low = mid;
    else high = mid;
  }
  return 3 * (1 - low) * low * low + low ** 3;
}

/**
 * The Pixel phones' unlock ripple, coming out from under the charging pill at the top centre of
 * this window. `reach` is in pixels of the island, `size` times those of the page. Its canvas sits behind the page and goes when it is over.
 */
export function playPixelRipple(reach: number, seconds: number, size = 1): void {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2', { antialias: false, depth: false });
  if (!gl) return;
  canvas.width = Math.round(window.innerWidth * window.devicePixelRatio);
  canvas.height = Math.round(window.innerHeight * window.devicePixelRatio);
  const dpr = window.devicePixelRatio * size;
  canvas.setAttribute('aria-hidden', 'true');
  canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;z-index:-1;pointer-events:none';

  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, VERTEX],
    [gl.FRAGMENT_SHADER, FRAGMENT],
  ] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.warn('[WindAI Ripple]', gl.getProgramInfoLog(program));
    return;
  }
  gl.useProgram(program);
  gl.bindVertexArray(gl.createVertexArray());
  gl.viewport(0, 0, canvas.width, canvas.height);
  const at = (name: string) => gl.getUniformLocation(program, name);
  const { w, h, top } = CHARGE_PILL;
  gl.uniform2f(at('u_size'), canvas.width, canvas.height);
  gl.uniform4f(at('u_pill'), canvas.width / 2, (top + h / 2) * dpr, (w / 2) * dpr, (h / 2) * dpr);
  gl.uniform1f(at('u_speck'), Math.max(2, Math.round(1.2 * dpr)));
  const [front, ring, fill, spark, time] = ['u_front', 'u_ring', 'u_fill', 'u_spark', 'u_time'].map(at);
  document.body.append(canvas);

  let start = 0;
  const draw = (now: number) => {
    start ||= now;
    const p = (now - start) / 1000 / seconds;
    if (p >= 1 || gl.isContextLost()) {
      canvas.remove();
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return;
    }
    gl.uniform1f(front, (reach * settle(p) + 4) * dpr);
    gl.uniform1f(ring, Math.min(ramp(0, 0.12, p), 1 - ramp(0.2, 1, p)));
    gl.uniform1f(fill, Math.min(ramp(0, 0.1, p), 1 - ramp(0.15, 0.56, p)));
    gl.uniform1f(spark, Math.min(ramp(0, 0.08, p), 1 - ramp(0.4, 1, p)));
    gl.uniform1f(time, p * seconds);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    requestAnimationFrame(draw);
  };
  requestAnimationFrame(draw);
}
