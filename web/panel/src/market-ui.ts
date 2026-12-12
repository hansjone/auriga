export function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text?: string,
  className?: string,
) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

export function fitResourceTags(row: HTMLElement) {
  const chips = Array.from(row.querySelectorAll<HTMLButtonElement>('button'));
  const overflow = row.querySelector<HTMLElement>('.resource-tag-overflow')!;
  const fits = () => row.scrollWidth <= row.clientWidth;

  overflow.hidden = true;
  for (const chip of chips) chip.hidden = false;
  if (fits()) return;

  overflow.hidden = false;
  for (let visible = chips.length - 1; visible >= 0; visible--) {
    chips[visible].hidden = true;
    overflow.textContent = '+' + (chips.length - visible);
    if (fits()) {
      overflow.title = [
        overflow.textContent,
        ...chips.slice(visible).map((chip) => chip.textContent),
      ].join(' · ');
      return;
    }
  }
}

/** Lucide outline icons (ISC), inlined to avoid a package dependency in the panel. */
type LucideNode =
  | { tag: 'path'; d: string }
  | { tag: 'circle'; cx: number; cy: number; r: number };

const lucideNodes: Record<string, LucideNode[]> = {
  'refresh-cw': [
    { tag: 'path', d: 'M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8' },
    { tag: 'path', d: 'M21 3v5h-5' },
    { tag: 'path', d: 'M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16' },
    { tag: 'path', d: 'M8 16H3v5' },
  ],
  search: [
    { tag: 'circle', cx: 11, cy: 11, r: 8 },
    { tag: 'path', d: 'm21 21-4.3-4.3' },
  ],
  download: [
    { tag: 'path', d: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4' },
    { tag: 'path', d: 'M7 10l5 5 5-5' },
    { tag: 'path', d: 'M12 15V3' },
  ],
  heart: [
    {
      tag: 'path',
      d: 'M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z',
    },
  ],
  'chevron-down': [{ tag: 'path', d: 'm6 9 6 6 6-6' }],
  'chevron-left': [{ tag: 'path', d: 'm15 18-6-6 6-6' }],
  'chevron-right': [{ tag: 'path', d: 'm9 18 6-6-6-6' }],
  check: [{ tag: 'path', d: 'M20 6 9 17l-5-5' }],
};

/** Compact page list with ellipsis, e.g. [1, '…', 4, 5, 6, '…', 12]. */
export function pageWindow(
  page: number,
  totalPages: number,
): Array<number | '…'> {
  if (totalPages <= 7)
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  const pages = new Set<number>([1, totalPages, page]);
  for (let i = page - 1; i <= page + 1; i++)
    if (i > 1 && i < totalPages) pages.add(i);
  const sorted = [...pages].sort((a, b) => a - b);
  const result: Array<number | '…'> = [];
  for (let i = 0; i < sorted.length; i++) {
    if (i > 0 && sorted[i] - sorted[i - 1] > 1) result.push('…');
    result.push(sorted[i]);
  }
  return result;
}

export type LucideName = keyof typeof lucideNodes;

export function lucideIcon(
  name: LucideName,
  size = 16,
  options?: { filled?: boolean },
) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', options?.filled ? 'currentColor' : 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  for (const node of lucideNodes[name]) {
    if (node.tag === 'circle') {
      const circle = document.createElementNS(svg.namespaceURI, 'circle');
      circle.setAttribute('cx', String(node.cx));
      circle.setAttribute('cy', String(node.cy));
      circle.setAttribute('r', String(node.r));
      svg.append(circle);
      continue;
    }
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', node.d);
    svg.append(path);
  }
  return svg;
}

export function refreshCwIcon(size = 16) {
  return lucideIcon('refresh-cw', size);
}

export interface ResourceIconOptions {
  id?: string;
  name?: string;
  category?: string;
  tags?: readonly string[];
  icon?: string;
}

