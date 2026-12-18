import {PerspectiveCamera, Spherical, Vector3} from './three.module.min.js';
import {OrbitControls} from './OrbitControls.js';
import {gpuSplats} from './gpu.js';

const main = document.querySelector('main');
const status = document.querySelector('output');
const camera = new PerspectiveCamera(65,1,.015,10000);
const controls = new OrbitControls(camera,main);
controls.minDistance = .025;
let total, preview, loaded = 0, bytes, gpu, quick, worker, context;
let moving = false, timer, frame, busy = false, dirty = false, revision = 0;
let advance, failed = false;

function painted(count) {
  const mode = worker ? 'CPU' : 'WebGL2';
  const tier = count === total ? 'Full' : failed ? 'Partial' : count === preview ? 'Preview' : 'Detail';
  status.value = `${mode} · ${tier} · ${count.toLocaleString()} splats`;
  dispatchEvent(new CustomEvent('painted',{detail:{count,mode}}));
  if (count === loaded && advance) {
    const resolve = advance;
    advance = null;
    requestAnimationFrame(()=>requestAnimationFrame(resolve));
  }
}

function schedule() {
  revision++;
  if (!frame && loaded) frame = requestAnimationFrame(draw);
}
function interact() {
  moving = true;
  clearTimeout(timer);
  timer = setTimeout(()=>{ moving = false; schedule(); },180);
  schedule();
}
function appendCPU(offset) {
  const chunk = bytes.slice(offset*52,loaded*52).buffer;
  worker.postMessage({chunk,total,offset},[chunk]);
}
function fallback() {
  if (worker) return;
  gpu?.dispose(); quick?.dispose();
  const canvas = document.createElement('canvas');
  context = canvas.getContext('2d',{alpha:false});
  main.replaceChildren(canvas);
  worker = new Worker('./cpu.js');
  worker.onerror = ()=>{ status.value = 'CPU rendering failed. Reload to retry.'; };
  worker.onmessage = ({data:{w,h,dst,id,count}})=>{
    busy = false;
    canvas.width = w; canvas.height = h;
    context.putImageData(new ImageData(dst,w,h),0,0);
    if (id === revision) painted(count);
    if (dirty) { dirty = false; schedule(); }
  };
  appendCPU(0);
  schedule();
}
function draw() {
  frame = null;
  const width = main.clientWidth, height = main.clientHeight;
  if (!width || !height) return;
  camera.aspect = width/height;
  camera.updateProjectionMatrix();
  const count = moving ? preview : loaded;
  if (worker) {
    // Keep at most one frame queued, using the newest camera when it runs.
    if (busy) { dirty = true; return; }
    busy = true;
    camera.updateMatrixWorld();
    const ratio = Math.min(devicePixelRatio,1.5,Math.sqrt((moving?140000:1000000)/(width*height)));
    const w = Math.max(1,Math.round(width*ratio)), h = Math.max(1,Math.round(height*ratio));
    worker.postMessage({w,h,count,id:revision,m:camera.matrixWorldInverse.elements,
                        f:.5*h*camera.projectionMatrix.elements[5]});
    return;
  }
  try {
    const renderer = moving ? quick : gpu;
    renderer.size(width,height);
    renderer.render(camera);
    if (main.firstChild !== renderer.canvas) main.replaceChildren(renderer.canvas);
    painted(count);
  } catch { fallback(); }
}
function add(offset) {
  if (worker) appendCPU(offset);
  else {
    try {
      const next = gpuSplats(bytes.subarray(0,loaded*52));
      next.canvas.addEventListener('webglcontextlost',()=>{
        if (next === gpu || next === quick) fallback();
      });
      if (gpu && gpu !== quick) gpu.dispose();
      gpu = next;
      quick ??= next;
    } catch { fallback(); }
  }
  schedule();
}
function change(zoom,dx=0,dy=0) {
  const v = camera.position.clone().sub(controls.target);
  const s = new Spherical().setFromVector3(v);
  s.radius *= zoom; s.theta += dx; s.phi += dy; s.makeSafe();
  camera.position.copy(controls.target).add(new Vector3().setFromSpherical(s));
  controls.update();
}
let key;
async function get(name) {
  const response = await fetch(name+'.enc',{cache:'no-store',redirect:'error',credentials:'omit',signal:AbortSignal.timeout(120000)});
  if (!response.ok) throw Error('Missing viewer data');
  const data=new Uint8Array(await response.arrayBuffer());
  const clear=await crypto.subtle.decrypt({name:'AES-GCM',iv:data.subarray(0,12),additionalData:new TextEncoder().encode('v6:'+name)},key,data.subarray(12));
  return new Response(clear);
}
async function start() {
  const fragment=location.hash.slice(1);
  if(!/^[0-9a-f]{64}$/.test(fragment)){status.value='Open the full private link.';return;}
  key=await crypto.subtle.importKey('raw',Uint8Array.from(fragment.match(/../g),v=>parseInt(v,16)),'AES-GCM',false,['decrypt']);
  const {levels,eye,target} = await (await get('scene.json')).json();
  total = levels.at(-1); preview = levels[0];
  bytes = new Uint8Array(total*52);
  camera.position.fromArray(eye); controls.target.fromArray(target);
  controls.update(); controls.saveState();
  controls.addEventListener('change',interact);
  document.querySelector('#reset').onclick = ()=>controls.reset();
  document.querySelector('#in').onclick = ()=>change(.8);
  document.querySelector('#out').onclick = ()=>change(1.25);
  main.onkeydown = e=>{
    const args = {ArrowLeft:[1,.1],ArrowRight:[1,-.1],ArrowUp:[1,0,-.1],ArrowDown:[1,0,.1],'+':[.8],'-':[1.25]}[e.key];
    if (args) { e.preventDefault(); change(...args); }
  };
  window.addEventListener('resize',schedule);
  for (const [i,end] of levels.entries()) {
    const chunk = new Uint8Array(await (await get(`${i}.bin`)).arrayBuffer());
    if (chunk.length !== (end-loaded)*52) throw Error('Truncated tier');
    const offset = loaded;
    bytes.set(chunk,offset*52);
    loaded = end;
    await new Promise(resolve=>{ advance = resolve; add(offset); });
  }
}
start().catch(()=>{
  failed = true;
  status.value = loaded ? 'Partial scan. Reload to retry.' : 'Check your private link and connection.';
});
