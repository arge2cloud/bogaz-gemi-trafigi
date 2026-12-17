import json, sys
from shapely.geometry import shape, box, mapping
from shapely.ops import unary_union
from shapely.validation import make_valid
from shapely import clip_by_rect
src, out = sys.argv[1], sys.argv[2]
B = box(28.66, 40.68, 29.46, 41.34)  # lon/lat, a bit wider than the region
d = json.load(open(src))
geoms = []
feats = d.get('features') or d.get('geometries') or [d]
for f in feats:
    geom = f['geometry'] if 'geometry' in f else f
    polys = geom['coordinates'] if geom['type']=='MultiPolygon' else [geom['coordinates']]
    for pc in polys:
        xs=[c[0] for c in pc[0]]; ys=[c[1] for c in pc[0]]
        if max(xs)<28.66 or min(xs)>29.46 or max(ys)<40.68 or min(ys)>41.34: continue
        g = clip_by_rect(shape({'type':'Polygon','coordinates':pc}), 28.66, 40.68, 29.46, 41.34)
        if not g.is_empty: geoms.append(make_valid(g))
u = unary_union(geoms).simplify(0.00008, preserve_topology=True)
def r(c): return [round(c[0],5), round(c[1],5)]
gj = mapping(u)
def rnd(o):
    if isinstance(o,(list,tuple)):
        if len(o)==2 and all(isinstance(x,float) for x in o): return r(o)
        return [rnd(x) for x in o]
    return o
gj = {'type':gj['type'],'coordinates':rnd(gj['coordinates'])}
json.dump(gj, open(out,'w'), separators=(',',':'))
print(gj['type'], len(gj['coordinates']), 'parts')