const DOMAIN_ICONS: ReadonlyArray<[RegExp, string]> = [
  [
    /\b(git|github|gitlab|code|dev|repo|lint|review|ide|sdk|typescript|python|java|rust|go)\b|代码|研发|仓库|开发/i,
    'M16 18l6-6-6-6M8 6l-6 6 6 6',
  ],
  [
    /\b(sql|db|database|mysql|postgres|redis|data|sheet|excel|csv|table|bi)\b|数据|数据库|表格|报表/i,
    'M12 3c-4.97 0-9 1.34-9 3v12c0 1.66 4.03 3 9 3s9-1.34 9-3V6c0-1.66-4.03-3-9-3Zm0 6c-4.97 0-9-1.34-9-3m18 6c0 1.66-4.03 3-9 3s-9-1.34-9-3',
  ],
  [
    /\b(doc|docs|pdf|word|ppt|slide|markdown|wiki|note|write|writing|copy|report)\b|文档|写作|报告|笔记|知识|总结/i,
    'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6Zm0 0v6h6M8 13h8M8 17h5',
  ],
  [
    /\b(terminal|shell|bash|ops|devops|docker|k8s|kube|ssh|linux|deploy|ci|cd)\b|运维|终端|部署|容器|命令/i,
    'M4 17l6-6-6-6M12 19h8',
  ],
  [
    /\b(ai|llm|agent|model|prompt|rag|spark|smart|copilot|assistant|mcp)\b|智能|助手|模型|分析/i,
    'M12 3l1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2L12 3Z',
  ],
  [
    /\b(search|find|query|browse|web|crawl|fetch|http|url)\b|搜索|检索|网页|浏览/i,
    'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16Zm10 2-4.35-4.35',
  ],
  [
    /\b(mail|email|chat|im|slack|feishu|lark|dingtalk|wecom|teams|message|notify|inbox)\b|邮件|消息|沟通|飞书|钉钉|企微|通知/i,
    'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10Z',
  ],
  [
    /\b(calendar|schedule|meeting|task|todo|jira|linear|ticket|approval|workflow|oa)\b|日程|会议|审批|待办|流程|任务/i,
    'M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z',
  ],
  [
    /\b(security|auth|audit|vault|secret|iam|sso|crypto|guard|shield)\b|安全|认证|权限|审计|加密/i,
    'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z',
  ],
  [
    /\b(chart|metric|monitor|trace|log|observability|finance|kpi|dashboard)\b|监控|图表|指标|日志|财务/i,
    'M3 3v18h18M7 14l4-4 4 3 5-6',
  ],
  [
    /\b(image|photo|design|figma|ui|ux|video|audio|media|draw|svg)\b|图像|设计|视频|音频|画图/i,
    'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm3.5 6a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM21 15l-5-5L5 21',
  ],
  [
    /\b(translate|i18n|lang|locale|english|chinese)\b|翻译|多语言/i,
    'M5 8l6 6M4 14l6-6 2-3M2 5h12M7 2h1M22 22l-5-10-5 10M14 18h6',
  ],
  [
    /\b(cloud|api|sync|network|proxy|webhook|integration)\b|云|接口|同步|集成/i,
    'M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z',
  ],
];

function iconTone(seed: string): string {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return String(Math.abs(hash) % 8);
}

function safeIconSrc(raw?: string): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 131072) return undefined;
  if (/^data:image\/(?:png|webp|jpeg);base64,[A-Za-z0-9+/=]+$/i.test(trimmed))
    return trimmed;
  if (/^\/[A-Za-z0-9._\-/]+\.(?:png|webp|jpe?g|svg)$/i.test(trimmed))
    return trimmed;
  return undefined;
}

function monogramFor(name?: string): string | undefined {
  const clean = String(name ?? '').trim();
  if (!clean) return undefined;
  const cjk = clean.match(/[\u4e00-\u9fff]/);
  if (cjk) return cjk[0];
  const words = clean
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return undefined;
}

function matchDomainIcon(options?: ResourceIconOptions): string | undefined {
  if (!options) return undefined;
  const corpus = [
    options.category ?? '',
    ...(options.tags ?? []),
    options.name ?? '',
    options.id ?? '',
  ]
    .join(' ')
    .trim();
  if (!corpus) return undefined;
  for (const [pattern, pathD] of DOMAIN_ICONS) {
    if (pattern.test(corpus)) return pathD;
  }
  return undefined;
}

