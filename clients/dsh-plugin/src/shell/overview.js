// @ts-nocheck
import {
  cloudNetworkIssueLabel,
  platformConnectionView,
  platformConnectionLabel,
} from '../settings/ui.js';

const ROTATION_MS = 6000;
const SLIDES = [
  {
    id: 'market',
    order: 10,
    enabled: true,
    illustration: 'market',
    zh: [
      '资源市场',
      '能力，不止于此。',
      '发现丰富的插件与 Skills，持续拓展智能的能力边界。',
    ],
    en: [
      'Resource market',
      'Go beyond what’s possible.',
      'Discover plugins and Skills that extend what your AI can do.',
    ],
  },
  {
    id: 'memory',
    order: 20,
    enabled: true,
    illustration: 'memory',
    zh: [
      '记忆',
      '让每一次探索，都有所沉淀。',
      '构建持续积累的个人知识空间，让知识、经验与灵感得以沉淀。',
    ],
    en: [
      'Memory',
      'Keep what you discover.',
      'Build a personal knowledge space for your ideas, experience, and discoveries.',
    ],
  },
  {
    id: 'theme',
    order: 30,
    enabled: true,
    illustration: 'theme',
    zh: [
      '主题',
      '属于你的 Auriga。',
      '从主题到视觉细节，自由定义你的智能空间。',
    ],
    en: [
      'Themes',
      'Make Auriga yours.',
      'Shape your AI workspace, from the overall theme to the smallest visual details.',
    ],
  },
  {
    id: 'resources',
    order: 40,
    enabled: true,
    illustration: 'resources',
    zh: [
      '我的资源',
      '让能力，井然有序。',
      '统一管理你的插件与 Skills，让每一份能力各得其所。',
    ],
    en: [
      'My resources',
      'A place for every capability.',
      'Organize and manage your plugins and Skills in one place.',
    ],
  },
  {
    id: 'team',
    order: 50,
    enabled: true,
    illustration: 'team',
    zh: [
      'TEAM 群聊',
      '让智能，不再独行。',
      '基于消息网络，探索全新的团队协作体验。',
    ],
    en: [
      'TEAM chat',
      'Work better together.',
      'Explore a new way to collaborate, powered by the message network.',
    ],
    statusLabel: { zh: '敬请期待', en: 'Coming soon' },
  },
];

const FEATURES = SLIDES.filter(({ enabled }) => enabled).sort(
  (left, right) => left.order - right.order,
);

const LABELS = {
  zh: {
    status: '运行状态',
    carousel: '功能展示',
    previous: '上一张',
    next: '下一张',
  },
  en: {
    status: 'Platform status',
    carousel: 'Featured capabilities',
    previous: 'Previous slide',
    next: 'Next slide',
  },
};

