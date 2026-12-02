# Attachment Manager

把三个附件/元数据插件合并成一套 Obsidian 侧车笔记逻辑：

- Attachments Library：监控附件目录，生成/删除/回填侧车笔记；
- Binary File Manager：二进制检测、模板命名、未链接扫描；
- PixNote：图片/PDF 导入、标签/来源/描述、EXIF。

## 位置与命名

设置页「元数据笔记放哪里」二选一：

| 模式 | 示例 |
| --- | --- |
| 原文件旁边 | `Attachments/Papers/foo.pdf` → `Attachments/Papers/foo.pdf.md` |
| 专门文件夹 | `Attachments/Papers/foo.pdf` → `Attachments Library/Papers/foo.pdf.md`（可关闭子目录镜像） |

默认 `sidecarNameFormat = {{FULLNAME}}`，即 **完整原文件名 + `.md`**。可改成 `{{NAME}}`
（去掉扩展名）、`{{CDATE:YYYY-MM-DD}}-{{NAME}}` 等。

## 命令

- 导入图片 / PDF 并生成元数据笔记
- 回填附件元数据笔记
- 为当前文件创建元数据笔记
- 为未链接的二进制文件创建笔记
- 重建附件索引 Base 文件（可选）

自动创建只处理运行期新出现的二进制；启动时已存在的附件不会自动回填。
