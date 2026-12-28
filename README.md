# DSH 模型输入类型自动探测

[![CI](https://github.com/jimmypury/dsh-input-modalities-autodetect/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/jimmypury/dsh-input-modalities-autodetect/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@jimmypury/dsh-input-modalities-autodetect)](https://www.npmjs.com/package/@jimmypury/dsh-input-modalities-autodetect)
[![License](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)

让 DeepSeek Harness 按第三方网关的模型列表自动设置文本和图片输入。适用于网关已声明图片能力、导入到 DSH 后却只能发文本的模型。可与[思考强度自动探测](https://github.com/jimmypury/dsh-reasoning-effort-autodetect)同时使用。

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
| `/modalities refresh` | 重新查询并保存变化，适合网关更新或连接恢复后使用 |

命令由 DSH 本地处理。若显示「列表不可用」，检查地址、密钥和网络。若显示「无明确声明」，核对网关是否返回相同的完整 ID 和明确的输入字段。可以在模型选项中手动设置。

## 探测规则和边界

例如，网关为 `auto/example` 返回 `"modalities": {"input": ["text", "image", "audio", "pdf"]}` 时，插件只将该模型的 `input` 设为 `[text, image]`。DSH 当前支持这两种输入。仅有图片输出的模型不会因此开启图片输入。

- 识别 `modalities.input`、`input_modalities`、`inputModalities`、`architecture.input_modalities` 等数组和明确的 `supports_vision`、`capabilities.vision` 等布尔字段。只按完整 ID 匹配，保留对象格式目录中的别名。字段冲突、模型缺失或请求失败时保留原设置。
- 扫描显式配置 API 地址和模型列表的 OpenAI Responses、OpenAI Completions、Anthropic Messages、Google Generative AI 路由。只查列表首页。跳过继承的内置目录、独立供应商行和其他适配器。不会根据名称猜测，也不会发送推理请求或上传图片。实际能力取决于网关。
- 使用该路由的请求头和 `apiKeyEnv` 引用的凭据，拒绝重定向。建议使用 HTTPS，明文 HTTP 会明文传输凭据。请求限时 8 秒，响应上限 16 MiB。无需公共模型目录。插件只在 DSH 本地 JSON 存储记录供应商和模型 ID 的组合摘要及自动写入值。
- 仅修改模型的 `input`。已有非空配置会保留。自动值可随供应商声明更新，手动更改为其他值后由用户管理。手动值与上次自动值相同时无法区分。清空该字段后再次探测即可恢复自动管理。
- 保存的设置对同一配置下的所有会话生效。停用插件会停止扫描，已写入的输入类型仍然保留。要恢复原状，请停用后按需在模型选项中修改。

## 开发和发布

运行 `npm test` 执行离线测试，运行 `npm pack` 检查发布包。无第三方运行依赖。GitHub Actions 在推送和拉取请求时使用 Node.js 22、24、26 测试。推送与版本匹配的 `vX.Y.Z` 标签会生成 GitHub Release 和校验文件。首次 npm 发布需使用有权限的账号。为此包在 npm 绑定本仓库的 `ci.yml` 可信发布者并将仓库变量 `NPM_TRUSTED_PUBLISHING` 设为 `true` 后，后续版本可通过 OIDC 自动发布。

沿用原项目的 [MIT + NO CLAUDE (MITNC-1.0)](LICENSE) 许可，具体限制见第 2 条。
