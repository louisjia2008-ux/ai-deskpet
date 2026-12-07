# Liquid Glass 验收范围与复核步骤

本次变更让玻璃透明度成为可保存的设置，并让减少透明度、增强对比度等辅助功能条件优先于玻璃预览。Electron 与原生 SwiftUI 使用不同的渲染路径，必须分别记录验收结果。

## 已有证据与适用范围

| 路径 | 已执行的检查 | 能证明的范围 | 尚未证明的范围 |
| --- | --- | --- | --- |
| Electron React 组件 | `GlassSetting.test.tsx`，8 项 | 原生 range 的名称、描述和百分比；拖动只预览；手势结束保存一次；较旧响应或失败不覆盖较新手势；最新保存失败恢复已提交值并显示提示；卸载提交未结束手势、清理预览且不重复保存 | 实际屏幕阅读器如何朗读；操作系统真实键盘和辅助输入的事件映射 |
| Electron 生产 CSS | `glass-accessibility.spec.ts`，5 项，离线 Chromium | light/dark 的 0% 背景为实色、元素最终 opacity 为 1、无 backdrop blur；模拟减少透明度、增强对比度、强制颜色时覆盖已保存和正在预览的 100%，关闭模拟后恢复预览 | 真实操作系统开关到 Electron 媒体查询的传播；所有桌面背景上的文字对比度；原生 SwiftUI 材质 |
| Electron 整体界面 | 既有 `desktop-motion.spec.ts` 的隔离资料与 mock keychain 验收 | 滑块鼠标、Home/End/方向键、持久化和重启、真实临时保存失败、overlay 更新、焦点恢复、宽度 820/1180/1440 的浅深色截图；CDP 模拟 reduced-motion / reduced-transparency / contrast | VoiceOver 实际朗读；真实个人资料、账号或每日运行环境；没有执行的其他辅助设备 |
| 原生 SwiftUI | 公开提交 `939691c` 的 `P17AppearanceCaptureGuardTests` 21 项和 `P18_1ChatTerminalFinalizationTests` 4 项，本轮 25/25 通过 | 当前工具链可编译本次 native 改动；离屏 NSWindow 的明暗像素回归、显式减少透明度环境注入和相关源码约束；聊天终止状态与失败动画不重复 | 原生设置面板的真实键盘/VoiceOver 流程；真实系统偏好传播；原生 0%/增强对比度各分支的完整界面验收；macOS 14/15 fallback 实机结果 |

本轮自动化没有切换系统辅助功能偏好，没有启动日常 DeskPet，也没有使用真实账号、模型或个人资料。Swift 测试创建离屏窗口；它们不等同于启动并人工操作完整原生应用。首次 Swift 调用在编译器缓存写入处被沙箱拦截，随后同一组测试在获准的本地执行环境通过；两次日志均保留。

本轮证据目录为工作区的 `output/glass-review-fixes-20261207/accessibility/`。原有 Electron 包验收与三种尺寸截图位于 `output/daily-glass-20261207-l03kczwl/`；这是当时包的历史证据，不应当成后续新候选包的已完成验收。临时组件/CSS 检查的原脚本与明确标注的结果简报位于 `output/liquid-glass-review-20261207/glass-setting/`；本轮已将必要场景纳入正式测试。

## 性能表述

可以陈述：**在既有 360 条合成聊天记录的滚动夹具中，未观察到滚动退化；回复气泡中具有 backdrop blur 的元素从 180 个减少到 0 个。**

历史验收每个包启动 3 次，每次执行两组 240 个 `requestAnimationFrame` 间隔，合计每包 1,440 个样本，报告 6 轮结果的中位数。变更前后 rAF 间隔 P50 均为 16.7 ms，P95 均为 18.6 ms；输入框位移与横向溢出均为 0。数据来自 `output/daily-glass-20261207-l03kczwl/desktop-acceptance.json`，仅适用于该机器、该包与该合成夹具。

rAF 回调间隔是此夹具的时序观测，不是硬件帧率、GPU 耗时或能耗测量。现有证据不支持“提高 FPS”“降低 GPU 占用”“降低能耗”或原生 SwiftUI 获得同等性能结果等结论。模糊元素计数减少说明渲染结构发生变化，不能换算为 GPU 或电量节省比例。

## 可重复的自动检查

以下命令只执行相关测试。它们不打包、不安装、不访问个人资料。Chromium 测试离线运行；SwiftPM 测试可能需要本地编译器缓存权限。

