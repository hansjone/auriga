# Auriga DSH 品牌资源

16B-1C 青碧版以莫比乌斯带的翻转表现字母 A，深蓝底、白色主带和青碧渐变。无外部素材或字体下载。

- `auriga-dsh-wordmark.svg`：横版主标（深色背景适用），文字采用 Segoe UI / Arial 回退。
- `auriga-dsh-icon.svg`：方形主标，1080 × 1080 画布，作为图形源文件。
- `favicon.svg`、`favicon-32.png`、`apple-touch-icon.png`（180 × 180）：浏览器图标。
- `auriga-dsh.ico`：Windows 图标，包含 16、20、24、28、32、40、48、64、128、256 像素十帧（覆盖 Windows 100%–300% DPI 托盘与窗口尺寸；16–128 为 32 位 BGRA DIB，256 为 32 位 PNG）。

门户与管理台的 `public/brand/` 保存浏览器资源副本；共用 Vue 标志是 `web/shared/src/BrandMark.vue`，修改标志时须同步。容器构建会包含 public 资源。

PNG / ICO 由同一 SVG 经 Edge 无头渲染生成：运行 `node assets/brand/generate.mjs`。需要本机 Edge 及 `playwright@1.56.1` 工具；后者不进入项目运行依赖。若工具安装在仓库外，可将环境变量 `AURIGA_PLAYWRIGHT_MODULE` 设置为其 `index.mjs` 的绝对 file URL。脚本同步横标、两个 public/brand 目录、原生登录页和插件内嵌图标。随后运行 `node clients/dsh-plugin/scripts/build-browser.mjs` 同步浏览器入口。

截图等过程证据存放在主控本地 runs 目录，不进入仓库。
