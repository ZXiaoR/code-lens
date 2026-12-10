# Code Lens 本地模型安装与卸载指南（Ollama + Qwen3）

## 1. Ollama 是什么？

把**大模型权重文件（如 `qwen3:14b`）**想象成一张离线镜像，**Ollama** 就是本机上的**模型运行器（类似 Docker）**：

- 负责下载模型文件、加载到本机芯片与内存上运行；
- 在本机 `http://127.0.0.1:11434` 提供标准 HTTP 接口；
- `code-lens` 默认调用本机接口，使用本地模型时无需云端 API 费用；模型下载完成后可离线推理。若把 `OLLAMA_HOST` 配置为远程地址，分析内容会发送到该服务。

---

## 2. 文件落盘清单（方便管理与彻底清理）

使用 Homebrew 命令行安装（**无需安装 `.dmg` 桌面常驻版**，避免菜单栏常驻和开机自启），本地只会在以下几个固定位置产生文件：

| 内容 | 存放位置 | 体积 | 说明 |
| --- | --- | --- | --- |
| Ollama 程序本体 | `/opt/homebrew/bin/ollama` | ~24 MB | 由 Homebrew 统一管理 |
| 本地模型权重 | `~/.ollama/models/` | ~5–9 GB | 占大头（`qwen3:14b` 约 9.0 GB；`qwen2.5-coder:7b` 约 4.7 GB），删掉即释放空间 |
| 边注缓存 & 配置日志 | `~/.code-lens-cache/` | 随使用增长 | 明文 JSON / JSONL（缓存、自定义提示词、最近项目和用量日志；追问日志可能包含源码片段） |
| Code Lens 本体 & 全局软链 | `<项目克隆目录>` + `/opt/homebrew/bin/code-lens`（或 `npm link`） | 几 MB | 项目源码与全局命令链接 |

---

## 3. 安装步骤

### 第 1 步：安装 Ollama（macOS Homebrew）

```bash
brew install ollama
```

### 第 2 步：拉取本地模型

若 `ollama serve` 未启动，可先在另一个终端运行 `ollama serve`，然后拉取模型：

```bash
# 默认推荐（24GB+ 内存，中文架构与逻辑解读质量更好，约 9.0 GB）
ollama pull qwen3:14b

# 若追求更快速度或 16GB 内存机器，也可选轻量模型（约 4.7 GB）：
# ollama pull qwen2.5-coder:7b
```

拉取完成后可查看已安装模型列表：

```bash
ollama list
```

> 注：如果代理的 TUN / Fake-IP 模式影响模型下载，可检查代理配置或尝试在关闭该模式后重试。下载完成后，使用本机 Ollama 和本地模型可离线推理。

---

## 4. 搭配 Code Lens 使用

`code-lens` **内置自动拉起与退出清理 Ollama**——日常开机后无需手动跑 `ollama serve`，进入任意要阅读的代码仓库目录直接运行：

```bash
# 在当前代码仓库目录直接启动（若 Ollama 没开会自动拉起，Ctrl+C 退出时顺手关掉）
code-lens

# 或指定其他项目目录 / 模型 / 端口：
code-lens /path/to/repo --model qwen3:14b --port 4173
```

浏览器打开终端输出的 `http://127.0.0.1:4173` 即可使用。

---

## 5. 彻底卸载与清理（零残留）

以后不想用时，按需执行对应命令即可干净清理：

### 只清理缓存与配置（保留工具和模型）

```bash
rm -rf ~/.code-lens-cache
```

### 卸载本地模型与 Ollama（释放模型磁盘空间）

```bash
ollama rm qwen3:14b            # 1. 删除指定模型（可用 ollama list 查看已有模型）
brew uninstall ollama          # 2. 卸载 Ollama 程序本体
rm -rf ~/.ollama               # 3. 清空配置与全部模型目录
```

### 连同 Code Lens 一起彻底删除

```bash
# 1. 移除全局命令链接（视你的安装方式二选一）
npm unlink -g code-lens        # 若通过 npm link 安装
rm -f /opt/homebrew/bin/code-lens  # 若通过软链接安装

# 2. 删除本地缓存目录与你克隆的 code-lens 项目目录
rm -rf ~/.code-lens-cache
rm -rf /path/to/code-lens
```
