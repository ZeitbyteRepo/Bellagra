// Adapted from v4gpu.js for unquantized degree-zero records.
const vertex = `#version 300 es
precision highp float;
precision highp int;
layout(location=0) in uint id;
uniform highp usampler2D atlas;
uniform mat4 view, projection;

uniform vec2 viewport;
out vec2 sigma;
flat out vec4 color;

void main() {
  gl_Position = vec4(2.,2.,2.,1.);
  ivec2 at = ivec2((id & 511u)*4u, id >> 9u);
  uvec4 head = texelFetch(atlas,at,0);
  vec3 p = uintBitsToFloat(head.xyz);
  vec4 camera = view * vec4(p,1.);
  float z = -camera.z;
  if (z < .015) return;
  vec4 clip = projection * camera;
  vec2 center = clip.xy / clip.w;
  vec4 dc = uintBitsToFloat(texelFetch(atlas,at+ivec2(3,0),0));
  if (dc.a == 0.) return;

  // Rows of the pixel-space pinhole Jacobian in world coordinates. WebGL
  // framebuffer Y increases upward, so neither Y nor the cross term flips.
  vec2 f = .5 * viewport * vec2(projection[0][0],projection[1][1]) / z;
  mat3 toWorld = transpose(mat3(view));
  // Bound only the Jacobian (as in gsplat), never the projected center.
  // Otherwise off-axis splats near the camera plane cover the whole screen.
  vec2 limit = .65*viewport/(f*z);
  vec2 slope = clamp(camera.xy/z,-limit,limit);
  vec3 jx = toWorld * vec3(1.,0.,slope.x) * f.x;
  vec3 jy = toWorld * vec3(0.,1.,slope.y) * f.y;
  vec4 a = uintBitsToFloat(texelFetch(atlas,at+ivec2(1,0),0));
  uvec4 tail = texelFetch(atlas,at+ivec2(2,0),0);
  vec2 b = uintBitsToFloat(tail.xy);
  mat3 cov = mat3(a.xyz,vec3(a.y,a.w,b.x),vec3(a.z,b));
  vec3 cx = cov*jx;
  float xx = dot(jx,cx)+.3, xy = dot(jy,cx), yy = dot(jy,cov*jy)+.3;
  if (!(min(xx,yy)>0.)) return;
  // Cull using the true ellipse bounds rather than its center.
  if (any(greaterThan((abs(center)-1.)*.5*viewport,3.2*sqrt(vec2(xx,yy))))) return;

  // Oriented quad: use the longer column of C - lambdaMin I. This avoids
  // cancellation on nearly axis-aligned ellipses and handles circles too.
  float d = .5*(xx-yy), r = length(vec2(d,xy));
  float major = .5*(xx+yy)+r;
  float minor = (xx*yy-xy*xy)/major;
  if (!(minor>0.)) return;
  vec2 axis = r == 0. ? vec2(1.,0.) : normalize(d>=0. ? vec2(r+d,xy) : vec2(xy,r-d));
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1)*2.-1.;
  sigma = 3.2*corner;
  vec2 offset = mat2(axis,vec2(-axis.y,axis.x)) * (sqrt(vec2(major,minor))*sigma);
  gl_Position = vec4(center + 2.*offset/viewport,0.,1.);

  color = dc;
}`;

const fragment = `#version 300 es
precision highp float;
in vec2 sigma;
flat in vec4 color;
out vec4 pixel;
void main() {
  float q = dot(sigma,sigma);
  if (q >= 10.24) discard;
  float alpha = color.a * exp(-.5*q);
  pixel = vec4(color.rgb*alpha,alpha);
}`;

function link(gl) {
  const program = gl.createProgram();
  try {
    for (const [type, source] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]]) {
      const shader = gl.createShader(type);
      gl.attachShader(program,shader);
      gl.deleteShader(shader); // attached until link/program deletion
      gl.shaderSource(shader,source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader,gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
    return program;
  } catch (err) {
    gl.deleteProgram(program);
    throw err;
  }
}

