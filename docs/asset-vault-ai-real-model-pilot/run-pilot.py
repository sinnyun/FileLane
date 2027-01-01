"""Direct local FileLane model pilot (not the FileLane runtime).

Synthetic artwork only; no production asset data. No network beyond literal loopback.
Usage: python -B docs/asset-vault-ai-real-model-pilot/run-pilot.py --output <temp-or-report-dir>
Reads app's current local AI config without changing it. Do not run while production
AI indexing or other inference tasks are active. The output excludes credentials.
"""
import argparse
import base64
import datetime
import io
import json
import math
import os
from pathlib import Path
import re
import statistics
import time
import urllib.error
import urllib.parse
import urllib.request

from PIL import Image, ImageDraw

# Ground truth belongs to the synthetic drawings, not generated model output.
CASES = [
    ("blue-gold-wide", "蓝金会议背景4比1", "蓝色会议背景，上方大面积留白，下方细窄金色飘带，超宽4:1比例", (768,192), "blue"),
    ("blue-gold-21x9", "蓝金会议背景21比9", "蓝色会议背景，上方留白，下方宽厚金色飘带，21:9横版", (672,288), "gold"),
    ("blue-gold-portrait", "蓝金会议竖版背景", "蓝色会议竖版背景，金色飘带在底部，9:16竖版", (432,768), "portrait"),
    ("red-tech", "红色科技汽车海报", "红黑科技海报，中间汽车轮廓，红色速度线", (512,320), "red"),
    ("wood-room", "原木家具客厅", "暖色木质客厅，原木桌椅，米色沙发，木地板", (512,320), "wood"),
    ("blue-tech", "蓝色科技汽车海报", "蓝黑科技海报，中间汽车轮廓，蓝色速度线", (512,320), "tech"),
]
QUERIES = [
    ("蓝金会议背景", [0,1,2]),
    ("木质客厅", [4]),
    ("红色汽车科技海报", [3]),
    ("蓝色汽车科技海报", [5]),
    ("超宽4:1 下方细飘带", [0]),
    ("9:16 竖版会议背景", [2]),
    ("暖色原木沙发", [4]),
]
# These images intentionally have no embedded file names or text. A vision request
# receives only pixels and the same Chinese question for all assets.
EXPECTED_TERMS = [
    (("蓝",), ("金","黄"), ("飘带","丝带","波浪","曲线","弧线","流线","线条")),
    (("蓝",), ("金","黄"), ("飘带","丝带","波浪","曲线","弧线","流线","线条")),
    (("蓝",), ("金","黄"), ("飘带","丝带","波浪","曲线","弧线","流线","线条")),
    (("红",), ("汽车","车","赛车")),
    (("木","棕","褐","暖"), ("桌","家具","沙发","客厅","室内")),
    (("蓝",), ("汽车","车","赛车")),
]
def draw_case(case):
    _, _, _, (w,h), kind = case
    if kind in ("blue","gold","portrait"):
        im=Image.new("RGB",(w,h))
        dr=ImageDraw.Draw(im)
        for y in range(h):
            t=y/(h-1)
            dr.line((0,y,w,y),fill=(int(13+9*t),int(54+15*t),int(119+30*t)))
        width=0.035 if kind=="blue" else 0.12 if kind=="gold" else 0.045
        for k in range(4):
            pts=[]
            for x in range(w):
                f=x/w
                pts.append((x, int(h*(0.80 + k*width/3 + 0.05*math.sin(f*math.tau+k*0.45)))))
            dr.line(pts,fill=(255,197+10*k,68+18*k),width=max(1,int(h*width/3)))
        return im
    if kind in ("red","tech"):
        main=(245,43,60) if kind=="red" else (26,147,245)
        im=Image.new("RGB",(w,h),(12,15,28)); dr=ImageDraw.Draw(im)
        for y in range(h):
            f=y/h
            dr.line((0,y,w,y),fill=tuple(int(13+(v-13)*(0.22*(1-f))) for v in main))
        for j in range(8):
            dr.line((0,int(h*(0.28+j*0.085)),w,int(h*(0.04+j*0.085))),fill=main,width=2)
        dr.polygon([(86,197),(140,150),(219,127),(348,127),(394,165),(438,178),(452,219),(78,219)],fill=(210,218,225),outline=main,width=4)
        dr.polygon([(164,151),(228,136),(329,136),(366,168),(158,168)],fill=(34,48,65))
        for x in [151,371]:
            dr.ellipse((x-27,193,x+27,247),fill=(24,32,46),outline=(232,238,240),width=5)
            dr.ellipse((x-12,208,x+12,232),fill=(126,138,145))
        return im
    im=Image.new("RGB",(w,h),(220,196,157));dr=ImageDraw.Draw(im)
    dr.rectangle((0,193,w,h),fill=(152,94,53))
    for i in range(11):
        dr.line((i*55,193,i*68-60,h),fill=(112,67,42),width=2)
    dr.rectangle((55,36,211,139),fill=(121,155,179),outline=(107,71,38),width=5)
    dr.line((133,36,133,139),fill=(107,71,38),width=4)
    dr.rectangle((254,121,461,207),fill=(230,214,190),outline=(150,122,88),width=3)
    dr.rectangle((250,160,470,232),fill=(210,197,174),outline=(150,122,88),width=2)
    dr.rectangle((250,230,268,254),fill=(118,78,40))
    dr.rectangle((451,230,469,254),fill=(118,78,40))
    dr.ellipse((150,203,332,261),fill=(146,98,52),outline=(100,62,31),width=4)
    dr.rectangle((178,251,195,287),fill=(118,79,41)); dr.rectangle((293,251,311,287),fill=(118,79,41))
    return im

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs): return None
OPENER=urllib.request.build_opener(NoRedirect(),urllib.request.ProxyHandler({}))
def local_url(endpoint):
    p=urllib.parse.urlsplit(endpoint)
    if p.scheme not in ("http","https") or p.hostname not in ("127.0.0.1","localhost","::1") or p.username or p.password or p.query or p.fragment:
        raise ValueError("non-loopback/invalid endpoint refused")
    return endpoint.rstrip("/")
