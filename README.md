# DSH 模型输入类型自动探测

[![CI](https://github.com/jimmypury/dsh-input-modalities-autodetect/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/jimmypury/dsh-input-modalities-autodetect/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@jimmypury/dsh-input-modalities-autodetect)](https://www.npmjs.com/package/@jimmypury/dsh-input-modalities-autodetect)
[![License](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)

为 DeepSeek Harness 自动补全第三方模型的文本和图片输入类型。优先使用网关声明，缺失时依次查询 [models.dev](https://models.dev/) 和 DSH 内置的 pi-ai 模型目录。可与[思考强度自动探测](https://github.com/jimmypury/dsh-reasoning-effort-autodetect)同时使用。

## 安装和验证

适配 DSH `0.3.0-rc.4` 的 `llm-pi-ai`。在「插件 → 添加插件」输入 `@jimmypury/dsh-input-modalities-autodetect`，或通过 Web 配置的命令行安装。

```sh
dsh plugin --profile web add @jimmypury/dsh-input-modalities-autodetect
```

也可以从 [GitHub Releases](https://github.com/jimmypury/dsh-input-modalities-autodetect/releases/latest) 下载压缩包和 SHA256SUMS，运行 `sha256sum -c SHA256SUMS` 后解压，在插件管理器选择其中的 `package` 目录。两种方式只需启用一份。

1. 启用后会扫描已保存的模型。新增模型时请先在「设置 → 模型」保存供应商、API 地址、协议和模型列表。扫描在保存后运行，获取列表时的草稿不会即时变化。
2. 在聊天框发送 `/modalities` 查看结果。首次扫描每个供应商可能需要几秒钟。要定位某个模型，可发送 `/modalities find astra`，将 `astra` 替换成自己的模型 ID 片段。
3. 重新打开「设置 → 模型」，展开该模型的「模型选项」，检查「输入类型」中的「文本」和「图片」。需要测试时，可在新对话中附一张不含敏感信息的小图。

## 查看结果

| 命令 | 用途 |
| --- | --- |
| `/modalities` | 查看最近一次扫描的统计和前 10 条记录，尚无结果时执行扫描 |
| `/modalities 2` | 查看第二页 |
| `/modalities find astra` | 按供应商或模型 ID 搜索，显示前 10 条 |
| `/modalities refresh` | 清空两个目录的缓存，按需重新查询并保存变化 |

命令由 DSH 本地处理。每行会标明自动值的来源或手动设置状态。例如 `gateway/openai/example · 文本 + 图片 · models.dev · 已更新` 表示本次根据公共目录写入。目录记录描述的是模型能力，具体网关可能限制图片转发。若实际请求报错，可在模型选项中手动取消「图片」。若显示「列表不可用」，检查地址、密钥和网络。

## 输入类型的来源

1. **手动设置**始终优先。供应商声明了仅文本时，目录无法将它改成支持图片。
2. **供应商**按完整模型 ID 匹配。相互冲突或只包含不支持类型的输入声明会阻止回退。1.0 版写入的自动值也按供应商声明处理。供应商暂时不可用或缺少记录时，保留已有供应商结果。
3. **models.dev** 在供应商未提供输入信息、未列出模型或请求失败且没有历史供应商值时按需查询。公共目录不可用时保留已有的 models.dev 结果。
4. **pi-ai** 在公共目录未命中或不可用时，查询 DSH 随附的本地模型目录。仅传内置提供商 ID，不访问这些提供商的网络端点。均无匹配时保留原配置。

两个目录先匹配供应商和完整 ID，再检查其他提供商的完整 ID。找不到完整 ID 时，允许去掉一层网关前缀，例如将 `auto/example` 与 `example` 对照。若前缀是目录中的提供商，优先采用该提供商的记录。其他跨提供商匹配要求输入类型一致。不会按显示名或相似字符串匹配，也不会去掉版本后缀。

## 探测规则和边界

例如，网关为 `auto/example` 返回 `"modalities": {"input": ["text", "image", "audio", "pdf"]}` 时，插件只将该模型的 `input` 设为 `[text, image]`。DSH 当前支持这两种输入。仅有图片输出的模型不会因此开启图片输入。

- 识别 `modalities.input`、`input_modalities`、`inputModalities`、`architecture.input_modalities` 等数组和明确的 `supports_vision`、`capabilities.vision` 等布尔字段。保留对象格式目录中的别名。
- 扫描显式配置 API 地址和模型列表的 OpenAI Responses、OpenAI Completions、Anthropic Messages、Google Generative AI 路由。只查列表首页。跳过继承的内置目录、独立供应商行和其他适配器。不会根据名称猜测，也不会发送推理请求或上传图片。实际能力取决于网关。
- 网关请求使用该路由的请求头和 `apiKeyEnv` 引用的凭据，建议使用 HTTPS。公共目录请求只下载 `https://models.dev/api.json`，不附带网关请求头、密钥、网关地址或模型 ID。所有匹配均在本地完成。请求限时 8 秒，拒绝重定向，网关和公共目录响应上限分别为 16 MiB、32 MiB。
- 两个目录在内存中缓存一小时。公共目录请求失败后一分钟内避免重复请求。插件只在 DSH 本地 JSON 存储记录供应商和模型 ID 的组合摘要、自动写入值及来源。
- 仅修改模型的 `input`。已有非空配置会保留。自动值可随供应商声明更新，手动更改为其他值后由用户管理。手动值与上次自动值相同时无法区分。清空该字段后再次探测即可恢复自动管理。
- 保存的设置对同一配置下的所有会话生效。停用插件会停止扫描，已写入的输入类型仍然保留。要恢复原状，请停用后按需在模型选项中修改。

## 开发和发布

运行 `npm test` 执行离线测试，运行 `npm pack` 检查发布包。无第三方运行依赖。GitHub Actions 在推送和拉取请求时使用 Node.js 22、24、26 测试。推送与版本匹配的 `vX.Y.Z` 标签会生成 GitHub Release 和校验文件。首次 npm 发布需使用有权限的账号。为此包在 npm 绑定本仓库的 `ci.yml` 可信发布者并将仓库变量 `NPM_TRUSTED_PUBLISHING` 设为 `true` 后，后续版本可通过 OIDC 自动发布。

沿用原项目的 [MIT + NO CLAUDE (MITNC-1.0)](LICENSE) 许可，具体限制见第 2 条。
