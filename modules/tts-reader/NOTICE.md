# TTS Reader 模块说明

本模块把以下 Obsidian 插件的常用能力合并为一个“朗读中心”：

- **Edge TTS**（travisvn/obsidian-edge-tts，AGPL-3.0）：交互与功能参考；本模块未复制其源码。
- **Apkcore TTS**（apkcore/apkcore-tts-plugin，0BSD）：Edge TTS 的 WebSocket 协议参数、Sec-MS-GEC 签名与音频帧解析参考其实现，相关思路已在本模块的 `src/edge.ts` 中重写并保留说明。
- **Text to Speech**（joethei/obsidian-tts，GPL-3.0）：系统语音与 Markdown 清洗的使用方式参考；本模块为独立实现，未复制其源码。
- **Voice Notes**（jhm531/obsidian-voice-notes，MIT）：AI 概括后朗读的交互与摘要清洗思路参考；本模块为独立实现。
- **msedge-tts**（MIT，2.1.1）：Sec-MS-GEC v2 签名的 CS64 校验和算法参考其 `SecMsGec.ts`；本模块在 `src/edge.ts` 中重写，未引入该包作为运行时依赖。

如果后续需要直接搬运上述项目的代码，请同时保留对应 LICENSE 与版权声明，并确认与主插件的许可证兼容。