def request(root, path, key, payload=None, timeout=10):
    root=local_url(root)
    hdr={"Content-Type":"application/json"}
    if key: hdr["Authorization"]="Bearer "+key
    req=urllib.request.Request(root+path,data=json.dumps(payload,ensure_ascii=False).encode("utf8") if payload is not None else None,headers=hdr)
    t=time.perf_counter()
    with OPENER.open(req,timeout=timeout) as response:
        result=json.load(response)
    return result,round((time.perf_counter()-t)*1000,2)
def error_kind(exc):
    if isinstance(exc,urllib.error.HTTPError): return "HTTP "+str(exc.code)
    return type(exc).__name__
def read_config():
    path=Path(os.environ["APPDATA"])/"dev.filelane.desktop"/"asset-vault-ai.json"
    return json.loads(path.read_text(encoding="utf-8-sig"))
def cos(a,b):
    if len(a)!=len(b) or not a: raise ValueError("bad dimension")
    na=math.sqrt(sum(x*x for x in a));nb=math.sqrt(sum(x*x for x in b))
    if na<=0 or nb<=0: raise ValueError("zero vector")
    return sum(x*y for x,y in zip(a,b))/(na*nb)
def ranking(vectors):
    k=len(CASES)
    ranks=[]
    for i,(q,truth) in enumerate(QUERIES):
        scores=sorted([(j,cos(vectors[j],vectors[k+i])) for j in range(k)],key=lambda x:(-x[1],x[0]))
        top5=[j for j,_ in scores[:5]]
        ranks.append({"query":q,"expectedIds":[CASES[z][0] for z in truth],"actualTop5":[{"id":CASES[j][0],"score":round(score,5)} for j,score in scores[:5]],"top1Hit":top5[0] in truth,"recallAt5":sum(j in truth for j in top5)/len(truth),"firstRelevantRank":next(i+1 for i,(j,_) in enumerate(scores) if j in truth)})
    return {"top1Hits":sum(r["top1Hit"] for r in ranks),"queryCount":len(ranks),"meanRecallAt5":statistics.mean(r["recallAt5"] for r in ranks),"meanReciprocalRank":statistics.mean(1/r["firstRelevantRank"] for r in ranks),"queries":ranks}
def embed(endpoint,key,model,texts):
    reply,ms=request(endpoint,"/embeddings",key,{"model":model,"input":texts},timeout=100)
    rows=sorted(reply.get("data",[]),key=lambda x:x["index"])
    if [row["index"] for row in rows]!=list(range(len(texts))):raise ValueError("invalid embedding indices")
    v=[row["embedding"] for row in rows]
    if len(set(len(x) for x in v))!=1 or any(not math.isfinite(n) for row in v for n in row):raise ValueError("invalid embedding vectors")
    return v,ms
