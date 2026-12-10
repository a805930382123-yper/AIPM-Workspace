# CORE-02 检索施工与定向验收

冻结 25 问通过本批门禁。95 篇正式 Wiki、9 份关联 Raw 从授权清单只读复制到系统临时目录，逐文件核对 SHA-256 后参与评分。另有 3 篇合成长页。Node v24.18.0，SQLite 3.53.2。真实 LLM 和 Embedding 请求数均为 0。

| 冻结组 | 命中 / 误召回 | 正确章节 | 平均 ms | P95 ms |
| --- | --- | --- | ---: | ---: |
| A | 7/7 | 7/7 | 19.55 | 29.20 |
| B | 5/5 | 5/5 | 16.50 | 23.29 |
| C | 5/5 | 5/5 | 9.25 | 16.99 |
| D | 3/3 | 3/3 | 62.24 | 117.40 |
| E | 误召回 0/5 | — | 3.50 | 4.03 |

A–D 共 20/20，含 B4 下单送达时长。长页 UTF-16 逐字定位 9/9。正式语料索引 898 块，长页 156 块。冻结评测临时完整报告 SHA-256 为 3b06567ea9046193693b548e1ba0b64b280ae538fb5943e583f03808c70ad340。补充 5 问全部通过，含受限派生 Wiki 拦截。

## 留出题与延迟

留出 10 问及答案在修改检索代码前写入 evals/fixtures/core02-heldout.json，SHA-256 为 60a71381a3c9b52e264542eacf296354586ded577ecc35a5862d0a01202c4611。初测 7/10；针对冻结题的检索修正完成后以同一文件复测 8/10。最终 6 道正例命中 5 道，4 道负例正确拒绝 3 道。「摇篮货架巡检时看什么」漏检，「薄荷仓的消防预算是多少」误召回。分数按正例首条候选包含目标原句、负例零候选统计。

| 场景 | 实测耗时 | Embedding 请求 |
| --- | ---: | ---: |
| 首次高置信 FTS，精确标题 | 5.11 ms | 0 |
| 低置信、无缓存，触发本机回环 HTTP | 11.37 ms | 1 次模拟请求 |
| 同一低置信查询命中缓存 | 6.27 ms | 0 |

以上三行取同一次回环测试，每类一个样本。千页基准另测 1,000 页 / 6,000 块，重建 3,283.37 ms；30 次查询 FTS 均值 15.70 ms、P95 26.41 ms，直盘均值 592.48 ms、P95 830.75 ms。5–15 ms 的高置信快路径只在上述回环单例得到验证。

## 复现与边界

在新建临时目录下设置 FMCG_DATA_DIR、指定不存在的 FMCG_LLM_CONFIG_FILE，并先清除继承的 FMCG_LLM_* / EMBEDDING_* 凭据。以下第一条的参数分别指向已校验的临时快照及临时输出文件。

```powershell
node --import tsx scripts/run-retrieval-eval.ts $snapshot $report --core02
node --import tsx scripts/eval-wiki-batch-3.ts
node --import tsx scripts/eval-core02-heldout.ts
node --import tsx scripts/bench-1000-pages.ts
node --import tsx --test tests/search-runtime.test.ts tests/search-embeddings.test.ts
```

定向测试 36/36。冻结题和补充题通过；留出题脚本按真实成绩返回非零。用户指定冻结门禁独立于历史 1A 对照。查询模式覆盖高置信优先 FTS、低置信向量缓存与模型切换，raw_hash 增量复用仍绑定供方版本、标题和章节输入。真实模型服务延迟和线上向量质量未测。
