import json, sys
from shapely.geometry import shape, LineString, Point
land = shape(json.load(open('tools/land-istanbul.geojson')))
routes = json.load(open(sys.argv[1]))
bad = 0
for name, pts in routes.items():
    for i in range(len(pts)-1):
        a, b = pts[i], pts[i+1]
        seg = LineString([(a[1], a[0]), (b[1], b[0])])
        if seg.intersects(land):
            bad += 1; print('LAND', name, i, a, b)
        else:
            d = seg.distance(land) * 85000  # ~m
            if d < 80: print('close', name, i, a, b, int(d), 'm')
    if len(pts) == 1:
        p = Point(pts[0][1], pts[0][0])
        if p.within(land): bad += 1; print('LAND pt', name, pts[0])
print('bad', bad)
