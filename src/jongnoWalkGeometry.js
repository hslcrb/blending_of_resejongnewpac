// Navigation uses only loaded, visible district triangles. No invisible plane.
const CELL=8,MIN_HEIGHT_DET=1e-8;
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

export function hasProjectedWalkHeight([a,b,c]){
    return Math.abs((b[0]-a[0])*(c[2]-a[2])-(b[2]-a[2])*(c[0]-a[0]))>=MIN_HEIGHT_DET;
}

export function triangleHeight([a,b,c],x,z) {
    const abx=b[0]-a[0],abz=b[2]-a[2],acx=c[0]-a[0],acz=c[2]-a[2];
    const det=abx*acz-abz*acx;
    if(!(Math.abs(det)>=MIN_HEIGHT_DET))return null;
    const rx=x-a[0],rz=z-a[2],u=(rx*acz-rz*acx)/det,v=(abx*rz-abz*rx)/det;
    if(u< -1e-7||v< -1e-7||u+v>1+1e-7)return null;
    return a[1]+u*(b[1]-a[1])+v*(c[1]-a[1]);
}

function sliceBlocks(t,x,z,y,radius2) {
    let first=false, ax=0, az=0;
    for(let i=0;i<3;i++){
        const a=t[i],b=t[(i+1)%3];
        if((a[1]<y)===(b[1]<y))continue;
        const k=(y-a[1])/(b[1]-a[1]);
        const bx=a[0]+k*(b[0]-a[0]),bz=a[2]+k*(b[2]-a[2]);
        if(!first){first=true;ax=bx;az=bz;continue;}
        const dx=bx-ax,dz=bz-az;
        const u=Math.max(0,Math.min(1,((x-ax)*dx+(z-az)*dz)/(dx*dx+dz*dz||1)));
        return (ax+dx*u-x)**2+(az+dz*u-z)**2<radius2;
    }
    return false;
}

const toleratedExtent=(min,max)=>2e-7*(max-min)+8*Number.EPSILON*Math.max(1,Math.abs(min),Math.abs(max));

export function triangleBlocks(t,x,z,ground,radius=.34) {
    // The grid bins are coarser than the pedestrian. Cheaply reject triangles
    // whose outline and height are outside the body before calculating cuts.
    const [a,b,c]=t;
    const minX=Math.min(a[0],b[0],c[0]),maxX=Math.max(a[0],b[0],c[0]);
    const minZ=Math.min(a[2],b[2],c[2]),maxZ=Math.max(a[2],b[2],c[2]);
    const r=Math.abs(radius)+Math.max(toleratedExtent(minX,maxX),toleratedExtent(minZ,maxZ));
    if(x<minX-r||x>maxX+r||z<minZ-r||z>maxZ+r)return false;
    // Barycentric height permits very slight edge extrapolation, so a raw
    // Y extent could reject a genuine threshold hit at that tolerated edge.
    const minY=Math.min(a[1],b[1],c[1]),maxY=Math.max(a[1],b[1],c[1]),yMargin=toleratedExtent(minY,maxY);
    if(maxY+yMargin<ground+.32||minY-yMargin>ground+1.75)return false;
    // Real slanted walls, openings and bridges still use the same cuts.
    // Keep the segment coordinates in scalars, without temporary arrays.
    const r2=radius*radius;
    if(sliceBlocks(t,x,z,ground+.32,r2)||sliceBlocks(t,x,z,ground+.85,r2)||
        sliceBlocks(t,x,z,ground+1.4,r2)||sliceBlocks(t,x,z,ground+1.67,r2))return true;
    const h=triangleHeight(t,x,z);
    return h!==null&&h>ground+.32&&h<ground+1.75;
}

export const reachableHeight=(from,to)=>Number.isFinite(from)&&Number.isFinite(to)&&to-from<=.38&&from-to<=.55;
