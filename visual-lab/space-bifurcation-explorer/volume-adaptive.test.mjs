import assert from 'node:assert/strict';
import { createAdaptiveSurface } from './volume-adaptive.js';
import { trappingEllipsoid } from './volume-model.js';

function assertClosed(surface) {
  const {triangles,surfaceCount}=surface.data, edges=new Map();
  for(let i=0;i<triangles.length;i+=3) {
    const a=triangles[i],b=triangles[i+1],c=triangles[i+2];
    assert(a!==b && b!==c && c!==a,'nondegenerate index triangle');
    for(const [u,v] of [[a,b],[b,c],[c,a]]) {
      const key=u<v?`${u},${v}`:`${v},${u}`;
      const prior=edges.get(key)||{count:0,winding:0};
      prior.count++;prior.winding+=u<v?1:-1;edges.set(key,prior);
    }
  }
  for(const edge of edges.values()) {assert.equal(edge.count,2,'conforming shared edge');assert.equal(edge.winding,0,'consistent outward winding');}
  assert.equal(surfaceCount-edges.size+triangles.length/3,2,'sphere Euler characteristic');
}
function assertTrapped(surface) {
  const {axes,center}=surface.data.ellipsoid;
  for(let i=0;i<surface.positions.length;i+=3) {
    let v=0;
    for(let k=0;k<3;k++)v+=((surface.positions[i+k]-center[k])/axes[k])**2;
    assert(Number.isFinite(v) && v<=1.00001,'material point stays in trapping ellipsoid');
  }
}
const radius=Math.max(...trappingEllipsoid(28).axes);
const options={tolerance:radius*.005,maxEdgeLength:radius*.15,maxVertices:60000,maxStep:.002};
const surface=createAdaptiveSurface(28,options);
const initial=await surface.seek(0);
assertClosed(initial);assertTrapped(initial);
assert.equal(initial.quality.omittedTriangles,0);
const initialCopy=initial.positions.slice();
const later=await surface.seek(.2);
assert.equal(later.time,.2);
assertClosed(later);assertTrapped(later);
assert.equal(later.quality.omittedTriangles,0);
assert(later.data.surfaceCount>initial.data.surfaceCount,'refines the stretching surface');
assert(later.quality.maxError<=options.tolerance);
assert.deepEqual(initial.positions,initialCopy,'prior render snapshots remain immutable');
let north=-1;
for(let i=0;i<later.data.colors.length;i++)if(later.data.colors[i]===1){north=i;break;}
assert(north>=0);
const expectedZ=(initial.data.ellipsoid.center[2]+initial.data.ellipsoid.axes[2])*Math.exp(-8*.2/3);
assert(Math.abs(later.positions[north*3])<1e-12 && Math.abs(later.positions[north*3+1])<1e-12);
assert(Math.abs(later.positions[north*3+2]-expectedZ)<1e-4,'material north pole follows exact z-axis solution');
const back=await surface.seek(.05),fresh=await createAdaptiveSurface(28,options).seek(.05);
assert.deepEqual(back.positions,fresh.positions,'backward seek resets material evolution');
assert.deepEqual(back.data.triangles,fresh.data.triangles);

const limited=createAdaptiveSurface(28,{...options,maxVertices:1600});
const limitedLater=await limited.seek(.5);
assert.equal(limitedLater.time,.5,'budget does not stop physical time');
assert(limitedLater.quality.refinementLimited && limitedLater.quality.omittedTriangles>0);
assert(limitedLater.quality.renderedTriangles>0,'continues resolved pieces');
assert(limitedLater.data.surfaceCount<=1600);
assertTrapped(limitedLater);

const abortEngine=createAdaptiveSurface(28,options),abort=new AbortController();
const pending=abortEngine.seek(.4,{signal:abort.signal});
abort.abort();
await assert.rejects(pending,{name:'AbortError'});
assert.equal((await abortEngine.seek(0)).time,0,'cancelled work leaves a reusable engine');
await assert.rejects(surface.seek(-1),RangeError);
surface.dispose();
await assert.rejects(surface.seek(0),/disposed/);
console.log('Adaptive surface: conforming topology, refinement, exact pole trajectory, trapping, immutable frames, backward seeks, local budget handling and cancellation passed.');
