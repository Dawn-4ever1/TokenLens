<!-- 发布检查：首个含 notesByLocale.en 的版本发布前，必须先部署支持该字段的新服务端。旧版官网镜像会拒绝清单并停在上一版。 -->

## 本版变化

- 常用看板时登录自动续期，连续 30 天不用才过期
- 登录过期时顶部提示，可一键重新登录
- 代理或网络异常不再导致退出云端
- 排行榜新增 9 个工具用量列，可左右滑动
- 各工具用量默认仅自己可见，可选择分享
- 生成速度改为从首个输出到完成计算
- 会话详情新增首段延迟、模型与工具用时

## What's new

- Sign-in renews while you use the dashboard; expires after 30 idle days
- A top banner shows when sign-in expires, with one-click re-login
- Proxy or network errors no longer sign you out of the cloud
- The leaderboard adds nine per-tool usage columns with horizontal scroll
- Per-tool usage is private by default; you can choose to share it
- Generation speed is now measured from first output to completion
- Session details add first-token latency and model and tool time

## 下载

| 系统 | 文件 |
|---|---|
| Windows 10 / 11 | `TokenLens_{{VERSION}}_x64-setup.exe` |
| Mac（Apple 芯片，macOS 11 及以上） | `TokenLens_{{VERSION}}_aarch64.dmg` |

`SHA256SUMS.txt` 是安装包、签名更新包和更新清单的校验值。`.app.tar.gz`、`.sig` 和 `latest.json` 由应用内更新使用，不需要手动下载。

## 自建服务器升级

请先备份数据库并在副本上验证恢复，再升级服务端，最后更新已连接的桌面应用。服务端会依次将数据库从 v16 升至 v17、v18。原有参榜状态和公开身份不变，工具用量分享默认关闭。旧版服务端不能直接打开 v18 数据库。

Back up the database and test a restore on a copy. Upgrade the server before connected apps. The server migrates v16 to v17 and then v18, keeping leaderboard membership and public profiles unchanged. Per-tool sharing starts off. The previous server cannot open a v18 database.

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
