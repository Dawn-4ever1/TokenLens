<!-- 发布检查：首个含 notesByLocale.en 的版本发布前，必须先部署支持该字段的新服务端。旧版官网镜像会拒绝清单并停在上一版。 -->

## 本版变化

- 额度页新增 Devin（原 Windsurf）和 JetBrains AI
- 只读它们存在本机的记录，不联网，没装就不显示
- 桌面宠物的额度提醒也包含这两个工具

## What's new

- Usage limits now include Devin (formerly Windsurf) and JetBrains AI
- Read from local records only, and hidden if you don't use them
- Desktop pet limit alerts now cover both tools

## 下载

| 系统 | 文件 |
|---|---|
| Windows 10 / 11 | `TokenLens_{{VERSION}}_x64-setup.exe` |
| Mac（Apple 芯片，macOS 11 及以上） | `TokenLens_{{VERSION}}_aarch64.dmg` |

`SHA256SUMS.txt` 是安装包、签名更新包和更新清单的校验值。`.app.tar.gz`、`.sig` 和 `latest.json` 由应用内更新使用，不需要手动下载。

## 自建服务器升级

本版服务端只更新官网说明页面和隐私政策，接口和数据库不变，v0.5.57 服务端（数据库 v18）可继续使用。从 v0.5.56 或更早版本升级的自建服务器，仍需先按 v0.5.57 说明升级服务端。

On the server side, this release only updates the public website pages and the privacy policy. The API and database are unchanged, so you can keep using the v0.5.57 server (database v18). If you self-host v0.5.56 or earlier, upgrade the server first by following the v0.5.57 instructions.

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