/** @param {any} React */
export function createOverviewUI(React) {
  const h = React.createElement;
  const Illustrations = createIllustrations(h);

  function OverviewStatus({ items, label }) {
    return h(
      'ul',
      { className: 'auriga-home-states', 'aria-label': label },
      ...items.map(({ id, tone, label, detail }) =>
        h(
          'li',
          { key: id, className: 'auriga-home-state' },
          h('span', {
            className: 'auriga-home-state-dot',
            'data-tone': tone,
            'aria-hidden': true,
          }),
          h('span', { className: 'auriga-home-state-label' }, label),
          h('strong', null, detail),
        ),
      ),
    );
  }

  function FeatureCarousel({ language, active, showTeam = true }) {
    const [selection, setSelection] = React.useState({
      index: 0,
      manual: false,
    });
    const [hovered, setHovered] = React.useState(false);
    const [keyboardFocus, setKeyboardFocus] = React.useState(false);
    const artId =
      'auriga-feature-' + React.useId().replace(/[^a-z0-9_-]/gi, '');
    const labels = LABELS[language];
    const features = showTeam
      ? FEATURES
      : FEATURES.filter((item) => item.id !== 'team');
    const count = features.length;

    React.useEffect(() => {
      if (!active || hovered || keyboardFocus || count < 2) return;
      const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
      let timer;
      const schedule = () => {
        clearTimeout(timer);
        if (document.hidden || motion.matches) return;
        timer = setTimeout(() => {
          if (!document.hidden && !motion.matches)
            setSelection(({ index }) => ({
              index: (index + 1) % count,
              manual: false,
            }));
        }, ROTATION_MS);
      };
      document.addEventListener('visibilitychange', schedule);
      motion.addEventListener('change', schedule);
      schedule();
      return () => {
        clearTimeout(timer);
        document.removeEventListener('visibilitychange', schedule);
        motion.removeEventListener('change', schedule);
      };
    }, [active, hovered, keyboardFocus, selection, count]);

    if (!count) return null;
    const { manual } = selection;
    const index = selection.index % count;
    const feature = features[index];
    const [name] = feature[language];
    const Artwork = Illustrations[feature.illustration];
    const select = (nextIndex) =>
      setSelection({ index: nextIndex, manual: true });
    const arrow = (direction, label) =>
      h(
        'button',
        {
          type: 'button',
          className: 'auriga-home-arrow',
          'aria-label': label,
          onClick: () => select((index + direction + count) % count),
        },
        h(
          'svg',
          {
            viewBox: '0 0 24 24',
            width: 19,
            height: 19,
            'aria-hidden': true,
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: 1.7,
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
          },
          h('path', {
            d: direction < 0 ? 'm14.5 6-6 6 6 6' : 'm9.5 6 6 6-6 6',
          }),
        ),
      );

    return h(
      'section',
      {
        className: 'auriga-home-carousel',
        'aria-label': labels.carousel,
        onMouseEnter: () => setHovered(true),
        onMouseLeave: () => setHovered(false),
        onFocusCapture: (event) =>
          setKeyboardFocus(event.target.matches(':focus-visible')),
        onBlurCapture: (event) => {
          if (!event.currentTarget.contains(event.relatedTarget))
            setKeyboardFocus(false);
        },
      },
      h(
        'div',
        {
          key: feature.id,
          className: 'auriga-home-poster',
          'data-feature': feature.id,
        },
        h(
          'div',
          { className: 'auriga-home-poster-text' },
          h(PosterCopy, { feature, language }),
          ...features
            .filter((item) => item !== feature)
            .map((item) =>
              h(PosterCopy, {
                key: item.id,
                feature: item,
                language,
                sizing: true,
              }),
            ),
        ),
        h(Artwork, { id: artId + '-' + feature.id }),
      ),
      count > 1 &&
        h(
          'div',
          { className: 'auriga-home-carousel-controls' },
          h(
            'div',
            { className: 'auriga-home-pages' },
            ...features.map((item, page) =>
              h('button', {
                key: item.id,
                type: 'button',
                'aria-label': item[language][0],
                'aria-current': index === page ? 'true' : undefined,
                onClick: () => select(page),
              }),
            ),
          ),
          h(
            'div',
            { className: 'auriga-home-arrows' },
            arrow(-1, labels.previous),
            arrow(1, labels.next),
          ),
        ),
      h(
        'span',
        { className: 'auriga-home-announcement', role: 'status' },
        manual ? name : '',
      ),
    );
  }

  function PosterCopy({ feature, language, sizing = false }) {
    const [name, title, description] = feature[language];
    return h(
      'div',
      {
        className: sizing
          ? 'auriga-home-poster-sizer'
          : 'auriga-home-poster-copy',
        'aria-hidden': sizing || undefined,
      },
      h(
        'div',
        { className: 'auriga-home-poster-label' },
        h('span', null, name),
        feature.statusLabel &&
          h(
            'span',
            { className: 'auriga-home-poster-badge' },
            feature.statusLabel[language],
          ),
      ),
      h('h2', null, title),
      h('p', null, description),
    );
  }

  function OverviewPage({
    brand,
    version,
    title,
    tagline,
    items,
    showTeam = true,
    sharing,
    locale,
    active,
  }) {
    const language = /^zh(?:-|$)/i.test(locale) ? 'zh' : 'en';
    return h(
      'div',
      { className: 'auriga-home' },
      h(
        'div',
        { className: 'auriga-home-inner' },
        h(
          'header',
          { className: 'auriga-home-header' },
          h(
            'div',
            { className: 'auriga-home-masthead' },
            h(
              'div',
              { className: 'auriga-home-brand' },
              brand,
              h('span', null, 'Auriga DSH'),
            ),
            version &&
              h('span', { className: 'auriga-home-version' }, 'v' + version),
          ),
          h('h1', null, title),
          h('p', null, tagline),
          h(OverviewStatus, { items, label: LABELS[language].status }),
          sharing,
        ),
        h(FeatureCarousel, { language, active, showTeam }),
      ),
    );
  }

  return {
    OverviewPage,
    platformConnectionView,
    platformConnectionLabel,
    cloudNetworkIssueLabel,
  };
}