function upload(gl, bytes, count) {
  const rows = Math.ceil(count/512);
  if (count > 0x1000000 || rows > gl.getParameter(gl.MAX_TEXTURE_SIZE)) throw Error('Scan exceeds GPU atlas limit');
  gl.texStorage2D(gl.TEXTURE_2D,1,gl.RGBA32UI,2048,rows);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
  const src = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const xyz = new Float32Array(count*3);
  const stage = new Uint32Array(2048*4*Math.min(rows,64));
  let xmin=Infinity, ymin=Infinity, zmin=Infinity, xmax=-Infinity, ymax=-Infinity, zmax=-Infinity;
  for (let row=0; row<rows; row+=64) {
    const end = Math.min(count,(row+64)*512);
    for (let i=row*512, j=0; i<end; i++, j+=16) {
      const k=i*52;
      const x=src.getFloat32(k,true), y=src.getFloat32(k+4,true), z=src.getFloat32(k+8,true);
      xyz[3*i]=x; xyz[3*i+1]=y; xyz[3*i+2]=z;
      xmin=Math.min(xmin,x); xmax=Math.max(xmax,x);
      ymin=Math.min(ymin,y); ymax=Math.max(ymax,y);
      zmin=Math.min(zmin,z); zmax=Math.max(zmax,z);
      for (let n=0; n<3; n++) stage[j+n]=src.getUint32(k+n*4,true);

      for (let n=0; n<6; n++) stage[j+4+n]=src.getUint32(k+12+n*4,true);
      for (let n=0; n<4; n++) stage[j+12+n]=src.getUint32(k+36+n*4,true);
    }
    gl.texSubImage2D(gl.TEXTURE_2D,0,0,row,2048,Math.min(rows-row,64),gl.RGBA_INTEGER,gl.UNSIGNED_INT,stage);
  }
  if (!Number.isFinite(xmin+ymin+zmin+xmax+ymax+zmax)) throw Error('Invalid splat position');
  return {xyz,xmin,ymin,zmin,xmax,ymax,zmax};
}

function offsets(bins) {
  for (let i=0,sum=0; i<bins.length; i++) {
    const n=bins[i]; bins[i]=sum; sum+=n;
  }
}

// Stable radix sort on camera-space Z (most negative first). Two 8-bit
// scatters keep the hot write locations in cache even on unsorted scans.
// Translation adds a constant to all depths: pan/dolly, roll and resize
// don't need to sort or stream IDs again.
function depthOrder({xyz,xmin,ymin,zmin,xmax,ymax,zmax}) {
  const count = xyz.length/3;
  const lo = new Uint32Array(256), hi = new Uint32Array(256);
  const keys = new Uint16Array(count), scratch = new Uint32Array(count), ids = new Uint32Array(count);
  let lastX, lastY, lastZ;
  return function order(m) {
    const x=Math.fround(m[2]), y=Math.fround(m[6]), z=Math.fround(m[10]);
    if (x===lastX && y===lastY && z===lastZ) return null;
    lastX=x; lastY=y; lastZ=z;
    const low=x*(x<0?xmax:xmin)+y*(y<0?ymax:ymin)+z*(z<0?zmax:zmin);
    const span=Math.abs(x)*(xmax-xmin)+Math.abs(y)*(ymax-ymin)+Math.abs(z)*(zmax-zmin);
    const scale=65535/(span || 1);
    lo.fill(0); hi.fill(0);
    for (let i=0,k=0; i<count; i++,k+=3) {
      const key=((xyz[k]*x+xyz[k+1]*y+xyz[k+2]*z-low)*scale)|0;
      keys[i]=key;
      lo[key&255]++; hi[key>>>8]++;
    }
    offsets(lo); offsets(hi);
    // Carry the high depth byte alongside the 24-bit ID to avoid gathering
    // from the key array in random order during the second pass.
    for (let i=0; i<count; i++) {
      const key=keys[i];
      scratch[lo[key&255]++]=((key&0xff00)<<16)|i;
    }
    for (let i=0; i<count; i++) {
      const entry=scratch[i];
      ids[hi[entry>>>24]++]=entry&0xffffff;
    }
    return ids;
  };
}

