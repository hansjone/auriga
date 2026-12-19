export interface paths {
  '/admin/agents': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * 查看租户内可维护的云端 Agent
     * @description 只返回当前入口获准访问的已登记实例。不会分配、启动或换版。已启用独立部署但没有可见实例时列表为空。未启用的站点不提供此入口。
     */
    get: operations['listManagedCloudAgents'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/agents/{instanceId}/open': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * 打开独立维护环境
     * @description 使用当前浏览器会话，检查 Origin、CSRF、访问版本和实时授权。短时票据仅可在本入口兑换一次，不接受客户端自报身份。
     */
    post: operations['openCloudAgentMaintenance'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/agents/{instanceId}/access': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * 在未开启多用户时指定或撤销唯一使用人
     * @description 仅管理台会话。检查 Origin、CSRF 和十分钟内二次验证，按当前版本原子变更。撤销不清空个人文件。
     */
    post: operations['setCloudAgentAccess'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/agents/{instanceId}/sharing': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * 切换多用户或恢复消息网络
     * @description 要求同一次管理台登录已进入当前部署的维护界面。对未分配实例开启多用户时先暂停消息，初始名单为空。关闭时撤销全部共享成员并保留个人数据，消息仍暂停，须单独确认恢复。
     */
    post: operations['setCloudAgentSharing'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/agents/{instanceId}/members': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * 增加或移除一名共享成员
     * @description 要求实例已开启多用户。单人增删只改变该成员的门户访问权。移除不删除持久化文件。
     */
    post: operations['setCloudAgentMember'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/me/agents': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * 查看授权给本人的全部云端 Agent
     * @description 只返回当前入口获准访问的已登记实例。不会分配、启动或换版。已启用独立部署但没有可见实例时列表为空。未启用的站点不提供此入口。
     */
    get: operations['listMyCloudAgents'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/me/agents/{instanceId}/open': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * 打开自己的 Agent 使用环境
     * @description 使用当前浏览器会话，检查 Origin、CSRF、访问版本和实时授权。短时票据仅可在本入口兑换一次，不接受客户端自报身份。
     */
    post: operations['openMyCloudAgent'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/members/{memberId}/placement': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * 读取成员分配及独立授权
     * @description 租户来自可信认证上下文；目标对象跨租户或不存在均404。每次重新检查有效管理会话和权限。
     */
    get: operations['getMemberDshPlacement'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/members/{memberId}/dedicated-entitlement': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    /**
     * 授予或撤销独立授权
     * @description 租户来自可信认证上下文；目标对象跨租户或不存在均404。每次重新检查有效管理会话和权限。写入还要求 Origin/CSRF 和严格600秒内step-up；未来时间拒绝。幂等键按租户、操作者、操作、目标及完整请求指纹24小时持久化；同键异请求409，先查已有幂等结果再核原If-Match。
     */
    put: operations['setMemberDshDedicatedEntitlement'];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/members/{memberId}/placement-switches/lookup': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * 按原幂等键恢复切换查询
     * @description 租户来自可信认证上下文；目标对象跨租户或不存在均404。每次重新检查有效管理会话和权限。
     */
    get: operations['findDshPlacementSwitch'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/placement-rebuild-plans': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * 读取历史维护计划
     * @description 租户来自可信认证上下文；目标对象跨租户或不存在均404。每次重新检查有效管理会话和权限。
     */
    get: operations['listDshRebuildPlans'];
    put?: never;
    /**
     * 持久化维护名单及继续独立选择
     * @description 租户来自可信认证上下文；目标对象跨租户或不存在均404。每次重新检查有效管理会话和权限。写入还要求 Origin/CSRF 和严格600秒内step-up；未来时间拒绝。幂等键按租户、操作者、操作、目标及完整请求指纹24小时持久化；同键异请求409，先查已有幂等结果再核原If-Match。
     */
    post: operations['createDshRebuildPlan'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/placement-rebuild-plans/{planId}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * 读取维护名单
     * @description 租户来自可信认证上下文；目标对象跨租户或不存在均404。每次重新检查有效管理会话和权限。
     */
    get: operations['getDshRebuildPlan'];
    /**
     * 替换尚未执行的维护名单
     * @description 租户来自可信认证上下文；目标对象跨租户或不存在均404。每次重新检查有效管理会话和权限。写入还要求 Origin/CSRF 和严格600秒内step-up；未来时间拒绝。幂等键按租户、操作者、操作、目标及完整请求指纹24小时持久化；同键异请求409，先查已有幂等结果再核原If-Match。
     */
    put: operations['updateDshRebuildPlan'];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/placement-rebuild-plans/{planId}/start': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * 确认导出窗口后批量重建
     * @description 租户来自可信认证上下文；目标对象跨租户或不存在均404。每次重新检查有效管理会话和权限。写入还要求 Origin/CSRF 和严格600秒内step-up；未来时间拒绝。幂等键按租户、操作者、操作、目标及完整请求指纹24小时持久化；同键异请求409，先查已有幂等结果再核原If-Match。
     */
    post: operations['startDshRebuildPlan'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/placement-rebuild-plans/{planId}/progress': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * 读取逐成员持久化进度
     * @description 租户来自可信认证上下文；目标对象跨租户或不存在均404。每次重新检查有效管理会话和权限。
     */
    get: operations['getDshRebuildProgress'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/placement-migration-candidates': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * 发现待迁移成员和旧实例
     * @description 租户来自可信认证上下文；目标对象跨租户或不存在均404。每次重新检查有效管理会话和权限。
     */
    get: operations['listDshMigrationCandidates'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/placement-rebuild-plans/preflight': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * 预检所选成员和目标模式
     * @description 租户来自可信认证上下文；目标对象跨租户或不存在均404。每次重新检查有效管理会话和权限。
     */
    post: operations['preflightDshRebuildPlan'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/shared-pools/{poolId}/recover-empty': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * 请求节点重新验证并恢复无会话历史的共享池
     * @description 租户来自可信认证上下文；目标对象跨租户或不存在均404。每次重新检查有效管理会话和权限。写入还要求 Origin/CSRF 和严格600秒内step-up；未来时间拒绝。幂等键按租户、操作者、操作、目标及完整请求指纹24小时持久化；同键异请求409，先查已有幂等结果再核原If-Match。
     */
    post: operations['requestDshEmptyPoolRecovery'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/placement-rebuild-plans/{planId}/operations/{operationId}/fresh-shared': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * 为指定旧独享实例的成员准备空共享工作区，保留旧数据
     * @description 租户来自可信认证上下文；目标对象跨租户或不存在均404。每次重新检查有效管理会话和权限。写入还要求 Origin/CSRF 和严格600秒内step-up；未来时间拒绝。幂等键按租户、操作者、操作、目标及完整请求指纹24小时持久化；同键异请求409，先查已有幂等结果再核原If-Match。
     */
    post: operations['requestDshFreshSharedWorkspace'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/placement-rebuild-plans/{planId}/operations/{operationId}/archive-copy': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * 读取旧工作区归档证据状态
     * @description 租户来自可信认证上下文；目标对象跨租户或不存在均404。每次重新检查有效管理会话和权限。
     */
    get: operations['getDshLegacyArchiveStatus'];
    put?: never;
    /**
     * 请求原节点复制归档旧工作区
     * @description 租户来自可信认证上下文；目标对象跨租户或不存在均404。每次重新检查有效管理会话和权限。写入还要求 Origin/CSRF 和严格600秒内step-up；未来时间拒绝。幂等键按租户、操作者、操作、目标及完整请求指纹24小时持久化；同键异请求409，先查已有幂等结果再核原If-Match。
     */
    post: operations['requestDshLegacyArchiveCopy'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/placement-rebuild-plans/{planId}/operations/{operationId}/confirm-legacy-purge': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * 确认成员已进入新工作区后清理指定旧独享实例
     * @description 租户来自可信认证上下文；目标对象跨租户或不存在均404。每次重新检查有效管理会话和权限。写入还要求 Origin/CSRF 和严格600秒内step-up；未来时间拒绝。幂等键按租户、操作者、操作、目标及完整请求指纹24小时持久化；同键异请求409，先查已有幂等结果再核原If-Match。
     */
    post: operations['confirmDshLegacyPurge'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/placement-capacity': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * 轮询实时池容量与全池影响
     * @description 租户来自可信认证上下文；目标对象跨租户或不存在均404。每次重新检查有效管理会话和权限。
     */
    get: operations['getDshPlacementCapacity'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/placement-capacity-status': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * 读取池状态及可用的逐池权威内存观测
     * @description 租户来自可信认证上下文；目标对象跨租户或不存在均404。每次重新检查有效管理会话和权限。
     */
    get: operations['getDshPlacementCapacityStatus'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/placement-maintenance-impacts': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * 独立于内存观测读取持久化全池影响
     * @description 租户来自可信认证上下文；目标对象跨租户或不存在均404。每次重新检查有效管理会话和权限。
     */
    get: operations['getDshPlacementMaintenanceImpacts'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/me/placement/open': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * 创建或打开本人权威分配
     * @description 仅 portal 会话；租户和成员来自认证上下文，验证 Origin/CSRF。
     *     首次创建默认 shared；维护窗口旧成员先批量重建，不隐式删除旧数据。
     *     同成员串行分配，容量及统一资源授权不匹配拒绝；非ready不发票。
     *     ready 返回60秒一次性签名票据，交换前再次核权威 epoch。
     *     URL 由可信部署入口映射产生；具体交换见 shared-dsh/README.md。
     */
    post: operations['openMyDshPlacement'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/me/placement': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** 读取本人当前分配 */
    get: operations['getMyDshPlacement'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/members/{memberId}/placement-switches': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * 提权到独立或降权回共享
     * @description ctx=admin，workspace.placements.write，600秒内 step-up，Origin/CSRF。
     *     tenant 来自可信上下文，memberId 必须属于该租户。UAC 与邀请成员规则一致。
     *     If-Match 必须匹配当前分配修订；每成员最多一个在途操作。
     *     Idempotency-Key 按租户、操作者、成员及请求指纹绑定；同键异请求返回409。
     *     在模式提交前停止并证明旧执行全部结束，销毁旧会话，增加 epoch，撤销旧票据及连接。
     *     文件保留策略固定为封存本人文件30天并创建空工作区，会话始终丢弃。
     */
    post: operations['createDshPlacementSwitch'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/placement-switches/{operationId}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** 读取模式切换结果 */
    get: operations['getDshPlacementSwitch'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/ops/backups/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    post?: never;
    delete: operations['deleteOpsBackup'];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/ops/upgrades': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get: operations['getOpsUpgrades'];
    put?: never;
    post: operations['registerOpsUpgrade'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/ops/backups': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get: operations['getOpsBackups'];
    put?: never;
    post: operations['triggerOpsBackup'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/ops/backups/plan': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put: operations['configureOpsBackup'];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/ops/backups/{id}/tickets': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post: operations['issueOpsBackupTicket'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/ops/backups/{id}/download': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post: operations['downloadOpsBackup'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/me/instances': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get: operations['listMyInstances'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/me/instance/open': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * 打开我的默认实例
     * @description 没有实例时按配额创建；已停止时启动（desired=running）。立即返回，前端用 `/instances/{id}/events` 等 ready，
     *     然后跳到 entryUrl。准入满时返回 429 `workspace.admission_full` 和 Retry-After。
     */
    post: operations['openMyInstance'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/instances/{instanceId}': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        instanceId: components['parameters']['InstanceId'];
      };
      cookie?: never;
    };
    /** @description 主人或有 workspace.instances.read 权限的人可以查看。 */
    get: operations['getInstance'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/instances/{instanceId}/events': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        instanceId: components['parameters']['InstanceId'];
      };
      cookie?: never;
    };
    /**
     * 订阅实例状态（SSE）
     * @description 每次状态变化发 `event: instance`，data 是 Instance 的 JSON。连接建立时先发一次当前状态。
     */
    get: operations['streamInstance'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/instances/{instanceId}/start': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        instanceId: components['parameters']['InstanceId'];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    post: operations['startInstance'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/instances/{instanceId}/stop': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        instanceId: components['parameters']['InstanceId'];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    post: operations['stopInstance'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/instances/{instanceId}/restart': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        instanceId: components['parameters']['InstanceId'];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description 有待重启的变更（pendingRestart）时，用户可以自己选时机重启。 */
    post: operations['restartInstance'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/instances': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get: operations['listInstances'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/instances/{instanceId}': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        instanceId: components['parameters']['InstanceId'];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    post?: never;
    delete: operations['deleteInstance'];
    options?: never;
    head?: never;
    patch: operations['updateInstance'];
    trace?: never;
  };
  '/admin/nodes': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get: operations['listNodes'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/nodes/{nodeId}': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        nodeId: components['parameters']['NodeId'];
      };
      cookie?: never;
    };
    get: operations['getNode'];
    put?: never;
    post?: never;
    /** @description 吊销节点证书。节点上还有实例时 409 workspace.node_not_empty（先 drain 并迁走）；`force=true` 时立即吊销证书、断开会话，节点上的实例全部标记为待迁移，并写审计（用于节点证书泄露的应急处置）。 */
    delete: operations['revokeNode'];
    options?: never;
    head?: never;
    patch: operations['updateNode'];
    trace?: never;
  };
  '/admin/nodes/{nodeId}/drain': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        nodeId: components['parameters']['NodeId'];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description 不再调度新实例到这个节点；已有实例在空闲时迁走。 */
    post: operations['drainNode'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/join-tokens': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get: operations['listJoinTokens'];
    put?: never;
    post: operations['createJoinToken'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/join-tokens/{tokenId}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post?: never;
    delete: operations['deleteJoinToken'];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/runtimes': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get: operations['listRuntimes'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/runtimes/default': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    /** @description 切换默认 DSH 版本。已有实例的规格代数加一并标为 pendingRestart，按灰度策略在空闲时重启。 */
    put: operations['setDefaultRuntime'];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/instance/self': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get: operations['getInstanceSelf'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/instance/heartbeat': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** 插件上报活动（每 30 秒，以及计数变化时） */
    post: operations['postInstanceHeartbeat'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/connect/manifest': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * 连接模式插件的接入清单
     * @description 需要 ptyp=device 的访问令牌（设备授权流程获得）。
     */
    get: operations['getConnectManifest'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
}
export type webhooks = Record<string, never>;
export interface components {
  schemas: {
    CloudAgentList: {
      items: components['schemas']['CloudAgent'][];
    };
    CloudAgent: {
      instanceId: components['schemas']['Uuid'];
      name: string;
      /** @enum {string} */
      mode: 'unpublished' | 'personal' | 'shared';
      /** @enum {string} */
      status: 'ready' | 'unavailable';
      accessVersion: components['schemas']['CloudVersion'];
      /** @description 管理入口显示的宿主机登记镜像 ID。不可用时只表示最近记录。 */
      imageId?: string;
      /** @description 仅在管理入口返回指定的使用人。 */
      memberId?: components['schemas']['Uuid'];
      /** @description 仅管理入口返回共享名单。无成员时省略，门户不返回。 */
      sharedMemberIds?: components['schemas']['Uuid'][];
    };
    /** @description 绑定准确部署和授权版本，由客户端原样回传。 */
    CloudVersion: string;
    CloudAccessVersion: {
      accessVersion: components['schemas']['CloudVersion'];
    };
    CloudAccessChange: {
      accessVersion: components['schemas']['CloudVersion'];
      /** @description 同租户有效成员的账号 ID。显式 null 撤销。 */
      memberId: components['schemas']['Uuid'] | null;
    };
    CloudSharingChange: {
      accessVersion: components['schemas']['CloudVersion'];
      /** @enum {string} */
      action: 'enable' | 'disable' | 'resume';
    };
    CloudMemberChange: {
      accessVersion: components['schemas']['CloudVersion'];
      /** @enum {string} */
      action: 'add' | 'remove';
      memberId: components['schemas']['Uuid'];
    };
    CloudOpenRequest: {
      accessVersion: components['schemas']['CloudVersion'];
    };
    CloudAgentOpen: {
      ticket: string;
      /**
       * Format: uri
       * @description 仅允许平台实例源的 /_auriga/cloud-ticket 或 IP 模式门户源 /i/<入口 UUID>/_auriga/cloud-ticket。浏览器向其 POST 仅含 ticket 的 JSON，由 204 响应写入实例凭据。票据不得出现在 URL、日志或持久存储。
       */
      exchangeUrl: string;
      /**
       * Format: int64
       * @description 过期时间，Unix 秒
       */
      expiresAt: number;
    };
    DshRebuildPlanRequest: {
      members: components['schemas']['DshRebuildMember'][];
      reason: string;
      /** Format: int64 */
      exportUntil?: number;
    };
    DshRebuildPlan: {
      /** Format: uuid */
      planId: string;
      /** Format: int64 */
      revision: number;
      /** @enum {string} */
      state: 'draft' | 'running' | 'completed' | 'blocked';
      members: components['schemas']['DshRebuildPlanMember'][];
      reason: string;
      /** Format: int64 */
      exportUntil?: number;
    };
    DshRebuildProgress: {
      /** Format: uuid */
      planId: string;
      /** Format: int64 */
      revision: number;
      /** @enum {string} */
      state: 'running' | 'completed' | 'blocked';
      members: components['schemas']['DshRebuildMemberProgress'][];
    };
    DshRebuildMemberProgress: {
      /** Format: uuid */
      memberId: string;
      /** Format: uuid */
      operationId?: string;
      /** Format: int64 */
      revision: number;
      sessionsDiscarded: boolean;
      workspaceEmpty: boolean;
      legacyPurgeState?: components['schemas']['DshLegacyPurgeState'];
      displayName?: string;
      legacyInstanceName?: string;
      action?: string;
      /** @enum {string} */
      state:
        | 'accepted'
        | 'fencing'
        | 'draining'
        | 'preparing'
        | 'committing'
        | 'succeeded'
        | 'failed'
        | 'blocked';
      /** @enum {string} */
      failureCode?:
        | 'capacity'
        | 'stop-unconfirmed'
        | 'prepare-failed'
        | 'revoked'
        | 'recovery-required';
    } & (unknown & unknown);
    DshRebuildPlanMember: {
      /** Format: uuid */
      memberId: string;
      /** Format: uuid */
      legacyInstanceId: string;
      targetMode: components['schemas']['DshInstanceMode'];
      displayName?: string;
      legacyInstanceName?: string;
    };
    DshLegacyInstance: {
      /** Format: uuid */
      instanceId: string;
      name: string;
      phase: string;
      ready: boolean;
      sharedRebuildHold: boolean;
    };
    DshMigrationCandidate: {
      /** Format: uuid */
      memberId: string;
      displayName?: string;
      email?: string;
      memberType?: string;
      memberStatus?: string;
      dedicatedEntitled: boolean;
      hasPlacement: boolean;
      /** @enum {string} */
      currentMode: 'legacy' | 'shared' | 'dedicated';
      legacyInstances: components['schemas']['DshLegacyInstance'][];
      /** @enum {string} */
      eligibility:
        | 'eligible'
        | 'multiple_legacy_instances'
        | 'already_migrated'
        | 'rebuild_hold'
        | 'no_legacy_instance';
      eligibilityReason: string;
    };
    DshMigrationCandidates: {
      items: components['schemas']['DshMigrationCandidate'][];
      /** Format: int64 */
      total: number;
    };
    DshRebuildSummary: {
      /** Format: uuid */
      planId: string;
      /** Format: int64 */
      revision: number;
      /** @enum {string} */
      state: 'draft' | 'running' | 'completed' | 'blocked';
      reason: string;
      /** Format: int64 */
      exportUntil?: number;
      /** Format: int64 */
      memberCount: number;
      started: boolean;
    };
    DshRebuildHistory: {
      items: components['schemas']['DshRebuildSummary'][];
    };
    DshPreflightRequest: {
      members: components['schemas']['DshRebuildMember'][];
    };
    DshMemberCheck: {
      dedicatedEntitled: boolean;
      /** Format: uuid */
      memberId: string;
      eligible: boolean;
      reason: string;
    };
    DshPreflight: {
      items: components['schemas']['DshMemberCheck'][];
      /** @enum {string} */
      capacityStatus: 'unknown';
    };
    /**
     * @description 与 NodeControl 的 InstancePhase 对应；scheduling 是还没分配到节点。
     * @enum {string}
     */
    InstancePhase:
      | 'scheduling'
      | 'absent'
      | 'preparing'
      | 'migrating'
      | 'starting'
      | 'running'
      | 'pending_restart'
      | 'stopping'
      | 'stopped'
      | 'deleting'
      | 'failed';
    Resources: {
      cpuMillis?: number;
      memoryMb?: number;
      diskGb?: number;
    };
    Instance: {
      id: components['schemas']['Uuid'];
      tenantId: components['schemas']['Uuid'];
      ownerId: components['schemas']['Uuid'];
      name: string;
      /** @enum {string} */
      runtime: 'docker' | 'linux_process' | 'windows_process';
      /** @enum {string} */
      desired: 'running' | 'stopped';
      phase: components['schemas']['InstancePhase'];
      ready: boolean;
      generation: number;
      observedGeneration: number;
      /** @enum {string} */
      managedNetworkState?:
        | 'unconfigured'
        | 'pending'
        | 'ready'
        | 'deferred'
        | 'disabled'
        | 'stopped';
      /** @enum {string|null} */
      managedNetworkReason?:
        'issuer_unavailable' | 'permission_denied' | 'session_revoked' | null;
      pendingRestart: boolean;
      pendingRestartReasons?: (
        'dsh_version' | 'plugins' | 'config' | 'resources'
      )[];
      alwaysOn: boolean;
      dshVersion: string;
      resources: components['schemas']['Resources'];
      node: {
        id: components['schemas']['Uuid'];
        name: string;
      } | null;
      error: {
        code: string;
        message?: string;
        attempts?: number;
      } | null;
      /** Format: date-time */
      lastActivityAt?: string;
      /**
       * Format: date-time
       * @description 按当前闲置状态预计的回收时间。
       */
      idleStopAt?: string;
      /** Format: date-time */
      nextWakeAt?: string;
      /** @description 浏览器入口：门户上的 `/open/<实例 id>`（edge 换票后跳到实例子域；只有 IP 的部署直接是 `/i/<实例 id>/`）。 */
      entryUrl: string;
      /** Format: date-time */
      createdAt: string;
      /** Format: date-time */
      updatedAt: string;
    };
    OpenResult: {
      instance: components['schemas']['Instance'];
      created: boolean;
    };
    Node: {
      id: components['schemas']['Uuid'];
      name: string;
      hostname: string;
      /** @enum {string} */
      os: 'linux' | 'windows';
      /** @enum {string} */
      arch: 'amd64' | 'arm64';
      agentVersion: string;
      drivers: ('docker' | 'linux_process' | 'windows_process')[];
      /** @enum {string} */
      status: 'online' | 'offline' | 'draining' | 'revoked';
      schedulable: boolean;
      labels: {
        [key: string]: string;
      };
      capacity: {
        cpuMillis?: number;
        memoryMb?: number;
        diskGb?: number;
        maxInstances?: number;
      };
      usage?: {
        cpuMillisUsed?: number;
        memoryMbUsed?: number;
        diskGbUsed?: number;
        instancesRunning?: number;
        instancesTotal?: number;
      };
      /** @description 绝对值超过 5000 时管理台告警。 */
      clockSkewMs?: number;
      /** Format: date-time */
      lastSeenAt?: string;
      /** Format: date-time */
      certificateExpiresAt?: string;
      /** Format: date-time */
      joinedAt: string;
    };
    JoinToken: {
      id: components['schemas']['Uuid'];
      name?: string;
      /** Format: date-time */
      expiresAt: string;
      createdBy: components['schemas']['Uuid'];
      /** Format: date-time */
      createdAt: string;
    };
    Runtime: {
      /** @description DSH 版本。 */
      version: string;
      artifacts: {
        artifactId: string;
        /** @enum {string} */
        os: 'linux' | 'windows';
        /** @enum {string} */
        arch: 'amd64' | 'arm64';
        digest: string;
        sizeBytes?: number;
        /** @description Docker 驱动的实例镜像（带 digest）。 */
        image?: string;
      }[];
      /** @description 正在使用该版本的实例数。 */
      instances: number;
      /** Format: date-time */
      createdAt: string;
    };
    ProtocolInfo: {
      current: number;
      minSupported: number;
    };
    HeartbeatRequest: {
      pluginVersion: string;
      dshVersion: string;
      /** @description 插件看到的活动；四个计数字段必须存在，显式 null 表示未知。workspace 仅在四项均为 0、health.ok 为 true 且节点 CPU 观测也新鲜空闲时回收；未知或健康故障保护运行，但不冒充用户活动。 */
      activity: {
        /** @description 正在执行的对话轮次；null 表示未知。 */
        runningTurns: number | null;
        /** @description 打开的终端；null 表示未知。 */
        openTerminals: number | null;
        /** @description 在线的 IM 机器人连接；null 表示未知。 */
        activeImBots: number | null;
        /** @description 打开着的浏览器 / 桌面端连接；null 表示未知。 */
        connectedClients: number | null;
        /**
         * Format: date-time
         * @description 最近一次用户操作。
         */
        lastInteractionAt?: string;
      };
      health: {
        ok: boolean;
        problems?: string[];
      };
    };
    HeartbeatResponse: {
      /** Format: date-time */
      serverTime: string;
      protocol: components['schemas']['ProtocolInfo'];
      /** @default 30 */
      nextHeartbeatSeconds: number;
      /** @description 有待重启的变更，插件可以在界面提示用户。 */
      pendingRestart?: boolean;
    };
    ConnectManifest: {
      protocol: components['schemas']['ProtocolInfo'];
      account: {
        id: components['schemas']['Uuid'];
        displayName: string;
        tenantName: string;
      };
      /** @description 键是写进 DSH 配置的名字。地址必须与平台 apiBase 同源，用 aud=auriga.ai-gateway 的访问令牌鉴权（Authorization: Bearer）；插件拒绝其他地址。 */
      mcpServers: {
        [key: string]: {
          /** Format: uri */
          url: string;
        };
      };
      /** @description 键是写进 DSH 配置的名字。OpenAI 兼容接口，地址必须与平台 apiBase 同源，用 aud=auriga.ai-gateway 的访问令牌鉴权。 */
      modelProviders: {
        [key: string]: {
          /** Format: uri */
          baseUrl: string;
          models: {
            id: string;
            displayName?: string;
            contextWindow?: number;
          }[];
        };
      };
      panel: {
        /** Format: uri */
        manifestUrl: string;
        /** @description 面板签名公钥（Ed25519 JWK）。 */
        keys: components['schemas']['items'][];
      };
    };
    UnifiedResourceRef: {
      identity: components['schemas']['UnifiedResourceIdentity'];
      envelope: components['schemas']['Envelope'];
      /** @description Same-origin path only. Reject absolute URLs, authority paths, query, fragments, percent escapes, redirects and dot segments. */
      manifestDownloadPath: string;
      artifacts: components['schemas']['UnifiedArtifactDownload'][];
      lease: components['schemas']['UnifiedLease'];
      /** Format: int64 */
      releaseSequence: number;
      enabled: boolean;
      /**
       * Format: int64
       * @description Resource-assigned persisted per-installation CAS revision. Preserved by signature renewal and echoed by node/Desktop reports. Omission is transport-compatible only: never accept applied without a positive expected revision.
       */
      installationRevision?: number;
      /**
       * @description Preferred desired state when present. If absent on legacy data, derive ENABLED/DISABLED from enabled. REMOVED is an uninstall tombstone carrying the new installationRevision, retained until a matching removed acknowledgement and retired in the next generation. Reject unknown or unspecified values.
       * @enum {string}
       */
      desiredState?: 'ENABLED' | 'DISABLED' | 'REMOVED';
      /** @description Server-resolved scope policy. Omission means optional for earlier records. */
      installationMode?: components['schemas']['UnifiedInstallationMode'];
      downgradeAuthorization?: components['schemas']['UnifiedDowngradeAuthorization'];
    };
    UnifiedSelection: {
      identity: components['schemas']['UnifiedResourceIdentity'];
      /** @enum {string} */
      action: 'install' | 'enable' | 'disable' | 'remove';
    };
    UnifiedInstallationReport: {
      /** Format: uuid */
      clientId: string;
      identity: components['schemas']['UnifiedResourceIdentity'];
      /** Format: int64 */
      installationRevision: number;
      /** Format: int64 */
      selectionRevision: number;
      /** Format: int64 */
      generation: number;
      /** Format: int64 */
      observedGeneration: number;
      /** @enum {string} */
      state:
        | 'applying'
        | 'applied'
        | 'failed'
        | 'pending_restart'
        | 'superseded'
        | 'overridden'
        | 'expired'
        | 'revoked'
        | 'disabled'
        | 'removed';
      /** @enum {string} */
      reportSource: 'member' | 'node';
      errorCode?: string;
      observedAt: components['schemas']['Time'];
    } & unknown;
    UnifiedGuardianState: {
      /** Format: uuid */
      tenantId: string;
      /** Format: uuid */
      ownerId: string;
      /** Format: uuid */
      hostId: string;
      /** Format: int64 */
      selectionRevision: number;
      /** Format: int64 */
      generation: number;
      /** @enum {string} */
      state:
        | 'verifying'
        | 'active'
        | 'stopping'
        | 'isolating'
        | 'private_only'
        | 'blocked';
      /** @enum {string} */
      reason:
        | 'startup'
        | 'lease_expired'
        | 'revoked'
        | 'identity_changed'
        | 'clock_rollback'
        | 'verification_failed'
        | 'cleanup_failed';
      lease: components['schemas']['UnifiedLease'];
      processStopped: boolean;
      viewCleared: boolean;
      newSessionRequired: boolean;
    } & unknown;
    /** Format: uuid */
    Uuid: string;
    FieldError: {
      /** @description JSON Pointer，例如 `/email`。 */
      field: string;
      code: string;
      message?: string;
    };
    /** @description RFC 9457 问题详情。 */
    Problem: {
      /**
       * Format: uri-reference
       * @default about:blank
       */
      type: string;
      /** @description 英文短标题。 */
      title: string;
      status: number;
      /** @description 按 Accept-Language 返回的说明。 */
      detail?: string;
      /** Format: uri-reference */
      instance?: string;
      /**
       * @description 机器可读的错误码，形如 `<域>.<snake_case>`。
       * @example iam.login_tx_expired
       */
      code: string;
      /** @description 错误文案里的参数。 */
      params?: Record<string, never>;
      /** @description 字段级错误（validation_failed 时）。 */
      errors?: components['schemas']['FieldError'][];
      traceId?: string;
    };
    DshDedicatedEntitlement: {
      /** Format: uuid */
      memberId: string;
      granted: boolean;
      /** Format: int64 */
      revision: number;
    };
    /**
     * @description 物理进程共享模式；不表示取得容器 root 权限。
     * @enum {string}
     */
    DshInstanceMode: 'shared' | 'dedicated';
    /** @description epoch 是不可回退的授权代次；不向成员暴露物理 pool、路径或其他用户。 */
    DshPlacement: {
      /** Format: uuid */
      memberId: string;
      /** Format: uuid */
      placementId: string;
      mode: components['schemas']['DshInstanceMode'];
      /** Format: int64 */
      epoch: number;
      /** Format: int64 */
      revision: number;
      /** @enum {string} */
      state: 'pending' | 'ready' | 'switching' | 'unavailable';
    };
    DshMemberPlacement: {
      /** Format: uuid */
      memberId: string;
      entitlement: components['schemas']['DshDedicatedEntitlement'];
      placement?: components['schemas']['DshPlacement'];
    };
    DshEntitlementRequest: {
      granted: boolean;
      reason: string;
    };
    /** @description succeeded 不带 failureCode；failed/blocked 必须带；fromMode 与 targetMode 必须不同，服务端校验。 */
    DshPlacementSwitch: {
      /** Format: uuid */
      operationId: string;
      /** Format: uuid */
      memberId: string;
      fromMode: components['schemas']['DshInstanceMode'];
      targetMode: components['schemas']['DshInstanceMode'];
      /** @enum {string} */
      state:
        | 'accepted'
        | 'fencing'
        | 'draining'
        | 'preparing'
        | 'committing'
        | 'succeeded'
        | 'failed'
        | 'blocked';
      /** Format: int64 */
      revision: number;
      sessionsDiscarded: boolean;
      /** @enum {string} */
      failureCode?:
        | 'capacity'
        | 'stop-unconfirmed'
        | 'prepare-failed'
        | 'revoked'
        | 'recovery-required';
    } & (unknown & unknown);
    DshRebuildMember: {
      /** Format: uuid */
      memberId: string;
      /** Format: uuid */
      legacyInstanceId: string;
      targetMode: components['schemas']['DshInstanceMode'];
    };
    DshRebuildStartRequest: {
      /** @constant */
      exportConfirmed: true;
      /** @enum {string} */
      sessionPolicy: 'discard';
      /** @enum {string} */
      filePolicy: 'archive-and-reset';
    };
    /** @enum {string} */
    DshLegacyPurgeState:
      'authorized' | 'awaiting-entry' | 'queued' | 'confirmed' | 'failed';
    DshEmptyPoolRecoveryAccepted: {
      /** Format: uuid */
      poolId: string;
      /** Format: uuid */
      stopId: string;
      /** @enum {string} */
      state: 'stopping';
    };
    DshFreshSharedRequest: {
      /** Format: uuid */
      purgeLegacyInstanceId: string;
    };
    DshLegacyArchiveStatus: {
      /** Format: uuid */
      planId: string;
      /** Format: uuid */
      operationId: string;
      /** @enum {string} */
      state: 'not-requested' | 'requested' | 'unconfirmed' | 'verified';
    };
    DshPoolCapacity: {
      /** Format: uuid */
      physicalInstanceId: string;
      /** Format: int64 */
      registered: number;
      /** Format: int64 */
      active: number;
      /**
       * Format: int64
       * @constant
       */
      registeredLimit: 20;
      /**
       * Format: int64
       * @constant
       */
      activeLimit: 4;
      /**
       * Format: int64
       * @constant
       */
      perMemberActiveLimit: 1;
      /** Format: int64 */
      memoryUsedBytes: number;
      /** Format: int64 */
      memoryLimitBytes: number;
      /**
       * Format: int64
       * @constant
       */
      admissionMemoryPercent: 80;
      /**
       * Format: int64
       * @constant
       */
      workspaceBytesPerMember: 5368709120;
      /**
       * Format: int64
       * @constant
       */
      workspaceInodesPerMember: 100000;
      accepting: boolean;
    };
    Binding: {
      /** Format: uuid */
      tenantId: string;
      /** Format: uuid */
      memberId: string;
      /** Format: uuid */
      placementId: string;
      /** Format: uuid */
      physicalInstanceId: string;
      /** @enum {string} */
      mode: 'shared' | 'dedicated';
      /** Format: int64 */
      epoch: number;
      /** Format: int64 */
      revision: number;
    };
    GuardianImpact: {
      /**
       * Format: int64
       * @constant
       */
      schemaVersion: 1;
      /** Format: uuid */
      tenantId: string;
      /** Format: uuid */
      physicalInstanceId: string;
      /** Format: uuid */
      operationId: string;
      /** @enum {string} */
      reason:
        | 'resource-expired'
        | 'resource-revoked'
        | 'cancel-timeout'
        | 'credential-stop-unconfirmed'
        | 'crash';
      /** @constant */
      scope: 'pool';
      affected: components['schemas']['Binding'][];
      /** @enum {string} */
      state: 'stopping' | 'stopped' | 'blocked';
      /** Format: int64 */
      observedAt: number;
    };
    DshCapacitySnapshot: {
      /** Format: int64 */
      observedAt: number;
      /** Format: int64 */
      validUntil: number;
      pools: components['schemas']['DshPoolCapacity'][];
      impacts: components['schemas']['GuardianImpact'][];
    };
    DshPoolMemoryObservation: {
      /** Format: int64 */
      observedAt: number;
      /** Format: int64 */
      validUntil: number;
      /** Format: int64 */
      usedBytes: number;
      /** Format: int64 */
      limitBytes: number;
    };
    DshPoolObservation: {
      /** Format: uuid */
      physicalInstanceId: string;
      mode: components['schemas']['DshInstanceMode'];
      /** @enum {string} */
      state: 'pending' | 'ready' | 'blocked';
      /** Format: int64 */
      registered: number;
      /** Format: int64 */
      active: number;
      memory?: components['schemas']['DshPoolMemoryObservation'];
    };
    DshPoolCapacityStatus: {
      pools: components['schemas']['DshPoolObservation'][];
    };
    DshMaintenanceImpacts: {
      impacts: components['schemas']['GuardianImpact'][];
    };
    DshPlacementOpen: {
      placement: components['schemas']['DshPlacement'];
      ticket: string;
      /** Format: uri-reference */
      exchangeUrl: string;
      /** Format: int64 */
      expiresAt: number;
    };
    DshPlacementSwitchRequest: {
      targetMode: components['schemas']['DshInstanceMode'];
      reason: string;
      /** @enum {string} */
      sessionPolicy: 'discard';
      /**
       * @description 已定规则：本人文件封存30天，新模式空目录，会话丢弃；不允许客户端选择自动迁移或即时删除。
       * @enum {string}
       */
      filePolicy: 'archive-and-reset';
    };
    OpsUpgradeInventory: {
      /** Format: date-time */
      reportedAt: string;
      items: {
        name: string;
        image: string;
        imageId: string;
        state: string;
        version: string;
      }[];
    };
    OpsUpgradeTarget: {
      id: string;
      label: string;
      image: string;
    };
    OpsUpgradeItem: {
      id: string;
      targetId: string;
      actor?: string;
      key?: string;
      status: string;
      createdAt: string;
      startedAt?: string;
      finishedAt?: string;
      reason?: string;
      exitCode?: number;
    };
    OpsUpgradeStatus: {
      inventory: components['schemas']['OpsUpgradeInventory'] | null;
      available: components['schemas']['OpsUpgradeTarget'][];
      requests: components['schemas']['OpsUpgradeItem'][];
    };
    OpsUpgradeInput: {
      targetId: string;
    };
    /** @description Retention days times 24 must be at least intervalHours; minimumSuccesses must not exceed retentionCount. Automatic cleanup keeps at least the latest minimumSuccesses successful backups (default one), even if expired. Explicit manual deletion is a separate administrator action. */
    OpsBackupPlanInput: {
      enabled: boolean;
      intervalHours: number;
      /** Format: int64 */
      revision: number;
      retentionCount?: number;
      retentionDays?: number;
      minFreeMiB?: number;
      /**
       * @description At most retentionCount. Automatic retention always keeps this many latest successful backups, regardless of age.
       * @default 1
       */
      minimumSuccesses: number;
    };
    OpsBackupPlan: components['schemas']['OpsBackupPlanInput'] & {
      /** Format: date-time */
      nextAt?: string;
      actor?: string;
    };
    OpsBackupItem: {
      id: string;
      actor?: string;
      key?: string;
      status: string;
      createdAt: string;
      startedAt?: string;
      finishedAt?: string;
      sha256?: string;
      reason?: string;
      /** Format: int64 */
      sizeBytes?: number;
      format?: string;
      databases?: string[];
      includesRoles?: boolean;
      /** Format: date-time */
      deleteRequestedAt?: string;
      /** @description Prior database task cancellation is unconfirmed; no new backup starts until recovered. */
      cancelPending?: boolean;
      /** @description Optional databases confirmed absent; currently only legacy installations without bifrost. */
      skippedDatabases?: string[];
    };
    OpsBackupAudit: {
      at?: string;
      actor?: string;
      session?: string;
      backupId?: string;
      action?: string;
      result?: string;
      bytes?: number;
    };
    OpsBackupStatus: {
      plan: components['schemas']['OpsBackupPlan'];
      items: components['schemas']['OpsBackupItem'][];
      worker: components['schemas']['OpsUpgradeInventory'] | null;
      alerts?: string[];
      audit?: components['schemas']['OpsBackupAudit'][];
    };
    OpsBackupTicket: {
      token: string;
      /** Format: date-time */
      expiresAt: string;
      /** @description Echo of the verified browser CSRF nonce, for the native streaming form. Never log. */
      csrf?: string;
    };
    OpsBackupDownloadInput: {
      ticket: string;
      csrf: string;
    };
    items: {
      /** @constant */
      kty: 'OKP';
      /** @constant */
      crv: 'Ed25519';
      /** @description 公钥，base64url 无填充。 */
      x: string;
      kid: string;
      /** @constant */
      alg: 'EdDSA';
      /** @constant */
      use?: 'sig';
      /** @description 可选：生效时间（Unix 秒）。 */
      nbf?: number;
      /** @description 可选：过期时间（Unix 秒）。 */
      exp?: number;
    };
    Version: string;
    Digest: string;
    UnifiedResourceIdentity: {
      /** Format: uuid */
      tenantId: string;
      /** Format: uuid */
      packageId: string;
      /** Format: uuid */
      versionId: string;
      /** @enum {string} */
      kind: 'plugin' | 'skill' | 'tool';
      version: components['schemas']['Version'];
      manifestDigest: components['schemas']['Digest'];
    };
    /** Format: uuid */
    '$defs-Uuid': string;
    /** Format: int64 */
    Counter: number;
    /** Format: date-time */
    Time: string;
    Name: string;
    Statement: {
      /** @constant */
      purpose: 'resource';
      /** @enum {string} */
      kind: 'plugin' | 'skill' | 'tool';
      name: components['schemas']['Name'];
      version: components['schemas']['Version'];
      manifestDigest: components['schemas']['Digest'];
      artifactDigests: components['schemas']['Digest'][];
      issuedAt: components['schemas']['Time'];
    };
    Signature: {
      /** @constant */
      alg: 'Ed25519';
      kid: string;
      /** @description 64 字节签名的 base64url 无填充编码；解码后须重编码比较，拒绝非规范尾位。 */
      value: string;
    };
    Envelope: {
      /** @constant */
      schemaVersion: 2;
      tenantId: components['schemas']['$defs-Uuid'];
      packageId: components['schemas']['$defs-Uuid'];
      versionId: components['schemas']['$defs-Uuid'];
      releaseSequence: components['schemas']['Counter'];
      notAfter: components['schemas']['Time'];
      statement: components['schemas']['Statement'];
      signature: components['schemas']['Signature'];
    };
    UnifiedArtifactDownload: {
      artifactId: string;
      digest: components['schemas']['Digest'];
      /** Format: int64 */
      sizeBytes: number;
      /** @description Same-origin path only. Reject absolute URLs, authority paths, query, fragments, percent escapes, redirects and dot segments. */
      downloadPath: string;
    };
    UnifiedLease: {
      envelopeNotAfter: components['schemas']['Time'];
      revocationsExpiresAt: components['schemas']['Time'];
      expiresAt: components['schemas']['Time'];
      /** Format: int64 */
      revocationRevision: number;
    };
    /**
     * @description required: automatically install and enable; members cannot disable or uninstall. default: automatically install initially; preserve member disable and uninstall choices. optional: marketplace choice only; no automatic installation.
     * @enum {string}
     */
    UnifiedInstallationMode: 'required' | 'default' | 'optional';
    /** Format: uuid */
    ownerId: string;
    UnifiedDowngradeAuthorization: {
      /** @constant */
      schemaVersion: 2;
      /** Format: uuid */
      authorizationId: string;
      /** Format: uuid */
      instanceId: string;
      identity: components['schemas']['UnifiedResourceIdentity'];
      /** Format: int64 */
      fromReleaseSequence: number;
      /** Format: int64 */
      toReleaseSequence: number;
      issuedAt: components['schemas']['Time'];
      expiresAt: components['schemas']['Time'];
      reason: string;
      signature: components['schemas']['Signature'];
      /** @constant */
      purpose: 'downgrade';
      /** Format: uuid */
      ownerId?: string;
    } & unknown;
  };
  responses: {
    /** @description common.validation_failed */
    400: {
      headers: {
        [name: string]: unknown;
      };
      content: {
        'application/problem+json': components['schemas']['Problem'];
      };
    };
    /** @description common.unauthenticated */
    401: {
      headers: {
        [name: string]: unknown;
      };
      content: {
        'application/problem+json': components['schemas']['Problem'];
      };
    };
    /** @description common.forbidden 或 iam.step_up_required */
    403: {
      headers: {
        [name: string]: unknown;
      };
      content: {
        'application/problem+json': components['schemas']['Problem'];
      };
    };
    /** @description common.not_found */
    404: {
      headers: {
        [name: string]: unknown;
      };
      content: {
        'application/problem+json': components['schemas']['Problem'];
      };
    };
    /** @description common.conflict 或 shared.stop_unconfirmed */
    409: {
      headers: {
        [name: string]: unknown;
      };
      content: {
        'application/problem+json': components['schemas']['Problem'];
      };
    };
    /** @description common.precondition_failed */
    412: {
      headers: {
        [name: string]: unknown;
      };
      content: {
        'application/problem+json': components['schemas']['Problem'];
      };
    };
    /** @description 缺少 If-Match，common.validation_failed */
    428: {
      headers: {
        [name: string]: unknown;
      };
      content: {
        'application/problem+json': components['schemas']['Problem'];
      };
    };
    /** @description common.unavailable */
    503: {
      headers: {
        [name: string]: unknown;
      };
      content: {
        'application/problem+json': components['schemas']['Problem'];
      };
    };
    /** @description 插件协议版本过旧（plugin.protocol_unsupported），params 里有 current 和 minSupported */
    ProtocolUnsupported: {
      headers: {
        [name: string]: unknown;
      };
      content: {
        'application/problem+json': components['schemas']['Problem'];
      };
    };
    /** @description 请求无效（common.validation_failed 等）。 */
    BadRequest: {
      headers: {
        [name: string]: unknown;
      };
      content: {
        'application/problem+json': components['schemas']['Problem'];
      };
    };
    /** @description 没有登录或凭据无效（common.unauthenticated）。 */
    Unauthenticated: {
      headers: {
        [name: string]: unknown;
      };
      content: {
        'application/problem+json': components['schemas']['Problem'];
      };
    };
    /** @description 没有权限（common.forbidden 或更具体的码）。 */
    Forbidden: {
      headers: {
        [name: string]: unknown;
      };
      content: {
        'application/problem+json': components['schemas']['Problem'];
      };
    };
    /** @description 资源不存在（common.not_found）。 */
    NotFound: {
      headers: {
        [name: string]: unknown;
      };
      content: {
        'application/problem+json': components['schemas']['Problem'];
      };
    };
    /** @description If-Match 不匹配（common.precondition_failed）。 */
    PreconditionFailed: {
      headers: {
        [name: string]: unknown;
      };
      content: {
        'application/problem+json': components['schemas']['Problem'];
      };
    };
    /** @description 状态冲突（common.conflict 等）。 */
    Conflict: {
      headers: {
        [name: string]: unknown;
      };
      content: {
        'application/problem+json': components['schemas']['Problem'];
      };
    };
    /** @description 太频繁（common.rate_limited）。 */
    RateLimited: {
      headers: {
        'Retry-After': components['headers']['RetryAfter'];
        [name: string]: unknown;
      };
      content: {
        'application/problem+json': components['schemas']['Problem'];
      };
    };
  };
  parameters: {
    CloudCsrf: string;
    InstanceId: components['schemas']['Uuid'];
    NodeId: components['schemas']['Uuid'];
    /** @description 插件协议主版本。 */
    AurigaProtocol: number;
    Limit: number;
    /** @description 上一页响应里的 nextCursor。 */
    Cursor: string;
  };
  requestBodies: never;
  headers: {
    /** @description 多少秒后重试。 */
    RetryAfter: number;
  };
  pathItems: never;
}
export type $defs = Record<string, never>;
export interface operations {
  listManagedCloudAgents: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 授权列表 */
      200: {
        headers: {
          'Cache-Control'?: 'no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CloudAgentList'];
        };
      };
      400: components['responses']['BadRequest'];
      401: components['responses']['Unauthenticated'];
      403: components['responses']['Forbidden'];
      /** @description 服务或目标客户端不可用 */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
  openCloudAgentMaintenance: {
    parameters: {
      query?: never;
      header: {
        'X-Auriga-CSRF': components['parameters']['CloudCsrf'];
      };
      path: {
        instanceId: components['parameters']['InstanceId'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['CloudOpenRequest'];
      };
    };
    responses: {
      /** @description 一次性入口票据 */
      200: {
        headers: {
          'Cache-Control'?: 'no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CloudAgentOpen'];
        };
      };
      400: components['responses']['BadRequest'];
      401: components['responses']['Unauthenticated'];
      403: components['responses']['Forbidden'];
      404: components['responses']['NotFound'];
      412: components['responses']['PreconditionFailed'];
      /** @description 服务或目标客户端不可用 */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
  setCloudAgentAccess: {
    parameters: {
      query?: never;
      header: {
        'X-Auriga-CSRF': components['parameters']['CloudCsrf'];
      };
      path: {
        instanceId: components['parameters']['InstanceId'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['CloudAccessChange'];
      };
    };
    responses: {
      /** @description 更新结果 */
      200: {
        headers: {
          'Cache-Control'?: 'no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CloudAccessVersion'];
        };
      };
      400: components['responses']['BadRequest'];
      401: components['responses']['Unauthenticated'];
      403: components['responses']['Forbidden'];
      404: components['responses']['NotFound'];
      412: components['responses']['PreconditionFailed'];
      /** @description 服务或目标客户端不可用 */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
  setCloudAgentSharing: {
    parameters: {
      query?: never;
      header: {
        'X-Auriga-CSRF': components['parameters']['CloudCsrf'];
      };
      path: {
        instanceId: components['parameters']['InstanceId'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['CloudSharingChange'];
      };
    };
    responses: {
      /** @description 更新结果 */
      200: {
        headers: {
          'Cache-Control'?: 'no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CloudAccessVersion'];
        };
      };
      400: components['responses']['BadRequest'];
      401: components['responses']['Unauthenticated'];
      403: components['responses']['Forbidden'];
      404: components['responses']['NotFound'];
      409: components['responses']['Conflict'];
      412: components['responses']['PreconditionFailed'];
      /** @description 服务或目标客户端不可用 */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
  setCloudAgentMember: {
    parameters: {
      query?: never;
      header: {
        'X-Auriga-CSRF': components['parameters']['CloudCsrf'];
      };
      path: {
        instanceId: components['parameters']['InstanceId'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['CloudMemberChange'];
      };
    };
    responses: {
      /** @description 更新结果 */
      200: {
        headers: {
          'Cache-Control'?: 'no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CloudAccessVersion'];
        };
      };
      400: components['responses']['BadRequest'];
      401: components['responses']['Unauthenticated'];
      403: components['responses']['Forbidden'];
      404: components['responses']['NotFound'];
      412: components['responses']['PreconditionFailed'];
      /** @description 服务或目标客户端不可用 */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
  listMyCloudAgents: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 授权列表 */
      200: {
        headers: {
          'Cache-Control'?: 'no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CloudAgentList'];
        };
      };
      400: components['responses']['BadRequest'];
      401: components['responses']['Unauthenticated'];
      403: components['responses']['Forbidden'];
      /** @description 服务或目标客户端不可用 */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
  openMyCloudAgent: {
    parameters: {
      query?: never;
      header: {
        'X-Auriga-CSRF': components['parameters']['CloudCsrf'];
      };
      path: {
        instanceId: components['parameters']['InstanceId'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['CloudOpenRequest'];
      };
    };
    responses: {
      /** @description 一次性入口票据 */
      200: {
        headers: {
          'Cache-Control'?: 'no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CloudAgentOpen'];
        };
      };
      400: components['responses']['BadRequest'];
      401: components['responses']['Unauthenticated'];
      403: components['responses']['Forbidden'];
      404: components['responses']['NotFound'];
      412: components['responses']['PreconditionFailed'];
      /** @description 服务或目标客户端不可用 */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
  getMemberDshPlacement: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        memberId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 权威快照；仅管理会话，同租户。 */
      200: {
        headers: {
          'Cache-Control'?: 'no-store';
          /** @description 服务端不透明强标签，客户端原样回传，禁止由 revision 拼装。 */
          ETag?: string;
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['DshMemberPlacement'];
        };
      };
      /** @description common.validation_failed */
      400: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.unauthenticated */
      401: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.forbidden 或 iam.step_up_required */
      403: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.not_found */
      404: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.unavailable */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
  setMemberDshDedicatedEntitlement: {
    parameters: {
      query?: never;
      header: {
        'If-Match': string;
        'Idempotency-Key': string;
      };
      path: {
        memberId: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['DshEntitlementRequest'];
      };
    };
    responses: {
      /** @description 权威快照；仅管理会话，同租户。 */
      200: {
        headers: {
          'Cache-Control'?: 'no-store';
          /** @description 服务端不透明强标签，客户端原样回传，禁止由 revision 拼装。 */
          ETag?: string;
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['DshDedicatedEntitlement'];
        };
      };
      /** @description common.validation_failed */
      400: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.unauthenticated */
      401: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.forbidden 或 iam.step_up_required */
      403: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.not_found */
      404: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.conflict 或 shared.stop_unconfirmed */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.precondition_failed */
      412: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 缺少 If-Match，common.validation_failed */
      428: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.unavailable */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
  findDshPlacementSwitch: {
    parameters: {
      query?: never;
      header: {
        'Idempotency-Key': string;
      };
      path: {
        memberId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 权威快照；仅管理会话，同租户。 */
      200: {
        headers: {
          'Cache-Control'?: 'no-store';
          /** @description 服务端不透明强标签，客户端原样回传，禁止由 revision 拼装。 */
          ETag?: string;
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['DshPlacementSwitch'];
        };
      };
      /** @description common.validation_failed */
      400: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.unauthenticated */
      401: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.forbidden 或 iam.step_up_required */
      403: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.not_found */
      404: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.unavailable */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
  listDshRebuildPlans: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 权威快照；仅管理会话，同租户。 */
      200: {
        headers: {
          'Cache-Control'?: 'no-store';
          /** @description 服务端不透明强标签，客户端原样回传，禁止由 revision 拼装。 */
          ETag?: string;
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['DshRebuildHistory'];
        };
      };
      400: components['responses']['400'];
      401: components['responses']['401'];
      403: components['responses']['403'];
      404: components['responses']['404'];
      503: components['responses']['503'];
    };
  };
  createDshRebuildPlan: {
    parameters: {
      query?: never;
      header: {
        'Idempotency-Key': string;
      };
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['DshRebuildPlanRequest'];
      };
    };
    responses: {
      /** @description 权威快照；仅管理会话，同租户。 */
      200: {
        headers: {
          'Cache-Control'?: 'no-store';
          /** @description 服务端不透明强标签，客户端原样回传，禁止由 revision 拼装。 */
          ETag?: string;
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['DshRebuildPlan'];
        };
      };
      400: components['responses']['400'];
      401: components['responses']['401'];
      403: components['responses']['403'];
      404: components['responses']['404'];
      409: components['responses']['409'];
      503: components['responses']['503'];
    };
  };
  getDshRebuildPlan: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        planId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 权威快照；仅管理会话，同租户。 */
      200: {
        headers: {
          'Cache-Control'?: 'no-store';
          /** @description 服务端不透明强标签，客户端原样回传，禁止由 revision 拼装。 */
          ETag?: string;
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['DshRebuildPlan'];
        };
      };
      400: components['responses']['400'];
      401: components['responses']['401'];
      403: components['responses']['403'];
      404: components['responses']['404'];
      503: components['responses']['503'];
    };
  };
  updateDshRebuildPlan: {
    parameters: {
      query?: never;
      header: {
        'If-Match': string;
        'Idempotency-Key': string;
      };
      path: {
        planId: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['DshRebuildPlanRequest'];
      };
    };
    responses: {
      /** @description 权威快照；仅管理会话，同租户。 */
      200: {
        headers: {
          'Cache-Control'?: 'no-store';
          /** @description 服务端不透明强标签，客户端原样回传，禁止由 revision 拼装。 */
          ETag?: string;
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['DshRebuildPlan'];
        };
      };
      400: components['responses']['400'];
      401: components['responses']['401'];
      403: components['responses']['403'];
      404: components['responses']['404'];
      409: components['responses']['409'];
      412: components['responses']['412'];
      428: components['responses']['428'];
      503: components['responses']['503'];
    };
  };
  startDshRebuildPlan: {
    parameters: {
      query?: never;
      header: {
        'If-Match': string;
        'Idempotency-Key': string;
      };
      path: {
        planId: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['DshRebuildStartRequest'];
      };
    };
    responses: {
      /** @description 权威快照；仅管理会话，同租户。 */
      202: {
        headers: {
          'Cache-Control'?: 'no-store';
          /** @description 服务端不透明强标签，客户端原样回传，禁止由 revision 拼装。 */
          ETag?: string;
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['DshRebuildProgress'];
        };
      };
      400: components['responses']['400'];
      401: components['responses']['401'];
      403: components['responses']['403'];
      404: components['responses']['404'];
      409: components['responses']['409'];
      412: components['responses']['412'];
      428: components['responses']['428'];
      503: components['responses']['503'];
    };
  };
  getDshRebuildProgress: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        planId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 权威快照；仅管理会话，同租户。 */
      200: {
        headers: {
          'Cache-Control'?: 'no-store';
          /** @description 服务端不透明强标签，客户端原样回传，禁止由 revision 拼装。 */
          ETag?: string;
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['DshRebuildProgress'];
        };
      };
      400: components['responses']['400'];
      401: components['responses']['401'];
      403: components['responses']['403'];
      404: components['responses']['404'];
      503: components['responses']['503'];
    };
  };
  listDshMigrationCandidates: {
    parameters: {
      query?: {
        q?: string;
        limit?: number;
        offset?: number;
        memberId?: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 权威快照；仅管理会话，同租户。 */
      200: {
        headers: {
          'Cache-Control'?: 'no-store';
          /** @description 服务端不透明强标签，客户端原样回传，禁止由 revision 拼装。 */
          ETag?: string;
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['DshMigrationCandidates'];
        };
      };
      400: components['responses']['400'];
      401: components['responses']['401'];
      403: components['responses']['403'];
      404: components['responses']['404'];
      503: components['responses']['503'];
    };
  };
  preflightDshRebuildPlan: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['DshPreflightRequest'];
      };
    };
    responses: {
      /** @description 权威快照；仅管理会话，同租户。 */
      200: {
        headers: {
          'Cache-Control'?: 'no-store';
          /** @description 服务端不透明强标签，客户端原样回传，禁止由 revision 拼装。 */
          ETag?: string;
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['DshPreflight'];
        };
      };
      400: components['responses']['400'];
      401: components['responses']['401'];
      403: components['responses']['403'];
      404: components['responses']['404'];
      409: components['responses']['409'];
      503: components['responses']['503'];
    };
  };
  requestDshEmptyPoolRecovery: {
    parameters: {
      query?: never;
      header: {
        'Idempotency-Key': string;
      };
      path: {
        poolId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 权威快照；仅管理会话，同租户。 */
      202: {
        headers: {
          'Cache-Control'?: 'no-store';
          /** @description 服务端不透明强标签，客户端原样回传，禁止由 revision 拼装。 */
          ETag?: string;
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['DshEmptyPoolRecoveryAccepted'];
        };
      };
      /** @description common.validation_failed */
      400: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.unauthenticated */
      401: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.forbidden 或 iam.step_up_required */
      403: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.not_found */
      404: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.conflict 或 shared.stop_unconfirmed */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.unavailable */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
  requestDshFreshSharedWorkspace: {
    parameters: {
      query?: never;
      header: {
        'If-Match': string;
        'Idempotency-Key': string;
      };
      path: {
        planId: string;
        operationId: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['DshFreshSharedRequest'];
      };
    };
    responses: {
      /** @description 权威快照；仅管理会话，同租户。 */
      202: {
        headers: {
          'Cache-Control'?: 'no-store';
          /** @description 服务端不透明强标签，客户端原样回传，禁止由 revision 拼装。 */
          ETag?: string;
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['DshRebuildProgress'];
        };
      };
      /** @description common.validation_failed */
      400: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.unauthenticated */
      401: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.forbidden 或 iam.step_up_required */
      403: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.not_found */
      404: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.conflict 或 shared.stop_unconfirmed */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.precondition_failed */
      412: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 缺少 If-Match，common.validation_failed */
      428: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.unavailable */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
  getDshLegacyArchiveStatus: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        planId: string;
        operationId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 权威快照；仅管理会话，同租户。 */
      200: {
        headers: {
          'Cache-Control'?: 'no-store';
          /** @description 服务端不透明强标签，客户端原样回传，禁止由 revision 拼装。 */
          ETag?: string;
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['DshLegacyArchiveStatus'];
        };
      };
      /** @description common.validation_failed */
      400: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.unauthenticated */
      401: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.forbidden 或 iam.step_up_required */
      403: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.not_found */
      404: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.unavailable */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
  requestDshLegacyArchiveCopy: {
    parameters: {
      query?: never;
      header: {
        'If-Match': string;
        'Idempotency-Key': string;
      };
      path: {
        planId: string;
        operationId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 权威快照；仅管理会话，同租户。 */
      202: {
        headers: {
          'Cache-Control'?: 'no-store';
          /** @description 服务端不透明强标签，客户端原样回传，禁止由 revision 拼装。 */
          ETag?: string;
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['DshRebuildProgress'];
        };
      };
      /** @description common.validation_failed */
      400: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.unauthenticated */
      401: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.forbidden 或 iam.step_up_required */
      403: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.not_found */
      404: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.conflict 或 shared.stop_unconfirmed */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.precondition_failed */
      412: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 缺少 If-Match，common.validation_failed */
      428: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.unavailable */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
  confirmDshLegacyPurge: {
    parameters: {
      query?: never;
      header: {
        'If-Match': string;
        'Idempotency-Key': string;
      };
      path: {
        planId: string;
        operationId: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['DshFreshSharedRequest'];
      };
    };
    responses: {
      /** @description 权威快照；仅管理会话，同租户。 */
      202: {
        headers: {
          'Cache-Control'?: 'no-store';
          /** @description 服务端不透明强标签，客户端原样回传，禁止由 revision 拼装。 */
          ETag?: string;
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['DshRebuildProgress'];
        };
      };
      /** @description common.validation_failed */
      400: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.unauthenticated */
      401: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.forbidden 或 iam.step_up_required */
      403: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.not_found */
      404: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.conflict 或 shared.stop_unconfirmed */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.precondition_failed */
      412: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 缺少 If-Match，common.validation_failed */
      428: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.unavailable */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
  getDshPlacementCapacity: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 权威快照；仅管理会话，同租户。 */
      200: {
        headers: {
          'Cache-Control'?: 'no-store';
          /** @description 服务端不透明强标签，客户端原样回传，禁止由 revision 拼装。 */
          ETag?: string;
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['DshCapacitySnapshot'];
        };
      };
      /** @description common.validation_failed */
      400: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.unauthenticated */
      401: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.forbidden 或 iam.step_up_required */
      403: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.not_found */
      404: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.unavailable */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
  getDshPlacementCapacityStatus: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 权威快照；仅管理会话，同租户。 */
      200: {
        headers: {
          'Cache-Control'?: 'no-store';
          /** @description 服务端不透明强标签，客户端原样回传，禁止由 revision 拼装。 */
          ETag?: string;
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['DshPoolCapacityStatus'];
        };
      };
      /** @description common.validation_failed */
      400: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.unauthenticated */
      401: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.forbidden 或 iam.step_up_required */
      403: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.not_found */
      404: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.unavailable */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
  getDshPlacementMaintenanceImpacts: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 权威快照；仅管理会话，同租户。 */
      200: {
        headers: {
          'Cache-Control'?: 'no-store';
          /** @description 服务端不透明强标签，客户端原样回传，禁止由 revision 拼装。 */
          ETag?: string;
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['DshMaintenanceImpacts'];
        };
      };
      /** @description common.validation_failed */
      400: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.unauthenticated */
      401: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.forbidden 或 iam.step_up_required */
      403: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.not_found */
      404: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description common.unavailable */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
  openMyDshPlacement: {
    parameters: {
      query?: never;
      header: {
        'Idempotency-Key': string;
      };
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 本人分配已就绪，票据不得持久化或写日志。 */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['DshPlacementOpen'];
        };
      };
      401: components['responses']['Unauthenticated'];
      403: components['responses']['Forbidden'];
      /** @description 分配未就绪、容量或资源授权冲突。 */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
  getMyDshPlacement: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 当前分配；ETag 为修订号。 */
      200: {
        headers: {
          /** @description 不透明修订标签 */
          ETag?: string;
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['DshPlacement'];
        };
      };
      401: components['responses']['Unauthenticated'];
      /** @description 尚未创建本人分配（包括首次登录尚未 open），返回 common.not_found。 */
      404: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
  createDshPlacementSwitch: {
    parameters: {
      query?: never;
      header: {
        'If-Match': string;
        'Idempotency-Key': string;
      };
      path: {
        memberId: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['DshPlacementSwitchRequest'];
      };
    };
    responses: {
      /** @description 操作已登记，不表示新模式已可用。 */
      202: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['DshPlacementSwitch'];
        };
      };
      401: components['responses']['Unauthenticated'];
      403: components['responses']['Forbidden'];
      404: components['responses']['NotFound'];
      /** @description 在途、相同模式、幂等冲突或容量不足。 */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 分配修订已变化。 */
      412: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 缺少 If-Match，返回 common.validation_failed。 */
      428: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
  getDshPlacementSwitch: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        operationId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 要求 ctx=admin 与 workspace.placements.read；跨租户返回404。 */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['DshPlacementSwitch'];
        };
      };
      401: components['responses']['Unauthenticated'];
      403: components['responses']['Forbidden'];
      404: components['responses']['NotFound'];
    };
  };
  deleteOpsBackup: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Deletion queued for the host worker. Immediately revokes download access. */
      202: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
    };
  };
  getOpsUpgrades: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['OpsUpgradeStatus'];
        };
      };
    };
  };
  registerOpsUpgrade: {
    parameters: {
      query?: never;
      header: {
        'Idempotency-Key': string;
      };
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['OpsUpgradeInput'];
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['OpsUpgradeItem'];
        };
      };
    };
  };
  getOpsBackups: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['OpsBackupStatus'];
        };
      };
    };
  };
  triggerOpsBackup: {
    parameters: {
      query?: never;
      header: {
        'Idempotency-Key': string;
      };
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['OpsBackupItem'];
        };
      };
    };
  };
  configureOpsBackup: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['OpsBackupPlanInput'];
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['OpsBackupPlan'];
        };
      };
    };
  };
  issueOpsBackupTicket: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['OpsBackupTicket'];
        };
      };
    };
  };
  downloadOpsBackup: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/x-www-form-urlencoded': components['schemas']['OpsBackupDownloadInput'];
      };
    };
    responses: {
      /** @description Single use, session-bound archive. No cache. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/octet-stream': string;
        };
      };
    };
  };
  listMyInstances: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 我的实例（目前每人一个） */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['Instance'][];
          };
        };
      };
    };
  };
  openMyInstance: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 实例（可能还在启动） */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['OpenResult'];
        };
      };
      /** @description 账号停用、外部协作者不允许实例等（workspace.not_allowed） */
      403: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      429: components['responses']['RateLimited'];
    };
  };
  getInstance: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        instanceId: components['parameters']['InstanceId'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 实例 */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Instance'];
        };
      };
      404: components['responses']['NotFound'];
    };
  };
  streamInstance: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        instanceId: components['parameters']['InstanceId'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 事件流 */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'text/event-stream': string;
        };
      };
    };
  };
  startInstance: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        instanceId: components['parameters']['InstanceId'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 已接受 */
      202: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Instance'];
        };
      };
      429: components['responses']['RateLimited'];
    };
  };
  stopInstance: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        instanceId: components['parameters']['InstanceId'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 已接受 */
      202: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Instance'];
        };
      };
    };
  };
  restartInstance: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        instanceId: components['parameters']['InstanceId'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 已接受 */
      202: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Instance'];
        };
      };
    };
  };
  listInstances: {
    parameters: {
      query?: {
        ownerId?: components['schemas']['Uuid'];
        nodeId?: components['schemas']['Uuid'];
        phase?: components['schemas']['InstancePhase'];
        limit?: components['parameters']['Limit'];
        /** @description 上一页响应里的 nextCursor。 */
        cursor?: components['parameters']['Cursor'];
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 实例列表 */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['Instance'][];
            nextCursor?: string;
            /** Format: int64 */
            total?: number;
          };
        };
      };
    };
  };
  deleteInstance: {
    parameters: {
      query?: {
        purgeData?: boolean;
      };
      header?: never;
      path: {
        instanceId: components['parameters']['InstanceId'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 已接受（发 instance.deleted） */
      202: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
    };
  };
  updateInstance: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        instanceId: components['parameters']['InstanceId'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/merge-patch+json': {
          alwaysOn?: boolean;
          resourcesOverride?: components['schemas']['Resources'];
          /** @description 固定 DSH 版本；null 表示跟随默认。 */
          dshVersionPin?: string | null;
          /**
           * Format: uuid
           * @description 迁移到指定节点（下次启动时生效）。
           */
          nodeId?: string | null;
        };
      };
    };
    responses: {
      /** @description 已更新（规格代数加一；需要重启的变化标为 pendingRestart） */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Instance'];
        };
      };
      400: components['responses']['BadRequest'];
    };
  };
  listNodes: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 节点 */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['Node'][];
          };
        };
      };
    };
  };
  getNode: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        nodeId: components['parameters']['NodeId'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 节点 */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Node'];
        };
      };
      404: components['responses']['NotFound'];
    };
  };
  revokeNode: {
    parameters: {
      query?: {
        /** @description 节点非空也立即吊销。 */
        force?: boolean;
      };
      header?: never;
      path: {
        nodeId: components['parameters']['NodeId'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 已吊销 */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
      409: components['responses']['Conflict'];
    };
  };
  updateNode: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        nodeId: components['parameters']['NodeId'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/merge-patch+json': {
          name?: string;
          labels?: {
            [key: string]: string;
          };
          schedulable?: boolean;
        };
      };
    };
    responses: {
      /** @description 已更新 */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Node'];
        };
      };
    };
  };
  drainNode: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        nodeId: components['parameters']['NodeId'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 已接受 */
      202: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Node'];
        };
      };
    };
  };
  listJoinTokens: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 未用、未过期的入网令牌（不含令牌值） */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['JoinToken'][];
          };
        };
      };
    };
  };
  createJoinToken: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: {
      content: {
        'application/json': {
          name?: string;
          /** @default 60 */
          ttlMinutes?: number;
        };
      };
    };
    responses: {
      /** @description 已创建。token 和 command 只返回这一次 */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['JoinToken'] & {
            token: string;
            /** @description 平台 CA 证书 SubjectPublicKeyInfo（DER）的 SHA-256，小写十六进制；与 enrollment.proto 的 --ca-sha256 一致。 */
            caSha256: string;
            /** @description 例如 `auriga-agent join --server https://… --token … --ca-sha256 …`。 */
            command: string;
          };
        };
      };
    };
  };
  deleteJoinToken: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        tokenId: components['schemas']['Uuid'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 已作废 */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
    };
  };
  listRuntimes: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 可用的 DSH 运行时制品和默认版本 */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            defaultVersion: string;
            items: components['schemas']['Runtime'][];
          };
        };
      };
    };
  };
  setDefaultRuntime: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          version: string;
        };
      };
    };
    responses: {
      /** @description 已切换 */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
      400: components['responses']['BadRequest'];
    };
  };
  getInstanceSelf: {
    parameters: {
      query?: never;
      header: {
        /** @description 插件协议主版本。 */
        'Auriga-Protocol': components['parameters']['AurigaProtocol'];
      };
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 本实例的身份和平台信息 */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            instanceId: components['schemas']['Uuid'];
            ownerId: components['schemas']['Uuid'];
            tenantId: components['schemas']['Uuid'];
            generation: number;
            protocol: components['schemas']['ProtocolInfo'];
          };
        };
      };
      401: components['responses']['Unauthenticated'];
      426: components['responses']['ProtocolUnsupported'];
    };
  };
  postInstanceHeartbeat: {
    parameters: {
      query?: never;
      header: {
        /** @description 插件协议主版本。 */
        'Auriga-Protocol': components['parameters']['AurigaProtocol'];
      };
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['HeartbeatRequest'];
      };
    };
    responses: {
      /** @description 已收到 */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['HeartbeatResponse'];
        };
      };
      401: components['responses']['Unauthenticated'];
      426: components['responses']['ProtocolUnsupported'];
    };
  };
  getConnectManifest: {
    parameters: {
      query?: never;
      header: {
        /** @description 插件协议主版本。 */
        'Auriga-Protocol': components['parameters']['AurigaProtocol'];
      };
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 清单 */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ConnectManifest'];
        };
      };
      401: components['responses']['Unauthenticated'];
      426: components['responses']['ProtocolUnsupported'];
    };
  };
}