def main():
    ap=argparse.ArgumentParser(description=__doc__);ap.add_argument("--output",required=True);ap.add_argument("--preflight-only",action="store_true");args=ap.parse_args()
    out=Path(args.output);out.mkdir(parents=True,exist_ok=True)
    d={"test":"direct-local-model-pilot-v1","startedAt":datetime.datetime.now(datetime.timezone.utc).isoformat(),"corpus":"synthetic, generated by this script; no actual assets","scope":"direct API, not FileLane search engine","cases":[]}
    try:
        cfg=read_config();ep=local_url(cfg["endpoint"]);key=cfg.get("apiKey","")
        vm=cfg.get("fullVisionModel") or cfg.get("lightVisionModel") or ""; em=cfg.get("embeddingModel","")
        d["models"]={"vision":vm,"textEmbedding":em,"imageEmbedding":cfg.get("imageModel",""),"autoIndex":bool(cfg.get("autoIndex"))}
        d["service"]={"scheme":urllib.parse.urlsplit(ep).scheme,"host":urllib.parse.urlsplit(ep).hostname,"port":urllib.parse.urlsplit(ep).port}
        try:
            res,ms=request(ep,"/models",key);d["preflight"]={"status":"pass","latencyMs":ms,"servedModels":[x.get("id") for x in res.get("data",[]) if x.get("id")]}
        except Exception as e:
            d["preflight"]={"status":"fail","error":error_kind(e)};return d
        if args.preflight_only:return d
        served=d["preflight"]["servedModels"]
        captions={}
        for i,case in enumerate(CASES):
            im=draw_case(case);p=out/(case[0]+".png"); im.save(p)
            buf=io.BytesIO(); im.save(buf,format="JPEG",quality=85)
            row={"id":case[0],"dimensions":case[3],"title":case[1],"expectedDescription":case[2]}
            if not vm or vm not in served:
                row["vision"]={"status":"skip","reason":"vision model not configured or not reported by actual service"}
            else:
                prompt="请只根据这张图片的可见内容，用中文简短描述主题、颜色、构图和主要物体。不要推测品牌、地点、人物或用途。"
                payload={"model":vm,"temperature":0.0,"max_tokens":220,"messages":[{"role":"user","content":[{"type":"text","text":prompt},{"type":"image_url","image_url":{"url":"data:image/jpeg;base64,"+base64.b64encode(buf.getvalue()).decode()}}]}]}
                try:
                    response,ms=request(ep,"/chat/completions",key,payload,timeout=100)
                    caption=response["choices"][0]["message"]["content"]
                    if not isinstance(caption,str) or not caption.strip():raise ValueError("empty caption")
                    groups=EXPECTED_TERMS[i]
                    matches=[any(token in caption for token in group) for group in groups]
                    row["vision"]={"status":"pass" if all(matches) else "fail","caption":caption,"latencyMs":ms,"conceptGroupsMatched":sum(matches),"conceptGroups":len(groups)}
                    captions[i]=caption
                except Exception as e:row["vision"]={"status":"fail","error":error_kind(e)}
            d["cases"].append(row);print(case[0],row["vision"]["status"],flush=True)
        if em and em in served:
            inputs=[c[2] for c in CASES]+[x[0] for x in QUERIES]
            try:
                v,ms=embed(ep,key,em,inputs)
                d["textExpectedMetadata"]={"status":"measured","dimensions":len(v[0]),"batchLatencyMs":ms,**ranking(v)}
            except Exception as e:d["textExpectedMetadata"]={"status":"fail","error":error_kind(e)}
            if len(captions)==len(CASES):
                try:
                    v,ms=embed(ep,key,em,[captions[i] for i in range(len(CASES))]+[x[0] for x in QUERIES])
                    d["textVisionCaptions"]={"status":"measured","dimensions":len(v[0]),"batchLatencyMs":ms,**ranking(v)}
                except Exception as e:d["textVisionCaptions"]={"status":"fail","error":error_kind(e)}
            else:d["textVisionCaptions"]={"status":"skip","reason":"not all image captions succeeded"}
        else:d["textExpectedMetadata"]={"status":"skip","reason":"text model not configured or not reported"}
        d["imageTextAlignment"]={"status":"skip","reason":"image embedding not configured" if not cfg.get("imageModel") else "separate image service not part of this text/vision pilot"}
        return d
    except Exception as e:
        d["preflight"]={"status":"fail","error":error_kind(e)};return d
    finally:
        d["finishedAt"]=datetime.datetime.now(datetime.timezone.utc).isoformat()
        (out/"results.json").write_text(json.dumps(d,ensure_ascii=False,indent=2),encoding="utf8")
        print(json.dumps({k:v for k,v in d.items() if k not in ("cases","textExpectedMetadata","textVisionCaptions")},ensure_ascii=False),flush=True)
if __name__=="__main__": main()