function renderFallbackGraphic(
  container: HTMLElement,
  kind: 'plugin' | 'skill',
  options?: ResourceIconOptions,
) {
  const domainPath = matchDomainIcon(options);
  if (!domainPath && options?.name) {
    const mono = monogramFor(options.name);
    if (mono) {
      container.append(element('span', mono, 'resource-icon-monogram'));
      return;
    }
  }
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.7');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute(
    'd',
    domainPath ??
      (kind === 'skill'
        ? 'M4 4h6a3 3 0 0 1 3 3v14a4 4 0 0 0-4-2H4V4Zm9 3a3 3 0 0 1 3-3h4v15h-3a4 4 0 0 0-4 2M7 8h3M7 11h3'
        : 'M9 4H4v5a3 3 0 1 1 0 6v5h5a3 3 0 1 1 6 0h5v-5a3 3 0 1 1 0-6V4h-5a3 3 0 1 0-6 0Z'),
  );
  svg.append(path);
  container.append(svg);
}

export function resourceIcon(
  kind: 'plugin' | 'skill',
  className = 'resource-icon',
  options?: ResourceIconOptions,
) {
  const icon = element('span', undefined, className);
  icon.setAttribute('aria-hidden', 'true');
  icon.dataset.kind = kind;
  const seed = options?.id || options?.name || kind;
  icon.dataset.tone = iconTone(seed);
  const customSrc = safeIconSrc(options?.icon);
  if (customSrc) {
    const img = document.createElement('img');
    img.src = customSrc;
    img.alt = '';
    img.className = 'resource-icon-img';
    img.onerror = () => {
      img.remove();
      renderFallbackGraphic(icon, kind, options);
    };
    icon.append(img);
    return icon;
  }
  renderFallbackGraphic(icon, kind, options);
  return icon;
}

// Keep the original plain text, including line endings, when aligning steps.
export function resourceUsage(text: string) {
  const body = element('div', undefined, 'resource-usage-text');
  for (const line of text.split(/(?<=\n)/)) {
    const prefix = line.match(
      /^(?:\d{1,3}(?:[.)][ \t]+|[、）])|[-*•][ \t]+)(?=\S)/,
    )?.[0];
    if (!prefix) body.append(line);
    else {
      const step = element('div');
      step.append(
        element('span', prefix),
        element('span', line.slice(prefix.length)),
      );
      body.append(step);
    }
  }
  return body;
}

export function resourceHeading(
  name: string,
  kind: 'plugin' | 'skill',
  label: string,
  options?: ResourceIconOptions,
  version?: string,
  badges: HTMLElement[] = [],
) {
  const header = element(
    'header',
    undefined,
    'resource-card-top resource-heading',
  );
  const meta = element('div', undefined, 'resource-kind-version');
  const labels = element('div', undefined, 'resource-card-labels');
  labels.append(element('span', label, 'resource-kind'));
  if (badges.length) {
    const status = element('div', undefined, 'resource-card-status');
    status.append(...badges);
    labels.append(status);
  }
  meta.append(labels);
  if (version) meta.append(element('span', version, 'resource-card-version'));
  header.append(
    resourceIcon(kind, 'resource-icon', { ...options, name }),
    element('h3', name),
    meta,
  );
  return header;
}

export function fieldList(fields: [string, string][]) {
  const list = element('dl', undefined, 'resource-fields');
  for (const [label, value] of fields)
    list.append(element('dt', label), element('dd', value));
  return list;
}

/** Omit the last level of a nested path, keeping the original for hover. */
export function departmentDisplay(path: string | undefined) {
  const full = path?.trim();
  if (!full) return undefined;
  const parts = full
    .split(/[/\\|>]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (!parts.length) return undefined;
  if (parts.length === 1 && parts[0] === full) return { text: full };
  if (parts.length > 1) parts.pop();
  return { text: parts.join(' / '), title: full };
}

export function formatResourceTime(
  value: string | number | undefined,
  locale: string,
) {
  const timestamp =
    typeof value === 'number'
      ? value
      : typeof value === 'string'
        ? Date.parse(value)
        : Number.NaN;
  if (!Number.isFinite(timestamp)) return undefined;
  return new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(timestamp);
}
