import { cli, Strategy } from '@jackwener/opencli/registry';
import { AuthRequiredError, CommandExecutionError } from '@jackwener/opencli/errors';

function toStr(v) {
  return typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim();
}

function httpsUrl(v) {
  const s = toStr(v);
  if (!s) return '';
  if (s.startsWith('//')) return `https:${s}`;
  if (s.startsWith('http://')) return `https://${s.slice(7)}`;
  return s;
}

function unwrap(p) {
  return p && typeof p === 'object' && !Array.isArray(p) && 'session' in p && 'data' in p ? p.data : p;
}

function extractCover(entry, noteCard) {
  const c = noteCard?.cover ?? entry?.cover ?? {};
  const raw =
    c.url_default ||
    c.urlDefault ||
    c.url_pre ||
    c.urlPre ||
    c.url ||
    (Array.isArray(noteCard?.image_list) && (noteCard.image_list[0]?.url_default || noteCard.image_list[0]?.url)) ||
    (Array.isArray(entry?.image_list) && (entry.image_list[0]?.url_default || entry.image_list[0]?.url)) ||
    '';
  return httpsUrl(raw);
}

function mapNote(entry, tab) {
  if (!entry || typeof entry !== 'object') return null;
  const card = entry.note_card ?? entry.noteCard ?? entry;
  const id = toStr(entry.note_id ?? entry.noteId ?? entry.id ?? card.note_id ?? card.noteId ?? card.id);
  if (!id) return null;
  const user = card.user ?? entry.user ?? {};
  const token = toStr(entry.xsec_token ?? entry.xsecToken ?? card.xsec_token ?? card.xsecToken);
  const src = tab === 'saved' ? 'pc_collect' : 'pc_user';
  const url = token
    ? `https://www.xiaohongshu.com/explore/${encodeURIComponent(id)}?xsec_token=${encodeURIComponent(token)}&xsec_source=${src}`
    : `https://www.xiaohongshu.com/explore/${encodeURIComponent(id)}`;
  const rawTags = card.tag_list ?? card.tagList ?? entry.tag_list ?? entry.tags ?? [];
  const tags = (Array.isArray(rawTags) ? rawTags : [])
    .map((t) => (typeof t === 'string' ? t : t && t.name))
    .filter(Boolean)
    .slice(0, 10);
  return {
    id,
    platform: 'xhs',
    title: toStr(card.display_title ?? card.displayTitle ?? card.title ?? entry.display_title ?? entry.title)
      .replace(/\s+/g, ' ')
      .slice(0, 300),
    author: toStr(user.nickname ?? user.nick_name ?? user.name),
    cover: extractCover(entry, card),
    url,
    duration: 0,
    tags,
  };
}

const PINIA_JS = `
  const __xhsStore = (id) => {
    const app = document.querySelector('#app') && document.querySelector('#app').__vue_app__;
    const pinia = app && app.config && app.config.globalProperties && app.config.globalProperties.$pinia;
    const stores = pinia && pinia._s;
    return stores && typeof stores.get === 'function' ? (stores.get(id) || null) : null;
  };
  const __xhsClone = (v) => { try { return JSON.parse(JSON.stringify(v === undefined ? null : v)); } catch { return null; } };
  const __xhsLoggedOut = () => {
    const u = __xhsStore('user');
    let ok = u ? __xhsClone(u.loggedIn) : null;
    if (ok === null && window.__INITIAL_STATE__ && window.__INITIAL_STATE__.user) {
      const r = window.__INITIAL_STATE__.user.loggedIn;
      ok = __xhsClone(r && typeof r === 'object' && '_value' in r ? r._value : r);
    }
    return ok === false || location.pathname.indexOf('/login') === 0;
  };
`;

function buildStoreJs(userId, profileTab, offset) {
  return `(async () => {
    ${PINIA_JS}
    if (__xhsLoggedOut()) return { error: 'login' };
    if (location.hostname !== 'www.xiaohongshu.com' || location.pathname !== ${JSON.stringify('/user/profile/' + userId)}) return { error: 'profile' };
    const user = __xhsStore('user');
    const tab = ${JSON.stringify(profileTab)};
    const liked = tab === 'liked';
    if (typeof user?.fetchNotes !== 'function' || user.activeTab?.query !== tab || (!liked && user.activeSubTab?.query !== 'note')) return null;
    const idx = liked ? user.activeTab.index : user.activeSubTab.index;
    const off = ${JSON.stringify(offset)};
    if (!Array.isArray(user.notes?.[idx]) || typeof user.noteQueries?.[idx]?.hasMore !== 'boolean') return null;
    if (user.userNoteFetchingStatus?.[idx] === 'pending') return { pending: true };
    let error;
    if (off !== null && user.noteQueries[idx].hasMore && user.notes[idx].length >= off) {
      try { await user.fetchNotes(idx); } catch (e) {
        const st = Number(e?.response?.status ?? e?.status ?? e?.code);
        error = (st === 429 || st === 461) ? 'security' : 'request';
      }
      if (__xhsLoggedOut()) return { error: 'login' };
    }
    const notes = user.notes?.[idx];
    const query = user.noteQueries?.[idx];
    if (!Array.isArray(notes) || typeof query?.hasMore !== 'boolean') return error ? { error } : null;
    return { notes: __xhsClone(notes.slice(off ?? 0)), count: notes.length, cursor: query.cursor, page: query.page, hasMore: query.hasMore, error };
  })()`;
}

