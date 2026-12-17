# RuleBreak

Phase 1.1 的本地工程包含一个 Phaser 测试页面和一个 Colyseus 服务，适合先验证开发环境。

## 准备环境

安装 Node.js 24 LTS（至少 24.12）、npm 11 和 Git。在项目根目录打开 PowerShell，执行以下命令。

```powershell
node --version
npm --version
git --version
npm ci
```

`npm ci` 按根目录的 `package-lock.json` 安装依赖。全项目共用一份锁文件，各工作区的 `package.json` 列出各自直接使用的依赖。修改依赖时在根目录执行 `npm install` 更新锁文件，并和清单一起提交。

## 启动客户端和服务端

在项目根目录打开两个终端。在第一个终端运行客户端。

```powershell
npm run dev:client
```

打开 [客户端测试页面](http://127.0.0.1:5173/)。看到 “Phaser 基础场景已加载” 和画布里的青色圆形，即表示场景完成了渲染。

在第二个终端运行服务端。

```powershell
npm run dev:server
```

打开 [服务健康检查](http://127.0.0.1:2567/health)，应返回 `{"status":"ok","project":"RuleBreak"}`。也可以在另一个终端运行 `Invoke-RestMethod http://127.0.0.1:2567/health`。在运行服务的终端按 Ctrl+C 即可停止。

启动脚本会先编译 `shared`。改动共享源码后，运行 `npm run build:shared`、刷新页面，并在需要时重启开发进程。

## 验证工程

```powershell
npm ls --workspaces --depth=0
npm run typecheck
npm run build
npm test
```

`typecheck` 检查三个工作区的应用源码类型。`build` 生成三个工作区各自的 `dist/`。`npm test` 用 Vitest 启动临时 Colyseus 服务，检查 HTTP 健康响应与共享模块导入。构建后可用 `npm start --workspace @rulebreak/server` 运行服务端 JavaScript。启动前先停止占用 2567 端口的开发服务。

## 目录和配置

| 路径 | 用途 |
| --- | --- |
| `client/` | Vite 提供开发页面并打包，Phaser 绘制占位场景。 |
| `server/` | Node.js 启动 Colyseus 和 WebSocket 传输，提供 `/health`。 |
| `shared/` | 纯 TypeScript 共享包。npm workspaces 将其链接为 `@rulebreak/shared`，两端用包名导入。 |
| 根目录 `package.json` | 声明工作区、工具版本和统一执行命令。 |
| `tsconfig.base.json`、各工作区 `tsconfig.json` | 根配置定义公共的严格检查选项，各工作区补充浏览器或 Node.js 的模块和类型设置。 |
| `.gitignore` | 忽略依赖、构建产物及本地凭据文件。 |

开发进度见 [docs/TASKS.md](docs/TASKS.md)。
