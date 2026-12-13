# Better Manager 模块说明

本模块的**功能目标**参考 Better Plugins Manager（上游仓库 `obsidian-forged/better-manager`，MIT）：
外部社区插件的分组、标签、备注、自定义显示名、搜索筛选和批量启停。

实现方式不同：本目录是在 `obsidian-my-obsidian` 单插件架构内重新实现的模块，
**没有复制上游源码**。原因是上游把插件配置、延迟启动和配置文件保护直接绑在
`<plugin-dir>/data.json` 上；作为同 id 单插件模块加载时会改写宿主 data.json。
本模块只调用 Obsidian 暴露的插件启停入口；启停结果由 Obsidian 自己持久化，
本模块不读写外部插件自己的 `data.json`。分组、标签、备注和别名保存在本插件
自己的 `better-manager` 数据片里。

如果需要上游的延迟启动等高级行为，可继续安装原版 Better Plugins Manager；
两者的记录结构不互通。
