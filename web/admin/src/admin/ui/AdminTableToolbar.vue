<template>
  <div class="admin-table-toolbar">
    <div class="admin-table-toolbar__filters">
      <slot name="filters" />
    </div>
    <div class="admin-table-toolbar__actions">
      <slot name="actions" />
    </div>
  </div>
</template>
