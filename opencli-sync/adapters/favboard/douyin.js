import { cli, Strategy } from '@jackwener/opencli/registry';
import { AuthRequiredError } from '@jackwener/opencli/errors';

function httpsUrl(v) {
  const s = String(v ?? '').trim();
  if (!s) return '';
  if (s.startsWith('//')) return `https:${s}`;
  if (s.startsWith('http://')) return `https://${s.slice(7)}`;
  return s;
}

function unwrap(p) {
  return p && typeof p === 'object' && !Array.isArray(p) && 'session' in p && 'data' in p ? p.data : p;
}

function extractAwemeItems(payload) {
  const out = [];
  const d = unwrap(payload);
  const list = d?.aweme_list || d?.data?.aweme_list || [];
  if (!Array.isArray(list)) return out;
  for (const it of list) {
    if (!it || !it.aweme_id) continue;
    const v = it.video || {};
    const coverList =
      (v.cover && v.cover.url_list) ||
      (v.origin_cover && v.origin_cover.url_list) ||
      (v.dynamic_cover && v.dynamic_cover.url_list) ||
      [];
    const desc = String(it.desc || '').replace(/\s+/g, ' ').trim();
    if (/^(已失效视频|视频已失效|视频不见了|作品已删除|该视频已删除|内容已删除|已删除|已失效)$/.test(desc)) continue;
    out.push({
      id: String(it.aweme_id),
      platform: 'douyin',
      title: desc.slice(0, 300),
      author: String(it.author?.nickname || '').trim(),
      cover: coverList.length ? httpsUrl(coverList[coverList.length - 1]) : '',
      url: `https://www.douyin.com/video/${it.aweme_id}`,
      duration: v.duration ? Math.round(v.duration / 1000) : 0,
      tags: (desc.match(/#[^\s#]+/g) || []).map((s) => s.slice(1)).slice(0, 10),
    });
  }
  return out;
}

const DOM_JS = `(() => {
  const out = [];
  const seen = new Set();
  for (const a of document.querySelectorAll('a[href]')) {
    const href = a.href || '';
    const m = href.match(/\\/(?:video|note|slides)\\/(\\d{15,25})/);
    if (!m) continue;
    const id = m[1];
    if (seen.has(id)) continue;
    const box = a.closest('li, [class*="card"], [class*="item"]') || a.parentElement || a;
    const img = box.querySelector('img');
    const title = (img?.alt || a.title || box.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 300);
    if (!title || title.length < 2 || /^(icon|图标|头像|已失效视频|视频已失效|作品已删除|已删除)$/i.test(title)) continue;
    seen.add(id);
    out.push({
      id,
      platform: 'douyin',
      title,
      author: '',
      cover: img ? (img.currentSrc || img.src || '') : '',
      url: 'https://www.douyin.com/video/' + id,
      duration: 0,
      tags: (title.match(/#[^\\s#]+/g) || []).map((s) => s.slice(1)).slice(0, 10),
    });
  }
  return out;
})()`;

const LOGIN_CHECK_JS = `(() => {
  const text = (document.body?.innerText || '').slice(0, 1200);
  return /登录后即可查看|扫码登录|立即登录/.test(text) && !document.querySelector('a[href*="/video/"]');
})()`;

cli({
  site: 'favboard',
  name: 'douyin',
  access: 'read',
  description: '导出抖音「喜欢 / 收藏」卡片（含封面与时长，适配 Social Favboard）',
  domain: 'www.douyin.com',
  strategy: Strategy.COOKIE,
  navigateBefore: false,
  browser: true,
  args: [
    { name: 'tab', type: 'string', default: 'favorite', help: 'favorite（喜欢）或 collection（收藏）' },
    { name: 'full', type: 'boolean', default: false, help: '初始全量模式：持续滚动拉取全部喜欢/收藏直到末尾' },
    { name: 'limit', type: 'int', default: 0, help: '拉取的最大条数（增量默认 30；--full 默认 5000）' },
  ],
  columns: ['id', 'platform', 'title', 'author', 'cover', 'url', 'duration'],
  func: async (page, kwargs) => {
    const isCol = String(kwargs.tab || 'favorite').toLowerCase() === 'collection';
    const isFull = Boolean(kwargs.full);
    const rawLimit = Number(kwargs.limit) || 0;
    const limit = isFull
      ? Math.max(1, Math.min(5000, rawLimit || 5000))
      : Math.max(1, Math.min(1000, rawLimit || 30));
    const apiPattern = isCol ? 'aweme/v1/web/aweme/listcollection' : 'aweme/v1/web/aweme/favorite';
    const targetUrl = isCol
      ? 'https://www.douyin.com/user/self?showTab=favorite_collection'
      : 'https://www.douyin.com/user/self?showTab=like';

    await page.goto(targetUrl);
    await page.installInterceptor(apiPattern);
    await page.wait(3);

    const rows = new Map();
    const pullIntercepted = async () => {
      try {
        const reqs = await page.getInterceptedRequests();
        for (const r of reqs || []) {
          for (const it of extractAwemeItems(r)) {
            rows.set(it.id, it);
          }
        }
      } catch {
        /* ignore */
      }
    };
    const pullDom = async () => {
      try {
        const dom = unwrap(await page.evaluate(DOM_JS));
        for (const it of dom || []) {
          if (it && it.id && !rows.has(it.id)) rows.set(it.id, it);
        }
      } catch {
        /* ignore */
      }
    };

    await pullIntercepted();
    await pullDom();

    if (rows.size === 0) {
      const needLogin = unwrap(await page.evaluate(LOGIN_CHECK_JS));
      if (needLogin === true) {
        throw new AuthRequiredError('www.douyin.com', '未登录抖音，请先在 Chrome 中登录 douyin.com');
      }
    }

    const maxScrolls = isFull ? 250 : Math.min(12, Math.max(2, Math.ceil(limit / 15)));
    const maxStagnant = isFull ? 3 : 1;
    let stagnant = 0;
    for (let i = 0; rows.size < limit && i < maxScrolls; i++) {
      const before = rows.size;
      await page.autoScroll({ times: 1, delayMs: 1800 });
      await page.wait(1.2);
      await pullIntercepted();
      await pullDom();
      if (rows.size === before) {
        stagnant++;
        if (stagnant >= maxStagnant) break;
      } else {
        stagnant = 0;
      }
    }

    return [...rows.values()].slice(0, limit);
  },
});
