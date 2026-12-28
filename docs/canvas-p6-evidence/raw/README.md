# P6 原始验收证据

本目录保存选定的合成项目真实原生测量和功能验收原始数据，供以后按同样场景比较。JSONL 一行一个样本；包含冻结 Round13 原生对照、V4/V4b 关键对照、初始默认包完整矩阵、production2 最终包及混合5k异常/两次重复。JSON 保存相机、设置、真实文件操作、笔输入、图交互、开发启动等独立证据。包装器 smoke 和合成数据指纹示例也保留。

[manifest.json](manifest.json) 逐个记录原始来源名称、原文件 SHA256、归档 SHA256、记录数与规范化信息。历史 JSON/JSONL 以 UTF-8 重新序列化，临时合成文件绝对路径替换成 <TEMP>、项目路径替换成 <PROJECT>；测量数值、运行标识、坐标、二进制 SHA 和失败样本未被修改。它不是逐字节原文件副本，应以 manifest 的源/归档摘要区分。没有复制真实用户项目、凭据、WebView2 profile、源码私有环境或测试 EXE。

使用方法见 [性能测试使用说明](../../CANVAS_PERFORMANCE_TESTING.md)，历史汇总见 [正式合并记录](../../CANVAS_P6_HYBRID_INTEGRATION.md)。截图另见 [索引](../screenshot-index.csv)。开发态 smoke、故障注入和历史诊断不是正式生产 FPS 样本。
