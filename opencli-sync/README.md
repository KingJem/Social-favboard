# OpenCLI + PM2 增量定时同步指南

本目录提供一套零第三方依赖的后台定时同步套件：通过 [OpenCLI](https://github.com/jackwener/OpenCLI) 复用你本机已登录的 Chrome 会话，由 **PM2** 按 Cron 定时增量抓取 **B站收藏夹、小红书收藏/赞过、抖音喜欢/收藏、推特书签**，并推送到 Obsidian 的 **Social Favboard** 插件端口。

```text
首次运行 / --init（初始全量模式）
  └─▶ 持续翻页/滚动拉取每个收藏夹的全部条目直到末尾（大批量按 100 条分片推送）
        └─▶ 完成后记录到 ~/.opencli/favboard-state.json

PM2 Cron 定时启动（增量模式，如每 6 小时）
  └─▶ opencli-sync/sync.mjs
        ├─ 1. 探测 Obsidian 插件 (127.0.0.1:27123~27128 /ping)
        ├─ 2. 若在线：分片补发离线暂存，并调 /synced 拉取已收 ID
        ├─ 3. 检查 favboard-state.json：已初始化源只拉顶部最新 limit 条；新开启的源自动补跑一次全量
        ├─ 4. 对比历史 ID，只保留新增条目
        └─ 5. POST /collect 写入白板（Obsidian 未开时自动落盘暂存）
```

---

## 一、支持平台与自带适配器说明

OpenCLI 官方内置的 `bilibili favorite` 和 `xiaohongshu saved/liked` 为终端表格精简了输出，裁剪掉了封面图 `cover` 和时长 `duration`；官方 `douyin` 适配器主要面向创作者后台，不含个人「喜欢 / 收藏」。

因此本目录自带了 3 个轻量适配器（`adapters/favboard/`），会安装到 `~/.opencli/clis/favboard/`，专门为 Social Favboard 保留完整字段：

| 平台 | 配置名 (`config.json`) | 调用命令 | 抓取字段 | 备注 |
|---|---|---|---|---|
| **B站收藏夹** | `bilibili` | `opencli favboard bilibili` | 封面、标题、UP主、时长、收藏夹标签、链接 | 默认 `--all` 自动遍历账号下**全部收藏夹**，也可指定单个 `fid` |
| **小红书收藏** | `xhs-saved` | `opencli favboard xhs --tab saved` | 封面、标题、作者、带 `xsec_token` 链接、标签 | 复用 Pinia 状态与 DOM 兜底 |
| **小红书赞过** | `xhs-liked` | `opencli favboard xhs --tab liked` | 同上 | 默认关闭，按需在 `config.json` 开启 |
| **抖音喜欢** | `douyin-favorite` | `opencli favboard douyin --tab favorite` | 封面、标题、作者、时长、标签、链接 | 需 Chrome 已登录 `douyin.com` |
| **抖音收藏** | `douyin-collection` | `opencli favboard douyin --tab collection` | 同上 | 需 Chrome 已登录 `douyin.com` |
| **推特书签** | `twitter` | `opencli twitter bookmarks` | 推文正文、作者、首图/视频缩略图、时长、链接 | 直接复用 OpenCLI 官方适配器 |

---

## 二、前置环境准备

1. **Node.js >= 20.18.1**
2. **安装 OpenCLI 与 Browser Bridge 扩展**：
   ```powershell
   npm install -g @jackwener/opencli
   ```
   - 在 Chrome 中安装 OpenCLI 扩展（[Chrome Web Store](https://chromewebstore.google.com/detail/opencli/ildkmabpimmkaediidaifkhjpohdnifk) 或从 [GitHub Releases](https://github.com/jackwener/OpenCLI/releases) 下载解压后通过「加载未打包的扩展程序」安装）。
   - 验证连通性：
     ```powershell
     opencli doctor
     ```
     看到 `"extensionConnected": true` 即打通。
3. **安装 PM2**：
   ```powershell
   npm install -g pm2
   ```
4. **更新 Obsidian 插件**：
   确保你的 vault 中使用的是仓库最新版的 `social-favboard/main.js`（已包含 `GET /synced` 增量对齐接口，以及可在插件设置中自由勾选的「**写入白板 / Markdown 资料库 + Bases 卡片墙**」双轨输出与「**收件箱满额自动触发 AI 整理**」）。

---

## 三、安装适配器与配置

### 1. 安装自定义适配器

```powershell
node opencli-sync/sync.mjs --install-adapters
```

会把 `opencli-sync/adapters/favboard/*.js` 复制到 `~/.opencli/clis/favboard/`。

### 2. 配置要同步的平台

首次运行会自动从 [config.example.json](config.example.json) 生成 `opencli-sync/config.json`（已被 `.gitignore` 忽略，放心修改自己的偏好）：

```json
{
  "autoInit": true,
  "limit": 30,
  "fullLimit": 5000,
  "fullTimeoutSec": 600,
  "obsidianPortRange": [27123, 27124, 27125, 27126, 27127, 27128],
  "sources": [
    { "name": "bilibili", "platform": "bilibili", "enabled": true, "allFolders": true, "limit": 30 },
    { "name": "xhs-saved", "platform": "xhs", "enabled": true, "tab": "saved", "limit": 30 },
    { "name": "xhs-liked", "platform": "xhs", "enabled": false, "tab": "liked", "limit": 30 },
    { "name": "douyin-favorite", "platform": "douyin", "enabled": false, "tab": "favorite", "limit": 30 },
    { "name": "douyin-collection", "platform": "douyin", "enabled": false, "tab": "collection", "limit": 30 },
    { "name": "twitter", "platform": "twitter", "enabled": true, "limit": 30 }
  ]
}
```

- `autoInit`（默认 `true`）：开启后，**尚未初始化过的源首次运行时自动走「初始全量模式」**（翻页拉完整份收藏夹并记录到 `~/.opencli/favboard-state.json`），之后每次 PM2 定时启动自动切为「增量模式」。以后新开启某个平台（如启用抖音）时，也仅对该新平台补跑一次全量。
- `limit`：增量模式下每次抓取列表顶部的最大条数（建议 20~30，避免高频翻页触发风控）。
- `fullLimit` / `fullTimeoutSec`：初始全量模式的安全上限（默认 5000 条）与单源超时时间（默认 600 秒）。
- `enabled`：开关该同步源。
- `allFolders` / `fid`（仅 B站）：`allFolders: true` 遍历全部收藏夹；如果只想同步某一个收藏夹，添加 `"fid": 123456789` 即可。

### 3. 初始全量模式与常用命令

```powershell
# 查看各平台初始化状态（哪些已全量、下次运行是什么模式、暂存条数）
node opencli-sync/sync.mjs --status

# 手动立即执行「初始全量模式」（加载全部收藏条目，完成后自动标记，之后定时只跑增量）
node opencli-sync/sync.mjs --init

# 只对单个平台执行初始全量（例如先把 B 站全部收齐）
node opencli-sync/sync.mjs --init --only bilibili

# 强制走增量模式（即使某源还没初始化）
node opencli-sync/sync.mjs --incremental

# 重置初始化状态（下次运行将重新跑全量；可配合 --only 仅重置单平台）
node opencli-sync/sync.mjs --reset-init
node opencli-sync/sync.mjs --reset-init --only xhs-saved

# 试跑验证（不写入白板、不改动初始化状态）
node opencli-sync/sync.mjs --dry-run --incremental --limit 5
node opencli-sync/sync.mjs --dry-run --only bilibili,xhs-saved --limit 3
```

---

## 四、使用 PM2 管理定时同步

配置文件位于 [ecosystem.config.cjs](ecosystem.config.cjs)，关键配置：
- `cron_restart: '0 */6 * * *'`：默认每 6 小时整点自动同步一次。
- `autorestart: false`：脚本跑完即正常退出，不会死循环重启，仅由 `cron_restart` 按点唤醒。

### 启动与常用命令

```powershell
# 启动定时任务并保存列表
pm2 start opencli-sync/ecosystem.config.cjs
pm2 save

# 查看状态（跑完后 status 显示 stopped 属正常，到点会自动唤醒）
pm2 list

# 查看实时 / 历史日志
pm2 logs social-favboard-sync --lines 50

# 立即手动触发一次同步
pm2 restart social-favboard-sync

# 暂停 / 删除任务
pm2 stop social-favboard-sync
pm2 delete social-favboard-sync
```

### 修改定时频率

编辑 [ecosystem.config.cjs](ecosystem.config.cjs) 中的 `cron_restart`，常用示例：
- 每 6 小时一次：`0 */6 * * *`
- 每天晚上 21:00：`0 21 * * *`
- 每天中午 12:30 和晚上 22:30：`30 12,22 * * *`

改完后重新加载并保存（注意：修改 `cron_restart` 需 `delete` 后重新 `start` 才能生效）：

```powershell
pm2 delete social-favboard-sync
pm2 start opencli-sync/ecosystem.config.cjs
pm2 save
```

> 仍想用系统原生 Windows 计划任务而非 PM2 时，脚本也保留了 `--install-schedule --every-hours 6` / `--daily 21:00` 与 `--uninstall-schedule` 选项。

---

## 五、本地状态与日志文件

所有运行时状态统一保存在 `~/.opencli/` 下，不会污染仓库：

| 文件路径 | 用途 |
|---|---|
| `~/.opencli/clis/favboard/` | 安装后的自定义适配器（B站 / 小红书 / 抖音） |
| `~/.opencli/favboard-state.json` | 各同步源初始全量完成记录（决定自动走全量还是增量） |
| `~/.opencli/favboard-pending.json` | 离线暂存队列（Obsidian 未开启时写入，上限 20000 条，下次连上自动分片补发） |
| `~/.opencli/favboard-known.json` | 本地历史 ID 缓存（连上 Obsidian 时会自动与 `/synced` 对齐） |
| `~/.opencli/favboard-sync.log` | `sync.mjs` 自身记录的增量汇总日志 |
| `~/.opencli/pm2-favboard-out.log` | PM2 标准输出日志 |
| `~/.opencli/pm2-favboard-err.log` | PM2 错误输出日志 |

---

## 六、常见问题

**1. `pm2 list` 里状态显示 `stopped`，是不是挂了？**  
不是。因为 `sync.mjs` 是一次性同步脚本，配置了 `autorestart: false`，跑完退出后处于 `stopped` 是正常的，PM2 会在下一个 `cron_restart` 时间点自动重新拉起它。

**2. 定时触发时 Obsidian 没开，数据会丢吗？**  
不会。新抓到的条目会自动写入 `~/.opencli/favboard-pending.json`（上限 5000 条），下次同步检测到 Obsidian 在线时会第一时间自动补发。

**3. 某个平台登录过期或弹验证码了怎么办？**  
脚本对每个源做独立异常捕获，单个平台报 `AUTH_REQUIRED` 或风控错误时会记日志跳过，不影响其他平台继续同步。在 Chrome 里重新登录该网站即可自动恢复。

**4. 运行前提是什么？**  
OpenCLI 依赖复用本机 Chrome 登录态，因此定时触发时需保持**电脑开机且 Chrome 处于运行状态**。频率建议每天 1~4 次即可，不要高频轮询。
