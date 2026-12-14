# Agent Router V2 与 GPT-6.3 Astra 核查

**2026-12-12 结论**　主配置已选 `gpt-6.3-astra / ultra`，本会话可选该模型。用户级 `agent-router` 仍把规划和 B 模式独立验收分配给 `gpt-6-astra / medium`。本项目采用 V2 跨平台架构，未发现把这两个角色改到 6.3 的项目级覆盖。本轮只核查并提出升级方案，未修改配置、更新 CLI 或试派指定模型。

## 1. 四个问题分别看

| 待核问题 | 实查结果 | 结论边界 |
|---|---|---|
| 6.3 是否发布 | [OpenAI 发布说明](https://openai.com/index/introducing-gpt-6-3-astra/)和[模型指南](https://developers.openai.com/api/docs/guides/latest-model)均已列出 GPT-6.3 Astra | 已发布。可用性以各入口、工作区与账号为准 |
| 项目采用什么架构 | [项目技能](../../.agents/skills/orca-agent-router/SKILL.md)与[协作规则](../coordination.md#跨平台协作机制)指定 V2。两份工作区文件内容均与本机索引和 GitHub 提交 `82c8801` 的文件对象 ID 一致 | 跨平台入口由 Antigravity 协调，Orca 编排，Hermes 承担获授权的常规工作，Codex 负责复杂工程与独立技术审查。直接在 Codex 发起的会话不会自动反向派发 |
| 本机默认选择是什么 | 用户配置 `~/.codex/config.toml` 顶层 `model` 为 `gpt-6.3-astra`，`model_reasoning_effort` 为 `ultra`。未见当前仓库的 `.codex/config.toml` 覆盖，未见用户配置指定默认子代理模型 | 本轮模型清单列出 6.3 Astra，支持 medium 和 ultra。配置与清单无法证明每次调用的实际身份 |
| 子角色是否换代 | [Codex 工程侧规则](../coordination.md#agent-router-现行规则)指向 `~/.codex/skills/agent-router/references/roles.md`。该文件仍写旧 Astra 标识。`~/.codex/agents/sol_repair.toml` 单独指定 `gpt-6.1-sol / high` | 规划和高风险验收尚未完成 6.3 替换。官方[子代理配置说明](https://learn.chatgpt.com/docs/agent-configuration/subagents)区分角色文件、显式派发、默认值和父会话继承，不能由主配置推定子角色 |

V2 决定由哪个平台承担哪一类工作，Codex 内部的 A/B 评分决定由哪个工程角色接手。项目协作规则已将有日期的旧分工归入历史。本次判断依据为当前技能及有效配置。项目的 AI 服务商和产品运行时与上述开发协作设置分开。

## 2. 现行模型与建议

| 角色键 | 职责 | 当前映射 | 建议试点，尚未生效 |
|---|---|---|---|
| `planner` | 计划、标准、重大取舍 | `gpt-6-astra / medium` | `gpt-6.3-astra / medium` |
| `reviewer_high` | B 模式独立验收 | `gpt-6-astra / medium` | `gpt-6.3-astra / medium` |
| `builder_light` | A 轻量施工 | `gpt-6-luna / high` | 保持 |
| `builder_standard` | A 标准施工 | `gpt-6.1-terra / high` | 保持 |
| `builder_high` | B 模式施工 | `gpt-6.1-sol / high` | 保持 |
| `reviewer_standard` | A 模式验收，3–4 分先审计划 | `gpt-6.1-sol / high` | 保持 |
| `diagnostician` | 同类缺陷重复失败的诊断 | `gpt-6.1-sol / high` | 保持 |

本会话的模型清单包含表中所有标识及建议强度，也列出 `gpt-6.2-sol`。此次建议只变更 Astra 的版本，保留 medium，控制变量，便于判断质量、耗时和额度变化。主配置的 ultra 维持用户选择。6.2 Sol 可在另一次独立比较后再决定，暂不调整固定返修角色。未实际验证平台额度、跨平台传递或指定模型端到端执行。

## 3. 两个 CLI 入口需要区分

本机用 `Get-Command codex -All`、`codex --version` 和桌面随附的 `codex.exe --version` 分别核对。版本查询返回成功，同时报告沙箱内临时 PATH 别名创建权限警告。此次检查未启动登录和生成。

| 入口 | 实查版本 | 以 ChatGPT 登录时使用 GPT-6.3 Astra |
|---|---|---|
| PowerShell 默认命中的 npm 命令 | `0.173.0` | 低于官方要求 |
| 桌面应用随附可执行文件 | `0.177.1` | 达到官方最低版本 |

[官方帮助](https://help.openai.com/en/articles/20001275-chatgpt-work-and-codex)要求通过 ChatGPT 登录的 Codex CLI 至少为 0.177.1。[12 月 11 日变更记录](https://learn.chatgpt.com/docs/changelog)另列出 0.177.3 的内置模型目录更新。两个入口应分开核对。尚未确认 Orca 实际启动哪个程序，也未验证它采用的登录方式。终端版本不能单独证明桌面应用或 Orca 调度失败。

## 4. 可选升级步骤

**预计 0.5–1 个工作日，另行授权，独立于[产品排期](../batches/AIPM-OPT-ROADMAP-20261212.md)。** 建议只在本项目试点，待仓库恢复后实施，保留现有用户级通用技能与其他项目行为。

1. 在实际执行端确认命令路径、版本、模型和强度支持。若外部调度使用旧 CLI 且以 ChatGPT 登录，先指定已满足要求的受支持入口或单独升级该 CLI。记录原值，勿擅改全局默认。
2. 经确认后在项目现行协作规则中为这两个角色写明 Codex 派发工具、模型和推理强度，仅限本项目。沿用现有 A/B 评分、独立实例和禁止递归规则。若用户希望所有项目都升级，另行变更用户级映射并按该技能的验证说明检查。
3. 使用无业务数据的固定小样本。分别核对 A 标准计划和 B 模式技术验收，观察规划是否覆盖授权边界、审查是否能识别预置漏项。记录实际创建参数、工具返回的模型信息、实例标识、耗时及可得的用量数据。若工具不返回模型身份，明确标为未确认。
4. 施工者与签发者必须为不同实例。需要验证 Orca 时在获授权的跨平台入口另测，保存真实任务与派发标识。此次规划中一般的只读分析协作不计入换代验证。
5. 若版本不匹配、模型创建失败、审查独立性被破坏或质量明显回退，停止试点，撤回本次项目覆盖并记录结果。未经明确确认不自动降档或切换付费服务。
