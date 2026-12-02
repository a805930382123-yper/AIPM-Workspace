# 会议纪要重构独立验收

2026-12-02。验收产品提交 `bc747217818d0268500557dca3669848361d53da`，施工已停写。验收 Agent 未修改产品代码。

## 结论

- **本轮缺陷修复通过**：历史抽屉 Escape 关闭后焦点落在 body 的问题已关闭；最终真实 Edge 两种尺寸均严格断言焦点返回「此份纪要更多操作」summary。
- **已确定范围通过**：新增/替换语义隔离、阅读态清理、Tab 与弹窗交互、历史懒加载/拆分、原件保留、Raw、权限及备份回归通过。
- **整体签发 PASS**：用户已明确保留现有删除规则：软删后旧下载 URL 返回 404，磁盘保留原件，已登记 Raw 独立保留；彻底清空时移除本地原件。实测符合该规则，全部必选范围通过，无剩余验收阻塞。

## 真实浏览器证据

Node 24.22.3、Edge 158.0.4370.45；1440×900 与 390×844。随机回环端口、独立系统临时数据目录，清除继承的模型及向量环境变量，模型配置指向不存在的文件，浏览器阻断外网。

两个尺寸均验证：同文件连续新增得到两份独立纪要；阅读态纪要模块无常驻文件输入、模式单选或粘贴框；新增弹窗 Escape 回到触发按钮；Tab 箭头切换；重命名回车提交；替换保留标签、另一份全部字段及可见版本数；删除取消不发送 DELETE，确认删除回到前一项；页面没有横向溢出或运行异常。

旧链通过兼容版本接口构造两版：打开抽屉前历史 GET 为 0，首次打开为 1；抽屉 Escape 返回可见 summary；拆分并刷新得到两个单版本 Tab；拆分前后原下载正文与 Raw 响应完全一致。软删后旧下载返回 404，但从会议记录读取的原文件 base64 解码字节与删除前下载完全一致，Raw HTTP 响应亦完全不变。

原件及 Raw 存量保护还由实际定向回归覆盖：替换后的归档原件下载、待结算合并 Raw 收据恢复、原版本来源及新版本无可见历史增长。

## 权限与备份

独立运行定向测试 **65/65 通过，失败 0、跳过 0**。包括授权检查先于文件解析、未授权会议 Raw 登记拒绝、Restricted 策略、Raw 失败恢复与幂等、替换归档后的备份恢复、新旧备份兼容、损坏 base64 拒绝，以及删除最后一份的空态和回焦组件断言。这里的权限与备份为真实服务/存储测试，不冒充浏览器操作。

## 删除与清空确认（2026-12-03）

用户确认后补跑删除、清空和 Raw 回归 **21/21 通过**。覆盖清空后 imports 与当前版本指针清空、旧请求不能恢复已删除内容、软删数据仍须清空才可撤销本地授权、清空仅移除目标会议的迁移备份而保留其他会议及手工备份、已登记 Raw 链接与独立 Raw 保留。结合此前双尺寸软删原文件逐字节核对及下载 404 证据，删除生命周期符合最终约定。

实际命令：`node --import tsx --import ./tests/support/css-stub.mjs --test tests/meeting-multi-minutes.test.ts tests/meeting-minutes.test.ts tests/meeting-raw-m04.test.ts`，Node 24.22.3，21/21、失败 0、跳过 0，约 2.1 秒。首次沙箱执行因回环连接 EACCES 受阻，升级执行后通过。复核时 HEAD 为 `46e230affd1c9c16239342e737f9aa0dc1dc5c7a`，相对产品提交 `bc74721` 仅报告与状态文档有变化，产品版本不变。

## 实际命令与版本

- `node node_modules/typescript/bin/tsc -b`：调试阶段通过；最终类型检查证据由主 Agent 汇总。
- `node node_modules/vite/bin/vite.js build`：冻结后通过，生成 `index-D2WHGCkg.js`；保留既有大包提示。沙箱内首次 realpath EPERM，升级执行后完成。
- `node .scratch/meeting-refactor-review/review.mjs`：冻结后双尺寸退出码 0。脚本 SHA-256 `e0ff2c7ccd3ffa6403da8a9db484a2c5cdc9d96725ce6285964be09f0eeb6bc1`。
- `node --import tsx --import ./tests/support/css-stub.mjs --test tests/meeting-multi-raw.test.ts tests/meeting-multi-minutes.test.ts tests/meeting-minutes-backup.test.ts tests/meeting-raw-m04.test.ts tests/meeting-multi-minutes-ui.test.tsx tests/meeting-raw-ui-m04.test.tsx tests/meeting-integration-m05.test.tsx tests/meeting-minutes.test.ts tests/meeting.test.ts tests/meeting-ui.test.tsx tests/be04-meeting-split.test.ts tests/meeting-minutes-state.test.ts`：65/65，约 5.9 秒。

最终测试后核对 HEAD 为上述提交，产品无未提交差异。临时脚本与截图不提交。可选存量排查 CLI 未纳入本次必选验收范围。

## 工程验证与兼容入口

主 Agent 在 Node 24.22.3 下隔离执行 `node --import tsx --import ./tests/support/css-stub.mjs --test --test-concurrency=4 tests/*.test.ts tests/*.test.tsx`。施工中的一次回归有 1 个 PDF 检查点用例失败；最终产品全量 1,298/1,298 通过，跳过 0。

旧导入、items 及追加修订接口继续供已有调用方使用；显式 legacy 查询保留旧读模型。旧下载及 Raw 来源需要长期保留。其余兼容入口可在既有调用方完成迁移并通过旧备份恢复验证后单独评估移除。

## 产品与测试文件

- `app/MeetingMinuteImport.tsx`
- `app/MeetingMinutes.tsx`
- `app/api/client.ts`
- `app/api/meeting.ts`
- `app/components/useDialogFocus.ts`
- `app/meeting.css`
- `app/meetingMinutesState.ts`
- `server/meeting-api.ts`
- `services/meeting/meeting-minutes.ts`
- `services/meeting/meeting-raw-links.ts`
- `services/meeting/meeting-validators.ts`
- `services/meeting/types.ts`
- `tests/meeting-minutes-state.test.ts`
- `tests/meeting-multi-minutes-ui.test.tsx`
- `tests/meeting-multi-minutes.test.ts`
- `tests/meeting-multi-raw.test.ts`
- `tests/meetui01-ui.test.tsx`
- `tests/support/meeting-minutes-fixture.ts`
- `tests/uifix04-ui.test.tsx`
