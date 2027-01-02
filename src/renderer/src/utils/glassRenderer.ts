import { SLOTS } from './voiceCurve.ts';

/** Rects are [x, y, width, height] in physical pixels, relative to the island window. */
export type PxRect = [number, number, number, number];

export interface GlassFrame {
  pill: PxRect;
  radius: number;
  dpr: number;
  /** Position of the canvas itself, which rides along with the shell's own transform. */
  canvasX: number;
  canvasY: number;
  pointer: [x: number, y: number, intensity: number];
  beat: number;
  /** Added to how dark the glass is. */
  smoke: number;
  /** How far the voice melts the black away, from the middle outwards. Null when nobody speaks. */
  voice: Float32Array | null;
  /** How strong the colours in the melted glass are, and how far they have moved. */
  rainbow: [strength: number, flow: number];
}

const VERTEX = `#version 300 es
void main() {
  vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  gl_Position = vec4(p, 0.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D u_tex;     // BGRA bytes, top row first
uniform vec4 u_capture;      // screen area the texture covers
uniform vec4 u_pill;
uniform vec2 u_resolution;   // canvas size
uniform vec2 u_canvas;       // canvas position
uniform float u_radius;
uniform float u_dpr;
uniform vec3 u_pointer;      // xy + hover intensity
uniform float u_beat;        // 0..1 music beat
uniform float u_smoke;
uniform bool u_speaking;
uniform float u_voice[${SLOTS}]; // from the middle outwards
uniform vec2 u_rainbow;      // strength, flow
out vec4 color;

// Signed distance to the rounded box, with its outward normal in yz.
vec3 sdRoundedBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  vec2 s = vec2(p.x < 0.0 ? -1.0 : 1.0, p.y < 0.0 ? -1.0 : 1.0);
  if (q.x > 0.0 && q.y > 0.0) {
    float len = length(q);
    return vec3(len - r, s * q / max(len, 1e-4));
  }
  return q.x > q.y ? vec3(q.x - r, s.x, 0.0) : vec3(q.y - r, 0.0, s.y);
}

vec3 tap(vec2 p, float lod) {
  return textureLod(u_tex, (p - u_capture.xy) / u_capture.zw, lod).bgr;
}

// 13 taps: centre plus two rings of six. The mip level fills the gaps between taps.
vec3 frost(vec2 p, float radius) {
  // The frame arrives smaller than the screen area it covers, so count in its own pixels.
  float scale = float(textureSize(u_tex, 0).x) / u_capture.z;
  float lod = log2(max(1.0, radius * scale * 0.6));
  vec3 sum = tap(p, lod) * 2.0;
  for (int i = 0; i < 6; i++) {
    float a = float(i) * 1.0471976;
    vec2 dir = vec2(cos(a), sin(a));
    vec2 mid = vec2(cos(a + 0.5235988), sin(a + 0.5235988));
    sum += tap(p + dir * radius, lod) + tap(p + mid * radius * 0.5, lod) * 1.5;
  }
  return sum / 17.0;
}

// Blue, indigo, pink, orange and back again.
vec3 rainbow(float t) {
  t = 1.0 - abs(fract(t) * 2.0 - 1.0);
  vec3 c = mix(vec3(0.18, 0.5, 0.95), vec3(0.36, 0.3, 0.85), smoothstep(0.0, 0.35, t));
  c = mix(c, vec3(0.92, 0.38, 0.64), smoothstep(0.35, 0.65, t));
  return mix(c, vec3(1.0, 0.56, 0.3), smoothstep(0.65, 1.0, t));
}

void main() {
  vec2 frag = vec2(gl_FragCoord.x, u_resolution.y - gl_FragCoord.y) + u_canvas;
  vec2 halfSize = u_pill.zw * 0.5;
  vec2 local = frag - u_pill.xy - halfSize;
  vec3 sd = sdRoundedBox(local, halfSize, min(u_radius, min(halfSize.x, halfSize.y)));
  float depth = max(0.0, -sd.x);
  vec2 n = sd.yz;
  float v = clamp(local.y / u_pill.w + 0.5, 0.0, 1.0);

  // The bezel is narrower on the compact pill so its centre stays flat behind the clock.
  float bezel = min(17.0 * u_dpr, u_pill.w * 0.3);
  float rim = smoothstep(bezel, 0.0, depth);
  vec2 at = frag - n * rim * rim * bezel * 1.5;

  // The voice pushes the clear glass up into the black, highest where it was loudest.
  float melt = 0.0;
  float crest = 0.0;
  if (u_speaking) {
    float slot = min(abs(local.x) / halfSize.x, 1.0) * ${(SLOTS - 2).toFixed(1)};
    int i = int(slot);
    float w = mix(u_voice[i], u_voice[i + 1], fract(slot));
    float level = 1.02 - 0.86 * w;
    melt = smoothstep(level - 0.34, level + 0.16, v) * min(1.0, w * 2.5);
    crest = exp(-pow((v - level) / 0.13, 2.0)) * min(1.0, w * 2.2);
    at.y -= crest * 9.0 * u_dpr;
  }

  // Frost eases off over a long run towards the lower lip and the rim, so no inner edge can form.
  float lip = 1.0 - smoothstep(0.0, min(84.0 * u_dpr, u_pill.w * 0.6), u_pill.w * 0.5 - local.y);
  float outer = 1.0 - smoothstep(0.0, min(44.0 * u_dpr, u_pill.w * 0.5), depth);
  float radius = mix(10.0, 3.0, max(lip, outer * 0.6)) * u_dpr;
  vec3 c = frost(at, radius);
  if (rim > 0.02) {
    vec2 split = n * rim * 2.2 * u_dpr;
    c.r = frost(at - split, radius).r;
    c.b = frost(at + split, radius).b;
  }

  // Solid black under the header, melting into clear glass at the lower lip. White pages keep
  // more smoke down there so text stays readable; the rim always lets a little light through.
  float luma = dot(c, vec3(0.299, 0.587, 0.114));
  c = clamp(mix(vec3(luma), c, 1.25), 0.0, 1.0);
  float clear = mix(0.24, 0.6, smoothstep(0.2, 0.8, luma)) + u_smoke;
  float density = mix(1.0, clear, smoothstep(0.18, 1.0, v)) - rim * rim * 0.14;
  float bright = smoothstep(0.35, 0.85, luma);
  density = mix(density, min(density, 0.1 + 0.6 * bright), melt);
  c = mix(c, mix(vec3(0.0), vec3(10.0, 13.0, 19.0), v) / 255.0, density);

  if (u_rainbow.x > 0.0) {
    vec3 hue = rainbow(local.x / u_pill.z * 0.5 + 0.25 - u_rainbow.y);
    c = mix(c, hue * (0.62 + 0.5 * crest) + 0.12 * luma, melt * u_rainbow.x * 0.88);
  }

  // Uneven rim light: top-left catchlight, glowing lower lip, almost nothing along the flat sides.
  float edge = smoothstep(2.5 * u_dpr, 0.0, depth);
  float topLeft = pow(max(dot(n, vec2(-0.7071)), 0.0), 6.0);
  float lower = pow(max(n.y, 0.0), 1.5);
  c += edge * (0.05 + 0.5 * topLeft + 0.42 * lower);
  c += rim * rim * 0.07 * lower;

  c += crest * (1.0 - 0.75 * bright) * vec3(0.17, 0.18, 0.2);

  // A beat lights the whole outline evenly and spills a little way in.
  c += u_beat * (edge * 0.45 + 0.3 * exp(-depth / (11.0 * u_dpr)));

  float near = exp(-pow(distance(frag, u_pointer.xy) / (62.0 * u_dpr), 2.0)) * u_pointer.z;
  c += near * (edge * 0.5 + rim * 0.10 + 0.025);

  color = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type)!;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  return shader;
}

export class GlassRenderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly texture: WebGLTexture;
  private readonly at: (name: string) => WebGLUniformLocation | null;
  private size: [number, number] = [0, 0];
  private capture: PxRect | null = null;

  /** Null when WebGL2 is unavailable; the CSS smoke behind the canvas is then what shows. */
  static create(canvas: HTMLCanvasElement): GlassRenderer | null {
    const gl = canvas.getContext('webgl2', { antialias: false, depth: false });
    if (!gl) return null;
    const program = gl.createProgram();
    gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      if (!gl.isContextLost()) console.warn('[WindAI Glass]', gl.getProgramInfoLog(program));
      return null;
    }
    return new GlassRenderer(gl, program);
  }

  private constructor(gl: WebGL2RenderingContext, program: WebGLProgram) {
    this.gl = gl;
    this.program = program;
    this.texture = gl.createTexture();
    const locations = new Map<string, WebGLUniformLocation | null>();
    this.at = (name) => {
      if (!locations.has(name)) locations.set(name, gl.getUniformLocation(program, name));
      return locations.get(name)!;
    };
    gl.useProgram(program);
    gl.bindVertexArray(gl.createVertexArray());
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.enable(gl.SCISSOR_TEST);
  }

  /** `buffer` is `[w: u32, h: u32]` little-endian, then BGRA rows. `area` is what was captured. */
  upload(buffer: ArrayBuffer, area: PxRect): void {
    const { gl } = this;
    const head = new DataView(buffer);
    const w = head.getUint32(0, true);
    const h = head.getUint32(4, true);
    const pixels = new Uint8Array(buffer, 8);
    if (this.size[0] === w && this.size[1] === h) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      this.size = [w, h];
    }
    gl.generateMipmap(gl.TEXTURE_2D);
    this.capture = area;
  }

  draw(f: GlassFrame): void {
    const { gl, at } = this;
    if (!this.capture) return;
    const { width, height } = gl.canvas;
    gl.viewport(0, 0, width, height);
    // Only the pill is shaded; the rest of the canvas stays empty.
    gl.scissor(
      Math.floor(f.pill[0] - f.canvasX) - 1,
      Math.floor(height - (f.pill[1] - f.canvasY) - f.pill[3]) - 1,
      Math.ceil(f.pill[2]) + 3,
      Math.ceil(f.pill[3]) + 3,
    );
    gl.uniform4fv(at('u_capture'), this.capture);
    gl.uniform4fv(at('u_pill'), f.pill);
    gl.uniform2f(at('u_resolution'), width, height);
    gl.uniform2f(at('u_canvas'), f.canvasX, f.canvasY);
    gl.uniform1f(at('u_radius'), f.radius);
    gl.uniform1f(at('u_dpr'), f.dpr);
    gl.uniform3fv(at('u_pointer'), f.pointer);
    gl.uniform1f(at('u_beat'), f.beat);
    gl.uniform1f(at('u_smoke'), f.smoke);
    gl.uniform1i(at('u_speaking'), f.voice ? 1 : 0);
    if (f.voice) gl.uniform1fv(at('u_voice'), f.voice);
    gl.uniform2fv(at('u_rainbow'), f.rainbow);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  dispose(): void {
    this.gl.deleteTexture(this.texture);
    this.gl.deleteProgram(this.program);
  }
}
