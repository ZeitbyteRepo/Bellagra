// Adapted from gaussian.js. Front-to-back compositing off the UI thread.
let data, next, projected;
const heads = new Int32Array(65536);
const weights = Float32Array.from({length:1024},(_,i)=>Math.exp(-i/200));
onmessage = ({data: message}) => {
 if (message.chunk) {
   if (!data) {
     data = new Float32Array(message.total*13);
     next = new Int32Array(message.total);
     projected = new Float32Array(message.total*3);
   }
   data.set(new Float32Array(message.chunk), message.offset*13);
   return;
 }
 const {w,h,count,m,f,id} = message;
 const buffer = new Float32Array(w*h*4);
 const dst = new Uint8ClampedArray(buffer.length);
 let maxDepth = 0;
 for(let i=0; i<count; i++) {
   const k=i*13;
   maxDepth=Math.max(maxDepth,-(m[2]*data[k]+m[6]*data[k+1]+m[10]*data[k+2]+m[14]));
 }
 const bins = (heads.length-1)/Math.max(.015,maxDepth);
 heads.fill(-1);buffer.fill(0);
  for(let i=0;i<count;i++){
   const k=i*13,x=data[k],y=data[k+1],z=data[k+2],depth=-(m[2]*x+m[6]*y+m[10]*z+m[14]);
   if(depth<.015)continue;
   const r=f/depth,u=(m[0]*x+m[4]*y+m[8]*z+m[12])*r,v=-(m[1]*x+m[5]*y+m[9]*z+m[13])*r;

   const j=i*3;projected[j]=u;projected[j+1]=v;projected[j+2]=r;
   const b=Math.floor(depth*bins);next[i]=heads[b];heads[b]=i;
  }
  for(let b=0;b<heads.length;b++)for(let i=heads[b];i>=0;i=next[i]){
   const k=i*13,t=i*3,u=projected[t],v=projected[t+1],r=projected[t+2],cx=u+w/2-.5,cy=v+h/2-.5;
   // Same off-axis Jacobian guard as the WebGL renderer.
   const U=Math.min(.65*w,Math.max(-.65*w,u)),V=Math.min(.65*h,Math.max(-.65*h,v));
   const ax=(m[0]+U*m[2]/f)*r,ay=(m[4]+U*m[6]/f)*r,az=(m[8]+U*m[10]/f)*r;
   const bx=(-m[1]+V*m[2]/f)*r,by=(-m[5]+V*m[6]/f)*r,bz=(-m[9]+V*m[10]/f)*r;
   const X=data[k+3],Y=data[k+4],Z=data[k+5],D=data[k+6],E=data[k+7],F=data[k+8];
   const a=ax*X+ay*Y+az*Z,c=ax*Y+ay*D+az*E,d=ax*Z+ay*E+az*F;
   const xx=a*ax+c*ay+d*az+.3,xy=a*bx+c*by+d*bz,yy=bx*bx*X+by*by*D+bz*bz*F+2*(bx*by*Y+bx*bz*Z+by*bz*E)+.3;
   const det=xx*yy-xy*xy;if(!(det>0))continue;
   const dx=3.2*Math.sqrt(xx),dy=3.2*Math.sqrt(yy);
   const left=Math.max(0,Math.ceil(cx-dx)),right=Math.min(w-1,Math.floor(cx+dx)),bottom=Math.min(h-1,Math.floor(cy+dy));
   if(left>right)continue;
   const color=k+9,opacity=data[color+3],scale=100/det;
   for(let j=Math.max(0,Math.ceil(cy-dy));j<=bottom;j++){
    const y=j-cy,offset=y*y*xx,cross=2*y*xy;
    for(let l=left;l<=right;l++){
     const p=(j*w+l)*4,remaining=1-buffer[p+3];if(remaining<.005)continue;
     const x=l-cx,q=(x*(x*yy-cross)+offset)*scale;if(q>=1024||q<0)continue;
     const alpha=weights[q|0]*opacity*remaining;
     buffer[p]+=255*data[color]*alpha;buffer[p+1]+=255*data[color+1]*alpha;buffer[p+2]+=255*data[color+2]*alpha;buffer[p+3]+=alpha;
    }
   }
  }

  for(let p=0;p<dst.length;p+=4){const a=1-buffer[p+3];dst[p]=buffer[p]+18*a;dst[p+1]=buffer[p+1]+22*a;dst[p+2]=buffer[p+2]+25*a;dst[p+3]=255}
  postMessage({dst,id,w,h,count},[dst.buffer]);
};
