# Auriga 桌面记忆库

全新的 Auriga 默认 Vault 会在 Git 可用时初始化独立的 `main` 分支并提交模板。Git 暂不可用或初始化失败时，Markdown、搜索、回收站和 MCP 仍可使用，待下次启动尝试完成初始提交。已有非 Git 库和外部 Obsidian 库保留原版本管理方式。已有仓库直接沿用当前分支、历史和远程配置。

在「记忆 → 版本管理」查看本地提交和运行时信息、开关自动提交，或配置远程同步。首次配置远程前请确认它允许存放这些记忆，建议使用私有仓库。新配置的远程需要单独启用自动推送。

记忆库、MCP 工具和模板来自 MIT 许可的 `hansjone/dsh-memwiki` `58ca6a4430f24bf955bd1151648de657396d568d`。宿主、页面和 MCP 入口随 Auriga 桌面核心离线构建，开箱可用。

在 Auriga 桌面选择「外观」旁的「记忆」，右侧可以查看当前目录、选择已有 Markdown 或 Obsidian 目录，或恢复 Auriga 默认目录。现有 `MEMWIKI_DIR`、旧版 JSON 设置和 DSH 个人 MCP 配置继续生效。默认 Vault 位于安装记录指定的数据目录下的 `memwiki`。凭据和访问日志位于同一数据根下单独的 `memwiki-private`，Windows 继续使用绑定当前用户的 DPAPI。首次使用凭据库时导入现有凭据文件和访问记录，保留旧文件供旧客户端使用。

Git 不影响 Markdown、全文搜索、MCP、月度日志和回收站。可以在「版本管理」启用本地提交，再按需添加远程仓库。自动推送默认关闭，各记忆库独立保存选项。合并操作将源页备份到回收站。

在安装目录运行 `bin\auriga-desktop.cmd memwiki setup codex` 可生成外部 Agent 的 MCP 接入配置。也可选 `claude` 或 `cursor`。配置使用当前实际目录。切换 Vault 或更换桌面发行版后，重新生成外部客户端的配置并重新连接。

Auriga 桌面启动时通过 DSH Skill Registry 注册内置的 `memwiki` Skill，供本机桌面用户查询和记录个人记忆。内置 Skill 随桌面版本更新。
