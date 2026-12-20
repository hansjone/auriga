# Auriga DSH 插件契约

## 宿主和身份

Auriga 插件使用客户端协议主版本 1。DSH 在本地或 Linux 容器中使用同一个插件入口。独立使用时为 `standalone`，连接平台时为 `connect`。客户端从实际会话读取平台连接状态。

云端客户端由站点单独登记。管理员从管理台打开维护入口，在插件内按需启用多用户。门户只列出当前成员获准使用的客户端，管理员通过门户进入同样使用成员身份。客户端所在容器、工作目录和名称都不能证明访问权限。部署及验收见 [云端 DSH](../../deploy/compose/real-dsh/README.md)。

## 桌面登录与凭据

- 设备登录与本地会话使用 [连接配置](local-login.md) 和 [认证协议](shell-auth.schema.json)。访问平台的业务请求仅使用 [已登记的操作](shell-business-operations.json)。
- [桌面代理](shell-auth-host.md)校验登录会话并管理设备凭据。消息网络注册需要当前会话的设备证明。Windows 和 Linux 桌面包分别校验自己的原生辅助程序。
- 云端门户使用当前成员的入口会话和客户端工作进程。资源请求按当前成员、工作进程和会话代次校验。多用户启用时暂停消息网络。

## 客户端资源与界面

插件使用随包发布的本地面板。浏览器必须验证版本、相对入口和完整性。设置页和外壳都使用 DSH 原生准入和受信浏览器来源。面板发布检查使用 [面板清单](panel-manifest.schema.json)，相关签名验证见 [发布检查](../../deploy/bootstrap/panel/verify-plugin.mjs)。

修改身份步骤或连接配置后，在仓库根目录执行 `pnpm --filter auriga-dsh gen:steps`，检查生成的 TypeScript 定义。控制面和业务请求覆盖范围见 [调用清单](shell-auth-call-sites.json)。
