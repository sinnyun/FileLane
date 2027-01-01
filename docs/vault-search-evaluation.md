# 资产库检索评估

使用 Python 3 评估已保存的检索结果。脚本只读取传入的 JSON 文件，不连接资产库或服务。

```powershell
python scripts/evaluate-vault-search.py scripts/fixtures/vault-search-truth.json scripts/fixtures/vault-search-results.json
python scripts/evaluate-vault-search.py scripts/fixtures/vault-search-truth.json scripts/fixtures/vault-search-results.json --json
python scripts/evaluate-vault-search.py --self-test
```

## 从资产库取得排名

打开「AI 助手 → 词表与评测 → 批量评估搜索」。选择关键词、智能混合或纯语义，输入最多 50 条查询，每行一条。可用制表符分隔编号与查询内容。未填写编号时使用查询本身作为编号。切换模式时请保持编号一致。

评估使用整个当前库和本机服务。将文本框内的结果复制到 UTF-8 JSON 文件。每条包含最多 50 个素材编号和单次后端查询耗时。检查结果中的提示，区分向量检索和服务缺失时的回退。建议合并几种模式的候选，去掉排名信息后进行人工标注。

## 输入格式

参考 `scripts/fixtures/` 中的示例。两个文件的根对象均包含 `queries` 数组，查询 ID 必须一一对应。

- 标注文件每项包含 `id` 和 `relevance`。`relevance` 将资产 ID 映射到 0 至 10 的整数相关性等级。0 表示不相关，数值越大表示越相关。
- 结果文件每项包含 `id`、按检索顺序排列的 `rankedIds` 和非负有限数值 `latencyMs`。资产 ID 不得重复。延迟应由调用方使用同一测量方法记录。
- 查询文本等附加字段可保留。未标注资产按 0 级处理。建议固定标注集、资产版本、检索配置与延迟测量方式后比较不同方案。

## 指标

- Recall@20 是前 20 项中相关资产的数量除以全部已标注相关资产的数量。等级大于 0 即为相关。
- nDCG@10 使用增益 `2^等级 - 1` 和位置折扣 `log2(位置 + 1)`，除以理想排序的 DCG。位置从 1 开始。
- Hit@50 统计前 50 项中至少找到一个正例的查询比例。逐条输出的 firstFullRank 从 1 开始计数，未命中时为 null。标注中的可选字段 fullGrade 指定完全匹配所需的等级，未设置时采用该查询最高的正相关等级。
- falseReturnRate 单独统计没有正例却返回任意结果的比例。它不区分强弱匹配，请只把确实无答案的查询标成全零。
- Recall、Hit 和 nDCG 按查询取平均。没有正相关标注的查询不计入平均，全部无有效标注时输出 `N/A` 或 JSON `null`。
- 搜索 p95 使用全部查询延迟的最近秩百分位，单位为毫秒。`--json` 同时输出逐查询指标。
