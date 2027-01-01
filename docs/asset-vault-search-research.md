# FileLane 资产库 AI 整理与中文检索调研

优先验证两件事。第一，搜“木质客厅”时，相关素材有没有进入候选列表。第二，搜“极简海报”时，排在前面的图是否真的符合主体和风格。前者要检查索引覆盖和中文匹配，后者要检查匹配字段和排序。单独调相似度阈值无法解决这两类问题。

本文对照当前工作区。产品能力来自官方说明，开源实现来自公开分支。测试用的是模拟文本，没有读取用户的资产库、调用真实模型或改动索引。有关审核、标签归属和批量操作，另见[商业资产库标签治理调研](asset-vault-taxonomy-research.md)。

## 1. 成熟产品怎么做

| 产品 | 公开实现或产品行为 | FileLane 可借鉴的方式 |
| --- | --- | --- |
| Eagle | 自然语言搜索匹配已有文本，以图搜图使用视觉相似性。整理插件可以借助相似资产的现有分类。标签可限制为已有项，每个标签群组可提供说明和最多 10 个样例。[搜索原理](https://en.eagle.cool/support/article/ai-search) · [相似素材辅助整理](https://community-en.eagle.cool/plugin/ai-action?categoryId=9) · [标签治理](https://en.eagle.cool/support/article/tag-sprawl) | 给每个标签群组定义边界。优先从相似且经人工确认的图片提取备选词，减少全库高频词对小众分类的挤占。 |
| PhotoPrism | 开发分支的固定分类器通过规则把原始类别映射到显示标签，支持别名、排除、类别、优先级与分类别最低分数。上位类别也能用于查找。[分类器说明](https://github.com/photoprism/photoprism/blob/develop/internal/ai/classify/README.md) · [类别搜索](https://docs.photoprism.app/user-guide/organize/labels/) | 词表按库维护。别名合并到标准词，搜索“家具”可扩展到“沙发”，不用给每个素材重复写父标签。 |
| Adobe Experience Manager Assets | 可给字段配置单选或多选的受控词表，预览样本。通用智能标签检索中，同词人工标签排在机器标签前。[受控字段](https://experienceleague.adobe.com/en/docs/experience-manager-cloud-service/content/assets/admin/brand-aware-metadata) · [人工标签优先级](https://experienceleague.adobe.com/en/docs/experience-manager-cloud-service/content/assets/manage/smart-tags?lang=en) | 标题、人工标签、AI 标签、OCR 各自记录来源。按查询意图选择优先级。 |
| Immich | 文字经模型编码后与图片向量按距离排序。查询缓存区分模型、查询和语言。官方单列简体中文测试。[查询服务](https://github.com/immich-app/immich/blob/main/server/src/services/search.service.ts) · [向量排序](https://github.com/immich-app/immich/blob/main/server/src/repositories/search.repository.ts) · [模型对比](https://docs.immich.app/features/searching/) | 用中文设计素材实测文搜图能力。把“图片能生成向量”和“中文能匹配这套图片向量”分开验证。 |
| Adobe Stock | 相似图片可按内容、颜色、构图分别查找，并叠加关键词和筛选条件。[相似素材搜索](https://helpx.adobe.com/stock/web/search-for-assets/find-similar-assets.html) | 找相同产品、找相同配色、找相同版式时分别使用主体、调色板、空间布局信号。 |
| Cloudinary | 资产库支持按元数据搜索或按视觉内容搜索。企业版测试功能 Search Agent 能将自然语言拆成元数据、文件夹、标签和视觉条件。[搜索文档](https://cloudinary.com/documentation/dam_media_asset_search) | 复用现有可移除筛选项，让用户能看到哪些要求被当作硬条件，并能撤销误解。 |

商业产品的公开说明没有给出可照搬的模型权重或排序公式。PhotoPrism 的分类器概率、视觉语言模型自报的置信度、向量相似度也不能互换。Google 的多模态向量文档特别说明，相似度分布随任务变化，固定分数不能解释为命中概率。[相似度解释](https://docs.cloud.google.com/gemini/platform/models/embeddings/get-multimodal-embeddings?hl=en)

### 中文模型的可比证据

Immich 公布的简体中文基准中，`nllb-clip-large-siglip__v1` 为 79.70%，`nllb-clip-base-siglip__v1` 为 74.80%，`ViT-B-16-SigLIP2__webli` 为 66.84%。该值汇总多个数据集上的 Recall@1、@5、@10。NLLB 路线需要指定查询语言，混合语言可同时试用 SigLIP2。以上数据不能推算 FileLane 的设计素材命中率，也没有验证当前模型服务是否能直接加载它们。[Immich 测试口径和语言选型](https://docs.immich.app/features/searching/)

## 2. 对照 FileLane 现状

| 现象 | 代码证据与可能影响 | 优先验证 |
| --- | --- | --- |
| 已有索引，按画面描述却搜不到 | [增量任务](../src-tauri/src/plugins/asset_vault/ai/queue.rs#L45)配置图片模型后可能跳过快速识别。[文字搜索](../src-tauri/src/plugins/asset_vault/ai/search.rs#L415)只有启用图文对齐且存在对应图片模型时才尝试用文字查图片向量。 | 分开统计有画面描述、有文本向量、只有文件名等简短信息、有可用中文图文索引的素材数。先抽样检查缺口，避免盲目全库重建。 |
| “木质客厅”比“木质 客厅”少结果 | [中文全文检索](../src-tauri/src/plugins/asset_vault/ai/vector.rs#L321)把连续中文拆为相邻字对，并要求所有字对命中。“质客”跨过了词边界。 | 原短语保留高权重，再用库内词表或中文分词补充“木质”和“客厅”的组合匹配。避免直接放宽成任一汉字命中。 |
| “蓝色小瓶，白色背景”漏掉主体正确的图 | [查询解析](../src-tauri/src/plugins/asset_vault/ai/search.rs#L57)在混合模式下识别一种颜色，取出该词，再按[颜色索引](../src-tauri/src/plugins/asset_vault/db.rs#L1128)限制候选。小面积主体色未被记录时可能提前淘汰。 | 手动色板筛选继续严格执行。自然语言颜色保留在原句中用于排序，区分主体色与背景色。 |
| 搜主体却命中海报角落的小字 | [文本向量输入](../src-tauri/src/plugins/asset_vault/ai/storage.rs#L70)把标题、分组、标签、描述、属性、备注和 OCR 合并，截取前 6000 个字符。[全文索引](../src-tauri/src/plugins/asset_vault/db.rs#L2768)也合并了多个字段。 | 首轮先在候选中区分主体、人工标签和 OCR。查询明确写“文字包含”时提高 OCR 权重，找主体时降低仅靠 OCR 命中的权重。 |
| 有合适的标签，模型总推荐常用词 | [提示词](../src-tauri/src/plugins/asset_vault/ai/lmstudio.rs#L176)最多展示 120 个标签、60 个分组及 60 个文件夹。[入库规则](../src-tauri/src/plugins/asset_vault/ai/db_ext.rs#L87)已限制自动新增，但标签群组成员被取成一张平面词表。 | 每个群组单独选候选，保留定义与样例。词表很大时先按当前素材筛选候选，再让模型选择。分组与文件夹没有模型实报分数时，应显示未知，避免把配置门槛当作预测结果。 |

### 一个可复现的中文漏搜例子

用 SQLite 内存库建立与项目相同的 FTS5 双字索引，输入以下 5 条模拟文本。表中仅对比中文全文检索分支，未运行向量模型。两种查询均要求所有所列字对出现。

| 模拟索引文本 | 连写，要求木质、质客、客厅 | 分词，要求木质、客厅 |
| --- | --- | --- |
| 木质客厅 | 命中 | 命中 |
| 木质 家具 客厅 | 漏掉 | 命中 |
| 客厅有木质茶几 | 漏掉 | 命中 |
| 木质餐厅 | 未命中 | 未命中 |
| 极简客厅 | 未命中 | 未命中 |

“客厅有木质茶几”与“整体木质装修”相关程度不同。允许它进入候选后，排序仍应把完整短语和主体匹配排在前面。这次小实验只说明词边界影响候选，无法给出完整系统的准确率。

## 3. 建议实施顺序

1. **先定位漏搜。** 在现有索引概览中区分描述覆盖、文本向量覆盖和可用的中文图文匹配。对一条失败查询记录解析出的筛选、各渠道候选数、被过滤原因和前十名。默认仅在本地诊断，不额外上传素材。
2. **先改查询和排序，无需更换模型。** 并行保留原句与分词结果。格式、明确尺寸和用户手动指定的筛选严格执行。自然语言颜色、材质、氛围作为排序依据。区分人工确认值、模型建议和纯 OCR 命中。保留纯语义模式作对照。
3. **把词表细化到每个维度。** 例如分组“海报”单选，风格最多 2 项，材质最多 2 项，均可留空。“左侧留白”“小面积金色点缀”留在构图和描述中。以上数量是试验起点。只从人工确认的相似素材提取候选，避免旧 AI 误标持续传播。先预览小批量影响，再决定是否批量应用。
4. **如果正确素材在前 50 名但进不了前 10 名，再试二次排序。** FileLane 已有[关键词与向量的排名融合](../src-tauri/src/plugins/asset_vault/ai/search.rs#L168)。可先对前 30–50 条用字段规则重新打分，再对比本地重排模型。Azure AI Search 公开的做法是用文本对 BM25 或 RRF 的前 50 项再排序。这个数量只是参考，正确素材没进入候选时重排无能为力。[微软语义排序](https://learn.microsoft.com/en-us/azure/search/semantic-search-overview)
5. **最后决定是否重做向量。** 在同一批素材上对照“现有文本向量”“短描述与主体属性向量，OCR 单独检索”“中文图文向量”“两路融合”。更换模型或向量输入时仅重建对应的测试子集。多语言模型需要确认图片和文字确实能在同一向量空间比较。

## 4. 用什么判断值得上线

建议先选 50 条真实查询，覆盖精确名称、中文复合词、画面描述、OCR、组合条件各 10 条。加入同主题不同版式、同颜色不同物体、只在文字中出现目标词的干扰图。对每条查询将候选合并、去重、隐藏来源，再标为完全匹配、部分匹配或无关。另准备一组库内没有答案的查询。

| 判断问题 | 指标 |
| --- | --- |
| 有没有漏掉好图 | Recall@20，并另外记录正确素材是否进入前 50 名 |
| 前几张是否更符合要求 | nDCG@10、首个完全匹配的位置 |
| 没有答案时会不会硬凑 | 无答案查询中仍展示强匹配的比例，单独计算 |
| 整理是否可靠 | 自动写入抽查正确率、人工改写率、错误分组率、未经批准新增词数。最后一项应为 0。 |
| 速度是否可接受 | p95 搜索耗时、重新索引时长和磁盘增量 |

现有[离线评估工具](vault-search-evaluation.md)已经支持 Recall@20、nDCG@10 和 p95，且会跳过无正例查询的质量均值。本次运行了评估脚本的 3 项自测，均通过。[仓库里的示例](../scripts/fixtures/vault-search-truth.json)仅含两条查询，不能用作真实效果报告。