const DOM_JS = `(() => {
  const out = [];
  const seen = new Set();
  document.querySelectorAll('section.note-item').forEach((el) => {
    if (el.classList.contains('query-note-item')) return;
    const a = el.querySelector('a.cover.mask, a[href*="/explore/"], a[href*="/user/profile/"]');
    const href = a?.getAttribute('href') || '';
    if (!href) return;
    let u = '';
    try { u = new URL(href, 'https://www.xiaohongshu.com').toString(); } catch { return; }
    const m = u.match(/\\/(?:explore|note)\\/([0-9a-f]{24})|\\/user\\/profile\\/[^/]+\\/([0-9a-f]{24})/i);
    const id = m?.[1] || m?.[2] || '';
    if (!id || seen.has(id)) return;
    seen.add(id);
    const img = el.querySelector('img');
    const title = (el.querySelector('.title, .note-title, a.title, .footer .title span')?.textContent || '').replace(/\\s+/g, ' ').trim();
    const author = (el.querySelector('a.author .name, .author-name, .nick-name, .name')?.textContent || '').trim();
    out.push({ id, platform: 'xhs', title: title.slice(0, 300), author, cover: img?.currentSrc || img?.src || '', url: u, duration: 0, tags: [] });
  });
  return out;
})()`;

cli({
  site: 'favboard',
  name: 'xhs',
  access: 'read',
  description: '导出小红书收藏/赞过卡片（含封面与 xsec_token，适配 Social Favboard）',
  domain: 'www.xiaohongshu.com',
  strategy: Strategy.COOKIE,
  navigateBefore: false,
  browser: true,
  args: [
    { name: 'tab', type: 'string', default: 'saved', help: 'saved（收藏）或 liked（赞过）' },
    { name: 'full', type: 'boolean', default: false, help: '初始全量模式：持续翻页拉取全部收藏/赞过直到末尾' },
    { name: 'limit', type: 'int', default: 0, help: '拉取的最大条数（增量默认 30；--full 默认 5000）' },
  ],
  columns: ['id', 'platform', 'title', 'author', 'cover', 'url'],
  func: async (page, kwargs) => {
    const tab = String(kwargs.tab || 'saved').toLowerCase() === 'liked' ? 'liked' : 'saved';
    const profileTab = tab === 'liked' ? 'liked' : 'fav';
    const isFull = Boolean(kwargs.full);
    const rawLimit = Number(kwargs.limit) || 0;
    const limit = isFull
      ? Math.max(1, Math.min(5000, rawLimit || 5000))
      : Math.max(1, Math.min(1000, rawLimit || 30));
    const maxPages = isFull ? 200 : 15;

    await page.goto('https://www.xiaohongshu.com/explore');
    await page.wait(2);
    const userId = toStr(unwrap(await page.evaluate(`() => {
      const u = window.__INITIAL_STATE__?.user?.userInfo;
      const info = u?._value ?? u ?? {};
      return info.user_id || info.userId || info.userID || '';
    }`)));
    if (!userId) {
      throw new AuthRequiredError('www.xiaohongshu.com', '未登录小红书，请先在 Chrome 中登录 xiaohongshu.com');
    }

    const targetUrl = `https://www.xiaohongshu.com/user/profile/${userId}?tab=${profileTab}&subTab=note`;
    await page.goto(targetUrl);
    await page.wait(2);

    const rows = new Map();
    const readStore = async (offset) => {
      const js = buildStoreJs(userId, profileTab, offset);
      for (let i = 0; i < 8; i++) {
        const st = unwrap(await page.evaluate(js));
        if (!st?.pending && (st !== null || offset !== null)) return st;
        await page.wait(0.25);
      }
      return null;
    };

    let state = await readStore(null);
    let prev = null;
    let pages = 0;
    while (state !== null) {
      if (state.error === 'login') throw new AuthRequiredError('www.xiaohongshu.com', '小红书登录态已失效');
      if (state.error === 'profile') throw new CommandExecutionError('小红书离开个人收藏页');
      for (const entry of state.notes || []) {
        const item = mapNote(entry, tab);
        if (item && !rows.has(item.id)) rows.set(item.id, item);
      }
      if (state.error === 'security') break;
      if (rows.size >= limit || !state.hasMore || pages >= maxPages || (prev && state.count <= prev.count)) break;
      prev = state;
      pages++;
      await page.wait(isFull ? 0.85 : 0.7);
      state = await readStore(prev.count);
    }

    if (rows.size === 0) {
      const dom = unwrap(await page.evaluate(DOM_JS));
      if (Array.isArray(dom)) {
        for (const it of dom) if (it && it.id && !rows.has(it.id)) rows.set(it.id, it);
      }
    }

    return [...rows.values()].slice(0, limit);
  },
});
