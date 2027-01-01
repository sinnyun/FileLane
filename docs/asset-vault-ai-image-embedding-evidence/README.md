# FileLane 本地图片向量服务：EmbeddingGemma 2

## 选型与安装边界

Google DeepMind 的 EmbeddingGemma 2 是 2026 年发布的共享 768 维文本、图片、音频和视频向量模型。本次使用 llama.cpp 官方 ggml-org Q8_0 量化主模型与 mmproj，未更换 LM Studio 的 Qwen3-VL-4B 描述模型或 Qwen3 Embedding 0.6B 文本向量模型。多模态图片向量独立保存；数值相同维度也不能和现有 Qwen 文本向量混用。

原机器 RTX 4070 Ti 12GB，现有模型占用约 10GB 显存，为避免抢占显存，新服务先使用 CPU、线程 6、并行 1、上下文 4096；无需系统安装或 Python 运行时升级。Vulkan 二进制已保留，只有显存充足时才可试用可选 `-GpuLayers`，目前没有 GPU 延迟验证。

固定来源：
- [Google 原始模型卡](https://huggingface.co/google/embeddinggemma-2)（Apache-2.0）
- [Google 开发者指南](https://developers.googleblog.com/embeddinggemma-2-the-developer-guide/)
- [llama.cpp 官方 GGUF](https://huggingface.co/ggml-org/embeddinggemma-2-GGUF/tree/6ea3e3a309d12a4779cfda98b8c19800d2d5da71)
- [llama.cpp b13865 Windows x64 Vulkan](https://github.com/ggml-org/llama.cpp/releases/tag/b13865)

全部下载独立存放在 `%LOCALAPPDATA%\FileLane\ai-image-embedding\embeddinggemma-2-q8`，不会进入 Git。约 896.0 MB 官方下载（含原 Runtime ZIP，另有解压后的运行时）：

| 文件 | 字节 | SHA256 |
|---|---:|---|
| embeddinggemma-2-Q8_0.gguf | 309855456 | 2188ac1deca4b77dffefd603c2776a9d76d9d74ec01841392982ebb840b09135 |
| mmproj-embeddinggemma-2-Q8_0.gguf | 554821056 | 0531309472a6bc6f4b146c3736eee7795ec9db1903c25490d3c937490cef6dd8 |
| llama-b13865-bin-win-vulkan-x64.zip | 31264196 | de6308c8e95f087e4cd9189b1e26eb731738677f6e312f9fbd008eed10121305 |

## 启动与安全

项目根目录运行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/start-embeddinggemma2.ps1 -Install
# 已下载后（电脑重启或本地服务退出时）：
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/start-embeddinggemma2.ps1
# 纯合成素材直接 API 检验：
python -B scripts/test-embeddinggemma2-local.py --backend CPU --output docs/asset-vault-ai-image-embedding-evidence/embeddinggemma2-direct-cpu.json
```

启动脚本校验固定权重及 ZIP 的 SHA256，并对每个解压 exe/dll 与 ZIP 对照，检查监听端口和运行中的真实可执行文件身份，重复启动不会另起服务。服务仅监听 `127.0.0.1:1235`；模型 ID `embeddinggemma-2-q8-local`。每台机器生成独立随机 API Key 在上述本机目录 `api-key.txt`，脚本不会打印或提交密钥。无密钥/错误密钥读取模型列表均实际返回 401，正确密钥返回 200；关闭 Web UI 并限制 CORS。不要共享 API Key；FileLane 的独立图片服务密钥应保存在其原本的本地应用配置，不写进项目文档。未添加开机自启动、注册表或系统 PATH。

FileLane 的图片服务独立 endpoint 为 `http://127.0.0.1:1235/v1`，图片输入协议使用结构化 OpenAI content；中文查询走相同模型纯文本向量。候选检索前缀暂留空（此次同一合成语料实测更好，未来可根据真实数据调整）。不要把图片 base64 字符串当作纯文本送给 embedding 接口。

## 实际合成素材证据

[直接真实模型结果](embeddinggemma2-direct-cpu.json) 使用原有设计导向六张合成图片和七条中文查询，直接把 JPEG 像素输入实际模型，未调用图片描述模型、未写真实库。
- 6 张图片均输出 768 维归一化向量，CPU 初次图片请求 18.953 秒（同时存在其他构建任务），6 张后续请求中位 1.340 秒，竖图有一次 8.789 秒异常值保留；纯文本查询中位约 82 ms。
- 完全相同的图片重复两次余弦 1.00000000；不同会议背景与木质客厅余弦 0.7671104；同一图片压缩/缩放再嵌入，相似度 0.9722083 且排名 1。
- 七条中文文本直接对六个图片向量检索：原始文本 Top1 6/7，Recall@5 7/7；原始文本唯一失误是超宽 4:1 画幅样式排第 2，后续准确比例筛选可处理这类确定信息；官方检索前缀 Top1 5/7，Recall@5 7/7。小样本结果并非真实库准确率或性能保证。

[FileLane 原生实际模型报告](native-model-report.json) 通过临时数据库实际执行图片向量保存、以图搜图和文本-图片语义检索，绝不将测试合成图加入真实资产库。总体 21 项；20 通过、1 失败（既有 Qwen 视觉识别仍将木椅认作桌子）。图文向量能力本身全部通过：3/3 图片向量、参考图搜索第 1、图文共同向量检索第 1。未触碰用户真实图库或触发实际图库全量索引。
