// Loaded lazily only for V4 rich mesh data. No file loader / URL / plugin code is accepted.
import {
  BufferAttribute, BufferGeometry, Color, DataTexture, DirectionalLight, DoubleSide,
  HemisphereLight, InterleavedBuffer, InterleavedBufferAttribute, LinearFilter, Mesh, MeshStandardMaterial, NeutralToneMapping,
  OrthographicCamera, PMREMGenerator, RepeatWrapping, RGBAFormat, Scene, SRGBColorSpace, UnsignedByteType,
  WebGLRenderer, type WebGLRenderTarget,
} from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { RICH_MODEL_STRIDE, type ModelCamera, type TexturedModel } from './modelMesh';

const srgbToLinear = (value: number) => value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055)/1.055,2.4);
const lin = Array.from({length:256},(_,v)=>srgbToLinear(v/255));

/** Three.js standard PBR material path over already validated, bounded host bytes.
 * UV starts at top-left, so DataTexture flipY=false. Embedded raw textures only.
 * Texture alpha is a cutout; no unbounded transparent sort or external resources. */
export function createRichModelRenderer(canvas: HTMLCanvasElement, data: TexturedModel) {
  const renderer = new WebGLRenderer({canvas,alpha:true,antialias:true,powerPreference:'low-power'});
  renderer.setClearColor(0,0);
  renderer.outputColorSpace=SRGBColorSpace;
  renderer.toneMapping=NeutralToneMapping;
  const geometry = new BufferGeometry();
  const materials: MeshStandardMaterial[] = [];
  const textures = new Map<number,DataTexture>();
  const scene = new Scene();
  const camera=new OrthographicCamera(-1,1,1,-1,.01,20);
  camera.position.set(0,0,4);
  camera.lookAt(0,0,0);
  let env: WebGLRenderTarget | null=null;
  const dispose=()=>{
    geometry.dispose(); materials.forEach(m=>m.dispose());
    textures.forEach(t=>t.dispose());env?.dispose();renderer.dispose();
    if(!canvas.isConnected)renderer.forceContextLoss();
  };
  try {
    // The validated layout is aligned and little-endian on our Windows x64 host;
    // one interleaved VBO uses the existing position/normal/UV words directly.
    const words = new Float32Array(data.vertices.buffer,data.vertices.byteOffset,data.vertices.byteLength/4);
    const interleaved=new InterleavedBuffer(words,RICH_MODEL_STRIDE/4);
    geometry.setAttribute('position',new InterleavedBufferAttribute(interleaved,3,0));
    geometry.setAttribute('normal',new InterleavedBufferAttribute(interleaved,3,3));
    geometry.setAttribute('uv',new InterleavedBufferAttribute(interleaved,2,6));
    const colors=new Float32Array(data.triangleCount*9);
    for (let i=0,j=0;i<data.vertices.length;i+=RICH_MODEL_STRIDE,j+=3) {
      colors[j]=lin[data.vertices[i+32]];colors[j+1]=lin[data.vertices[i+33]];colors[j+2]=lin[data.vertices[i+34]];
    }
    geometry.setAttribute('color',new BufferAttribute(colors,3));
    geometry.computeBoundingSphere();
    for (const [index,mat] of data.materials.entries()) {
      let map: DataTexture | null=null;
      if (mat.texture!==null) {
        if (!textures.has(mat.texture)) {
          const item=data.textures[mat.texture];
          const texture=new DataTexture(item.pixels,item.width,item.height,RGBAFormat,UnsignedByteType);
          texture.colorSpace=SRGBColorSpace;texture.flipY=false;texture.wrapS=texture.wrapT=RepeatWrapping;
          texture.magFilter=texture.minFilter=LinearFilter;texture.generateMipmaps=false;texture.needsUpdate=true;
          textures.set(mat.texture,texture);
        }
        map=textures.get(mat.texture)!;
      }
      const color=new Color().setRGB(mat.color[0]/255,mat.color[1]/255,mat.color[2]/255,SRGBColorSpace);
      materials.push(new MeshStandardMaterial({ color,vertexColors:true,metalness:mat.metallic,
        roughness:Math.max(.045,mat.roughness),side:DoubleSide,map,alphaTest:map ? .5 : 0 }));
      geometry.addGroup(mat.first*3,mat.count*3,index);
    }
    const model=new Mesh(geometry,materials);
    scene.add(model);
    // Built-in local environment gives standard metallic surfaces a neutral studio reflection.
    const room=new RoomEnvironment();
    const pmrem=new PMREMGenerator(renderer);
    try { env=pmrem.fromScene(room,.04);scene.environment=env.texture;scene.environmentIntensity=.8; }
    finally { pmrem.dispose();room.dispose(); }
    scene.add(new HemisphereLight(0xffffff,0xb1bfd1,.65));
    const key=new DirectionalLight(0xffffff,1.6);key.position.set(-3,4,5);scene.add(key);
    const fill=new DirectionalLight(0xffffff,.45);fill.position.set(3,-1,2);scene.add(fill);
    let width=0,height=0;
    return {
      draw(view: ModelCamera) {
        const rect=canvas.getBoundingClientRect(),dpr=Math.max(1,Math.min(2,window.devicePixelRatio||1));
        const w=Math.max(1,Math.min(2048,Math.round(rect.width*dpr))),h=Math.max(1,Math.min(2048,Math.round(rect.height*dpr)));
        if (w!==width||h!==height) { renderer.setSize(w,h,false);width=w;height=h; }
        const x=Math.max(1,w/h),y=Math.max(1,h/w);
        camera.left=-x;camera.right=x;camera.top=y;camera.bottom=-y;camera.zoom=view.zoom*.86/Math.max(.1,data.radius);
        camera.updateProjectionMatrix();model.rotation.set(view.pitch,view.yaw,0,'XYZ');
        renderer.render(scene,camera);
      },
      dispose,
    };
  } catch(error) { dispose();throw error; }
}