/** Five original SVG compositions. Gradients are scoped to each mounted carousel. */
function createIllustrations(h) {
  const group = (props, ...children) => h('g', props, ...children);
  const rect = (x, y, width, height, rx, fill, stroke, opacity) =>
    h('rect', { x, y, width, height, rx, fill, stroke, opacity });
  const circle = (cx, cy, r, fill, opacity) =>
    h('circle', { cx, cy, r, fill, opacity });
  const ellipse = (cx, cy, rx, ry, fill, stroke, opacity) =>
    h('ellipse', { cx, cy, rx, ry, fill, stroke, opacity });
  const path = (d, fill, stroke, opacity) =>
    h('path', {
      d,
      fill,
      stroke,
      opacity,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    });
  const line = (d, color, opacity) => path(d, 'none', color, opacity);
  const star = (color) =>
    path('M0 -1Q.13 -.13 1 0Q.13 .13 0 1Q-.13 .13 -1 0Q-.13 -.13 0 -1Z', color);
  const spark = (x, y, size, color) =>
    group(
      { transform: 'translate(' + x + ' ' + y + ') scale(' + size + ')' },
      star(color),
    );

  const base = 'var(--home-art-base)';
  const glow = 'var(--home-art-panel)';
  const accent = 'var(--home-art-edge)';
  const secondary = 'var(--home-art-detail)';
  const highlight = 'var(--home-art-highlight)';
  const surface = 'var(--home-surface)';

  function frame({ id }, draw) {
    const paint = (name) => 'url(#' + id + '-' + name + ')';
    return h(
      'svg',
      {
        className: 'auriga-home-art',
        viewBox: '0 0 520 400',
        'aria-hidden': true,
        focusable: 'false',
      },
      h(
        'defs',
        null,
        h(
          'linearGradient',
          { id: id + '-face', x1: '0%', y1: '0%', x2: '92%', y2: '100%' },
          h('stop', { stopColor: accent, stopOpacity: 0.61 }),
          h('stop', { offset: '0.47', stopColor: glow }),
          h('stop', { offset: '1', stopColor: base }),
        ),
        h(
          'linearGradient',
          { id: id + '-glass', x1: '16%', y1: '0%', x2: '100%', y2: '100%' },
          h('stop', { stopColor: accent, stopOpacity: 0.36 }),
          h('stop', { offset: '0.54', stopColor: glow, stopOpacity: 0.13 }),
          h('stop', { offset: '1', stopColor: secondary, stopOpacity: 0.28 }),
        ),
        h(
          'radialGradient',
          { id: id + '-halo' },
          h('stop', { stopColor: 'var(--home-art-halo)' }),
          h('stop', { offset: '1', stopColor: secondary, stopOpacity: 0 }),
        ),
      ),
      ellipse(267, 205, 246, 174, paint('halo')),
      draw({
        face: paint('face'),
        glass: paint('glass'),
      }),
    );
  }

  function MarketIllustration(props) {
    return frame(props, ({ face, glass }) =>
      group(
        null,
        group(
          { transform: 'rotate(-17 252 198)' },
          ellipse(252, 198, 223, 94, 'none', accent, 0.22),
          ellipse(252, 198, 193, 73, 'none', secondary, 0.29),
          ellipse(252, 198, 223, 114, 'none', accent, 0.12),
          circle(462, 165, 3, accent, 0.8),
          circle(88, 234, 4, secondary, 0.85),
          circle(374, 271, 2, accent, 0.8),
        ),
        path('M144 228 246 169 355 228 251 292Z', glass, accent, 0.52),
        path('M144 228v20l107 61 104-61v-20l-104 64Z', base, accent, 0.52),
        path('m167 157 82-48 86 48-83 50Z', face, accent, 0.96),
        path('m167 157 85 50v68l-85-49Z', base, accent, 0.9),
        path('m252 207 83-50v69l-83 49Z', glow, accent, 0.89),
        path(
          'm182 170 70 42 70-42M252 218v44M183 204l50 29m35 4 49-29',
          'none',
          accent,
          0.42,
        ),
        path('m198 153 51-29 54 30-51 30Z', glass, accent, 0.71),
        path('m230 153 19-11 21 11-20 12Z', secondary, accent, 0.9),
        group(
          { transform: 'translate(339 74) rotate(10 34 31)' },
          rect(4, 7, 78, 67, 12, base, accent, 0.46),
          rect(0, 0, 78, 67, 12, face, accent, 0.96),
          line(
            'm29 23-10 10 10 10m20-20 10 10-10 10m-7-22-6 24',
            highlight,
            0.84,
          ),
        ),
        group(
          { transform: 'translate(99 96) rotate(-12 28 26)' },
          rect(0, 0, 58, 56, 11, face, secondary, 0.92),
          path(
            'M17 31v-7h8v-4a4 4 0 0 1 8 0v4h8v7h-5a3 3 0 0 0 0 6v3H22v-3a3 3 0 0 0-1-6Z',
            'none',
            highlight,
            0.86,
          ),
        ),
        group(
          { transform: 'translate(348 257) rotate(-9 32 24)' },
          rect(0, 0, 68, 55, 10, face, accent, 0.91),
          path(
            'M18 19h12v12H18zm19 0h12v12H37zM18 36h12m7 0h12',
            'none',
            highlight,
            0.86,
          ),
        ),
        spark(426, 203, 8, highlight),
        spark(158, 288, 6, secondary),
        spark(286, 72, 6, accent),
        circle(108, 252, 2, highlight, 0.71),
        circle(400, 184, 2.5, secondary, 0.69),
      ),
    );
  }

  function MemoryIllustration(props) {
    return frame(props, ({ face, glass }) =>
      group(
        null,
        path(
          'm85 225 51-68 72 8m117-12 61-53 52 28m-100 94 79 39-18 51-73 14M155 252l-36 49 55 23',
          'none',
          secondary,
          0.45,
        ),
        circle(85, 225, 4, secondary, 0.9),
        circle(136, 157, 4, accent, 0.8),
        circle(386, 100, 4, secondary, 0.8),
        circle(438, 128, 3, accent, 0.8),
        circle(417, 261, 5, secondary, 0.84),
        circle(399, 312, 3, accent, 0.84),
        circle(119, 301, 3, secondary, 0.75),
        ellipse(256, 318, 172, 26, glass, accent, 0.25),
        group(
          { transform: 'translate(156 98) rotate(-17 91 105)' },
          rect(0, 0, 184, 211, 16, base, accent, 0.9),
          rect(8, 8, 170, 195, 11, glass, accent, 0.56),
          line('M25 32h92M25 44h62m-62 121h103', secondary, 0.58),
        ),
        group(
          { transform: 'translate(199 91) rotate(15 88 106)' },
          rect(6, 7, 174, 213, 15, base, accent, 0.4),
          rect(0, 0, 174, 213, 15, glass, accent, 0.72),
          line('M20 185h114m-114 9h83', accent, 0.72),
        ),
        group(
          { transform: 'translate(165 101) rotate(-4 90 100)' },
          rect(5, 6, 183, 207, 13, base, accent, 0.52),
          rect(0, 0, 183, 207, 13, face, accent),
          rect(9, 10, 165, 187, 8, glass, accent, 0.45),
          path('M123 0h28v65l-14-9-14 9Z', secondary, accent, 0.94),
          rect(25, 31, 65, 5, 2.5, highlight, undefined, 0.76),
          rect(25, 54, 47, 3, 1.5, accent, undefined, 0.63),
          rect(25, 77, 132, 55, 6, base, accent, 0.65),
          path('m37 119 24-21 19 10 24-23 39 34Z', secondary, undefined, 0.5),
          circle(132, 94, 5, accent, 0.81),
          line('M26 152h126m-126 13h112m-112 13h84', highlight, 0.59),
        ),
        rect(340, 179, 78, 42, 9, glow, accent, 0.86),
        path('M351 208h54m-54-8h43m-43-8h26', 'none', highlight, 0.75),
        spark(119, 118, 8, accent),
        spark(422, 225, 7, highlight),
        spark(312, 69, 5, secondary),
      ),
    );
  }

  function ThemeIllustration(props) {
    return frame(props, ({ face, glass }) =>
      group(
        null,
        line(
          'M87 107h103l38 37m120 117 46 51h52M93 287h113l37-40m100-97 42-54h46',
          accent,
          0.33,
        ),
        circle(87, 107, 3, accent, 0.7),
        circle(93, 287, 4, secondary, 0.68),
        circle(430, 96, 3, accent, 0.76),
        group(
          { transform: 'translate(119 84) rotate(-9 106 74)' },
          rect(0, 0, 212, 141, 12, base, accent, 0.91),
          rect(8, 21, 196, 111, 6, glass, accent, 0.61),
          rect(17, 29, 40, 93, 5, glow, accent, 0.56),
          rect(65, 30, 125, 44, 5, secondary, undefined, 0.58),
          rect(65, 81, 60, 34, 5, accent, undefined, 0.27),
          rect(131, 81, 59, 34, 5, accent, undefined, 0.19),
          circle(14, 11, 2, accent),
          circle(23, 11, 2, secondary),
        ),
        group(
          { transform: 'translate(206 131) rotate(7 112 80)' },
          rect(5, 8, 221, 155, 13, base, accent, 0.48),
          rect(0, 0, 221, 155, 13, face, accent),
          rect(9, 24, 203, 122, 7, surface, accent),
          rect(17, 32, 42, 106, 4, glow),
          rect(66, 32, 138, 60, 5, glow),
          path(
            'm71 84 23-26 19 15 28-34 30 27 14-8 14 26Z',
            accent,
            undefined,
            0.92,
          ),
          circle(184, 47, 5, highlight),
          rect(66, 100, 43, 32, 4, glow, accent, 0.75),
          rect(113, 100, 43, 32, 4, glass, accent, 0.65),
          rect(160, 100, 44, 32, 4, glow, accent, 0.58),
          line('M23 45h25m-25 13h17m-17 14h21m-21 14h18', highlight, 0.8),
          circle(14, 12, 2, accent),
          circle(23, 12, 2, highlight),
          circle(32, 12, 2, secondary),
        ),
        group(
          { transform: 'translate(107 237) rotate(-7 80 27)' },
          rect(4, 6, 158, 55, 10, base, accent, 0.47),
          rect(0, 0, 158, 55, 10, face, accent),
          rect(10, 11, 26, 33, 4, '#e5d0ed'),
          rect(38, 11, 26, 33, 4, '#a9c6f6'),
          rect(66, 11, 26, 33, 4, '#82debd'),
          rect(94, 11, 26, 33, 4, '#669ca8'),
          rect(122, 11, 26, 33, 4, '#274d58'),
        ),
        spark(372, 101, 8, accent),
        spark(443, 242, 6, secondary),
      ),
    );
  }

  function ResourcesIllustration(props) {
    return frame(props, ({ face, glass }) =>
      group(
        null,
        path('M77 263 258 165 445 266 264 360Z', glass, accent, 0.46),
        line(
          'm107 279 182-98m-107 136 182-98m-201 6 183 100m-135-127 185 101',
          accent,
          0.27,
        ),
        group(
          { transform: 'translate(110 121)' },
          path('M0 27 49 0l133 0 33 21v127l-47 28H0Z', base, accent, 0.82),
          path('M0 27 49 0h133l33 21-47 28H0Z', face, accent),
          path('M168 49 215 21v127l-47 28Z', glass, accent, 0.9),
          rect(0, 49, 168, 127, 4, face, accent),
          rect(12, 61, 144, 28, 5, base, accent, 0.92),
          rect(12, 96, 144, 28, 5, base, accent, 0.88),
          rect(12, 132, 144, 29, 5, base, accent, 0.83),
          rect(25, 69, 32, 11, 3, accent, undefined, 0.76),
          rect(25, 104, 32, 11, 3, secondary, undefined, 0.78),
          rect(25, 140, 32, 11, 3, accent, undefined, 0.67),
          line('M71 75h49m-49 35h49m-49 35h49', accent, 0.56),
          circle(141, 75, 3, accent),
          circle(141, 110, 3, secondary),
          circle(141, 145, 3, accent),
          line('m177 68 29-17m-29 52 29-17m-29 52 29-17', accent, 0.56),
          path('m69 16 18-10h68l16 10-17 10H86Z', glass, accent, 0.66),
        ),
        group(
          { transform: 'translate(325 98) rotate(6 52 55)' },
          rect(5, 6, 103, 112, 11, base, accent, 0.49),
          rect(0, 0, 103, 112, 11, glow, accent, 0.94),
          rect(10, 11, 83, 90, 6, glass, accent, 0.62),
          rect(18, 20, 15, 13, 4, accent),
          rect(18, 43, 15, 13, 4, secondary),
          rect(18, 66, 15, 13, 4, accent, undefined, 0.67),
          line('M43 27h36m-36 22h32m-32 23h28', highlight, 0.85),
        ),
        path('m332 267 35-20 56 31-35 20Z', glass, accent, 0.88),
        path('m332 267v17l56 31 35-20v-17l-35 20Z', face, accent, 0.89),
        line('m358 272 31 17', highlight, 0.72),
        spark(310, 83, 8, accent),
        spark(439, 227, 6, secondary),
      ),
    );
  }

  function TeamIllustration(props) {
    return frame(props, ({ face, glass }) =>
      group(
        null,
        ellipse(257, 203, 197, 123, 'none', accent, 0.18),
        ellipse(257, 203, 167, 101, 'none', secondary, 0.21),
        path(
          'm100 250 52-94 71 32 36-96 101 47 78 105-89 53-50-63-72 87-127-71',
          'none',
          accent,
          0.48,
        ),
        line(
          'm152 156 107-64m101 47-61 95m50 63-122 24m-4-133 76 46 139 10',
          secondary,
          0.44,
        ),
        circle(100, 250, 5, secondary, 0.87),
        circle(259, 92, 7, accent, 0.88),
        circle(438, 244, 5, accent, 0.85),
        circle(349, 297, 5, secondary, 0.75),
        circle(227, 321, 4, secondary, 0.75),
        group(
          { transform: 'translate(161 143) rotate(-8 90 54)' },
          path(
            'M18 11h147a15 15 0 0 1 15 15v57a15 15 0 0 1-15 15H65l-29 23V98H18A15 15 0 0 1 3 83V26a15 15 0 0 1 15-15Z',
            base,
            accent,
            0.52,
          ),
          path(
            'M15 3h147a15 15 0 0 1 15 15v57a15 15 0 0 1-15 15H62l-29 23V90H15A15 15 0 0 1 0 75V18A15 15 0 0 1 15 3Z',
            face,
            accent,
          ),
          rect(13, 17, 151, 58, 9, glass, accent, 0.65),
          circle(66, 46, 5, highlight, 0.8),
          circle(88, 46, 5, highlight, 0.8),
          circle(110, 46, 5, highlight, 0.8),
        ),
        group(
          { transform: 'translate(266 209) rotate(9 72 38)' },
          path(
            'M11 0h111a12 12 0 0 1 12 12v38a12 12 0 0 1-12 12h-12v19L87 62H11A11 11 0 0 1 0 51V11A11 11 0 0 1 11 0Z',
            glow,
            secondary,
            0.95,
          ),
          line('M20 20h93m-93 11h78m-78 11h52', highlight, 0.82),
        ),
        group(
          { transform: 'translate(137 128)' },
          circle(0, 0, 22, base),
          ellipse(0, 0, 22, 22, glass, accent, 0.9),
          circle(0, -4, 5, accent),
          path('M-10 8Q0-4 10 8', 'none', accent, 0.84),
        ),
        group(
          { transform: 'translate(375 127)' },
          circle(0, 0, 23, base),
          ellipse(0, 0, 23, 23, glass, secondary, 0.92),
          circle(0, -4, 5, secondary),
          path('M-10 8Q0-4 10 8', 'none', secondary, 0.89),
        ),
        spark(107, 196, 7, accent),
        spark(406, 176, 7, highlight),
      ),
    );
  }

  return {
    market: MarketIllustration,
    memory: MemoryIllustration,
    theme: ThemeIllustration,
    resources: ResourcesIllustration,
    team: TeamIllustration,
  };
}
