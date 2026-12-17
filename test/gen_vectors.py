import json, random
from pyais import encode_dict, decode
random.seed(7)
out=[]
def add(d):
    sent = encode_dict(d, radio_channel='A', talker_id='AI')
    dec = decode(*sent).asdict()
    out.append({'nmea': sent, 'expect': {k:(v.value if hasattr(v,'value') else v) for k,v in dec.items() if not isinstance(v,bytes)}})
for i in range(25):
    mmsi = random.randint(200000000, 775999999)
    add({'type':random.choice([1,2,3]),'mmsi':mmsi,'status':random.randint(0,8),'turn':random.randint(-120,120),'speed':round(random.uniform(0,30),1),
         'accuracy':random.randint(0,1),'lon':round(random.uniform(28.8,29.3),5),'lat':round(random.uniform(40.8,41.27),5),'course':round(random.uniform(0,359.9),1),'heading':random.choice([random.randint(0,359),511]),'second':random.randint(0,59)})
    add({'type':5,'mmsi':mmsi,'imo':random.randint(1000000,9999999),'callsign':'TC'+str(random.randint(1000,9999)),'shipname':random.choice(['ISTANBUL STAR','KADIKOY','MARMARA EXPRESS','BOSPHORUS QUEEN']),
         'ship_type':random.randint(30,89),'to_bow':random.randint(1,200),'to_stern':random.randint(1,100),'to_port':random.randint(1,30),'to_starboard':random.randint(1,30),
         'month':random.randint(1,12),'day':random.randint(1,28),'hour':random.randint(0,23),'minute':random.randint(0,59),'draught':round(random.uniform(1,15),1),'destination':random.choice(['ISTANBUL','NOVOROSSIYSK','CONSTANTA','PIRAEUS'])})
    add({'type':18,'mmsi':mmsi,'speed':round(random.uniform(0,20),1),'accuracy':1,'lon':round(random.uniform(28.8,29.3),5),'lat':round(random.uniform(40.8,41.27),5),'course':round(random.uniform(0,359.9),1),'heading':random.choice([random.randint(0,359),511]),'second':3})
    add({'type':19,'mmsi':mmsi,'speed':round(random.uniform(0,20),1),'accuracy':1,'lon':round(random.uniform(28.8,29.3),5),'lat':round(random.uniform(40.8,41.27),5),'course':round(random.uniform(0,359.9),1),'heading':random.randint(0,359),'second':3,'shipname':'DENIZ KIZI','ship_type':37,'to_bow':5,'to_stern':6,'to_port':2,'to_starboard':2})
    add({'type':24,'mmsi':mmsi,'partno':0,'shipname':'MAVI YOLCULUK'})
    add({'type':24,'mmsi':mmsi,'partno':1,'ship_type':36,'vendorid':'SRT','callsign':'TCA'+str(i),'to_bow':4,'to_stern':5,'to_port':1,'to_starboard':2})
    add({'type':27,'mmsi':mmsi,'accuracy':0,'raim':0,'status':random.randint(0,5),'lon':round(random.uniform(28.8,29.3),3),'lat':round(random.uniform(40.8,41.27),3),'speed':random.randint(0,30),'course':random.randint(0,359)})
    add({'type':21,'mmsi':992711000+i,'aid_type':random.randint(1,30),'name':'SAMANDIRA '+str(i),'lon':round(random.uniform(28.8,29.3),5),'lat':round(random.uniform(40.8,41.27),5)})
# real-world samples from public AIS documentation
for s in [["!AIVDM,1,1,,B,15M67FC000G?ufbE`FepT@3n00Sa,0*5C"],["!AIVDM,1,1,,A,13aEOK?P00PD2wVMdLDRhgvL289?,0*26"],
          ["!AIVDM,2,1,1,A,55?MbV02;H;s<HtKR20EHE:0@T4@Dn2222222216L961O5Gf0NSQEp6ClRp8,0*1C","!AIVDM,2,2,1,A,88888888880,2*25"]]:
    dec=decode(*s).asdict()
    out.append({'nmea':s,'expect':{k:(v.value if hasattr(v,'value') else v) for k,v in dec.items() if not isinstance(v,bytes)}})
json.dump(out, open('vectors.json','w'), default=str)
print(len(out))
