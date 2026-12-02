# Attachment Manager — 来源与并入说明

本模块把三个 MIT 许可的 Obsidian 附件/元数据插件合并成一套统一逻辑：

| 上游插件 | 版本 | 作者 | 仓库 |
| --- | --- | --- | --- |
| Attachments Library | 1.0.3 | José Compadre Junior | https://github.com/compadrejunior/attachments-library |
| Binary File Manager | 0.3.3 | qawatake | https://github.com/qawatake/obsidian-binary-file-manager-plugin |
| PixNote（obsidian-image-context） | 1.3.3 | Sofiabytes | https://github.com/Sofiabytes/obsidian-image-context |

三者均为 MIT 许可；完整许可证文本见 `LICENSES/`。合并后的逻辑与设置页为本仓重写，
未直接复制上游 UI；`pdf-lib`（MIT）与 `exifreader`（MPL-2.0）作为依赖打包。

## 合并后的统一约定

- 位置二选一：`alongside` 写在原文件同目录；`folder` 统一放专门目录，可镜像子目录。
- 笔记文件名默认 `{{FULLNAME}}`，即完整原文件名 + `.md`（`Papers/foo.pdf` → `foo.pdf.md`）。
- 自动创建只响应运行期新建的二进制；启动时已存在的文件不会自动回填，改用「回填附件元数据笔记」命令。
- 删除原文件时把对应笔记移入 Obsidian 回收站；重命名时同时更新 `attachment` / `resource` / `_filePath` 并移动笔记。
- 同一文件名在不同目录冲突时，后创建的笔记自动加 `-1`、`-2` 后缀，frontmatter 的 `_filePath` 保留真实指向。
- 导入图片/PDF 时保留 PixNote 的标签、来源、描述、EXIF 开关，并可在本次导入临时选择笔记位置。

## 适配说明

- 上游 `attachments-library` 的 PDF 元数据、`pixnote` 的 EXIF 读取分别换成 `pdf-lib` 与 `exifreader`；
 `date-fns` 未保留，日期格式化使用宿主已有的 `moment`。
- 三个插件不要与合并版同时启用；合并版当前没有自动读取三份旧 `data.json` 的迁移逻辑，
  升级后需要在「Attachment Manager」设置页重新确认一次位置与开关。
