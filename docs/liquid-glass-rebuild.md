# 日用候选的完整来源与重建

完整 Electron 候选以本轮私有集成提交为准；提交号、源码归档 SHA-256、构建输入清单和最终 ASAR 写在交付目录的 provenance 文件。公开 UI 提交 `939691c` 只覆盖 UI 改动，不能替代完整日用源码身份。完整来源包含私有基线 `d86e9ac` 上已有的长期聊天、微信跟进、文件交付、计时器修复以及本轮回归。

源码归档和补丁是本地私有交付物，不自动推送到任何远端。原公开 UI 树、原日用构建树、旧候选与已安装应用均保留。不要从这些原树推断新候选已安装。

## 构建输入

`electron/webpack.build-identity.ts` 记录全部 `src` 文件及八个构建/依赖配置文件的哈希，编入 main。`src` 中的测试文件也在指纹范围内，因此修改测试后应重新核对指纹，不能用旧值描述新源码。

完整提交和源码归档额外固定独立 E2E、native timer、迁移助手、微信运行时和构建脚本；这些不全在 Webpack 指纹范围内。交付时另外记录微信资源及原生构建物哈希、Node/npm、Xcode/SDK、签名和实际命令。源码可复核与二进制逐字可重建是不同承诺：签名、构建时间戳及工具链元数据可能变化，每次重建都应生成新 ASAR 身份并重新验收。

## 从固定源码重建

只在新的专用源码目录中执行。以下是完整准备路径，会安装锁定依赖、准备附带运行时和构建工具；不调用日常安装器。依赖下载需要网络，执行环境应先确认可用缓存或获准下载。

```sh
cd electron
npm ci
npm run build:migration
npm run prepare:minecraft-companion
npm run prepare:minecraft-shared
npm run prepare:minecraft-dedicated
npm run prepare:playwright-mcp
```

本机默认 SDK 与链接器的组合曾失败，本轮只给构建进程指定现有 `MacOSX26.5.sdk`；没有改变 `xcode-select` 或系统设置。其他机器应记录自己的兼容工具链，不应机械使用不存在的本机路径。

```sh
SDKROOT='/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk' \
DESKPET_PACKAGE_MODE=daily \
DESKPET_MAC_SIGN_IDENTITY='certificate-sha1-selected-for-this-machine' \
node -e 'require("@electron-forge/core").api.package({dir:process.cwd(),platform:"darwin",arch:"arm64",outDir:process.argv[1]}).catch(error=>{console.error(error);process.exitCode=1})' \
'/absolute/path/to/a-new-output-directory'
```

每轮使用不存在的新输出目录。`daily` 在这里只指定待验收二进制的身份，方便核对既有通知授权；命令不安装、不替换日常应用。需要独立 bundle ID 的包可选 `validation-candidate`，但它的通知权限必须独立检查，不能借用日常版的验收结论。可通过 `DESKPET_ELECTRON_ZIP_DIR` 指定经过核对的 Electron ZIP 缓存。

本轮实际构建复用了原已验收候选的迁移助手和准备好的附带运行时缓存，并重新编译 timer addon 和 Electron Webpack 产物。缓存来源与最终包资源应记录在交付清单中；它们不能替代源提交、锁文件及包内容审计。新环境可用上面的完整准备路径从固定源码重新生成。

## 每个新包的验收

1. 复核源码提交和输入指纹；验证最终 ASAR 内嵌指纹与当前 771 个输入相符。以后新增输入时使用实际数量。
2. 用 `scripts/verify-mac-package.mjs` 验证 bundle ID、构建模式、严格深度签名及所选证书；用 `scripts/audit-package.mjs` 审计本轮精确输出目录。
3. 核对最终 Webpack 文件与编译输出、37 个微信运行时文件与固定源码，并记录 native addon 和迁移助手哈希。
4. 以明确的 `DESKPET_PACKAGED_APP` 和 `DESKPET_EXPECTED_ASAR_SHA256` 运行本轮容量、界面、文件交付、微信真实内部服务等 E2E。模型和微信输入可以合成，但应准确说明哪些传输被替换、哪些原服务实际运行。
5. 系统提醒的全退出场景使用独立观察器，必须先确认已有通知权限和全部相关业务进程退出，再读取应用重开前的系统投递时间。前提不满足时保留未验证，不能以重开后的补提醒代替。

推送和日常替换分别需要相应授权；本轮源码固定、打包和隔离验收不会自动执行任何一项。
