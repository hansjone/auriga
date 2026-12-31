# Auriga 外观模块上游说明

- 包名：`dsh-dream-skin`
- 版本：`12.30.1`
- 来源：npm `dsh-dream-skin@12.30.1`（`npm pack`）
- 仓库：git+https://gitcode.com/LLLAAAAA/dsh-dream-skin.git
- 许可证：MIT（见同目录 `LICENSE`）
- 融合方式：将发布包中的 host（`lib/index.js`）与 browser bundle（`lib/client.js`）纳入 Auriga 内部模块；去除独立插件 id / cordis 行 / settings 一级入口；持久化改挂 `/auriga/appearance/api`；UI 挂到 Auriga 竖向卡槽「外观」。
- 生成时一并重施 Auriga 补丁：host `requestRejection` 认证、client `appearanceHostRequest`、folder URL 前缀、`sessionAlive`/`myOnHostReady` 生命周期，以及经典 `browser-entry.js` 入口。
- 本地偏好键仍使用 `dsh-dream-skin:*` 前缀，以便已安装过上游插件的用户配置可延续。
- 首次使用默认开启 Auriga 主题，出厂皮肤为「iOS 扁平」。保留已保存的开关和外观偏好。
- 出厂图片按当前皮肤显示配套渐变，原生和导入的浅色主题使用「干净明亮」渐变。只在绘制时替换出厂图片，保留用户壁纸、历史和存储值。
- 生成：`node clients/dsh-plugin/scripts/vendor-appearance.mjs`
