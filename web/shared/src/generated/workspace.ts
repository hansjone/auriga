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
  '/admin/agents/{instanceId}/restart': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * 重启指定实例的云端 DSH 主进程并停止全部成员进程
     * @description 检查管理会话、Origin、CSRF、实时授权和访问版本。此操作断开该实例的所有连接，可能中断正在运行的任务。成员重新连接时按需启动个人进程。保留数据、镜像与访问授权。
     */
    post: operations['restartCloudAgent'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/agents/{instanceId}/name': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * 修改云端 Agent 的显示名称
     * @description 仅管理台。检查 Origin、CSRF 和名称版本，保留部署名称、授权与活动会话。
     */
    post: operations['renameCloudAgent'];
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
     * @description 开启、关闭多用户及恢复旧镜像消息网络要求同一次管理台登录已进入维护界面。初始名单为空。管理台可在共享模式下使用 all 开放给同租户所有有效门户成员（含以后新增的成员），使用 roster 恢复原指定名单。关闭多用户时撤销全部共享授权并保留个人数据。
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
  '/admin/ops/inventory': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description Requires active owner membership in the installation tenant in addition to the admin permission. */
    get: operations['getOpsInventory'];
    put?: never;
    post?: never;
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
      /** @description 仅管理入口返回主进程的消息网络设备 ID。关联标识不代表已注册或在线。 */
      networkDeviceId?: components['schemas']['Uuid'];
      /** @description 仅管理入口返回宿主登记名称。 */
      deploymentName?: string;
      /** @description 仅管理入口返回，独立于授权版本。 */
      nameVersion?: components['schemas']['CloudVersion'];
      /** @enum {string} */
      mode: 'unpublished' | 'personal' | 'shared';
      /** @enum {string} */
      status: 'ready' | 'unavailable';
      accessVersion: components['schemas']['CloudVersion'];
      /** @description 管理入口显示的宿主机登记镜像 ID。不可用时只表示最近记录。 */
      imageId?: string;
      /** @description 仅在管理入口返回指定的使用人。 */
      memberId?: components['schemas']['Uuid'];
      /** @description 仅管理入口返回。允许同租户当前及以后所有有效门户成员访问，保留指定名单。 */
      allUsers?: boolean;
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
      action: 'enable' | 'disable' | 'resume' | 'all' | 'roster';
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
    OpsInventory: {
      /** Format: date-time */
      reportedAt: string;
      freeMiB?: number;
      minFreeMiB?: number;
      items: {
        name: string;
        image: string;
        imageId: string;
        state: string;
        /** @enum {string} */
        health?: 'healthy' | 'unhealthy' | 'starting';
        healthRef?: string;
        version: string;
      }[];
    };
    OpsInventoryStatus: {
      inventory: components['schemas']['OpsInventory'] | null;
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
      worker: {
        /** Format: date-time */
        reportedAt: string;
      } | null;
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
  };
  responses: {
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
  };
  parameters: {
    CloudCsrf: string;
    InstanceId: components['schemas']['Uuid'];
  };
  requestBodies: never;
  headers: never;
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
  restartCloudAgent: {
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
        'application/json': components['schemas']['CloudAccessVersion'];
      };
    };
    responses: {
      /** @description 已完成重启，主进程就绪 */
      200: {
        headers: {
          'Cache-Control'?: 'no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            /** @constant */
            restarted: true;
          };
        };
      };
      400: components['responses']['BadRequest'];
      401: components['responses']['Unauthenticated'];
      403: components['responses']['Forbidden'];
      404: components['responses']['NotFound'];
      409: components['responses']['Conflict'];
      412: components['responses']['PreconditionFailed'];
      /** @description 服务或客户端不可用，或未能确认重启结果。请先核实实例状态。 */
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
  renameCloudAgent: {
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
        'application/json': {
          name: string;
          nameVersion: components['schemas']['CloudVersion'];
        };
      };
    };
    responses: {
      /** @description 显示名称已保存 */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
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
  getOpsInventory: {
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
          'application/json': components['schemas']['OpsInventoryStatus'];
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
}
