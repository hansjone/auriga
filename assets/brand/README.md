# Auriga DSH 品牌资源

E2.1「驭风」使用透明底马首。浅色区域显示纯黑，深色区域显示纯白。标志不带底板、描边或渐变。页面按标志所在区域的背景取色，浏览器标签按浏览器的配色偏好取色。保留产品名 Auriga DSH。

- `auriga-dsh-icon.svg` 是标准母版，`auriga-dsh-small.svg` 是 24 像素及以下的光学校正版。两者均为 240 × 240 透明画布。
- `auriga-dsh-wordmark.svg` 是横版组合，沿用 Segoe UI / Arial 字标。
- `favicon.svg` 内含暗色媒体查询，浏览器还可按 HTML 中的媒体条件选用白色 SVG、32 像素 PNG 和 180 像素触控图标。门户和管理台保留相同的 `public/brand/` 副本。生成器按内容摘要自动更新入口 HTML 的缓存版本。
- `auriga-dsh.ico` 和 `auriga-dsh-white.ico` 各有 16、20、24、28、32、40、48、64、128 和 256 像素十帧。前九帧使用 32 位 BGRA DIB，256 像素使用 PNG。只支持固定图标的可执行文件默认使用黑标。
- `auriga-dsh.png` 和 `auriga-dsh-white.png` 是 Linux 桌面使用的 256 像素图标。

## 更换标志

只修改两张 SVG 母版。保留黑色单路径和透明画布。在仓库根目录运行以下命令，提交全部生成结果。

```sh
npm ci --prefix e2e --ignore-scripts --no-audit --no-fund
pnpm gen:brand
pnpm check:brand
```

生成使用本机 Edge 和 `e2e` 锁定的 Playwright。也可以用 `AURIGA_PLAYWRIGHT_MODULE` 指向已有 Playwright 的 `index.mjs` 绝对 file URL。核对命令无需浏览器，只读校验母版、派生文件、网页副本、入口链接、内联标志和 DSH 浏览器包。Web CI 执行相同校验。不要手改 `generated.json`。

## 桌面端

打包时按 `index.mjs` 的清单检查文件摘要。安装程序、启动器、托盘和 Linux 桌面取用同组资源。Windows 的固定 EXE 图标默认用黑标。开始菜单和桌面快捷方式跟随系统主题，已安装应用列表跟随应用主题。缓存文件名含图标内容摘要。

首次安装由安装程序按选项创建快捷方式。升级或回退提交后、托盘启动或系统切换主题时，检查安装记录和当前用户开始菜单、桌面顶层的标准 Auriga 快捷方式。只刷新目标属于本次安装的已有快捷方式，保留其他应用和用户已删除的入口。系统外壳暂时不可用时，托盘下次启动会再次检查。
