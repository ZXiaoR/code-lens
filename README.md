# Code Lens

在浏览器里阅读本地代码仓库。左侧展示完整源码，右侧按需调用 Ollama 生成文件导览、段落解释与追问回答；仅浏览、搜索和跳转无需启动模型。

![Code Lens 阅读器中，右侧边注与左侧高亮的源码行联动](docs/preview-reader.png)

## 快速开始

环境需安装 **Node.js 22+**。如需 AI 解读，按[模型指南](docs/guide.md#1-本地模型安装)准备本地 Ollama（默认模型 `qwen3:14b`）。

```bash
git clone https://github.com/ZXiaoR/code-lens.git
cd code-lens
npm ci && npm --prefix web ci
npm run build
npm link
code-lens /path/to/your-repo
```

浏览器打开终端打印的地址（默认 `http://127.0.0.1:4173`）。在目标仓库目录下也可直接运行 `code-lens`。

## 怎么读

![Code Lens 项目概览与侧栏符号搜索结果](docs/preview-search.png)

- 在侧栏搜索文件路径或符号名，点击结果直达文件或定义行。
- 打开文件后，点「文件导览」看职责与主流程；或点右侧卡片「精读此段」，生成后可点「+ 追问」。
- 「全文精读」会分批保存进度，中途暂停后可随时继续。
- 按 `/` 搜索文件内容（输入 `@` 查找当前文件符号），按 `F` 折叠代码，按 `N` 显隐边注。

数据保存在本机 `~/.code-lens-cache/`，不向目标仓库写入文件。点击顶部 **Token 数字 → 清除项目缓存**，可删除当前项目的分析缓存和全部用量记录（顶部仍会显示其他项目今天的用量）。

[使用指南](docs/guide.md) · [本地开发](docs/guide.md#4-命令与配置) · [MIT License](LICENSE)
