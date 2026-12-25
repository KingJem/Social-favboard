import { createHash } from 'node:crypto';
import { cli, Strategy } from '@jackwener/opencli/registry';
import { AuthRequiredError, CommandExecutionError } from '@jackwener/opencli/errors';

const MIXIN_KEY_ENC_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35,
  27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13,
  37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4,
  22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
];

function httpsUrl(v) {
  const s = String(v ?? '').trim();
  if (!s) return '';
  if (s.startsWith('//')) return `https:${s}`;
  if (s.startsWith('http://')) return `https://${s.slice(7)}`;
  return s;
}

async function fetchJson(page, url) {
  const u = JSON.stringify(url);
  return page.evaluate(`async () => {
    const res = await fetch(${u}, { credentials: 'include' });
    return await res.json();
  }`);
}

async function getNav(page) {
  return fetchJson(page, 'https://api.bilibili.com/x/web-interface/nav');
}

function wbiSignParams(params, imgKey, subKey) {
  const raw = imgKey + subKey;
  const mixinKey = MIXIN_KEY_ENC_TAB.map((i) => raw[i] || '').join('').slice(0, 32);
  const wts = String(Math.floor(Date.now() / 1000));
  const all = { ...params, wts };
  const sorted = {};
  for (const k of Object.keys(all).sort()) {
    sorted[k] = String(all[k]).replace(/[!'()*]/g, '');
  }
  const query = new URLSearchParams(sorted).toString().replace(/\+/g, '%20');
  sorted.w_rid = createHash('md5').update(query + mixinKey).digest('hex');
  return sorted;
}

async function signedGet(page, path, params, wbi) {
  const signed = wbiSignParams(params, wbi.imgKey, wbi.subKey);
  const qs = new URLSearchParams(signed).toString().replace(/\+/g, '%20');
  return fetchJson(page, `https://api.bilibili.com${path}?${qs}`);
}

cli({
  site: 'favboard',
  name: 'bilibili',
  access: 'read',
  description: '导出 B 站收藏夹卡片（含封面、时长、标签，适配 Social Favboard）',
  domain: 'www.bilibili.com',
  strategy: Strategy.COOKIE,
  args: [
    { name: 'fid', type: 'int', required: false, help: '指定收藏夹 ID（留空时按 --all 或默认收藏夹抓取）' },
    { name: 'all', type: 'boolean', default: false, help: '抓取账号下全部收藏夹' },
    { name: 'full', type: 'boolean', default: false, help: '初始全量模式：翻页拉取收藏夹全部视频直到末尾' },
    { name: 'limit', type: 'int', default: 0, help: '每个收藏夹拉取的最大条数（增量默认 30；--full 默认 5000）' },
  ],
  columns: ['id', 'platform', 'title', 'author', 'cover', 'url', 'duration', 'folder'],
  func: async (page, kwargs) => {
    const isFull = Boolean(kwargs.full);
    const rawLimit = Number(kwargs.limit) || 0;
    const limit = isFull
      ? Math.max(1, Math.min(10000, rawLimit || 5000))
      : Math.max(1, Math.min(1000, rawLimit || 30));
    const nav = await getNav(page);
    const mid = nav?.data?.mid;
    if (!mid) {
      throw new AuthRequiredError('www.bilibili.com', '未登录 B 站，请先在 Chrome 中登录 bilibili.com');
    }
    const wbiImg = nav?.data?.wbi_img ?? {};
    const wbi = {
      imgKey: String(wbiImg.img_url || '').split('/').pop()?.split('.')[0] ?? '',
      subKey: String(wbiImg.sub_url || '').split('/').pop()?.split('.')[0] ?? '',
    };

    let folders = [];
    if (kwargs.fid) {
      folders = [{ id: Number(kwargs.fid), title: '' }];
    } else {
      const fRes = await signedGet(page, '/x/v3/fav/folder/created/list-all', { up_mid: String(mid) }, wbi);
      if (fRes?.code !== 0) {
        throw new CommandExecutionError(`读取 B 站收藏夹列表失败: ${fRes?.message || fRes?.code}`);
      }
      const list = fRes?.data?.list ?? [];
      if (!list.length) return [];
      folders = kwargs.all ? list : [list[0]];
    }

    const out = [];
    const seen = new Set();
    for (const folder of folders) {
      let pn = 1;
      let collected = 0;
      while (collected < limit) {
        const ps = Math.min(20, limit - collected);
        const res = await signedGet(
          page,
          '/x/v3/fav/resource/list',
          { media_id: String(folder.id), pn: String(pn), ps: String(ps) },
          wbi
        );
        if (res?.code !== 0) break;
        const data = res?.data ?? {};
        const medias = Array.isArray(data.medias) ? data.medias : [];
        if (!medias.length) break;
        for (const it of medias) {
          if (!it || !it.bvid || seen.has(it.bvid)) continue;
          const cleanTitle = String(it.title || '').replace(/\s+/g, ' ').trim();
          if (!cleanTitle || /^(已失效视频|视频已失效|视频不见了|该视频已删除|已删除|已失效)$/.test(cleanTitle)) continue;
          if (Number(it.attr) === 1 || Number(it.attr) === 9) continue;
          seen.add(it.bvid);
          collected++;
          const folderTag = folder.title && folder.title !== '默认收藏夹' ? [folder.title] : [];
          out.push({
            id: String(it.bvid),
            platform: 'bilibili',
            title: cleanTitle.slice(0, 300),
            author: String(it.upper?.name || '').trim(),
            cover: httpsUrl(it.cover),
            url: `https://www.bilibili.com/video/${it.bvid}`,
            duration: Number(it.duration) || 0,
            tags: folderTag,
            folder: String(folder.title || folder.id),
          });
          if (collected >= limit) break;
        }
        if (!data.has_more) break;
        pn++;
        await page.wait(isFull ? 0.45 : 0.35);
      }
    }
    return out;
  },
});
