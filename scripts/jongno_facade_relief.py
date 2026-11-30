"""Bake bounded texture-derived relief into physically editable wall triangles.

The photograph supplies only a local contrast cue. This is not metric inference,
a window detector, or a replacement for measured reference geometry.
"""
from math import isfinite


def bake_triangle(xyz, uv, direction, steps, depth, sample):
    """Return world-space positions, triangle indices and displaced point count.

    Unmoved boundary vertices avoid gaps between independently repaired faces.
    Each source triangle keeps its original outline.
    """
    if not 2 <= steps <= 32 or not 0 < depth <= .2:
        raise ValueError('Unsafe relief parameters')
    if not all(isfinite(v) for point in (*xyz, *uv, direction) for v in point):
        raise ValueError('Nonfinite geometry')
    mix = lambda points, t, s: tuple(a + t*(b-a) + s*(c-a) for a,b,c in zip(*points))
    colors, vertices, faces, indexes = {}, [], [], {}
    for i in range(steps+1):
        for j in range(steps+1-i):
            u,v=mix(uv,i/steps,j/steps)
            value=sample(u,v)
            if not isfinite(value):
                raise ValueError('Nonfinite UV sample')
            colors[i,j]=value
    changed=0
    # Face-relative mean is only used to create subdued approximations, never
    # to identify whether a shadow or a marked flat panel is actually recessed.
    lo,hi=min(colors.values()),max(colors.values())
    if hi-lo<.14:
        return list(xyz),[(0,1,2)],0
    mean=sum(colors.values())/len(colors)
    for (i,j),value in colors.items():
        p=mix(xyz,i/steps,j/steps)
        margin=min(i,j,steps-i-j)
        offset=0.
        if margin:
            contrast=max(0.,mean-value-.075)
            offset=-depth*min(contrast/.32,1.)*min(margin/2.,1.)
        changed+=int(abs(offset)>1e-8)
        indexes[i,j]=len(vertices)
        vertices.append(tuple(a+offset*b for a,b in zip(p,direction)))
    if not changed:
        return list(xyz),[(0,1,2)],0
    for i in range(steps):
        for j in range(steps-i):
            faces.append((indexes[i,j],indexes[i+1,j],indexes[i,j+1]))
            if i+j+1<steps:
                faces.append((indexes[i+1,j],indexes[i+1,j+1],indexes[i,j+1]))
    return vertices,faces,changed
