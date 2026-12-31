import { MODEL_STRIDE, type ModelCamera, type ModelMesh } from './modelMesh';

const VERTEX_SOURCE = `
attribute vec3 aPosition;
attribute vec3 aNormal;
attribute vec4 aColor;
uniform vec4 uOrbit;
uniform vec2 uAspect;
uniform float uZoom;
varying vec4 vColor;
vec3 rotate(vec3 v) {
  float cy=uOrbit.x, sy=uOrbit.y, cx=uOrbit.z, sx=uOrbit.w;
  float x=v.x*cy+v.z*sy;
  float z=-v.x*sy+v.z*cy;
  return vec3(x, v.y*cx-z*sx, v.y*sx+z*cx);
}
void main() {
  vec3 p=rotate(aPosition), n=normalize(rotate(aNormal));
  gl_Position=vec4(p.xy*uAspect*uZoom,-p.z*0.5,1.0);
  float diffuse=max(0.0, dot(n,normalize(vec3(-0.48,0.65,0.72))));
  float fill=max(0.0, dot(n,normalize(vec3(0.65,-0.3,0.55))));
  vColor=vec4(aColor.rgb*(0.30+0.60*diffuse+0.24*fill),1.0);
}`;
const FRAGMENT_SOURCE = `
precision mediump float;
varying vec4 vColor;
void main() { gl_FragColor=vColor; }
`;

/** No external scripts or model loaders. Upload a single validated interleaved VBO.
 * Redraw only in response to user input, camera reset or observed size changes. */
export function createModelRenderer(canvas: HTMLCanvasElement, mesh: ModelMesh) {
  const gl = canvas.getContext('webgl', { alpha: true, antialias: true, powerPreference: 'low-power' });
  if (!gl) throw Error('WebGL 不可用');
  let vertex: WebGLShader | null = null, fragment: WebGLShader | null = null;
  let program: WebGLProgram | null = null, buffer: WebGLBuffer | null = null;
  const dispose = () => {
    if (buffer) gl.deleteBuffer(buffer);
    if (program) gl.deleteProgram(program);
    if (vertex) gl.deleteShader(vertex);
    if (fragment) gl.deleteShader(fragment);
    if (!canvas.isConnected) gl.getExtension('WEBGL_lose_context')?.loseContext();
  };
  const compile = (kind: number, source: string) => {
    const shader = gl.createShader(kind);
    if (!shader) throw Error('无法初始化模型渲染器');
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      gl.deleteShader(shader);
      throw Error('模型渲染器不受支持');
    }
    return shader;
  };
  try {
    vertex = compile(gl.VERTEX_SHADER, VERTEX_SOURCE);
    fragment = compile(gl.FRAGMENT_SHADER, FRAGMENT_SOURCE);
    program = gl.createProgram();
    buffer = gl.createBuffer();
    if (!program || !buffer) throw Error('无法初始化模型渲染器');
    gl.attachShader(program, vertex); gl.attachShader(program, fragment); gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error('模型渲染器不受支持');
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, mesh.vertices, gl.STATIC_DRAW);
    if (gl.getError() !== gl.NO_ERROR) throw Error('无法上传模型几何缓存');
    function attribute(name: string, components: number, type: number, normalized: boolean, offset: number) {
      const loc = gl!.getAttribLocation(program!, name);
      if (loc < 0) throw Error('模型渲染属性不受支持');
      gl!.enableVertexAttribArray(loc);
      gl!.vertexAttribPointer(loc, components, type, normalized, MODEL_STRIDE, offset);
    }
    attribute('aPosition', 3, gl.FLOAT, false, 0);
    attribute('aNormal', 3, gl.FLOAT, false, 12);
    attribute('aColor', 4, gl.UNSIGNED_BYTE, true, 24);
    const orbit = gl.getUniformLocation(program, 'uOrbit');
    const aspect = gl.getUniformLocation(program, 'uAspect');
    const zoom = gl.getUniformLocation(program, 'uZoom');
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE); // Open/double-sided imported geometry stays visible.
    return {
      draw(camera: ModelCamera) {
        const rect = canvas.getBoundingClientRect();
        const dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
        const w = Math.max(1, Math.min(2048, Math.round(rect.width*dpr)));
        const h = Math.max(1, Math.min(2048, Math.round(rect.height*dpr)));
        if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
        gl!.viewport(0, 0, w, h);
        gl!.clearColor(0, 0, 0, 0);
        gl!.clear(gl!.COLOR_BUFFER_BIT | gl!.DEPTH_BUFFER_BIT);
        gl!.uniform4f(orbit, Math.cos(camera.yaw), Math.sin(camera.yaw), Math.cos(camera.pitch), Math.sin(camera.pitch));
        gl!.uniform2f(aspect, Math.min(1,h/w), Math.min(1,w/h));
        gl!.uniform1f(zoom, camera.zoom * .86 / Math.max(.10, mesh.radius));
        gl!.drawArrays(gl!.TRIANGLES, 0, mesh.triangleCount * 3);
      },
      dispose,
    };
  } catch (error) { dispose(); throw error; }
}
