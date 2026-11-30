export const zh = {
  attachmentCollector: {
    confirm: {
      part1: '是否要递归收集文件夹中所有笔记的附件？',
      part2: '此操作无法撤销。'
    },
    progressBar: {
      message: '正在收集附件 {{iterationString}} - \'{{noteFilePath}}\'。',
      title: '正在收集附件...'
    }
  },
  buttons: {
    copy: '复制',
    move: '移动',
    previewAttachmentFile: '预览附件文件',
    skip: '跳过'
  },
  collectAttachmentUsedByMultipleNotesModal: {
    content: {
      part1: '附件',
      part2: '被多个笔记引用。'
    },
    heading: '正在收集被多个笔记使用的附件',
    noPriorityWinnerReason: {
      EmptyList: '未移动，因为 {{settingName}} 设置为空，没有依据判断这些笔记中哪一个拥有它。',
      NoMatch: '未移动，因为这些笔记均不匹配 {{settingName}} 设置中的任何条目。',
      Tie: '未移动，因为这些笔记中有多个与 {{settingName}} 设置匹配程度相同，无法确定唯一的所有者。'
    },
    shouldUseSameActionForOtherProblematicAttachmentsToggle: '是否对其他有问题的附件使用相同操作'
  },
  commands: {
    collectAttachmentsCurrentFolder: '收集当前文件夹中的附件',
    collectAttachmentsCurrentNote: '收集当前笔记中的附件',
    collectAttachmentsEntireVault: '收集整个库中的附件',
    convertLinksToRelative: '将链接转为相对链接'
  },
  menuItems: {
    collectAttachmentsInFile: '在文件中收集附件',
    collectAttachmentsInFiles: '在多个文件中收集附件',
    convertLinksToRelative: '将链接转为相对链接',
    convertLinksToRelativeInFiles: '将多个文件中的链接转为相对链接'
  },
  notice: {
    collectingAttachments: '正在为 \'{{noteFilePath}}\' 收集附件',
    collectingAttachmentsCancelled: '附件收集已取消。详情请查看控制台。',
    convertedLinksToRelative: '已将 \'{{noteFilePath}}\' 中的链接转为相对链接。',
    convertLinksToRelativeFailed: '无法转换 \'{{noteFilePath}}\' 中的链接。详情请查看控制台。',
    generatedAttachmentFileNameIsInvalid: {
      part1: '生成的附件文件名 \'{{path}}\' 无效。\n{{validationMessage}}\n请检查',
      part2: '设置。'
    },
    notePathIsIgnored: '笔记路径已被忽略'
  },
  obsidianDevUtils: {
    buttons: {
      cancel: '取消',
      ok: '确定'
    },
    dataview: {
      itemsPerPage: '每页项数:',
      jumpToPage: '跳转至页数:'
    },
    notices: {
      attachmentIsStillUsed: '附件 {{attachmentPath}} 仍然被其他笔记使用。它不会被删除。',
      unhandledError: '未处理的错误发生。请检查控制台以获取更多信息。'
    }
  },
  pluginSettings: {
    attachmentRenameMode: {
      all: {
        description: '所有文件都会被重命名。',
        displayText: '全部'
      },
      none: {
        description: '文件名保持不变。',
        displayText: '无'
      },
      onlyPastedImages: {
        description: '仅对粘贴的图片进行重命名。仅当 PNG 图像内容直接从剪贴板粘贴时适用。通常用于粘贴屏幕截图。',
        displayText: '仅粘贴的图片'
      }
    },
    collectAttachmentUsedByMultipleNotesMode: {
      cancel: {
        description: '取消附件收集。',
        displayText: '取消'
      },
      copy: {
        description: '将附件复制到新位置。',
        displayText: '复制'
      },
      move: {
        description: '将附件移动到新位置。',
        displayText: '移动'
      },
      prompt: {
        description: '提示用户选择操作。',
        displayText: '提示'
      },
      skip: {
        description: '跳过附件并继续下一个。',
        displayText: '跳过'
      }
    },
    defaultImageSizeDimension: {
      height: '高度',
      width: '宽度'
    }
  },
  pluginSettingsManager: {
    customToken: {
      codeComment: '// 自定义令牌已被注释掉，因为它们需要更新为插件 9.0.0 版本引入的新格式。\n// 更多信息请参考文档 (https://github.com/mnaoumov/obsidian-custom-attachment-location?tab=readme-ov-file#custom-tokens)。',
      deprecated: {
        part1: '在插件 9.0.0 版本中，自定义令牌注册格式已更改。请相应更新你的令牌。参考',
        part2: '文档',
        part3: '了解更多信息'
      }
    },
    legacyRenameAttachmentsToLowerCase: {
      part1: '在插件 9.0.0 版本中，',
      part2: '设置已弃用。请使用',
      part3: '格式代替。参见',
      part4: '文档',
      part5: '了解更多信息'
    },
    markdownUrlFormat: {
      deprecated: {
        part1: '你可能为',
        part2: '格式设置了错误的值。请参考',
        part3: '文档',
        part4: '了解更多信息',
        part5: '此消息不会再次显示。'
      }
    },
    specialCharacters: {
      part1: '在插件版本 9.16.0 中，',
      part2: '默认设置值已更改。您的设置值已更新为新的默认值。'
    },
    validation: {
      defaultImageSizeMustBePercentageOrPixels: '默认图像大小必须为像素或百分比',
      invalidCustomTokensCode: '无效的自定义令牌代码',
      invalidRegularExpression: '无效的正则表达式 {{regExp}}',
      specialCharactersMustNotContainSlash: '特殊字符不能包含 /',
      specialCharactersReplacementMustNotContainInvalidFileNamePathCharacters: '特殊字符替换不能包含无效的文件名路径字符。'
    }
  },
  pluginSettingsTab: {
    attachmentLinks: {
      addFolderButton: '添加文件夹',
      addFolderDescription: '文件夹路径相对于库根目录。规则作用于该文件夹及其所有子文件夹。',
      addFolderName: '添加相对链接文件夹',
      description: '以下文件夹中的笔记，链接附件时使用相对于笔记的路径（例如 ../assets/file.png），不再遵循 Obsidian 的全局“新链接格式”。规则同样作用于子文件夹；其他笔记保持全局格式。只影响附件链接，不影响笔记之间的链接。自定义 URL 格式仍然优先。',
      empty: '还没有设置相对链接文件夹。所有笔记都遵循 Obsidian 的新链接格式。',
      folderDescription: '不区分大小写。留空时该行暂不生效，便于编辑。',
      folderName: '文件夹 {{index}}',
      folderPathPlaceholder: '文件夹/子文件夹',
      removeFolderTooltip: '删除这个文件夹',
      saveFailed: '无法保存相对链接文件夹，请检查文件夹内容。'
    },
    groups: {
      attachmentLinks: '附件链接',
      folderAttachmentRules: '按文件夹存放附件'
    },
    pages: {
      attachmentLinks: {
        description: '指定文件夹中的笔记，链接附件时使用相对位置。'
      },
      folderAttachmentRules: {
        description: '为不同文件夹里的笔记指定不同的附件存放位置。'
      }
    },
    attachmentRenameMode: {
      description: {
        part1: '当附加文件时：'
      },
      name: '附件重命名模式'
    },
    collectAttachmentUsedByMultipleNotesMode: {
      description: {
        part1: '当收集的附件被多个笔记使用时：'
      },
      name: '收集被多个笔记使用的附件模式'
    },
    collectedAttachmentFileName: {
      description: {
        part1: '查看可用',
        part2: '令牌'
      },
      name: '收集的附件文件名'
    },
    customTokens: {
      description: {
        part1: '要使用的自定义令牌。',
        part2: '参见',
        part3: '文档',
        part4: '了解更多信息。',
        part5: '⚠️ 自定义令牌可以是任意 JavaScript 代码。如果编写不当，可能会导致数据丢失。风险自担。'
      },
      name: '自定义令牌'
    },
    defaultImageSize: {
      description: {
        part1: '默认图像大小。',
        part2: '可以用像素指定',
        part3: '或者是图像完整尺寸的百分比',
        part4: '保留为空以使用原始图像大小。'
      },
      name: '默认图像大小'
    },
    downloadNetworkImages: {
      description: '收集附件时，自动下载 Markdown 中引用的网络图片并保存到本地。',
      name: '下载网络图片'
    },
    duplicateNameSeparator: {
      description: {
        part1: '当你粘贴/拖拽一个与现有文件同名的文件时，此分隔符会添加到文件名中。',
        part2: '例如，当你拖拽文件',
        part3: '时，它会被重命名为',
        part4: '，依此类推，直到获得第一个可用名称。'
      },
      name: '重复文件名分隔符'
    },
    excludePathsFromAttachmentCollecting: {
      description: {
        part1: '当执行',
        part2: '收集附件',
        part3: '命令时，排除以下路径中的附件。',
        part4: '每行输入一个路径。',
        part6: '如果设置为空，则不会排除任何路径。'
      },
      name: '从附件收集中排除路径'
    },
    generatedAttachmentFileName: {
      description: {
        part1: '查看可用',
        part2: '令牌'
      },
      name: '生成的附件文件名'
    },
    folderAttachmentRules: {
      addRuleButton: '添加规则',
      addRuleDescription: '文件夹路径相对于库根目录。规则作用于该文件夹及其所有子文件夹；匹配到的文件夹路径越长，优先级越高。',
      addRuleName: '添加文件夹规则',
      description: '不同文件夹里的笔记可以使用不同的附件存放位置。匹配到的规则会覆盖全局位置、Obsidian 自己的附件文件夹，以及下方的收集附件专用目录；只有没有规则命中时，才使用收集附件专用目录。',
      empty: '还没有文件夹规则。所有笔记都使用上方的全局位置。',
      folderPathPlaceholder: '文件夹/子文件夹',
      removeRuleTooltip: '删除这条规则',
      ruleDescription: '模板支持与全局位置相同的令牌，并相对于笔记所在文件夹解析。文件夹留空时规则暂不生效，便于编辑。',
      ruleName: '规则 {{index}}',
      saveFailed: '无法保存文件夹规则，请检查文件夹和模板内容。',
      templatePlaceholder: './assets/{{noteFileName}}'
    },
    jpegQuality: {
      description: '质量越低，压缩率越高。',
      name: 'JPEG 质量'
    },
    locationForNewAttachments: {
      description: {
        part1: '以',
        part2: '开头使用相对路径。',
        part3: '查看可用',
        part4: '令牌',
        part5: '像',
        part6: '这样的点文件夹不推荐使用，因为 Obsidian 不会跟踪它们。你可能需要使用',
        part7: '插件来管理它们。'
      },
      name: '新附件位置'
    },
    markdownUrlFormat: {
      description: {
        part1: '插入到 Markdown 中的 URL 格式。',
        part2: '查看可用',
        part3: '令牌',
        part4: '留空以使用默认格式。'
      },
      name: 'Markdown URL 格式'
    },
    networkImageDownloadTimeoutInSeconds: {
      description: '下载每张网络图片的超时时间（秒）。',
      name: '网络图片下载超时时间（秒）'
    },
    renameAttachmentsCreatedByOtherPluginsMode: {
      description: {
        part1: '是否将附件文件夹和文件名设置应用于其他插件创建的附件。',
        part2: '有些插件不询问 Obsidian 附件应放在何处，直接以自己的命名把附件写入库中。启用此项后，这类文件一出现就会被移动并重命名。',
        part3: '仅处理在打开笔记时创建的文件，绝不触碰来自同步或库导入的文件。'
      },
      name: '重命名其他插件创建的附件'
    },
    renameAttachmentsToLowerCase: '将附件重命名为小写',
    renamedAttachmentFileName: {
      description: {
        part1: '查看可用',
        part2: '令牌'
      },
      name: '重命名的附件文件名'
    },
    resetToSampleCustomTokens: {
      message: '确定要将自定义令牌重置为示例自定义令牌吗？你的更改将会丢失。',
      title: '重置为示例自定义令牌'
    },
    shouldConvertPastedImagesToJpeg: {
      description: '是否将粘贴的图片转换为 JPEG。仅当 PNG 图像内容直接从剪贴板粘贴时适用。通常用于粘贴屏幕截图。',
      name: '是否将粘贴的图片转换为 JPEG'
    },
    shouldRenameCollectedAttachments: {
      description: {
        part1: '如果启用，通过',
        part2: '收集附件',
        part3: '命令处理的附件将根据',
        part4: '设置重命名。'
      },
      name: '是否重命名收集的附件'
    },
    specialCharacters: {
      description: {
        part1: '要替换或删除的附件文件夹和文件名中的特殊字符。',
        part2: '留空以保留特殊字符。'
      },
      name: '特殊字符'
    },
    specialCharactersReplacement: {
      description: {
        part1: '附件文件夹和文件名中用于替换特殊字符的字符串。',
        part2: '留空以删除特殊字符。'
      },
      name: '特殊字符替换'
    },
    timeoutInSeconds: {
      description: {
        part1: '所有操作的超时时间（秒）。',
        part2: '如果',
        part3: '已设置，则禁用操作执行超时。'
      },
      name: '超时时间（秒）'
    }
  },
  promptWithPreviewModal: {
    fileNameTitle: '重命名附件文件',
    folderTitle: '选择附件文件夹',
    previewModal: {
      title: '预览附件文件 \'{{fullFileName}}\''
    },
    title: '为提示令牌提供一个值'
  },
  regularExpression: '/正则表达式/'
};
