# Code Lens 使用与模型指南

[返回 README](../README.md)

---

## 1. 本地模型安装

作者本机使用 **Ollama + `qwen3:14b`**，也是项目默认组合。当前仅支持 Ollama 接口；其他具备对话及 JSON Schema 输出能力的模型可切换使用，但兼容性和解释质量尚未统一验证。自动化测试使用模拟模型，不代表真实模型效果评测。

### 安装与拉取模型（macOS Homebrew）

```bash
brew install ollama
ollama serve          # 启动本地 Ollama 服务
```

服务启动后，另开一个终端执行：

```bash
ollama pull qwen3:14b # 拉取默认模型
ollama list           # 查看已安装模型
```

普通模式运行 `code-lens` 时，若本机 Ollama 未运行会尝试自动启动，并在 `Ctrl+C` 退出时仅停止由本次命令启动的进程；`code-lens dev` 模式需单独运行 `ollama serve`。

---

## 2. 阅读与生成操作

打开源码文件后，右侧直接展示基于语法树切分的段落骨架，所有模型请求均手动触发：

- **全局路线**：在仓库首页查看静态模块统计，点击「生成全局路线」生成架构图与阅读路线。
- **文件导览**：基于文件结构目录与代表实现生成职责说明与主流程，并列出参考源码位置。
- **精读此段**：仅对当前选中段落生成解释；已完成段落可点击卡片右上角 `↻` 单独重新生成。
- **全文精读 / 继续精读**：依次生成未读段落并跳过已有缓存。点击「暂停」可中止当前请求并释放队列，已完成批次保留在缓存中。所有段落均完成后会自动汇总生成全文概览。
- **文件刷新（`↻`）**：无已读段落时重新生成文件导览；存在已读段落时可选择「刷新文件导览」（保留已读段落）或「重新精读全文」（清空该文件旧缓存并重新生成）。

导览、精读、全局路线与段落追问共用同一本地串行队列。关闭页面或点击暂停会取消排队及运行中的请求，不会卸载已加载的模型。

---

## 3. 命令与配置

```bash
code-lens
code-lens /path/to/repo --model qwen3:14b --port 4180
code-lens dev /path/to/repo --port 4180 --web-port 5180
```

| 参数 / 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `[repo-path]` | 当前目录 | 目标代码仓库路径 |
| `--model` / `--ollama-model` | `qwen3:14b` | 指定模型名称，优先于环境变量 |
| `--port` | `4173` | 服务端口（普通模式占用时自动顺延，`dev` 模式占用时直接报错） |
| `--web-port` | `5173` | `dev` 模式下的前端端口 |
| `OLLAMA_MODEL` | `qwen3:14b` | 默认模型环境变量 |
| `OLLAMA_HOST` | `http://127.0.0.1:11434` | Ollama 服务地址（配置为远程地址时，源码会发送至对应服务） |

---

## 4. 快捷键

| 按键 | 功能 |
| --- | --- |
| `/` 或 `⌘F` (`Ctrl+F`) | 打开文件内搜索（Markdown 预览下按 `/` 切换到源码视图） |
| `Enter` / `Shift+Enter` | 跳转到下一个 / 上一个匹配项 |
| `⌥C` (`Alt+C`) | 搜索框内切换区分大小写（`Aa`） |
| `⌥W` (`Alt+W`) | 搜索框内切换全词匹配（`ab`） |
| 搜索框输入 `@` | 过滤并跳转到函数、类或类型符号 |
| `F` | 折叠 / 展开全部顶层代码块 |
| `N` | 显示 / 隐藏右侧边注栏 |
| `Esc` | 关闭搜索或符号列表、退出追问输入、取消行高亮锁定 |

---

## 5. 本地数据与清理

服务默认仅监听 `127.0.0.1`，无遥测上报。缓存与日志以明文保存在 `~/.code-lens-cache/`，不写入被阅读的仓库：

| 路径 | 说明 |
| --- | --- |
| `~/.code-lens-cache/<hash>-<model><tag>.json` | 单文件导览与已精读段落缓存 |
| `~/.code-lens-cache/_atlas-*.json` | 仓库全局导览缓存 |
| `~/.code-lens-cache/_prompts.json` | 自定义提示词配置 |
| `~/.code-lens-cache/_repos.json` / `_index.json` | 最近仓库记录与缓存索引 |
| `~/.code-lens-cache/_usage.jsonl` | Token 用量与调用记录 |
| `~/.ollama/models/` | Ollama 本地模型权重目录 |

### 清理与卸载命令

```bash
# 清理调用记录或全部缓存
rm -f ~/.code-lens-cache/_usage.jsonl
rm -rf ~/.code-lens-cache

# 卸载模型与 Ollama
ollama rm qwen3:14b
brew uninstall ollama
rm -rf ~/.ollama

# 移除 Code Lens
npm unlink -g code-lens
rm -rf ~/.code-lens-cache /path/to/code-lens
```

---

## 6. 限制与排障

- **提示 `Frontend not built yet`**：在项目根目录运行 `npm run build` 后刷新页面。
- **模型连接失败或未找到模型**：执行 `ollama list` 确认模型已安装，并确认 `ollama serve` 已启动。
- **大文件阅读耗时**：单文件读取上限为 `512 KB`。文件较大时可先使用「文件导览」，再对目标函数执行「精读此段」。
- **静态扫描上限**：目录树最大递归深度为 8；全局依赖图最多扫描前 300 个源码文件（跳过大于 `160 KB` 的文件）；符号跳转与依赖提取基于语法树和规则解析，不等同于完整语言服务器。
