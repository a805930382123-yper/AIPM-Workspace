# 会议多分场纪要 · 第一批独立验收

2026-12-02，批次整体 **PASS**。产品提交 `70b91e3`，旧数据生成版本 `171ab6f`，独立验收实例 GPT-6.2 Astra High。局部结论：用户确认的单份软删除、仅余软删分场时彻底清空本地正文均通过，首轮无返修项。第二批界面和第三批 Raw 多选登记另行验收。

## 实测

- Node v24.18.0。在系统临时目录建立独立数据根，将 `FMCG_LLM_CONFIG_FILE` 指向不存在的文件，清除进程继承的 `FMCG_LLM_*` 和 `EMBEDDING_*`。HTTP 服务监听随机回环端口。合成数据，真实模型请求 0。
- `node --import tsx --import ./tests/support/css-stub.mjs --test tests/meeting-multi-minutes.test.ts tests/meeting-minutes.test.ts tests/meeting-minutes-backup.test.ts tests/be04-meeting-split.test.ts tests/meeting-raw-m04.test.ts tests/meeting.test.ts` 共 47 项，通过 47、失败 0、跳过 0。覆盖批量文件部分成功、重复 409 和强制新增、工作副本与原文分别读取、标签、顺序、单份修订与迁移备份等。
- 独立跨版本演练使用 `git archive -o <临时归档> 171ab6f services package.json` 导出实际旧代码，通过 `node --import tsx --input-type=module` 从标准输入运行验收脚本。使用旧 MeetingStore 建立两场会议，每场导入三份带 CRLF 的有原件文本；用旧 MeetingRawBridge 各登记第三版，实际写入 RawStore。新版 MeetingStore 连续初始化两次。迁移前备份内的两份记录都与原文件逐字节相同，二次初始化后两份迁移记录字节不变。每场仍为一份纪要，当前版本 ID 指向原第三版。
- 对两场会议调用 `POST /minutes/items/:itemId/split-versions` 后，每场均得到三个版本号为 1 的条目。逐项核对六个旧版本 ID、六组旧 SHA-256；六个原下载地址均返回 200，重新计算的下载字节 SHA-256 全部匹配，两个原 Raw ID 均挂回对应版本。
- 用另一场的条目 ID 重命名返回 404。依次软删除第一场三个条目后，GET 返回零个可见条目，磁盘记录仍保留全部三个版本。使用当前 revision 调用 `DELETE /minutes?confirm=true` 返回 200，磁盘版本数组为空。重新打开 RawStore 仍可逐字读出原 Raw 正文，第二场仍有三个可见分场。定向测试还核对了清理自动迁移备份中的目标会议记录，并保留同一备份内其他会议及手工目录。

本轮验收未读取正式数据。桌面交互、合并复制及 Raw 多选随相应后续批次验收。
