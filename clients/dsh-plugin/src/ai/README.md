# Auriga 模型接入：只供应 Key，通信归 DSH 原生

生产入口为 `native-credentials.js`。Auriga 不再注册自定义 LlmAdapter，不转换消息、不解析 JSON/SSE、不管理上下文、输出长度、思考或工具调用协议。

## 内置供应商与模型

Desktop 从不可变发行 defaults 的 platformOrigin 生成原生 `llm-pi-ai` 配置：

- provider：`auriga`
- api：`openai-completions`
- baseURL：发行平台 origin + `/ai/v1`
- models：`[{ id: 'auriga' }]`
- apiKeyEnv：`AURIGA_MODEL_API_KEY`

沿用 DSH 原生 OpenAI 供应商、模型设置、请求、流式响应、工具调用与参数默认。Auriga 不声明自定义容量、tokenizer、maxTokens。配置首先属于单一原生 llm-pi-ai 实例的 bundle 默认层。DSH 保存原生设置会整字典替换 providers，因此 Desktop 启动时检查用户/profile/home 合成后的配置：仅在缺少 auriga 项时，通过公开 settings.patch + expectedRevision 补入 providers.auriga；官方写入器负责锁、原子保存、失败回滚及动态应用，最多重试三次 CAS 冲突。check 模式不执行迁移；不使用会锁死个人字典编辑的最终 overlay。显式 auriga 配置仍予保留，个人供应商可继续编辑。删除 auriga 后下次 Desktop 启动会恢复；这是单次启动迁移，不是第二套模型注册表或运行中设置合并服务。默认模型 auriga/auriga 也仅在 bundle 层提供，不覆盖用户已保存的模型选择。

## 登录与三天 Key

Auriga 登录后通过 OS 校验的固定 broker `/host/model-key` 接缝获取 AI audience 专用 Bearer Key，写入 DSH 公共 credentials 引用。DSH 原生适配器每次调用按引用解析 Key，轮换无需重建 Adapter 或重启。

复用平台已有 `urn:auriga:ai-gateway` resource 换票。其最大有效期 3 天，但不能超过设备身份/会话实际期限，`expiresAt` 以服务端验证后的值为准，不伪造完整 72 小时。此 Key 不是平台通用登录 access token，也不是独立的长效用户 API Key 服务。权限与吊销仍由服务端设备/会话绑定约束。

broker 缓存同一身份的 Key，不在每次对话换票；临近到期换新。仅成功获取有效且与当前存储不同的原始 Key 时更新 DSH credentials；相同 Key 仅更新生命周期元数据，不重复落盘。刷新失败、启动、退出、会话吊销、身份切换、到期、卸载及关闭均保留已有值，不 set/unset，不向凭据库写入拒用标记，也不将 resolve 结果替换为标记。无新 Key 时本地授权状态仍可失效，保留值是否有效由服务端判断。

收到空 Key、拒用标记或不符合原始 HTTP Bearer Key 格式的内容时拒绝写入。旧客户端若已用拒用标记覆盖凭据，不能自动还原丢失值，须成功获取一次真实新 Key。

Key 不放配置、浏览器快照、模型目录、日志或错误正文。DSH 默认 credentials-local 使用宿主凭据文件保存，遵循它自身权限和存储机制；不能把它宣称为 DPAPI 加密。broker 的平台登录凭据保管机制不变。

源码回归覆盖：启动及延迟路由保留旧值、会话吊销/退出保留、刷新失败和到期保留、相同 Key 不重复写、真实轮换写入及异常 Key 拒写。源码测试通过不等于已构建、安装或现场模型调用通过。

## 统一凭据维护的边界

平台认证 Broker 是唯一的签发、换票和身份权威；模型生命周期仅负责把该权威提供的 AI audience 凭据同步到 DSH 公共 credentials，不维护另一份平台 refresh token。平台与模型 audience 不得混用。

本地 IPC/认证快照短暂不可用时暂停取新 Key；恢复后核对新的权威授权范围。明确登出、吊销、账号切换会使本地授权状态失效并丢弃未完成取票的迟到响应，但不覆盖已保存 Key。生命周期期限同时检查墙钟与单调时钟，不能靠系统时间回拨延长；原生模型调用实际使用保留 Key 时，其授权、期限及吊销仍由 AI 后端强制校验。

公共 credentials.set 是异步接口，不提供 CAS/取消。客户端可以立即使本地状态失效并拒绝尚未写入的迟到结果；已经开始的有效新 Key 写入允许完成，不追加回滚或拒用标记写入。写入串行化以保持后续有效新 Key 的更新顺序。

原生模型请求与流式处理仍由 DSH 管理。没有原生公开的认证失败回调时，Auriga 不劫持网络、不自动重放已经提交或开始流式输出的生成请求；统一 Key 维护不等于模型请求可以无条件透明重试。

## 兼容代码边界

同目录旧 `index.js`/`installation.js`/`request.js`/`response.js` 是先前自定义 Adapter 的保留实现与回归材料，不再被生产 local/runtime 导入，不代表当前生产架构。不得重新启用它以代理原生模型通信。其历史响应兼容测试通过也不是现场模型生成成功证据。

## 本轮源码验证（2026-11-29）

统一授权标识、模型生命周期、runtime、shell-state 与 broker modelKey 集成回归 78/78 通过，插件 TypeScript 检查通过。覆盖暂失保留与暂停、同 scope 恢复、明确退出/账号及 epoch 切换、双时钟到期、刷新超时、迟到响应和旧 expiry 写入竞态。此结果不代表安装版或真实平台生成已验收。

已知未覆盖能力：原生 provider 没有本轮接入的公开认证失败回调，因此未过期 Key 被服务端拒绝时，重复 modelKey 读取仍可能命中缓存。本轮不私自拦截或重放生成流；未来需公开回调及按凭据版本/授权代隔离的强制刷新协议。

## 验收

验证发布 overlay 中只有原生 auriga route，无重复 Adapter；登录安装引用、真实新 Key 轮换更新、退出保留原值；真实 DSH 原生 Adapter 请求到固定平台且模型为 auriga。未安装新整包之前，现有客户端仍运行原来的实现。构建、安装、原生对话及现场权限验收分别记录，不以单元测试代替业务成功。
