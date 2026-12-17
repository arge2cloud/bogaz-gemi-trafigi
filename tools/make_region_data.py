import json
from shapely.geometry import shape, Point
landj = json.load(open('tools/land-istanbul.geojson')); land = shape(landj)
places = [
 ["Fatih",41.012,28.955,"land",2],["Beyoğlu",41.036,28.978,"land",2],["Beşiktaş",41.045,29.006,"land",2],
 ["Üsküdar",41.024,29.025,"land",2],["Kadıköy",40.990,29.035,"land",2],["Sarıyer",41.168,29.050,"land",2],
 ["Beykoz",41.130,29.100,"land",2],["Bebek",41.078,29.040,"land",3],["Ortaköy",41.050,29.022,"land",3],
 ["Kuzguncuk",41.037,29.032,"land",3],["Çengelköy",41.052,29.055,"land",3],["Kandilli",41.074,29.060,"land",3],
 ["Emirgan",41.104,29.054,"land",3],["Yeniköy",41.122,29.064,"land",3],["Tarabya",41.140,29.053,"land",3],
 ["Anadolu Kavağı",41.172,29.093,"land",3],["Rumeli Kavağı",41.183,29.073,"land",3],["Rumeli Feneri",41.233,29.112,"land",3],
 ["Anadolu Feneri",41.205,29.160,"land",3],["Bakırköy",40.980,28.870,"land",2],["Zeytinburnu",40.993,28.905,"land",2],
 ["Maltepe",40.930,29.130,"land",2],["Kartal",40.890,29.190,"land",2],["Pendik",40.876,29.250,"land",2],["Bostancı",40.955,29.100,"land",2],
 ["Kınalıada",40.910,29.047,"land",3],["Burgazada",40.881,29.066,"land",3],["Heybeliada",40.877,29.090,"land",3],["Büyükada",40.860,29.122,"land",3],
 ["İstanbul Boğazı",41.105,29.062,"water",1],["Marmara Denizi",40.900,28.950,"water",1],["Karadeniz",41.262,29.060,"water",1]
]
out=[]
for n,la,lo,k,rank in places:
    ok=lambda a,b:(k=="land")==land.contains(Point(b,a))
    if not ok(la,lo):
        found=None
        for r in range(1,15):
            for da in range(-r,r+1):
                for db in range(-r,r+1):
                    if found is None and ok(la+da*0.001,lo+db*0.001): found=(round(la+da*0.001,4),round(lo+db*0.001,4))
            if found: break
        print('moved',n,(la,lo),'->',found); la,lo=found
    out.append({"n":n,"lat":la,"lon":lo,"w":k=="water","r":rank})
def fixb(bs):
    res=[]
    for b in bs:
        (a1,o1),(a2,o2)=b['a'],b['b']; ca,co=(a1+a2)/2,(o1+o2)/2; da,do=(a2-a1),(o2-o1); L=(da*da+do*do)**.5; da/=L; do/=L
        ends=[]
        for sgn in (-1,1):
            t=0
            while not land.contains(Point(co+sgn*do*t,ca+sgn*da*t)) and t<0.05: t+=0.0002
            t+=0.0012; ends.append([round(ca+sgn*da*t,5),round(co+sgn*do*t,5)])
        res.append({'n':b['n'],'a':ends[0],'b':ends[1]}); print(b['n'],ends)
    return res
lanes=json.load(open('tools/bosphorus.json'))
routes=json.load(open('tools/demo_routes.json'))
data={"land":landj,"places":out,"lanes":{"north":lanes["kuzey_seyir"],"south":lanes["guney_seyir"]},"routes":routes,
 "bridges":fixb([{"n":"15 Temmuz Şehitler Köprüsü","a":[41.0475,29.0275],"b":[41.0435,29.0418]},
            {"n":"Fatih Sultan Mehmet Köprüsü","a":[41.0895,29.0555],"b":[41.0923,29.0665]},
            {"n":"Yavuz Sultan Selim Köprüsü","a":[41.2009,29.1050],"b":[41.2031,29.1185]}])}
s="/* Bölge verisi: OpenStreetMap kıyı/kara poligonları (© OpenStreetMap katkıcıları, ODbL; geo-maps earth-lands-10m üzerinden),\n   Boğaz trafik şeritleri ve demo rotaları (kara verisi üzerinde su içinde kalacak şekilde hesaplandı). */\nwindow.REGION_DATA="+json.dumps(data,separators=(',',':'),ensure_ascii=False)+";\n"
open('web/region-data.js','w').write(s); print(len(s))

for b in data['bridges']:
    print(b['n'], land.contains(Point(b['a'][1],b['a'][0])), land.contains(Point(b['b'][1],b['b'][0])))
