# Auriga 外观模块上游说明

- 包名：`dsh-dream-skin`
- 版本：`11.29.0`
- 来源：npm `dsh-dream-skin@11.29.0`（`npm pack`）
- 仓库：git+https://gitcode.com/LLLAAAAA/dsh-dream-skin.git
- 许可证：MIT（见同目录 `LICENSE`）
- 融合方式：将发布包中的 host（`lib/index.js`）与 browser bundle（`lib/client.js`）纳入 Auriga 内部模块；去除独立插件 id / cordis 行 / settings 一级入口；持久化改挂 `/auriga/appearance/api`；UI 挂到 Auriga 竖向卡槽「外观设置」。
- 本地偏好键仍使用 `dsh-dream-skin:*` 前缀，以便已安装过上游插件的用户配置可延续。
- 生成：`node clients/dsh-plugin/scripts/vendor-appearance.mjs`

## 本地相对上游的必要修改

1. ModuleLoader id：`dsh-dream-skin` → `auriga-dsh/appearance`
2. 导出：`exports.install = apply`；`exports.apply` 为空操作（避免被当作第二客户端插件自动激活）
3. UI 挂座：`settings.section` → `auriga.appearance.body`；去掉 `settings.section.icon`
4. API 前缀：`/dream-skin/api` → `/auriga/appearance/api`；状态文件 `auriga-appearance.json`
5. Host `name`：`auriga-appearance-host`（由 `auriga-dsh` 的 `plugin.js` 直接 `apply`，不进 `cordis.patch.yml`）
6. 文案：设置导航「外观设置」/ Appearance
7. 冲突：若运行时可解析到独立包 `dsh-dream-skin`，客户端与宿主均跳过本模块安装
8. 出厂默认皮肤：`FACTORY_SKIN_ID` 由上游 `nebula` 改为 `ember`（首次安装 /「恢复出厂设置」）
9. AUTH-K：宿主持久化请求经 `appearanceHostRequest`（`globalThis.fetch.bind`），禁止裸 `fetch(`
10. 客户端入口：`browser-entry.js`（包根，非 src）由 `scripts/build-browser.mjs` 拼接为经典脚本；AUTH-K 仍只扫描 `src/client.js` 保留通道
11. Host API 接入 `nativeAuth.requestRejection`；文件夹图链校验前缀 `auriga/appearance/api`
12. 卸载后丢弃迟到的 host restore（`sessionAlive` / 清空 `onHostReady`）
