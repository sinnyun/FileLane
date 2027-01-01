"""Real local-only EmbeddingGemma 2 pixel and Chinese cross-modal smoke benchmark."""
import argparse
import base64
import io
import json
import math
import pathlib
import statistics
import time
import urllib.request
import os
from PIL import Image

FIXTURES = pathlib.Path(__file__).resolve().parents[1] / "docs/asset-vault-ai-real-model-pilot/results"
MODEL = "embeddinggemma-2-q8-local"
NAMES = ["blue-gold-wide", "blue-gold-21x9", "blue-gold-portrait", "red-tech", "wood-room", "blue-tech"]
TESTS = [
    ("蓝金会议背景，上方蓝色留白，下方金色飘带", NAMES[:3]),
    ("超宽4:1的蓝金会议背景，底部只有细的金色飘带", [NAMES[0]]),
    ("竖版9:16的蓝金会议背景", [NAMES[2]]),
    ("红色科技汽车海报，红色速度线", [NAMES[3]]),
    ("原木家居客厅，暖色沙发和木质桌", [NAMES[4]]),
    ("蓝色科技汽车海报，蓝色速度线", [NAMES[5]]),
    ("金色飘带较宽较厚、蓝金横向会议背景", [NAMES[1]]),
]
OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))
KEY_PATH = pathlib.Path(os.environ['LOCALAPPDATA']) / 'FileLane/ai-image-embedding/embeddinggemma-2-q8/api-key.txt'
AUTH_HEADERS = {'Content-Type':'application/json'}
if KEY_PATH.exists():
    AUTH_HEADERS['Authorization'] = 'Bearer ' + KEY_PATH.read_text(encoding='ascii').strip()

def get_json(url, payload=None):
    req = urllib.request.Request(url, data=None if payload is None else json.dumps(payload, ensure_ascii=False).encode(), headers=AUTH_HEADERS)
    started = time.perf_counter()
    with OPENER.open(req, timeout=120) as res:
        # A response larger than this cannot be a 768-dimensional embedding.
        body = res.read(4_000_001)
    if len(body) > 4_000_000:
        raise ValueError("response too large")
    return json.loads(body), round((time.perf_counter() - started) * 1000, 2)

def embed(endpoint, item):
    response, ms = get_json(endpoint + "/embeddings", {"model": MODEL, "input": [item]})
    data = response["data"]
    assert len(data) == 1 and data[0]["index"] == 0
    vector = data[0]["embedding"]
    assert len(vector) == 768 and all(math.isfinite(x) for x in vector)
    norm = math.sqrt(sum(x * x for x in vector))
    assert norm > 0.1
    return [x / norm for x in vector], ms, norm

def image_item(name, variant=False):
    with Image.open(FIXTURES / (name + ".png")) as im:
        im = im.convert("RGB")
        if variant:
            im.thumbnail((384, 384))
        buffer = io.BytesIO()
        im.save(buffer, "JPEG", quality=85 if variant else 90)
    url = "data:image/jpeg;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")
    return {"content": [{"type": "image_url", "image_url": {"url": url}}]}

def cosine(left, right):
    return sum(a * b for a, b in zip(left, right))

def rank(query, documents):
    return [{"id": n, "similarity": round(cosine(query, v), 7)} for n, v in sorted(documents.items(), key=lambda x: -cosine(query, x[1]))]

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", default=1235, type=int)
    parser.add_argument("--output", type=pathlib.Path)
    parser.add_argument("--backend", default="CPU", choices=["CPU", "Vulkan"])
    args = parser.parse_args()
    assert 1024 <= args.port <= 65535
    endpoint = f"http://127.0.0.1:{args.port}/v1"
    models, ping = get_json(endpoint + "/models")
    assert MODEL in [m["id"] for m in models["data"]], "Unexpected local server model"
    vectors = {}
    image_rows = []
    # Warm-up and then timed in-order requests reuse the same loaded local model.
    warm, warm_ms, _ = embed(endpoint, image_item(NAMES[0]))
    for name in NAMES:
        v, elapsed, norm = embed(endpoint, image_item(name))
        vectors[name] = v
        image_rows.append({"id": name, "ms": elapsed, "raw_norm": round(norm, 6)})
    same, repeat_ms, _ = embed(endpoint, image_item(NAMES[0]))
    repeat_sim = cosine(warm, same)
    assert repeat_sim > .9999, f"same-image vector is unstable: {repeat_sim}"
    distinct = cosine(vectors[NAMES[0]], vectors[NAMES[4]])
    assert distinct < .98, f"visually different pixels yielded identical embedding: {distinct}"
    perturbed, perturbed_ms, _ = embed(endpoint, image_item(NAMES[0], True))
    nearest = rank(perturbed, vectors)
    assert nearest[0]["id"] in NAMES[:3], "Resized image unexpectedly failed to retrieve visually related material"
    all_text = {}
    for mode, prefix in (("raw", ""), ("retrieval_query_prefix", "task: search result | query: ")):
        rows = []
        for query, expected in TESTS:
            v, elapsed, norm = embed(endpoint, prefix + query)
            ranking = rank(v, vectors)
            first = min((i for i, row in enumerate(ranking, 1) if row["id"] in expected), default=None)
            rows.append({"query": query, "expected": expected, "rank": ranking, "first_correct": first, "ms": elapsed, "raw_norm": round(norm, 6)})
        all_text[mode] = {"queries": rows, "top1": sum(x["first_correct"] == 1 for x in rows), "recall5": sum(x["first_correct"] <= 5 for x in rows), "median_ms": statistics.median(x["ms"] for x in rows)}
    result = {
        "model": MODEL, "weight_revision": "6ea3e3a309d12a4779cfda98b8c19800d2d5da71", "runtime": "llama.cpp b13865", "backend": args.backend,
        "scope": "synthetic fixtures only; direct localhost actual image/text encoding, no captions or user data; not FileLane workspace accuracy",
        "dimensions": len(warm), "ping_ms": ping, "warmup_image_ms": warm_ms, "images": image_rows,
        "image_median_ms": statistics.median(x["ms"] for x in image_rows), "repeat_image_ms": repeat_ms,
        "same_image_cosine": round(repeat_sim, 8), "different_image_cosine": round(distinct, 8),
        "resized_image_ms": perturbed_ms, "resized_image_rank": nearest,
        "text_evaluation": all_text,
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

if __name__ == "__main__":
    main()
