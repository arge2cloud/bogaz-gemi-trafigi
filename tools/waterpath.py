import json, heapq, math, sys
import numpy as np
from shapely.geometry import shape, Point, LineString
from shapely.prepared import prep
land = shape(json.load(open('tools/land-istanbul.geojson')))
landb = prep(land.buffer(0.0007))  # ~60-75 m clearance
LAT0, LAT1, LON0, LON1, S = 40.74, 41.30, 28.76, 29.38, 0.001
ny, nx = int((LAT1-LAT0)/S)+1, int((LON1-LON0)/S)+1
ok = np.zeros((ny, nx), bool)
for j in range(ny):
    for i in range(nx):
        ok[j, i] = not landb.contains(Point(LON0+i*S, LAT0+j*S))
def cell(lat, lon):
    j, i = round((lat-LAT0)/S), round((lon-LON0)/S)
    if ok[j, i]: return (j, i)
    best = None
    for dj in range(-12, 13):
        for di in range(-12, 13):
            jj, ii = j+dj, i+di
            if 0 <= jj < ny and 0 <= ii < nx and ok[jj, ii]:
                d = dj*dj+di*di
                if best is None or d < best[0]: best = (d, (jj, ii))
    return best[1]
def astar(a, b):
    k = math.cos(math.radians(41))
    h = lambda c: math.hypot((c[0]-b[0]), (c[1]-b[1])*k)
    g = {a: 0}; prev = {}; pq = [(h(a), a)]
    while pq:
        _, c = heapq.heappop(pq)
        if c == b: break
        for dj in (-1, 0, 1):
            for di in (-1, 0, 1):
                if not dj and not di: continue
                n = (c[0]+dj, c[1]+di)
                if not (0 <= n[0] < ny and 0 <= n[1] < nx) or not ok[n]: continue
                ng = g[c] + math.hypot(dj, di*k)
                if ng < g.get(n, 1e18):
                    g[n] = ng; prev[n] = c; heapq.heappush(pq, (ng+h(n), n))
    path = [b]
    while path[-1] != a: path.append(prev[path[-1]])
    return path[::-1]
stops = json.load(open(sys.argv[1]))
out = {}
for name, pts in stops.items():
    if len(pts) == 1:
        c = cell(*pts[0]); out[name] = [[round(LAT0+c[0]*S,5), round(LON0+c[1]*S,5)]]; continue
    coords = []; stopidx = [0]
    for a, b in zip(pts, pts[1:]):
        p = astar(cell(*a), cell(*b))
        seg = [(LON0+c[1]*S, LAT0+c[0]*S) for c in p]
        segs = list(LineString(seg).simplify(0.0009).coords) if len(seg) > 1 else seg
        if coords: segs = segs[1:]
        coords += segs; stopidx.append(len(coords)-1)
    out[name] = {'path': [[round(y,5), round(x,5)] for x, y in coords], 'stops': stopidx}
json.dump(out, open(sys.argv[2], 'w'))
for k, v in out.items(): print(k, len(v['path']) if isinstance(v, dict) else v)
