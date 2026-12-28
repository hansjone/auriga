<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

const props = defineProps<{ kind: 'inventory' | 'backups' }>();
const { locale } = useI18n({ useScope: 'global' });
const copy = computed(() =>
  locale.value === 'en'
    ? {
        title: 'Operator checklist',
        intro:
          'These are setup requirements. This page cannot check or change the host configuration.',
        env: 'Check that the host supports file locking, Python 3.10 or later and Docker Compose.',
        tenant:
          'Check the runtime setting, installation tenant and worker configuration. The tenant and data paths must match.',
        worker:
          'Check that the host worker has run successfully and reports every minute. Keep Docker access on the host.',
        isolated:
          'On container installations with an isolated worker, restart its host scheduler after a NAS reboot. Verify the next report.',
        inventory:
          'In Running images, refresh and check the report time and image digests. The report is a snapshot.',
        backups:
          'Refresh and check the worker report before managing backups. Enabling the worker does not schedule backups.',
        docs: 'Deployment guide',
      }
    : {
        title: '运维核对清单',
        intro: '以下是接入条件。此页面无法探测或修改宿主机配置。',
        env: '确认宿主机支持文件锁、Python 3.10 或更高版本及 Docker Compose。',
        tenant: '核对运维开关、安装租户和执行器配置，确保租户和数据路径一致。',
        worker:
          '确认宿主机上的执行器已成功运行并每分钟上报。Docker 权限只留在宿主机。',
        isolated:
          '容器安装采用隔离执行器时，NAS 重启后需重新启动宿主机调度，并确认下一次上报。',
        inventory:
          '在“运行镜像”页刷新并核对上报时间和镜像摘要。清单显示最近一次上报的状态。',
        backups:
          '刷新后先核对执行器上报时间，再管理备份。启用执行器不会自动创建备份计划。',
        docs: '部署说明',
      },
);
</script>
<template>
  <details class="ops-checklist">
    <summary>{{ copy.title }}</summary>
    <p>{{ copy.intro }}</p>
    <ol>
      <li>{{ copy.env }}</li>
      <li>{{ copy.tenant }}</li>
      <li>{{ copy.worker }}</li>
      <li>{{ copy.isolated }}</li>
      <li>{{ copy[props.kind] }}</li>
    </ol>
    <p>{{ copy.docs }} · <code>deploy/nas/OPS-RUNTIME.md</code></p>
  </details>
</template>
<style scoped>
.ops-checklist {
  max-width: 48rem;
  margin: 0.75rem 0;
  border: 1px solid var(--auriga-border);
  border-radius: var(--auriga-radius-sm);
  padding: 0.75rem 1rem;
  font-size: var(--auriga-font-md);
  line-height: 1.65;
  overflow-wrap: anywhere;
}
.ops-checklist summary {
  cursor: pointer;
  font-weight: 600;
}
.ops-checklist ol {
  padding-inline-start: 1.3rem;
  margin: 0.5rem 0;
}
.ops-checklist li + li {
  margin-block-start: 0.35rem;
}
.ops-checklist p {
  margin: 0.6rem 0 0;
  color: var(--auriga-muted);
}
</style>
