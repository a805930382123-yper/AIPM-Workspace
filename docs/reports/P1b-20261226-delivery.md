# P1b · 首页排期与今日重点

2026-12-26 · [任务卡](../handoffs/P1b-20261226-task.md) · [独立验收](P1b-20261226-review.md) · [后续计划](../reference/workspace-v2/03-transition.md)

## 从一句话开始

打开「今日工作」，点「记一件事」，写下「整理门店访谈」，按回车。这件事就排在今天，默认全天。要安排到别的日期，先在日历中选日。时间和类型可稍后点开补上。首页原有的「快速记一条」仍用于记录资料。

![桌面首页及今日重点，使用演示数据](P1b-20261226/week-desktop.png)

| 想做的事 | 操作和结果 |
|---|---|
| 先做哪件事 | 在「今日重点」拖动左侧手柄，或用上下箭头。按 Tab 定位按钮后可用键盘操作。调整时间不会改变手排顺序，日视图另按时间浏览。 |
| 换到明天 | 拖到周历的另一天，或点开修改安排日期。移入的事项排到目标日末尾。过期未完成的事项仍保留原日期。 |
| 完成或恢复 | 勾选后从重点移出。点日历中的已完成事项，选择「恢复待办」。误建的个人安排可点「移除安排」后再确认。 |
| 安排周任务 | 展开「未排日周任务」选择「排日」。周计划没有指定日时不会自动挤到周一。已排日的周任务可「取消排日」，原任务仍在。 |
| 安排到下一周 | 周任务只可往后顺延。先核对周次和目标日期，点「确认顺延」才会修改原周任务，取消不会写入。周计划已顺延、日历写入失败时，刷新后给原任务重新选日期即可。 |
| 处理同时编辑 | 同一安排已在另一窗口更新时，核对新版本，可载入最新内容，或保留自己的修改后再保存。若提交后断网，先查看刷新结果，同一请求原样重试会复用编号。 |

[窄屏周历](P1b-20261226/week-mobile.png) · [跨周确认](P1b-20261226/carry-confirm.png) · [两个窗口同时编辑](P1b-20261226/conflict.png)

## 统计和数据边界

- 「今日未完」统计今天已排日且未完成的个人安排与可见周任务。「其中会议」包含在该数字内。会议类型只标记日历安排，不会新增会议纪要。原来的跟进提醒与行动清单仍可查看，提醒数量不再叠加到个人排期。
- 「本周完成」按上海时间、周一至周日的实际完成记录统计个人安排和可见周任务。计划在其他日期、本周才做完的也算。撤销完成后重算。周任务只有状态、缺少可核对时间时不计入。
- 周任务完成和恢复会同步改变原周计划。排日只保存任务引用和日期。拆分父项、放弃项及已迁移到别周的旧排日退出当前安排。资料暂不可见时隐藏相应任务。周计划读取失败时合计只含个人项。
- 升级无需预先转换旧库。首次查看不创建日历文件。个人记录存于数据根的 `state/planner/calendar.json`，随原备份一起导出。备份恢复应使用新空目录，注意切换后的新增记录。GitHub 只同步代码与工程文档，不包含本地日历、原始资料、密钥或配置。
- 本批完成单日安排，支持改到其他日。企微导入与新版个人周报留在 P1c，未启动。未增加重复系列、主动提醒调度、后台大模型调用或 AI 工作空间。未切换常驻实例。

## 施工记录

D 盘主线基线 `7ae867fb382cd3eb5e0a7e8f8e1624dc346fe13f`。本批按 5 分 B 档分工，由 Codex 主协调确定接口和集成验证，三个独立的 `gpt-6.2-sol` high 实例施工。定向套件相互重叠。

| 实例 | 实现及自测 |
|---|---|
| `p1b_store` | 排期存储、日期投影、读写接口及恢复扫描。返修后含周任务、恢复与文件访问测试 37/37。 |
| `p1b_week` | 周计划读取权限、完成与顺延、备份兼容。周任务与既有周计划用例 20/20，搜索权限回归 1/1。 |
| `p1b_ui` | 首页录入、日期和手排交互、冲突反馈、窄屏和键盘。首轮界面回归 30/30，返修后集中复测 21/21。 |

```sh
node --import tsx --import ./tests/support/css-stub.mjs --test tests/p1b-planner-api.test.ts tests/p1b-planner-store.test.ts tests/p1b-week-adapter.test.ts tests/p1b-week-integration.test.ts tests/p1b-week-visibility.test.ts tests/p1b-backup.test.ts tests/pb02-store.test.ts tests/pa01-recovery.test.ts tests/pa01-sol-recovery.test.ts tests/kb02-job-file-access.test.ts
node --import tsx --test tests/p1b-week-adapter.test.ts tests/p1b-week-visibility.test.ts tests/p1b-week-integration.test.ts tests/p1b-backup.test.ts tests/pb02-store.test.ts tests/pb02-backup.test.ts
node --import tsx --test --test-name-pattern 'SEARCH01 separates verified meeting restrictions' tests/search01-quicksearch-http.test.ts
node --import tsx --import ./tests/support/css-stub.mjs --test tests/p1b-ui.test.tsx tests/p1a-home-calendar.test.tsx tests/home01-today-ui.test.tsx
```

完整检查和独立复验命令见[验收报告](P1b-20261226-review.md)。
