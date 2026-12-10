# CORE-02 独立验收

以 PB-06 报告提交 `0dd2899` 为改前版本。审查对象为本批工作树。独立检查使用系统临时目录、新建数据根及不存在的配置文件，清除继承的模型与向量环境变量。

## 定向结果

| 检查 | 证据 |
| --- | --- |
| Wiki 审核队列 | 用同一夹具比较索引与规范文件路径，逐视图比对序列化结果，保留顺序、提醒、版本。 |
| 元数据和来源 | 五域测试覆盖规范写入后读回、外部修改 Raw 后重新校验、正文 SHA 失配以及关闭索引连接、删除数据库后重建。删除用例模拟停机文件丢失。 |
| 引文与 PDF | UTF-16 漂移可按所发片段中的原句回填；重复且不能定位的引文被拒。真 PDF 纯文字及空白页合计 0 次模型调用；删除页图后重绘字节一致，手动强制理解只调用一次回环模型。 |
| 备份兼容 | 新归档排除 SQLite、WAL、SHM；恢复携带 SQLite 的旧归档，验证其他状态文件字节一致。 |
| 检索质量 | 核对冻结清单及检索报告。施工实测 A–D 命中并定位 20/20、E 误召回 0/5、补充 5/5。留出集 8/10，有一处漏检、一处误召回。高置信 5.11 ms 为一次回环案例；千页 FTS 的 P95 为 26.41 ms。 |

独立运行以下命令，分三次共 7 项测试通过。检索题成绩复用本批冻结语料测评，真实模型调用 0。

```powershell
node --import tsx --test tests/core02-review.test.ts tests/core02-evidence.test.ts
node --import tsx --test --test-name-pattern="smart PDF|clean and deleted indexes|startup reconciles" tests/pdf01-http.test.ts tests/search-sqlite-index.test.ts
node --import tsx --test tests/core02-metadata.test.ts
```

## 修订与范围

审查初版时，Raw、会议、构想等列表仍逐次枚举文件并按文件查询 SQLite。施工随后为列表增加目录级失效，并将 Raw 容错与严格读取的缓存键分开。涉及权限的操作仍需以规范原件复核来源。审核队列等价和五域定向校验通过；实际热请求收益以同夹具 HTTP 对照为准。

本记录区分定向测试和整批签收。双尺寸 Edge、全量门禁、三阶段 HTTP 基准和最终产品提交由主代理核验后汇总。

## 最终冻结代码复核

在独立临时数据根重跑以下五个测试文件，**33/33 通过，失败、跳过均为 0**。

```powershell
node --import tsx --test tests/core02-metadata.test.ts tests/core02-review.test.ts tests/core02-evidence.test.ts tests/search-embeddings.test.ts tests/search-sqlite-index.test.ts
```

- 外部将 Raw 改为合法 `meeting_local_only`，保持字节长度并恢复原 mtime 后，构想候选过滤、受限来源标志及 Raw 编辑门禁均生效。正文 SHA 损坏后，详情、来源摘要及严格候选查询均拒绝读取。
- 数据库缺失和写入损坏内容两种情况均自动回退并恢复为 ready；重建后五域数据与原夹具逐字段相等。删除打开句柄的用例在 Windows 遇到文件占用时按平台要求先关闭连接。
- 兼容夹具验证旧归档携带索引时跳过派生文件并保留规范状态。以规范 Wiki 原件恢复时，即使 Embedding 已配置，启动重建 FTS 的回环请求仍为 0；显式补算后才出现向量和模拟请求。

上述来源、自愈和恢复时机问题定向复核通过。

主代理在最终产品提交 `ed24acf31f40eca7ce9c5757b31323ff38aecc32` 对应工作树完成全量验收，1,323/1,323 通过。会议公开接口和依赖方向使用原 BE04 断言复核。整批结论、两个留出题错误、冷启动回退、双尺寸 Edge 观测和三阶段 HTTP 数据见[施工报告](CORE-02-builder.md)。
