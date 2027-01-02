"""Synthetic, reproducible file inputs for the real nine-package desktop acceptance."""
from pathlib import Path
import json
import hashlib
import argparse
import shutil
import tempfile
import wave
import struct
import zipfile
import uuid

REPO=Path(__file__).resolve().parents[1]
EXT=REPO.parent/"FileLane-Extensions"
SLUGS=("svg-renderer","pnm-renderer","text-lens","file-integrity","waveform","model-preview","print-dimensions","image-metadata","tdraw-template-scan")
def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()
def package(slug):
    folder=EXT/"extensions"/slug
    manifest=json.loads((folder/"manifest.json").read_text(encoding="utf8"))
    # Use the built local artifacts; official model 1.1.1 bytes are retained separately if specifically needed.
    p=EXT/"dist"/slug/(manifest["id"]+"-"+manifest["version"]+"-windows-x86_64.zip")
    p=p.resolve(strict=True)
    with zipfile.ZipFile(p) as z:
        assert json.loads(z.read("manifest.json"))==manifest, f"Stale package: {slug}"
    return {"slug":slug,"id":manifest["id"],"version":manifest["version"],"zip":str(p),"zipSha256":sha(p),"zipSize":p.stat().st_size,"manifest":manifest}
def make(root):
    root=Path(root).resolve(strict=True)
    temp=Path(tempfile.gettempdir()).resolve()
    if root.parent!=temp or not root.name.startswith("filelane-"):
        raise ValueError("Fixture creation requires a private FileLane TEMP directory")
    out=root/("extension-fixtures-"+uuid.uuid4().hex[:8])
    out.mkdir()
    paths={}
    def write(key,name,contents):
        p=out/name;p.write_bytes(contents);paths[key]=str(p);return p
    def copy(key,name,source):
        p=out/name;shutil.copyfile(source,p);paths[key]=str(p);return p
    text=write("text","native-text.txt",b"alpha beta\nalpha gamma\n")
    write("quality","quality-meta.txt",b"alpha \t\n\nbeta\t\r\ngamma\n")
    write("json","structure.json",b'{"a":1,"b":[2,3]}')
    write("sha","native-text.txt.sha256",f"{sha(text)}  {text.name}\n".encode())
    write("shaMismatch","wrong.sha256",f"{'0'*64}  {text.name}\n".encode())
    write("bgChange","background-change.txt",b"before native job\n")
    ppm=b"P6\n2 1\n255\n"+bytes([240,24,17,15,190,42])
    write("pnm","legacy-image.ppm",ppm);write("pnmCold","legacy-image-after-failure.ppm",ppm)
    write("svg","legacy-vector.svg",b'<svg xmlns="http://www.w3.org/2000/svg" width="6" height="4"><rect width="6" height="4" fill="red"/></svg>')
    p=out/"legacy-wave.wav";paths["wav"]=str(p)
    with wave.open(str(p),"wb") as wf:
        wf.setnchannels(1);wf.setsampwidth(2);wf.setframerate(8000)
        wf.writeframes(b"".join(struct.pack("<h",12000 if (n//37)%2==0 else -12000) for n in range(1600)))
    write("model","isolated-tetrahedron.obj", b"o tetra\nv -1 -1 0\nv 1 -1 0\nv 0 1 0\nv 0 0 1\nf 1 3 2\nf 1 2 4\nf 2 3 4\nf 3 1 4\n")
    for key,slug,source,name in [
        ("png","print-dimensions","sample.png","print-sample.png"),
        ("pngCopy","print-dimensions","sample.png","print-sample-copy.png"),
        ("psd","print-dimensions","fixtures/print.psd","print-original.psd"),
        ("psb","print-dimensions","fixtures/large.psb","print-large.psb"),
        ("jpeg","image-metadata","sample.jpg","metadata-sample.jpg"),
        ("jpegCopy","image-metadata","sample.jpg","metadata-sample-copy.jpg"),
        ("tiff","image-metadata","fixtures/multi.tiff","metadata-multi.tiff"),
        ("tdraw","tdraw-template-scan","sample.tdraw","variable-template.tdraw")]:
        copy(key,name,EXT/"extensions"/slug/source)
    write("badPng","broken-print.png",b"\x89PNG\r\n\x1a\nbroken")
    write("badJpeg","broken-metadata.jpg",b"\xff\xd8\xff\xe0broken")
    write("badTdraw","broken-template.tdraw",b"{bad")
    packages=[package(slug) for slug in SLUGS]
    counts={}
    for p in packages:
        for c in p["manifest"]["capabilities"]:counts[c["kind"]]=counts.get(c["kind"],0)+1
    assert counts=={"thumbnail":4,"preview":4,"tool":6,"inspector":8,"background":2,"template_scan":1}, counts
    cfg={"version":1,"root":str(out),"packages":packages,"capabilityCounts":counts,
         "fixtures":paths,"sources":{k:{"path":v,"sha256":sha(v),"bytes":Path(v).stat().st_size} for k,v in paths.items()},
         "expected":{"png":{"width":600,"height":300,"ppi":150.0124,"mm":[101.6,50.8]},"jpeg":{"width":120,"height":60,"xPpi":300,"yPpi":150,"orientation":6},
          "textWords":4,"textSha256":sha(text),"wave":{"rate":8000,"bits":16,"frames":1600,"peakDbfs":-8.725},"modelTriangles":4}}
    (out/"manifest.json").write_text(json.dumps(cfg,ensure_ascii=False,indent=2)+"\n",encoding="utf8")
    return cfg

if __name__=="__main__":
    parser=argparse.ArgumentParser();parser.add_argument("--root", type=Path);args=parser.parse_args()
    root=args.root or Path(tempfile.mkdtemp(prefix="filelane-extension-fixture-preflight-"))
    result=make(root)
    print("FIXTURES", Path(result["root"])/"manifest.json", flush=True)