```sh
# 在候选源码根目录中执行。
cd electron
npm test -- src/renderer/console/GlassSetting.test.tsx
npm run test:e2e -- tests/e2e/glass-accessibility.spec.ts
npx eslint src/renderer/console/GlassSetting.test.tsx tests/e2e/glass-accessibility.spec.ts --max-warnings=0
cd ..

# 本轮实测位置是 clean 的公开树 939691c；候选树需独立记录其提交及改动状态。
swift test --filter 'P17AppearanceCaptureGuardTests|P18_1ChatTerminalFinalizationTests'
```

若要重跑完整 Electron 包界面验收，先取得明确的候选可执行文件路径与 ASAR SHA-256。不要使用日常包路径作为默认值。既有夹具会校验 ASAR、创建临时资料并使用 mock keychain；命令不需要修改系统辅助功能设置。

```sh
cd electron
DESKPET_PACKAGED_APP='/absolute/path/to/candidate.app/Contents/MacOS/deskpet-electron' \
DESKPET_EXPECTED_ASAR_SHA256='candidate-app-asar-sha256' \
npm run test:e2e -- tests/e2e/desktop-motion.spec.ts
```

## 人工辅助功能检查清单

每轮先记录候选源码提交及 dirty 状态、可执行文件和 ASAR 哈希、macOS/显示器尺寸、测试者及日期；Electron 与原生 SwiftUI 分别填写结果。未执行的项目保留未勾选，并写明原因。不得把模拟媒体条件标记为实际系统设置验收。

### Electron 隔离候选

1. 使用候选副本和全新临时目录。采用项目现有 `--deskpet-isolated-profile=<目录>` 与 `--use-mock-keychain` 机制，并写入标记文件 `isolated-candidate.json`，内容为 `{"version":1,"purpose":"deskpet-isolated-candidate"}`。确认实际 userData 为该目录下的 `profile` 后再操作。只使用合成聊天记录。
2. [ ] 只用键盘进入设置并 Tab 到“玻璃透明度”。焦点清晰可见；滑块名称、帮助文本和当前百分比可辨认。用 Home、End、方向键修改数值，观察 0%、100% 和中间值；切换页面再返回不会遗留预览。
3. [ ] 通过候选专用夹具制造一次临时保存失败。滑块恢复已保存值并显示可读取的错误提示；再次调整能清除旧错误，保存成功后重启候选仍保留数值。不得对真实设置文件制造失败。
4. [ ] 在 820×620、1180×780、1440×900 的浅色和深色界面检查标签、帮助文本、错误提示、滑块与百分比，不出现横向溢出；0% 时背景实色，文字不因全局 opacity 变淡。
5. [ ] 有明确授权后，再人工验证真实 macOS“减少透明度”“增强对比度”“减少动态效果”开关的传播，并记录各开关前后结果与恢复状态。自动化的 CDP 模拟不能代替这一项。
6. [ ] 有明确授权后，使用 VoiceOver 从设置标题导航到滑块：应读出名称、角色、百分比与帮助；使用标准增减命令，读出的值与可见值一致；保存失败提示可被发现；退出设置与返回焦点合理。记录实际朗读文本和任何重复、漏读或焦点跳转。DOM 的 `aria-*` 断言不能代替这一项。

### 原生 SwiftUI 候选

1. [ ] 单独使用获准的原生候选及其测试专用偏好域，确认未连接真实资料或账号。不要因 Electron 的隔离标志相同而假定 SwiftUI 已完成隔离。
2. [ ] 只用键盘进入设置，验证滑块的名称、范围、步进、0%/100% 和中间值，离开设置及重启候选后仍保存。若无法保证测试偏好域独立，停止该人工项并记为未执行。
3. [ ] 在浅色/深色与获准的真实减少透明度、增强对比度条件下，检查设置、聊天胶囊、展开聊天、导航等共享材质表面；0% 与辅助功能覆盖应使用实色背景，正文保持清晰。测试结束恢复测试偏好，记录恢复结果。
4. [ ] 有明确授权后，实际使用 VoiceOver 验证滑块名称、范围、当前值、调整与焦点顺序。分别记录原生 macOS 26+ 材质和 macOS 14/15 fallback；没有对应系统实测时保留未知。

本轮没有执行上述真实 VoiceOver、真实系统开关或完整原生候选人工操作项。这些剩余项目应在发布验收记录中保持可见，不能用单元测试、离屏像素测试或 Electron 截图补写为通过。
