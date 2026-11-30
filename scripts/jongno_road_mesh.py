"""Conforming horizontal subdivision for VWorld road-surface triangles."""
import math


def subdivide_road_triangle(triangle, max_edge):
    """Yield CCW triangles without T-junctions on shared source edges.

    The decision to split a side depends only on its length, so neighbouring
    faces insert the same midpoint and continue splitting each half identically.
    Use metres in the source CRS and evaluate elevation after subdivision.
    """
    if not math.isfinite(max_edge) or max_edge <= 0:
        raise ValueError('Road maximum edge spacing must be finite and positive')
    pending = [tuple((x, y) for x, y, *_ in triangle)]
    while pending:
        points = pending.pop()
        mids = [
            ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)
            if math.dist(a, b) > max_edge else None
            for a, b in zip(points, points[1:] + points[:1])
        ]
        count = sum(mid is not None for mid in mids)
        if count == 0:
            yield points
        elif count == 1:
            i = next(i for i, mid in enumerate(mids) if mid is not None)
            a, b, c = points[i:] + points[:i]
            m = mids[i]
            pending.extend([(a, m, c), (m, b, c)])
        elif count == 2:
            # Rotate so AB and BC are marked. Use the shorter diagonal.
            i = (mids.index(None) + 1) % 3
            a, b, c = points[i:] + points[:i]
            m, n = mids[i], mids[(i + 1) % 3]
            pending.append((m, b, n))
            if math.dist(m, c) <= math.dist(a, n):
                pending.extend([(a, m, c), (m, n, c)])
            else:
                pending.extend([(a, m, n), (a, n, c)])
        else:
            a, b, c = points
            m, n, p = mids
            pending.extend([(a, m, p), (m, b, n), (p, n, c), (m, n, p)])
