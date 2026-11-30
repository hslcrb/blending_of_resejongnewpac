// Navigation uses only loaded, visible district triangles. No invisible plane.
const CELL=8;
const key=(x,z)=>`${x},${z}`;
const cell=n=>Math.floor(n/CELL);

export class WalkTriangles {
    bins=new Map();
    wide=[];
    add(a,b,c) {
        const t=[a,b,c];
        const loX=cell(Math.min(a[0],b[0],c[0])),hiX=cell(Math.max(a[0],b[0],c[0]));
        const loZ=cell(Math.min(a[2],b[2],c[2])),hiZ=cell(Math.max(a[2],b[2],c[2]));
        if ((hiX-loX+1)*(hiZ-loZ+1)>64) {this.wide.push(t);return;}
        for(let x=loX;x<=hiX;x++)for(let z=loZ;z<=hiZ;z++){
            const k=key(x,z);
            if(!this.bins.has(k))this.bins.set(k,[]);
            this.bins.get(k).push(t);
        }
    }
    *near(x,z,r=0) {
        yield* this.wide;
        if (!r) {yield* this.bins.get(key(cell(x),cell(z)))||[];return;}
        const seen=new Set();
        for(let cx=cell(x-r);cx<=cell(x+r);cx++)for(let cz=cell(z-r);cz<=cell(z+r);cz++){
            for(const t of this.bins.get(key(cx,cz))||[])if(!seen.has(t)){seen.add(t);yield t;}
        }
    }
}

export function triangleHeight([a,b,c],x,z) {
    const abx=b[0]-a[0],abz=b[2]-a[2],acx=c[0]-a[0],acz=c[2]-a[2];
    const det=abx*acz-abz*acx;
    if(Math.abs(det)<1e-8)return null;
    const rx=x-a[0],rz=z-a[2],u=(rx*acz-rz*acx)/det,v=(abx*rz-abz*rx)/det;
    if(u< -1e-7||v< -1e-7||u+v>1+1e-7)return null;
    return a[1]+u*(b[1]-a[1])+v*(c[1]-a[1]);
}

function distSq(a,b,x,z) {
    const dx=b[0]-a[0],dz=b[2]-a[2];
    const t=Math.max(0,Math.min(1,((x-a[0])*dx+(z-a[2])*dz)/(dx*dx+dz*dz||1)));
    return (a[0]+dx*t-x)**2+(a[2]+dz*t-z)**2;
}

export function triangleBlocks(t,x,z,ground,radius=.34) {
    // Test the vertical body against wall slices rather than an entire building
    // AABB, so angled walls, gaps and raised bridges do not become giant boxes.
    for(const y of [ground+.32,ground+.85,ground+1.4,ground+1.67]){
        const slice=[];
        for(let i=0;i<3;i++){
            const a=t[i],b=t[(i+1)%3];
            if((a[1]<y)===(b[1]<y))continue;
            const k=(y-a[1])/(b[1]-a[1]);
            slice.push([a[0]+k*(b[0]-a[0]),y,a[2]+k*(b[2]-a[2])]);
        }
        if(slice.length===2&&distSq(slice[0],slice[1],x,z)<radius*radius)return true;
    }
    const h=triangleHeight(t,x,z);
    return h!==null&&h>ground+.32&&h<ground+1.75;
}

export const reachableHeight=(from,to)=>Number.isFinite(from)&&Number.isFinite(to)&&to-from<=.38&&from-to<=.55;
