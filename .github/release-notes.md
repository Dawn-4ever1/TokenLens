<!-- 发布检查：首个含 notesByLocale.en 的版本发布前，必须先部署支持该字段的新服务端。旧版官网镜像会拒绝清单并停在上一版。 -->

## 本版变化

- 总览趋势图新增平均线，可对比所选时段的用量和成本
- 登录后可查看同服用户的今日、本周和本月用量榜
- 自愿参榜，默认匿名。可预览并确认公开身份，随时切回匿名或退榜
- 邮箱用户可自选昵称和头像，榜单不展示邮箱

## What's new

- Compare usage and cost against the average for the selected period in Overview.
- Sign in to see daily, weekly, and monthly token rankings on your server.
- Joining is optional and anonymous by default. Preview and confirm a public profile, switch back to anonymous, or leave at any time.
- Email users can choose a nickname and an optional avatar. The leaderboard never shows email addresses.

## 下载

| 系统 | 文件 |
|---|---|
| Windows 10 / 11 | `TokenLens_{{VERSION}}_x64-setup.exe` |
| Mac（Apple 芯片，macOS 11 及以上） | `TokenLens_{{VERSION}}_aarch64.dmg` |

`SHA256SUMS.txt` 是安装包、签名更新包和更新清单的校验值。`.app.tar.gz`、`.sig` 和 `latest.json` 由应用内更新使用，不需要手动下载。

## 自建服务器升级

排行榜需要配套服务端。升级前请先备份数据库。新版服务端会自动将 v14 数据库升级至 v16，已有账号不会自动参榜。仅更新桌面应用也能使用总览平均线。

The leaderboard requires an updated server. Back up your database before upgrading. The server migrates schema v14 to v16 automatically and leaves existing accounts opted out. The Overview average line also works with older servers.

## 第一次打开

安装包没有付费签名，系统第一次会拦一下：

- **Windows**：出现「Windows 已保护你的电脑」时，点「更多信息」，再点「仍要运行」。
- **Mac**：把 TokenLens 拖进「应用程序」后打开。提示无法验证开发者时，到「系统设置 → 隐私与安全性」，在页面下方点「仍要打开」。

## 第一次使用

打开后会自动开始记录本机用量，不需要服务器。应用每天下载公开价格表来估算成本。

想合并多台电脑时，在「云端」页免费连接 TokenLens 云服务，用 GitHub、Google 或邮箱账号登录；第一次登录自动创建你的空间，其他电脑用同一账号登录即可加入。也可以选择自己的服务器。退出账号后这台电脑回到本机看板，云端设备与历史保留。

已经用着的电脑直接覆盖安装即可，原来的设置、配对和本机数据都会保留。

## 应用内更新

应用会自动检查更新，可在设置里关掉；有新版本时点「下载并更新」，配对和本机数据都会保留。更新包有独立的完整性签名，但这不等于 Windows / Mac 的付费开发者签名。
