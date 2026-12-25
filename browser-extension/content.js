/**
 * content.js —— 运行在扩展隔离世界
 *
 * 两条数据来源合并去重：
 *   1. 接收 inject.js 从页面主世界转来的接口响应（信息最全）
 *   2. 直接扫已渲染卡片的 DOM（钩子失效时兜底）
 *
 * 全程只读，不发起任何面向平台的请求。
 */
(function () {
  'use strict';
  if (window.__sfbContentReady) return;
  window.__sfbContentReady = true;

  const host = location.hostname;
  let PLAT = null;
  if (/douyin\.com$/i.test(host)) PLAT = 'douyin';
  else if (/bilibili\.com$/i.test(host)) PLAT = 'bilibili';
  else if (/xiaohongshu\.com$/i.test(host)) PLAT = 'xhs';
  else if (/(^|\.)(x|twitter)\.com$/i.test(host)) PLAT = 'twitter';
  if (!PLAT) return;

  const LINK_PATTERNS = {
    douyin: /\/(?:video|note|slides)\/(\d{15,25})/,
    bilibili: /\/video\/(BV[0-9A-Za-z]{10}|av\d+)/i,
    xhs: /\/(?:explore|discovery\/item)\/([0-9a-f]{16,32})/,
    twitter: /\/status\/(\d{5,25})/,
  };

  const COVER_HOSTS = {
    douyin: /(douyinpic|byteimg|aweme|douyin\.com)/i,
    bilibili: /(hdslb|bilibili)/i,
    xhs: /(xhscdn|xiaohongshu)/i,
    twitter: /twimg\.com/i,
  };

  /* 无意义标题黑名单：图片 alt 常是 "icon" 这类占位文本，以及各平台已失效/已删除占位标题 */
  const JUNK_TITLE = /^(icon|图标|头像|avatar|封面|cover|logo|placeholder|img|image|图片|视频|video|直播中|live|已失效视频|视频已失效|视频不见了|作品已删除|该视频已删除|内容已删除|笔记已删除|该笔记已失效|已删除|已失效)$/i;
  /* 平台占位声明（被删除/屏蔽视频的标题就是这段举报页脚），收进来全是垃圾卡 */
  const JUNK_HINT = /违法和不良信息举报|专项举报|算法推荐|网络文化经营许可证|京网文|[\w.+-]+@(?:douyin|bytedance|bilibili|xiaohongshu)\.com|400-\d{3,4}-\d{3,4}/i;

  function isJunkTitle(t) {
    const s = String(t || '').trim();
    if (s.length < 2) return true;
    /* 结构化判定：占位页脚一律是「｜ 某某许可证/声明 ｜」的包裹格式 */
    if (/^[｜|].+[｜|]$/.test(s)) return true;
    return JUNK_TITLE.test(s) || JUNK_HINT.test(s);
  }

  /* DOM 扫描只在「收藏 / 喜欢」这类页面上进行。
     首页、播放页、搜索页一律不扫——那里的视频链接是推荐流和评论区，
     不是你的收藏，扫进来全是垃圾数据。 */
  const PAGE_OK = {
    douyin: () => /^\/user\//i.test(location.pathname || ''),
    bilibili: () => /favlist|medialist/i.test(location.pathname || ''),
    xhs: () => /\/user\/profile|collected|favorite|liked/i.test(location.pathname || ''),
    /* 推特只认书签页（含书签文件夹 /i/bookmarks/<id>）。首页时间线、个人页都不是你的收藏 */
    twitter: () => /^\/i\/(bookmarks|history\/bookmarks?)(\/|$)/i.test(location.pathname || ''),
  };

  const seen = new Set();
  const pending = new Map();

  /* 总开关：paused = true 时彻底停止抓取（不扫描、不接收、不发送） */
  let paused = false;

  function makeUrl(id) {
    if (PLAT === 'douyin') return `https://www.douyin.com/video/${id}`;
    if (PLAT === 'bilibili') return id.startsWith('av') ? `https://www.bilibili.com/video/${id}` : `https://www.bilibili.com/video/${id}`;
    if (PLAT === 'twitter') return tweetUrl(id, '');
    return `https://www.xiaohongshu.com/explore/${id}`;
  }

  /* 推特原帖链接。拿不到用户名时用 /i/status/<id>，站内会自动跳到正确地址 */
  function tweetUrl(id, handle) {
    const h = String(handle || '').replace(/^@/, '');
    return /^[A-Za-z0-9_]{1,20}$/.test(h) ? `https://x.com/${h}/status/${id}` : `https://x.com/i/status/${id}`;
  }

  /* 小红书 2024 底起，笔记页必须带 xsec_token 才能打开，
     否则就是「当前笔记暂时无法浏览，请打开小红书App扫码查看」。
     token 就在页面自己的数据里：接口响应的字段、或卡片 <a> 的 href 参数。
     优先用现成 href，其次用响应里的 token 拼接，都没有才退回裸链接。
     全程不额外发请求。 */
  function xhsUrl(id, href, token, source) {
    if (href && /xsec_token=/i.test(href)) return href;
    if (token) {
      return `https://www.xiaohongshu.com/explore/${id}?xsec_token=${encodeURIComponent(token)}&xsec_source=${source || 'pc_user'}`;
    }
    return `https://www.xiaohongshu.com/explore/${id}`;
  }

  /* 页面卡片链接上没有 token（实测 41 条全是裸链接），
     token 只出现在接口响应的数据里。这里对转来的响应做一次通用扫描：
     任何一层对象只要同时有 note_id/id 和 xsec_token，就记下来备用。
     只读内存里的数据，不发请求。 */
  const tokenMap = new Map();

  function harvestTokens(node, depth) {
    if (!node || typeof node !== 'object' || (depth || 0) > 10) return;
    if (Array.isArray(node)) {
      for (const c of node) harvestTokens(c, (depth || 0) + 1);
      return;
    }
    const tok = node.xsec_token;
    if (typeof tok === 'string' && tok.length > 6) {
      const id = node.note_id || node.id;
      if (typeof id === 'string' && /^[0-9a-f]{16,32}$/i.test(id) && !tokenMap.has(id)) {
        tokenMap.set(id, tok);
        if (tokenMap.size > 5000) {
          tokenMap.delete(tokenMap.keys().next().value);
        }
      }
    }
    for (const k in node) {
      const v = node[k];
      if (v && typeof v === 'object') harvestTokens(v, (depth || 0) + 1);
    }
  }

  /* 从地址栏里捞 token：/explore/<id>?xsec_token=... */
  function harvestNav(href) {
    const m = String(href || '').match(/\/explore\/([0-9a-f]{16,32})[^#]*[?&]xsec_token=([^&#]+)/i);
    if (!m) return false;
    let tok = m[2];
    try {
      tok = decodeURIComponent(tok);
    } catch (e) {
      /* 用原值 */
    }
    if (tokenMap.get(m[1]) !== tok) {
      tokenMap.set(m[1], tok);
      return true;
    }
    return false;
  }

  /* 上报「又抓到几条」：弹窗里的数字靠这个跳动。
     只报真正新进 pending 的条数，接口与 DOM 重复命中不重复计。 */
  function bump(n) {
    if (!n) return;
    try {
      chrome.runtime.sendMessage({ type: 'sfb-tally', n: n }, function () {
        /* 后台没起来时会报 lastError，读一下消掉，免得控制台刷红字 */
        void chrome.runtime.lastError;
      });
    } catch (e) {
      /* 扩展上下文失效，忽略 */
    }
  }

  /* 给还没 token 的待发送条目补上（来自接口数据的那份） */
  function applyTokens() {
    let changed = false;
    for (const it of pending.values()) {
      if (it.platform === 'xhs' && !hasToken(it.url)) {
        const tok = tokenMap.get(it.id);
        if (tok) {
          it.url = xhsUrl(it.id, '', tok, 'pc_user');
          changed = true;
        }
      }
    }
    if (changed) scheduleFlush();
  }

  function hasToken(u) {
    return /xsec_token=/i.test(String(u || ''));
  }

  function add(item) {
    if (paused) return false;
    if (!item || !item.id) return false;

    const prev = pending.get(item.id);
    if (prev) {
      /* 同一个 id 可能先被接口抓到（那时没有 xsec_token），后被 DOM 抓到（href 里带 token）。
         这里用后来的信息补齐，避免先到的那条把更好的链接挡掉。 */
      let better = false;
      if (hasToken(item.url) && !hasToken(prev.url)) {
        prev.url = item.url;
        better = true;
      }
      if (!prev.title && item.title) {
        prev.title = item.title;
        better = true;
      }
      if (!prev.cover && item.cover) {
        prev.cover = item.cover;
        better = true;
      }
      if (!prev.author && item.author) {
        prev.author = item.author;
        better = true;
      }
      /* 推特：DOM 先到、接口后到时，用接口里更全的字段补齐（导出用） */
      for (const k of ['text', 'createdAt', 'duration']) {
        if (!prev[k] && item[k]) {
          prev[k] = item[k];
          better = true;
        }
      }
      if (Array.isArray(item.media) && item.media.length > ((prev.media && prev.media.length) || 0)) {
        prev.media = item.media;
        better = true;
      }
      if (better) scheduleFlush();
      return false;
    }

    if (seen.has(item.id)) return false;
    seen.add(item.id);
    /* 收录时间：抓到的这一刻，卡片上显示到「日」 */
    if (!item.at) item.at = Date.now();
    pending.set(item.id, item);
    return true;
  }

  /* =======================================================
   * 推特（X）书签
   *
   * 书签页自己会请求 /i/api/graphql/<hash>/Bookmarks（文件夹是 BookmarkFolderTimeline，
   * 书签内搜索是 BookmarkSearchTimeline）。hash 和外层字段名改得很勤，
   * 所以不按固定路径取，而是整棵树里找 tweet_results —— 那是每条书签的固定包装。
   * 找到就不再往里走，引用的推文（quoted_status_result）因此不会被当成书签。
   * ======================================================= */
  /* 查询名里带 Bookmark 就认（2026 年书签并进了「历史」页，查询名可能带前缀）；
     Create / Delete 这类写操作，以及 BookmarkFoldersSlice 等文件夹元数据查询排除掉 */
  const TWITTER_API = /\/graphql\/[^/?]+\/(?!Create|Delete|Remove|Add|Edit|Update)[A-Za-z]*Bookmark/i;
  const TWITTER_META_API = /\/graphql\/[^/?]+\/[A-Za-z]*Bookmark(?:Folders?Slice|Folders?List|Folders?(?:[?#]|$))/i;
  const isTwitterListApi = (u) => TWITTER_API.test(u) && !TWITTER_META_API.test(u);
  const TITLE_MAX = 140;

  function collectTweets(node, out, depth) {
    if (!node || typeof node !== 'object' || depth > 18) return;
    if (Array.isArray(node)) {
      for (const c of node) collectTweets(c, out, depth + 1);
      return;
    }
    if (node.tweet_results && node.tweet_results.result) {
      out.push(node.tweet_results.result);
      return;
    }
    for (const k in node) {
      const v = node[k];
      if (v && typeof v === 'object') collectTweets(v, out, depth + 1);
    }
  }

  function unescapeHtml(s) {
    return String(s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  }

  function tweetTitle(text, name, handle, id) {
    let title = String(text || '').replace(/\s+/g, ' ').trim();
    if (title.length > TITLE_MAX) title = title.slice(0, TITLE_MAX - 1) + '…';
    if (title.length >= 2) return title;
    /* 纯图片 / 纯视频推文没有正文，给个能看懂的标题，否则会被当成垃圾条目过滤 */
    const who = name || (handle ? '@' + handle : '');
    return who ? `${who} 的推文` : `推文 ${id}`;
  }

  function tweetAuthor(name, handle) {
    if (name && handle) return `${name} @${handle}`;
    return name || (handle ? '@' + handle : '');
  }

  /* 链接卡片（纯文字推文带的网页预览）的缩略图 */
  function cardImage(res) {
    const bv = res && res.card && res.card.legacy && res.card.legacy.binding_values;
    if (!Array.isArray(bv)) return '';
    const want = ['thumbnail_image_original', 'summary_photo_image_original', 'player_image_original', 'thumbnail_image_large', 'photo_image_full_size_large'];
    for (const key of want) {
      for (const b of bv) {
        const u = b && b.key === key && b.value && b.value.image_value && b.value.image_value.url;
        if (u) return String(u);
      }
    }
    return '';
  }

  function tweetToItem(res) {
    if (!res || typeof res !== 'object') return null;
    /* 受限可见的推文多包一层：{ __typename: 'TweetWithVisibilityResults', tweet: {...} } */
    if (res.tweet && typeof res.tweet === 'object') res = res.tweet;
    const lg = res.legacy || {};
    const id = String(res.rest_id || lg.id_str || '');
    /* 已删除的推文是 TweetTombstone，没有 id，直接跳过 */
    if (!/^\d{5,25}$/.test(id)) return null;

    /* 用户名字段 2025 年从 legacy 挪到了 core，两处都认 */
    const u = (res.core && res.core.user_results && res.core.user_results.result) || {};
    const ul = u.legacy || {};
    const uc = u.core || {};
    const handle = String(uc.screen_name || ul.screen_name || '');
    const name = String(uc.name || ul.name || '');

    /* 长推文的全文在 note_tweet 里，legacy.full_text 只有前 280 字 */
    const note = res.note_tweet && res.note_tweet.note_tweet_results && res.note_tweet.note_tweet_results.result;
    const ent = (note && note.entity_set) || lg.entities || {};
    const mediaList = (lg.extended_entities && lg.extended_entities.media) || (lg.entities && lg.entities.media) || [];

    let text = String((note && note.text) || lg.full_text || '');
    /* 正文末尾的 t.co 是媒体占位，删掉；其余 t.co 换回真实地址 */
    for (const m of mediaList) {
      if (m && m.url) text = text.split(m.url).join('');
    }
    for (const x of [].concat(ent.urls || [])) {
      if (x && x.url && x.expanded_url) text = text.split(x.url).join(x.expanded_url);
    }
    text = unescapeHtml(text).trim();

    const media = [];
    let duration = 0;
    for (const m of mediaList) {
      if (!m || !m.media_url_https) continue;
      media.push(String(m.media_url_https));
      const ms = m.video_info && m.video_info.duration_millis;
      if (!duration && ms) duration = Math.round(ms / 1000);
    }

    let createdAt = '';
    if (lg.created_at) {
      const t = new Date(lg.created_at);
      if (!isNaN(t.getTime())) createdAt = t.toISOString();
    }

    return {
      id,
      platform: 'twitter',
      title: tweetTitle(text, name, handle, id),
      author: tweetAuthor(name, handle),
      cover: media[0] || cardImage(res),
      url: tweetUrl(id, handle),
      duration,
      tags: [].concat(ent.hashtags || []).map((h) => h && h.text).filter(Boolean).slice(0, 10),
      /* 以下字段 Obsidian 插件用不到，是给弹窗里「导出推特书签」准备的 */
      text: text.slice(0, 8000),
      handle,
      createdAt,
      media: media.slice(0, 8),
    };
  }

  /* DOM 兜底：接口钩子失效（X 改了路径）时，直接读页面上已渲染的推文。
     X 的 class 全是混淆过的，只能靠 data-testid 认元素。 */
  function scanTwitterDom() {
    let added = 0;
    const arts = document.querySelectorAll('article[data-testid="tweet"]');
    for (const art of arts) {
      let id = '';
      let handle = '';
      /* 带 <time> 的那个链接才是这条推文自己的；引用推文没有独立的时间链接 */
      for (const a of art.querySelectorAll('a[href*="/status/"]')) {
        if (!a.querySelector || !a.querySelector('time')) continue;
        const m = String(a.href || '').match(/(?:x|twitter)\.com\/([^/?#]+)\/status\/(\d{5,25})/i);
        if (m) {
          handle = m[1];
          id = m[2];
          break;
        }
      }
      if (!id || seen.has(id)) continue;

      const textEl = art.querySelector('[data-testid="tweetText"]');
      const text = String((textEl && (textEl.innerText || textEl.textContent)) || '').trim();

      /* User-Name 里是「昵称 \n @handle \n · \n 时间」，第一行是昵称 */
      const nameEl = art.querySelector('[data-testid="User-Name"]');
      let name = String((nameEl && (nameEl.innerText || nameEl.textContent)) || '')
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean)[0] || '';
      if (name[0] === '@' || name.length > 60) name = '';

      let cover = '';
      const img = art.querySelector('[data-testid="tweetPhoto"] img, [data-testid^="card.layout"] img');
      if (img) cover = img.currentSrc || img.src || '';
      if (!cover) {
        const vid = art.querySelector('video[poster]');
        if (vid) cover = vid.poster || '';
      }

      if (add({
        id,
        platform: 'twitter',
        title: tweetTitle(text, name, handle, id),
        author: tweetAuthor(name, handle),
        cover,
        url: tweetUrl(id, handle),
        duration: 0,
        text: text.slice(0, 8000),
        handle,
        createdAt: '',
        media: cover ? [cover] : [],
      })) {
        added++;
      }
    }
    return added;
  }

  /* =======================================================
   * 一、接口响应 → 卡片
   * ======================================================= */
  function parsePayload(url, d) {
    const out = [];
    try {
      if (/aweme\/v1\/web\/aweme\/(favorite|collection)/i.test(url)) {
        const list = d.aweme_list || (d.data && d.data.aweme_list) || [];
        for (const it of list) {
          if (!it || !it.aweme_id) continue;
          const v = it.video || {};
          const coverList =
            (v.cover && v.cover.url_list) ||
            (v.origin_cover && v.origin_cover.url_list) ||
            (v.dynamic_cover && v.dynamic_cover.url_list) ||
            [];
          out.push({
            id: String(it.aweme_id),
            platform: 'douyin',
            title: String(it.desc || '').replace(/\s+/g, ' ').trim().slice(0, 300),
            author: (it.author && it.author.nickname) || '',
            cover: coverList.length ? String(coverList[coverList.length - 1]).replace(/^http:/, 'https:') : '',
            url: `https://www.douyin.com/video/${it.aweme_id}`,
            duration: v.duration ? Math.round(v.duration / 1000) : 0,
            tags: (String(it.desc || '').match(/#[^\s#]+/g) || []).map((s) => s.slice(1)).slice(0, 10),
          });
        }
      } else if (/fav\/resource\/list/i.test(url)) {
        const dd = d.data || d;
        const list = dd.medias || [];
        for (const it of list) {
          if (!it || !it.bvid) continue;
          const rawTitle = String(it.title || '').trim();
          if (!rawTitle || isJunkTitle(rawTitle) || Number(it.attr) === 1 || Number(it.attr) === 9) continue;
          out.push({
            id: String(it.bvid),
            platform: 'bilibili',
            title: rawTitle.slice(0, 300),
            author: (it.upper && it.upper.name) || '',
            cover: String(it.cover || '').replace(/^http:/, 'https:'),
            url: `https://www.bilibili.com/video/${it.bvid}`,
            duration: Number(it.duration) || 0,
            tags: [].concat(it.tags || it.tag_list || []).map((x) => (typeof x === 'string' ? x : x && x.name)).filter(Boolean).slice(0, 10),
          });
        }
      } else if (isTwitterListApi(url)) {
        const found = [];
        collectTweets(d, found, 0);
        for (const res of found) {
          const it = tweetToItem(res);
          if (it) out.push(it);
        }
      } else if (/note\/user_posted|user\/(collected|liked)|note\/(collect|like)\/page|note\/feed|liked_list|collect_list|collected|liked/i.test(url)) {
        const dd = d.data || d;
        const list = dd.notes || dd.items || [];
        for (const it of list) {
          if (!it) continue;
          const id = it.note_id || it.id;
          if (!id) continue;
          const cover =
            (it.cover && (it.cover.url_default || it.cover.url_pre || it.cover.url)) ||
            (Array.isArray(it.image_list) && it.image_list[0] && it.image_list[0].url_default) ||
            '';
          const token =
            it.xsec_token ||
            (it.note_card && it.note_card.xsec_token) ||
            tokenMap.get(String(id)) ||
            '';
          const source = /collect/i.test(url) ? 'pc_collect' : 'pc_user';
          out.push({
            id: String(id),
            platform: 'xhs',
            title: String(it.display_title || it.title || '').trim().slice(0, 300),
            author: (it.user && it.user.nickname) || '',
            cover: String(cover).replace(/^http:/, 'https:'),
            url: xhsUrl(String(id), '', token, source),
            duration: 0,
            tags: [].concat((it.note_card && it.note_card.tag_list) || it.tag_list || it.tags || []).map((x) => (typeof x === 'string' ? x : x && x.name)).filter(Boolean).slice(0, 10),
          });
        }
      }
    } catch (e) {
      /* 单条格式异常不影响其它 */
    }
    return out;
  }

  window.addEventListener('message', function (ev) {
    if (ev.source !== window) return;
    const m = ev.data;
    if (!m || m.__sfbBridge !== 1) return;

    if (m.nav) {
      if (harvestNav(m.nav)) applyTokens();
      return;
    }

    /* 推特只在书签/历史页处理接口响应与诊断，首页 /home 等页面完全静默 */
    if (PLAT === 'twitter' && !autoPageOk()) return;

    if (m.gql) {
      noteGql(m.gql);
      return;
    }

    harvestTokens(m.d);
    const items = parsePayload(m.u || '', m.d);
    applyTokens();
    let n = 0;
    for (const it of items) if (add(it)) n++;
    if (PLAT === 'twitter') reportXDebug(m.u || '', m.d, items.length, n);
    if (PLAT === 'twitter' && isTwitterListApi(m.u || '')) onXPage(m.u || '', m.d, items);
    else if (PLAT !== 'twitter') onListPage(m.u || '', m.d, items);
    if (n) {
      bump(n);
      scheduleFlush();
    }
  });

  /* 告诉 inject.js 可以补发它缓存的早期响应了 */
  function sayReady() {
    try {
      window.postMessage({ __sfbReady: 1 }, '*');
    } catch (e) {
      /* 测试环境没有 postMessage */
    }
  }

  /* ---------- 推特诊断 ----------
     每收到一个书签接口响应，记一笔：查询名、里面有多少条 tweet_results、解析出多少、新增多少、
     各种 __typename 的数量，外加原始响应（后台只留最近几份）。弹窗里「下载诊断文件」导出。
     全部只存在本机。 */
  const gqlSeen = new Set();

  function debugSend(payload) {
    try {
      chrome.runtime.sendMessage(Object.assign({ type: 'sfb-x-debug' }, payload), function () {
        void chrome.runtime.lastError;
      });
    } catch (e) {
      /* 扩展上下文失效，忽略 */
    }
  }

  function noteGql(name) {
    if (PLAT !== 'twitter' || paused) return;
    const key = String(name).slice(0, 80) + '@' + (location.pathname || '');
    if (gqlSeen.has(key)) return;
    gqlSeen.add(key);
    debugSend({ gql: String(name).slice(0, 80), page: String(location.pathname || '').slice(0, 120) });
  }

  function reportXDebug(url, d, parsed, added) {
    if (paused) return;
    try {
      const found = [];
      collectTweets(d, found, 0);
      const types = {};
      for (const r of found) {
        const t = String((r && r.__typename) || '?');
        types[t] = (types[t] || 0) + 1;
      }
      let raw = '';
      try {
        raw = JSON.stringify(d);
      } catch (e) {
        /* 序列化失败就不带原文 */
      }
      debugSend({
        rec: {
          at: Date.now(),
          page: String(location.pathname || '').slice(0, 120),
          query: (String(url).match(/\/graphql\/[^/?]+\/([A-Za-z0-9_]+)/) || [])[1] || '',
          found: found.length,
          parsed: parsed,
          added: added,
          types: types,
          rawLength: raw.length,
          raw: raw.slice(0, 1500000),
        },
      });
    } catch (e) {
      /* 诊断失败不影响采集 */
    }
  }

  /* =======================================================
   * 二、DOM 兜底扫描
   * ======================================================= */
  function climb(node, maxUp) {
    let cur = node;
    for (let i = 0; i < maxUp && cur; i++) {
      if (cur.querySelector && cur.querySelector('img')) return cur;
      cur = cur.parentElement;
    }
    return (node && node.parentElement) || node;
  }

  function pickImage(box, plat) {
    if (!box) return null;
    const imgs = box.querySelectorAll('img');
    const hostRe = COVER_HOSTS[plat];
    let best = null;
    let bestScore = -1;

    for (const img of imgs) {
      const src = img.currentSrc || img.src || '';
      if (!src || src.startsWith('data:')) continue;
      /* 跳过头像/图标类图片，它们的 alt 几乎都是 "icon" */
      if (/avatar|头像|icon/i.test(img.className || '')) continue;
      const w = img.naturalWidth || img.clientWidth || 0;
      const h = img.naturalHeight || img.clientHeight || 0;
      let score = w * h;
      if (hostRe.test(src)) score += 1e9;
      if (score > bestScore) {
        best = img;
        bestScore = score;
      }
    }
    return best;
  }

  function pickTitle(a, box, img) {
    const candidates = [];

    if (img && img.alt) candidates.push(img.alt);

    if (box) {
      const t = box.querySelector('[class*="title"],[class*="desc"],[class*="caption"]');
      if (t && t.textContent) candidates.push(t.textContent);
    }
    if (a.title) candidates.push(a.title);
    const aria = a.getAttribute('aria-label');
    if (aria) candidates.push(aria);
    if (box) {
      const lines = (box.innerText || '')
        .split('\n')
        .map((s) => s.trim())
        .filter((s) => s.length > 1 && s.length < 200)
        .sort((x, y) => y.length - x.length);
      candidates.push.apply(candidates, lines);
    }

    /* 逐个候选挑，跳过 "icon" 这类占位文本 */
    for (const c of candidates) {
      const s = String(c || '').replace(/\s+/g, ' ').trim().slice(0, 300);
      if (!isJunkTitle(s)) return s;
    }
    return '';
  }

  function pickAuthor(box) {
    if (!box) return '';
    const el = box.querySelector('[class*="author"],[class*="up-name"],[class*="nickname"],[class*="username"]');
    if (el && el.textContent) {
      const t = el.textContent.trim();
      if (t && t.length < 40) return t;
    }
    const lines = (box.innerText || '').split('\n').map((s) => s.trim()).filter(Boolean);
    for (const t of lines) {
      if (/^@/.test(t)) return t.replace(/^@/, '').slice(0, 40);
    }
    return '';
  }

  function scanDom() {
    const re = LINK_PATTERNS[PLAT];
    if (!re) return 0;

    const pageOk = PAGE_OK[PLAT];
    if (pageOk && !pageOk()) return 0;

    if (PLAT === 'twitter') return scanTwitterDom();

    const anchors = document.querySelectorAll('a[href]');
    let added = 0;

    for (const a of anchors) {
      let href = '';
      try {
        href = a.href || '';
      } catch (e) {
        continue;
      }
      const m = href.match(re);
      if (!m) continue;

      const id = m[1];
      if (!id || seen.has(id)) continue;

      const box = climb(a, 6);
      const img = pickImage(box, PLAT);
      const title = pickTitle(a, box, img);

      /* 标题是 "icon" 这类占位文本 → 大概率不是真视频卡片，丢弃 */
      if (isJunkTitle(title)) continue;

      const author = pickAuthor(box);

      if (add({
        id,
        platform: PLAT,
        title,
        author,
        cover: img ? (img.currentSrc || img.src || '') : '',
        url: PLAT === 'xhs' ? xhsUrl(id, href, '', '') : makeUrl(id),
        duration: 0,
      })) {
        if (!knownIds.has(id) && !sessionNewIds.has(id)) {
          sessionNewIds.add(id);
          listPage.fresh++;
        }
        added++;
      }
    }
    return added;
  }

  /* =======================================================
   * 三、节流调度
   * ======================================================= */
  let scanTimer = null;
  let flushTimer = null;
  let tickTimer = null;
  let mo = null;

  function scheduleScan() {
    if (paused || scanTimer) return;
    scanTimer = setTimeout(function () {
      scanTimer = null;
      const n = scanDom();
      if (n) {
        bump(n);
        scheduleFlush();
      }
    }, 900);
  }

  function scheduleFlush() {
    if (paused) return;
    /* 节流而不是防抖：已经排了一次发送就不再往后推，
       否则页面一直有新内容进来时，发送会被一再推迟 */
    if (flushTimer) return;
    flushTimer = setTimeout(flush, 1200);
  }

  /* 小红书 token 最可靠的来源是页面里卡片的 <a href>。
     发送前统一给还没有 token 的条目补一次，只读当前 DOM，不发任何请求。 */
  function repairXhsUrls(items) {
    if (PLAT !== 'xhs') return;

    /* 第一优先：接口响应里收来的 token */
    for (const it of items) {
      if (it.platform === 'xhs' && !hasToken(it.url)) {
        const tok = tokenMap.get(it.id);
        if (tok) it.url = xhsUrl(it.id, '', tok, 'pc_user');
      }
    }

    /* 第二优先：页面卡片 href（实测这个页面上没有，留作兜底） */
    const need = items.filter(function (it) {
      return it.platform === 'xhs' && !hasToken(it.url);
    });
    if (!need.length) return;

    const map = new Map();
    try {
      const anchors = document.querySelectorAll('a[href]');
      for (const a of anchors) {
        const href = a.href || '';
        if (!hasToken(href)) continue;
        const m = href.match(LINK_PATTERNS.xhs);
        if (m && m[1] && !map.has(m[1])) map.set(m[1], href);
      }
    } catch (e) {
      return;
    }

    for (const it of need) {
      const href = map.get(it.id);
      if (href) it.url = href;
    }
  }

  function flush() {
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = null;
    if (!pending.size) return;
    const items = Array.from(pending.values()).slice(0, 200);
    repairXhsUrls(items);
    try {
      chrome.runtime.sendMessage({ type: 'sfb-items', items: items }, function (res) {
        if (chrome.runtime.lastError) return;
        /* 后台已经存下（stored）就可以从本页队列里拿掉，哪怕 Obsidian 还没连上。
           否则没连上时这里永远只重发前 200 条，后面的进不了后台暂存，也进不了推特书签存档。 */
        if (res && (res.ok || res.stored)) {
          for (const it of items) pending.delete(it.id);
          if (pending.size) scheduleFlush();
        }
      });
    } catch (e) {
      /* 扩展上下文失效（比如刚更新），忽略 */
    }
  }

  function boot() {
    if (tickTimer) return;
    /* 直接打开带 token 的笔记地址时，先把地址里的 token 记下来 */
    try {
      harvestNav(location.href);
    } catch (e) {
      /* ignore */
    }
    scheduleScan();
    try {
      if (!mo) {
        mo = new MutationObserver(function () {
          scheduleScan();
        });
        mo.observe(document.body, { childList: true, subtree: true });
      }
    } catch (e) {
      /* body 还没准备好 */
    }
    // 兜底：定时全扫一次
    tickTimer = setInterval(scheduleScan, 12000);
  }

  /* 彻底停下：清掉所有定时器、断开 DOM 监听 */
  function halt() {
    if (scanTimer) {
      clearTimeout(scanTimer);
      scanTimer = null;
    }
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (tickTimer) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
    if (mo) {
      try {
        mo.disconnect();
      } catch (e) {
        /* 忽略 */
      }
      mo = null;
    }
  }

  /* =======================================================
   * 四、自动滚动（可选，默认关）
   *
   * 只做一件事：替你按「下一屏」。滚一屏 → 睡一会儿 → 再滚。
   * 请求仍然是页面自己因为滚动而发的，扩展不调接口、不翻页参数、不点任何按钮。
   * 只对点了「开始」的这个标签页生效，刷新页面即失效；到底、离开列表页、暂停收集都会自动停。
   * ======================================================= */
  const AUTO_SEC_MIN = 3;
  const AUTO_SEC_MAX = 300;
  const AUTO_SEC_DEFAULT = 8;
  /* 推特：不再一屏一屏地滚（一屏只有两三条，要滚很多下才触发下一页），
     而是直接滚到列表底部触发页面加载下一页，等接口真的返回了这一页，再睡用户设的秒数，然后再滚到底。
     到没到底只看接口：书签接口返回一页 0 条推文（或返回的下一页游标和请求的相同）才算真到底。 */
  /* 滚到底后多久没等到新的一页，就上下晃一下再滚到底（有时页面要新的滚动事件才去加载） */
  const AUTO_NUDGE_MS = 15000;
  /* 这么久都等不到新的一页 → 停下，原因是「接口没响应」而不是「到底」 */
  const AUTO_WAIT_MAX_MS = 120000;
  /* 其他平台没有可靠的接口信号，仍按「页面没变高、也没抓到新条目」持续约这么久来判断 */
  const AUTO_STALL_SEC = 90;
  const AUTO_STALL_MIN_ROUNDS = 4;
  const auto = {
    on: false, timer: null, sec: AUTO_SEC_DEFAULT, rounds: 0, stall: 0, reason: '',
    lastH: -1, lastSeen: -1, nudged: false, incr: true,
    mode: 'scroll', waitSeq: 0, waitSince: 0, nudges: 0,
  };

  function stallLimit() {
    return Math.max(AUTO_STALL_MIN_ROUNDS, Math.ceil(AUTO_STALL_SEC / auto.sec));
  }

  /* ---------- 推特：按接口响应跟踪进度 ----------
     knownX：以前存过的书签 id（从后台存档读来）。从顶部往下滚时，
     连续 2 页全是已知的 → 已经接上上次的进度，往下都是旧内容。
     xComplete：存档是否曾经一路滚到真底。没到过底时，接上了也不能说「后面全是旧的」。 */
  const knownX = new Set();
  let xComplete = false;
  const xPage = { seq: 0, empty: false, limited: false, oldStreak: 0, fresh: 0, caught: false };
  const X_CAUGHT_PAGES = 2;

  function cursorOfUrl(u) {
    try {
      const q = String(u).split('?')[1] || '';
      for (const kv of q.split('&')) {
        const [k, v] = kv.split('=');
        if (k === 'variables') {
          const vars = JSON.parse(decodeURIComponent(v || ''));
          return (vars && vars.cursor) || '';
        }
      }
    } catch (e) {
      /* 取不到就不比 */
    }
    return '';
  }

  function bottomCursorOf(d) {
    let out = '';
    (function walk(n, dep) {
      if (out || !n || typeof n !== 'object' || dep > 14) return;
      if (n.cursorType === 'Bottom' && typeof n.value === 'string') {
        out = n.value;
        return;
      }
      for (const k in n) if (n[k] && typeof n[k] === 'object') walk(n[k], dep + 1);
    })(d, 0);
    return out;
  }

  /* 页面右下角的提示条，点一下或 15 秒后消失 */
  function banner(text) {
    try {
      if (!document.body || !document.createElement) return;
      let el = document.getElementById('sfb-banner');
      if (!el) {
        el = document.createElement('div');
        el.id = 'sfb-banner';
        el.style.cssText =
          'position:fixed;right:20px;bottom:20px;z-index:2147483647;max-width:340px;padding:12px 14px;' +
          'background:#1d9e75;color:#fff;font:13px/1.6 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif;' +
          'border-radius:10px;box-shadow:0 4px 16px rgba(0,0,0,.25);cursor:pointer;';
        el.addEventListener('click', () => el.remove());
        document.body.appendChild(el);
      }
      el.textContent = 'Social Favboard：' + text;
      clearTimeout(el.__t);
      el.__t = setTimeout(() => el.remove(), 15000);
    } catch (e) {
      /* 提示失败不影响采集 */
    }
  }

  function hasTimelineShape(d) {
    let ok = false;
    (function walk(n, dep) {
      if (ok || !n || typeof n !== 'object' || dep > 8) return;
      if (Array.isArray(n.instructions) || Array.isArray(n.entries) || (n.timeline && typeof n.timeline === 'object')) {
        ok = true;
        return;
      }
      for (const k in n) {
        if (n[k] && typeof n[k] === 'object') walk(n[k], dep + 1);
      }
    })(d, 0);
    return ok;
  }

  function onXPage(url, d, items) {
    if (paused || !autoPageOk()) return;
    if (TWITTER_META_API.test(url || '')) return;
    xPage.seq++;
    const found = [];
    collectTweets(d, found, 0);
    /* 报错 / 限流：没有 data，或者带 errors 又一条推文都没有 */
    if (!d || !d.data || (d.errors && !found.length)) {
      xPage.limited = true;
      return;
    }
    xPage.limited = false;

    /* 不含时间线结构的非列表元数据响应（例如文件夹列表）不当成「空页/滚完」，避免误弹窗和污染 xComplete */
    if (found.length === 0 && !hasTimelineShape(d)) return;

    const reqCur = cursorOfUrl(url);
    const botCur = bottomCursorOf(d);
    xPage.empty = found.length === 0 || (!!reqCur && reqCur === botCur);

    let known = 0;
    for (const it of items) if (knownX.has(it.id)) known++;
    xPage.fresh += items.length - known;
    for (const it of items) knownX.add(it.id);
    if (items.length) xPage.oldStreak = known === items.length ? xPage.oldStreak + 1 : 0;

    if (xPage.empty) {
      xComplete = true;
      try {
        chrome.runtime.sendMessage({ type: 'sfb-x-complete' }, () => void chrome.runtime.lastError);
      } catch (e) {
        /* ignore */
      }
      banner(`书签已经全部滚完（接口返回了最后一页）。这次新增 ${xPage.fresh} 条。`);
      if (auto.on) stopAuto('end');
      return;
    }

    if (!xPage.caught && xPage.oldStreak >= X_CAUGHT_PAGES) {
      xPage.caught = true;
      if (xComplete) {
        banner(`已接上上次的进度：这次新增 ${xPage.fresh} 条，再往下都是已经收过的书签。`);
        if (auto.on && auto.incr) stopAuto('caught');
      } else {
        banner(
          `已接上上次存过的内容（这次新增 ${xPage.fresh} 条）。之前没有滚到过底，继续往下可以补齐更早的书签。`
        );
      }
    }
  }

  /* ---------- 抖音 / B站 / 小红书：增量进度追踪 ----------
     knownIds：打开页面前已收过的历史 id（优先来自 Obsidian 插件 /synced，离线时退回扩展本地缓存）。
     sessionNewIds：本次会话新抓到的 id，避免同一新条被重复统计，也避免误当成「历史旧条」。
     连续 2 页全命中历史 id → 判定已接上上次进度；接口明确返回 has_more=false/0 → 判定真到底。 */
  const knownIds = new Set();
  const sessionNewIds = new Set();
  const listPage = {
    seq: 0,
    empty: false,
    oldStreak: 0,
    fresh: 0,
    caught: false,
    scope: '',
    domOldStreak: 0,
    domLastSeen: 0,
    domLastFresh: 0,
  };
  const LIST_CAUGHT_PAGES = 2;

  function queryParam(u, name) {
    try {
      const q = String(u || '').split('?')[1] || '';
      for (const kv of q.split('&')) {
        const [k, v] = kv.split('=');
        if (k === name) return decodeURIComponent(v || '');
      }
    } catch (e) {
      /* ignore */
    }
    return '';
  }

  function listApiInfo(url, d) {
    if (!d || typeof d !== 'object') return null;
    const u = String(url || '');
    if (PLAT === 'douyin' && /aweme\/v1\/web\/aweme\/(favorite|collection)/i.test(u)) {
      if (d.status_code !== undefined && d.status_code !== 0) return null;
      const list = d.aweme_list || (d.data && d.data.aweme_list);
      if (!Array.isArray(list)) return null;
      const hm = d.has_more !== undefined ? d.has_more : d.data && d.data.has_more;
      const kind = /collection/i.test(u) ? 'collection' : 'favorite';
      return { noMore: hm === false || hm === 0, scope: `douyin:${kind}:${location.pathname || ''}` };
    }
    if (PLAT === 'bilibili' && /fav\/resource\/list/i.test(u)) {
      if (d.code !== undefined && d.code !== 0) return null;
      const dd = d.data || d;
      if (!dd || !Array.isArray(dd.medias)) return null;
      const hm = dd.has_more;
      const fid = queryParam(u, 'media_id') || queryParam(location.href || '', 'fid') || '';
      return { noMore: hm === false || hm === 0, scope: `bilibili:${fid}` };
    }
    if (PLAT === 'xhs' && /note\/user_posted|user\/(collected|liked)|note\/(collect|like)\/page|note\/feed|liked_list|collect_list|collected|liked/i.test(u)) {
      if (d.success === false || (d.code !== undefined && d.code !== 0)) return null;
      const dd = d.data || d;
      if (!dd || (!Array.isArray(dd.notes) && !Array.isArray(dd.items))) return null;
      const hm = dd.has_more;
      const kind = /collect/i.test(u) ? 'collect' : /like/i.test(u) ? 'like' : 'other';
      return { noMore: hm === false || hm === 0, scope: `xhs:${kind}:${location.pathname || ''}` };
    }
    return null;
  }

  function onListPage(url, d, items) {
    if (paused || !autoPageOk()) return;
    const info = listApiInfo(url, d);
    if (!info) return;
    listPage.seq++;

    if (listPage.scope && listPage.scope !== info.scope) {
      /* 同页切换了收藏夹或喜欢/收藏 Tab，重新开始计数 */
      listPage.oldStreak = 0;
      listPage.caught = false;
      listPage.empty = false;
    }
    listPage.scope = info.scope;

    let knownCount = 0;
    for (const it of items) {
      if (knownIds.has(it.id)) {
        knownCount++;
      } else if (!sessionNewIds.has(it.id)) {
        sessionNewIds.add(it.id);
        listPage.fresh++;
      }
    }

    if (items.length) {
      if (knownIds.size > 0 && knownCount === items.length) listPage.oldStreak++;
      else listPage.oldStreak = 0;
    }

    if (info.noMore) {
      listPage.empty = true;
      banner(`列表已经全部滚完（接口返回了最后一页）。这次新增 ${listPage.fresh} 条。`);
      if (auto.on) stopAuto('end');
      return;
    }

    if (!listPage.caught && knownIds.size > 0 && listPage.oldStreak >= LIST_CAUGHT_PAGES) {
      listPage.caught = true;
      banner(`已接上上次的进度：这次新增 ${listPage.fresh} 条，再往下都是已经收过的内容。`);
      if (auto.on && auto.incr) stopAuto('caught');
    }
  }

  function loadKnownPlatform(done) {
    let fired = false;
    const fire = () => {
      if (!fired) {
        fired = true;
        done();
      }
    };
    if (typeof chrome === 'undefined' || !chrome || !chrome.runtime || !chrome.runtime.sendMessage) {
      fire();
      return;
    }
    setTimeout(fire, 1500);
    try {
      chrome.runtime.sendMessage({ type: 'sfb-known', platform: PLAT }, (res) => {
        void chrome.runtime.lastError;
        if (res && Array.isArray(res.ids)) for (const id of res.ids) knownIds.add(String(id));
        fire();
      });
    } catch (e) {
      fire();
    }
  }

  /* 已知 id 读完之前先别让 inject.js 补发早期响应，否则第一页会被当成「全是新的」 */
  function loadKnownX(done) {
    let fired = false;
    const fire = () => {
      if (!fired) {
        fired = true;
        done();
      }
    };
    setTimeout(fire, 1500);
    try {
      chrome.runtime.sendMessage({ type: 'sfb-x-known' }, (res) => {
        void chrome.runtime.lastError;
        if (res && Array.isArray(res.ids)) for (const id of res.ids) knownX.add(String(id));
        xComplete = !!(res && res.complete);
        fire();
      });
    } catch (e) {
      fire();
    }
  }

  function clampSec(v) {
    const n = Math.round(Number(v));
    if (!Number.isFinite(n)) return AUTO_SEC_DEFAULT;
    return Math.max(AUTO_SEC_MIN, Math.min(AUTO_SEC_MAX, n));
  }

  /* 大多数页面滚的是整个文档；个别站点（如抖音）滚的是内部容器，找最高的那个可滚动元素 */
  function pickScroller() {
    const root = document.scrollingElement || document.documentElement || null;
    const vh = window.innerHeight || 0;
    if (root && root.scrollHeight > vh + 80) return root;
    let best = null;
    try {
      for (const el of document.querySelectorAll('main, section, div')) {
        if (el.clientHeight < 300 || el.scrollHeight <= el.clientHeight + 80) continue;
        const oy = getComputedStyle(el).overflowY;
        if (oy !== 'auto' && oy !== 'scroll') continue;
        if (!best || el.clientHeight > best.clientHeight) best = el;
      }
    } catch (e) {
      /* 取不到样式就用整个文档 */
    }
    return best || root;
  }

  /* 哪些页面允许自动滚动。默认和 DOM 扫描的白名单一致；
     推特放宽到整个「历史」页（/i/history）：X 在 2026 年把书签并进了那里，标签页的具体地址不确定。
     放宽只影响「能不能滚」——那里的 DOM 兜底扫描仍然关着，只收书签接口的响应，
     所以切到「喜欢」标签时滚了也不会把点赞当成书签收进来。 */
  const AUTO_PAGE_OK = {
    twitter: () => /^\/i\/(bookmarks|history)(\/|$)/i.test(location.pathname || ''),
  };

  function autoPageOk() {
    const f = AUTO_PAGE_OK[PLAT] || PAGE_OK[PLAT];
    return !f || !!f();
  }

  function autoState() {
    const pageOk = autoPageOk;
    return {
      ok: true,
      running: auto.on,
      rounds: auto.rounds,
      count: seen.size,
      reason: auto.reason,
      sec: auto.sec,
      fresh: PLAT === 'twitter' ? xPage.fresh : listPage.fresh,
      knownCount: PLAT === 'twitter' ? knownX.size : knownIds.size,
      complete: xComplete,
      pageOk: !pageOk || !!pageOk(),
    };
  }

  function stopAuto(reason) {
    if (auto.timer) clearTimeout(auto.timer);
    auto.timer = null;
    if (auto.on) auto.reason = reason || '';
    auto.on = false;
  }

  function startAuto(sec, incr) {
    stopAuto('');
    auto.sec = clampSec(sec);
    auto.incr = incr !== false;
    auto.rounds = 0;
    auto.stall = 0;
    auto.lastH = -1;
    auto.lastSeen = -1;
    auto.nudged = false;
    auto.mode = 'scroll';
    auto.nudges = 0;
    if (PLAT !== 'twitter') {
      listPage.caught = false;
      listPage.domOldStreak = 0;
      listPage.domLastSeen = seen.size;
      listPage.domLastFresh = listPage.fresh;
    }
    if (paused) {
      auto.reason = 'paused';
      return;
    }
    if (!autoPageOk()) {
      auto.reason = 'notpage';
      return;
    }
    auto.reason = '';
    auto.on = true;
    auto.timer = setTimeout(autoStep, 400);
  }

  function viewOf(el) {
    const isRoot = el === (document.scrollingElement || document.documentElement);
    return (isRoot ? window.innerHeight : el.clientHeight) || el.clientHeight || 600;
  }

  function scrollEnd(el) {
    try {
      el.scrollTo({ top: el.scrollHeight, behavior: 'auto' });
    } catch (e) {
      el.scrollTop = el.scrollHeight;
    }
  }

  function scrollUp(el, dist) {
    try {
      el.scrollBy({ top: -dist, behavior: 'auto' });
    } catch (e) {
      el.scrollTop -= dist;
    }
  }

  function jitter(ms) {
    /* 间隔上下浮动 20%，不做成固定节拍 */
    return Math.round(ms * (0.8 + Math.random() * 0.4));
  }

  function autoStep() {
    auto.timer = null;
    if (!auto.on) return;
    if (paused) return stopAuto('paused');
    if (!autoPageOk()) return stopAuto('left');
    const el = pickScroller();
    if (!el) return stopAuto('end');
    return PLAT === 'twitter' ? autoStepX(el) : autoStepGeneric(el);
  }

  /* 推特：滚到底 → 等接口返回下一页 → 睡用户设的秒数 → 再滚到底 */
  function autoStepX(el) {
    if (auto.mode === 'scroll') {
      scrollEnd(el);
      auto.rounds++;
      auto.mode = 'wait';
      auto.waitSeq = xPage.seq;
      auto.waitSince = Date.now();
      auto.nudges = 0;
      auto.timer = setTimeout(autoStep, 1000);
      return;
    }
    if (xPage.seq > auto.waitSeq) {
      /* 新的一页到了（到底 / 接上进度时 onXPage 已经把它停了） */
      auto.mode = 'scroll';
      auto.timer = setTimeout(autoStep, jitter(auto.sec * 1000));
      return;
    }
    const waited = Date.now() - auto.waitSince;
    if (waited >= AUTO_WAIT_MAX_MS) return stopAuto(xPage.limited ? 'limited' : 'stalled');
    if (waited >= AUTO_NUDGE_MS * (auto.nudges + 1)) {
      auto.nudges++;
      scrollUp(el, Math.round(viewOf(el) * 1.5));
      setTimeout(() => {
        if (auto.on) scrollEnd(el);
      }, 600);
    }
    auto.timer = setTimeout(autoStep, 1000);
  }

  /* 其他平台：同样直接滚到底；有列表接口时靠 onListPage 判增量/到底，纯 DOM 时也按已知 id 判增量，兜底按停滞判到底 */
  function autoStepGeneric(el) {
    if (listPage.seq === 0 && knownIds.size > 0 && seen.size > listPage.domLastSeen) {
      if (listPage.fresh === listPage.domLastFresh) listPage.domOldStreak++;
      else listPage.domOldStreak = 0;
      listPage.domLastSeen = seen.size;
      listPage.domLastFresh = listPage.fresh;
      if (!listPage.caught && listPage.domOldStreak >= LIST_CAUGHT_PAGES) {
        listPage.caught = true;
        banner(`已接上上次的进度：这次新增 ${listPage.fresh} 条，再往下都是已经收过的内容。`);
        if (auto.incr) return stopAuto('caught');
      }
    }

    const view = viewOf(el);
    const h = el.scrollHeight;
    const atBottom = el.scrollTop + view >= h - 4;
    const progressed = h !== auto.lastH || seen.size !== auto.lastSeen;
    if (progressed) auto.stall = 0;
    else if (atBottom || auto.nudged) auto.stall++;
    auto.lastH = h;
    auto.lastSeen = seen.size;
    if (auto.stall >= stallLimit()) return stopAuto('end');

    auto.nudged = atBottom && auto.stall > 0 && auto.stall % 3 === 0;
    if (auto.nudged) scrollUp(el, Math.round(view * 0.6));
    else scrollEnd(el);
    auto.rounds++;
    auto.timer = setTimeout(autoStep, jitter(auto.sec * 1000));
  }

  /* 弹窗发来的开始 / 停止 / 查询 */
  try {
    chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
      if (!msg || msg.type !== 'sfb-auto') return;
      if (msg.cmd === 'start') startAuto(msg.sec, msg.incr);
      else if (msg.cmd === 'stop') stopAuto('user');
      sendResponse(autoState());
    });
  } catch (e) {
    /* 没有 chrome API（测试环境）或扩展上下文失效 */
  }

  /* 暂停 / 恢复。互斥且幂等，重复调用不会产生副作用。 */
  function applyPause(p) {
    p = !!p;
    if (p === paused) return;
    paused = p;
    if (paused) {
      flush(); // 已抓到手的先送出去，不丢数据
      halt();
      stopAuto('paused');
    } else {
      boot();
    }
    updateBadge();
  }

  /* 标签页标题旁边挂个记号，不看弹窗也知道停没停 */
  function updateBadge() {
    try {
      chrome.runtime.sendMessage({ type: 'sfb-badge', paused: paused });
    } catch (e) {
      /* 扩展上下文失效，忽略 */
    }
  }

  /* 从共享存储读开关状态，并跟随变化（所有标签页立即同步） */
  function watchPause() {
    try {
      chrome.storage.local.get({ sfbPaused: false }, function (v) {
        const p = !!(v && v.sfbPaused);
        if (p) {
          paused = true;
          updateBadge();
        } else {
          boot();
        }
      });
      chrome.storage.onChanged.addListener(function (ch, area) {
        if (area !== 'local' || !ch || !ch.sfbPaused) return;
        applyPause(ch.sfbPaused.newValue);
      });
    } catch (e) {
      /* 没有 chrome API（比如测试环境），直接按开启处理 */
      boot();
    }
  }

  // 调试出口：方便在控制台核对解析结果，也用于自动化测试
  window.__sfbTest = {
    parsePayload,
    pickTitle,
    pickAuthor,
    pickImage,
    makeUrl,
    xhsUrl,
    hasToken,
    repairXhsUrls,
    harvestTokens,
    harvestNav,
    tokenMap,
    pending,
    isJunkTitle,
    scanDom,
    tweetToItem,
    tweetUrl,
    startAuto,
    stopAuto,
    autoStep,
    autoState,
    auto,
    xPage,
    knownX,
    onXPage,
    knownIds,
    sessionNewIds,
    listPage,
    listApiInfo,
    onListPage,
    PAGE_OK,
    add,
    setPaused: function (p) {
      paused = !!p;
    },
    isPaused: function () {
      return paused;
    },
  };

  /* 等 knownX / knownIds / listPage 全部初始化后再加载历史 ID 并通知 inject.js 补发缓存响应 */
  if (PLAT === 'twitter') loadKnownX(sayReady);
  else loadKnownPlatform(sayReady);

  if (document.body) watchPause();
  else document.addEventListener('DOMContentLoaded', watchPause, { once: true });
})();
