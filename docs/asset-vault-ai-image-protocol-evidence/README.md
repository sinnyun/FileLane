# 图片向量接口与检索前缀：界面验收

- `python -B scripts/test-asset-ai-image-protocol-browser.py`：3/3，实际无头 Chromium 界面、独立测试服务、模拟 IPC。默认保持旧协议和空前缀；显式保存保留尾空格，原模型不变、不自动启用图文检索或启动索引；关闭重开保持设置，380 px 无横向溢出。
- `bun run vitest run src/plugins/feature-public-archive/components/AssetAiImageEmbeddingOptions.test.tsx src/plugins/feature-public-archive/components/AssetAiSettings.test.tsx src/plugins/feature-public-archive/components/AssetAiSelfTest.test.tsx src/plugins/feature-public-archive/components/AssetAiLab.test.tsx`：18/18。
- 截图中的服务地址、模型名称都是测试夹具。真实请求协议和模型能力应以 Rust/模型服务实测为准，本界面测试未改动真实配置或索引。
