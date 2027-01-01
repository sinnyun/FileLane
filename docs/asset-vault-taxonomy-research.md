# 资产库调研：谁来决定 AI 标签能否生效

## Adobe Experience Manager Assets

在云服务版中，管理员可为产品类别、地区等字段预先列出允许值，解释各选项的适用场景，并指定单选或多选。AI 只能从这份词表中取值。管理员能用样本预览结果和置信度，试运行不会写入资产。[Adobe 受控词表与预览](https://experienceleague.adobe.com/en/docs/experience-manager-cloud-service/content/assets/admin/brand-aware-metadata)

通用智能标签有另一套规则。搜索同一个词时，人工标签优先，智能标签按置信度排序。审核人可以删除误标，也可以提高某张图片在特定标签下的排名。重新处理资产时，这些智能标签的人工调整会丢失。[Adobe 智能标签审核与搜索](https://experienceleague.adobe.com/en/docs/experience-manager-cloud-service/content/assets/manage/smart-tags?lang=en)

## Bynder

管理员可以修改分类选项的显示名称，唯一名称保持不变。订阅 Bynder Agents 的团队还能为选项补充定义，帮助 AI 理解内部术语。[Bynder 分类选项管理](https://support.bynder.com/hc/en-us/articles/10341416276370-Create-Metaproperty-Options)

Enrichment Agent 支持自动应用或提交审核。默认生成的标签会替换原值，保留、追加或合并需要明确指定。[Bynder 元数据生成规则](https://support.bynder.com/hc/en-us/articles/34705358548498-Enrichment-Agent-Automate-Asset-Metadata) 审核人可并排比较现值与建议值，逐项或批量通过、丢弃，并查阅变更历史。[Bynder 审核与历史记录](https://support.bynder.com/hc/en-us/articles/36104680961042-AI-Agentic-Platform-Product-Overview)

## 给 FileLane 的建议

1. 让 AI 从已有分组中提名，允许留空。把“沙发”“sofa”映射到同一个标签 ID。遇到陌生词，先请用户选择新增或并入已有词。
2. 分开保存人工标注和 AI 建议。批量确认前展示新增、冲突和受影响的资产数，默认只追加。重新索引时保留确认和拒绝记录，避免反复推荐同一误标。
3. 精确筛选只使用已确认的分组和标签。语义搜索可用未审核词补充结果，标明匹配依据。用同一批真实查询比较前十条结果的相关率和误标数量。

上述建议尚待实测。厂商文档说明了标签治理操作，无法据此推断向量排序公式或 FileLane 的检索收益。
