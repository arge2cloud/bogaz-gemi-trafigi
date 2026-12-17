import json
from shapely.geometry import shape, Point, LineString
from shapely.prepared import prep
land = shape(json.load(open('tools/land-istanbul.geojson'))); pl = prep(land)
def water(lat, lon): return not pl.contains(Point(lon, lat))
pts = []; lon = 29.000
lat = 41.004
while lat <= 41.255:
    best = None
    for i in range(-60, 61):
        x = lon + i*0.0005
        if not water(lat, x): continue
        if pts and LineString([(pts[-1][1], pts[-1][0]), (x, lat)]).intersects(land): continue
        d = Point(x, lat).distance(land)
        if best is None or d > best[0]: best = (d, x)
    if best is None: print('stuck', lat, lon); break
    lon = best[1]
    # bank-to-bank half widths
    w = e = lon
    while water(lat, w-0.0002) and w > lon-0.05: w -= 0.0002
    while water(lat, e+0.0002) and e < lon+0.05: e += 0.0002
    pts.append([round(lat,5), round(lon,5), round(w,5), round(e,5)])
    lat += 0.003
line = LineString([(p[1],p[0]) for p in pts]).simplify(0.0012)
keep = set((round(x,5), round(y,5)) for x,y in line.coords)
out = [p for p in pts if (p[1],p[0]) in keep]
north = [[p[0], round(p[1] + (p[3]-p[1])*0.28, 5)] for p in out]
south = [[p[0], round(p[1] - (p[1]-p[2])*0.28, 5)] for p in out]
json.dump({'center':[[p[0],p[1]] for p in out],'kuzey_seyir':north,'guney_seyir':south}, open('tools/bosphorus.json','w'))
print(len(pts), len(out)); print(out)
