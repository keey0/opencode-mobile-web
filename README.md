# OpenCode Mobile Web (Android Termux)

<p align="center">
  <strong>专为 Android Termux 打造的 OpenCode 移动端 PWA 工作台</strong><br>
  Mobile-first PWA Web Workbench for <a href="https://opencode.ai/">OpenCode</a> ACP on Android Termux
</p>

<p align="center">
  <img alt="Platform" src="https://img.shields.io/badge/Platform-Android%20Termux-3DDC84?logo=android&logoColor=white">
  <img alt="Node" src="https://img.shields.io/badge/Node.js-%3E%3D22.5-339933?logo=nodedotjs&logoColor=white">
  <img alt="Dependencies" src="https://img.shields.io/badge/Dependencies-1%20(ws)-blue">
  <img alt="License" src="https://img.shields.io/badge/License-MIT-yellow">
</p>

> 非官方第三方移动端 Web UI，面向在 Android Termux 本地运行 `opencode` 的开发者。零前端构建步骤、零框架冗余，仅依赖 1 个 npm 包（`ws`），开箱即用。

---

## 视觉主题展示 · Curated Art Themes

内置 **4 套高定艺术主题**（材质、光场、圆角与默认强调色全链路联动）+ **6 套经典工程底座** + **8 款双模式强调色**：

| 莫兰迪哑光 · Morandi Matte | 北欧冷冽极简 · Nordic Minimal | 苹果液态玻璃 · Liquid Glass | 装饰艺术 · Art Deco |
| :---: | :---: | :---: | :---: |
| ![Morandi](screenshots/theme-morandi.png) | ![Nordic](screenshots/theme-nordic.png) | ![Liquid Glass](screenshots/theme-liquid-glass.png) | ![Art Deco](screenshots/theme-art-deco.png) |

---

## 核心特性 · Features

- **手机端原生手势与 PWA 体验**：支持 Chrome 添加到主屏幕（独立全屏 App 体验）、安全区适配、侧滑抽屉与底部弹层交互。
- **实时流式对话与思维链折叠**：通过本地 Node.js ACP 桥直连 `opencode acp`（stdio NDJSON），支持多会话切换、上下文压缩、指令联想（`/` 与 `@` 文件引用）与思考过程折叠。
- **多提供商模型管理**：自动按提供商分组折叠，附带主流 AI 厂商矢量品牌图标，支持切换 Agent 模式（Build / Plan 等）与推理深度。
- **工作区文件与 Diff 侧栏**：直接在手机端浏览项目文件、预览 Markdown / 图片 / 代码、查看 Git Diff，并支持调用 Termux / 系统外部应用打开。
- **Android Termux 深度适配**：内置 `termux-wake-lock` 后台防休眠、任务完成 `termux-notification` 推送通知（支持静默阈值与仅后台触发），以及便携启停脚本。
- **极简轻量架构**：纯原生 ES Modules + CSS Custom Properties，无打包器、无 React/Webpack 负担，仅需 `ws` 一个外部依赖。

---

## 快速开始 · Quick Start (Android Termux)

### 前置条件
1. 在 Android 手机安装 [Termux](https://f-droid.org/packages/com.termux/)（推荐 F-Droid 版；如需系统通知请同时安装 `Termux:API`）。
2. Termux 中已安装：
   - **Node.js >= 22.5**（使用内置 `node:sqlite` 读取本地会话索引）
   - **OpenCode CLI**（`opencode --version` 可正常运行）

```bash
# 1. 克隆仓库并安装唯一依赖 ws
git clone https://github.com/keey0/opencode-mobile-web.git
cd opencode-mobile-web
npm install

# 2. 启动移动端工作台（默认监听 http://127.0.0.1:4098/）
./scripts/opencode-mobile start
```

随后在手机 Chrome 打开 `http://127.0.0.1:4098/`，点击浏览器菜单中的 **「添加到主屏幕」** 即可作为本地独立 App 使用。

### 常用控制命令

```bash
./scripts/opencode-mobile start     # 后台启动并尝试自动打开浏览器
./scripts/opencode-mobile restart   # 重启本地 ACP 桥接服务
./scripts/opencode-mobile status    # 查看服务健康状态
./scripts/opencode-mobile stop      # 停止后台服务
npm start                           # 前台调试运行（查看实时日志）
```

---

## 环境变量配置 · Environment Variables

| 变量名 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `OPENCODE_ACP_WEB_PORT` | `4098` | HTTP 静态页 + `/api/*` + `/acp` WebSocket 端口 |
| `OPENCODE_ACP_WS_PORT` | `3002` | 独立 ACP WebSocket 兼容端口 |
| `OPENCODE_ACP_DEFAULT_CWD` | `$HOME` | 新建对话时的默认工作区目录 |
| `OPENCODE_WORKSPACES` | 空 | 额外快捷工作区路径，多个路径用 `:` 分隔 |
| `OPENCODE_BIN` | 自动探测 `opencode` | 自定义 `opencode` 可执行文件路径 |
| `OPENCODE_ACP_NO_OPEN` | `0` | 设为 `1` 时启动后不自动唤起浏览器 |

---

## 安全说明 · Security

- 桥接服务**默认仅绑定本机回环地址 `127.0.0.1`**，不向局域网或公网暴露。
- 文件浏览接口内置路径校验与敏感文件拦截列表（自动屏蔽 `.env`、私钥、凭据文件与 `.secrets/` 目录）。
- 建议不要将本地端口直接暴露至不可信网络。

---

## 致谢与声明 · Credits & Disclaimer

- 本项目为社区开源的**非官方第三方前端**，与 OpenCode 官方团队无隶属关系；相关商标与名称归原权利人所有。
- 模型与厂商矢量图标致谢开源图标项目 [LobeHub Icons](https://github.com/lobehub/lobe-hub)。

## License

[MIT](./LICENSE)