export function gpuSplats(bytes) {
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length%52) throw Error('Invalid V5 scan');
  const count=bytes.length/52;
  const canvas=document.createElement('canvas');
  const gl=canvas.getContext('webgl2',{alpha:false,antialias:false,depth:false,stencil:false});
  if (!gl) throw Error('WebGL2 unavailable');
  let program, atlas, indices, order, target, surface, disposed=false;
  function dispose() {
    if (disposed) return;
    disposed=true; order=null;
    gl.deleteTexture(atlas); gl.deleteBuffer(indices); gl.deleteProgram(program);
    gl.deleteFramebuffer(target); gl.deleteRenderbuffer(surface);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
  function check() {
    if (disposed || gl.isContextLost()) throw Error('Splat context unavailable');
  }
  try {
    program=link(gl);
    gl.useProgram(program);
    const view=gl.getUniformLocation(program,'view'), projection=gl.getUniformLocation(program,'projection');
    const viewport=gl.getUniformLocation(program,'viewport');
    atlas=gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D,atlas);
    order=depthOrder(upload(gl,bytes,count));
    indices=gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER,indices);
    gl.bufferData(gl.ARRAY_BUFFER,count*4,gl.STREAM_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribIPointer(0,1,gl.UNSIGNED_INT,0,0);
    gl.vertexAttribDivisor(0,1);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(18/255,22/255,25/255,1);
    // Half-float accumulation avoids rounding each low-opacity layer to 8 bits.
    if (gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float')) {
      target=gl.createFramebuffer(); surface=gl.createRenderbuffer();
    }
    const limit=gl.getParameter(gl.MAX_RENDERBUFFER_SIZE);
    if (gl.getError()!==gl.NO_ERROR || gl.isContextLost()) throw Error('Splat GPU initialization failed');
    let w=0,h=0;
    function size(width,height) {
      check();
      if (!(width>0 && height>0 && Number.isFinite(width+height))) throw Error('Invalid viewport');
      const ratio=Math.min(window.devicePixelRatio||1,2,Math.sqrt(4000000/(width*height)),limit/width,limit/height);
      const nw=Math.max(1,Math.round(width*ratio)), nh=Math.max(1,Math.round(height*ratio));
      if (nw===w && nh===h) return;
      canvas.width=nw; canvas.height=nh;
      if (target) {
        gl.bindFramebuffer(gl.FRAMEBUFFER,target);
        gl.bindRenderbuffer(gl.RENDERBUFFER,surface);
        gl.renderbufferStorage(gl.RENDERBUFFER,gl.RGBA16F,nw,nh);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.RENDERBUFFER,surface);
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE) throw Error('Invalid splat framebuffer');
        gl.bindFramebuffer(gl.FRAMEBUFFER,null);
      }
      gl.viewport(0,0,nw,nh); gl.uniform2f(viewport,nw,nh);
      if (gl.getError()!==gl.NO_ERROR) throw Error('Splat resize failed');
      w=nw; h=nh;
    }
    function render(camera) {
      check();
      if (!w) size(canvas.width,canvas.height);
      camera.updateMatrixWorld();
      const m=camera.matrixWorldInverse.elements;
      const ids=order(m);
      // Re-specify storage so a pending draw can keep the previous IDs.
      if (ids) gl.bufferData(gl.ARRAY_BUFFER,ids,gl.STREAM_DRAW);
      gl.uniformMatrix4fv(view,false,m);
      gl.uniformMatrix4fv(projection,false,camera.projectionMatrix.elements);

      if (target) gl.bindFramebuffer(gl.FRAMEBUFFER,target);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,count);
      if (target) {
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER,null);
        gl.blitFramebuffer(0,0,w,h,0,0,w,h,gl.COLOR_BUFFER_BIT,gl.NEAREST);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER,null);
      }
    }
    return {canvas,size,render,dispose};
  } catch (err) {
    dispose(); throw err;
  }
}