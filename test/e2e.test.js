/**
 * 端到端验证：插件端真实起 HTTP 服务 + 扩展端解析逻辑
 */
const fs = require('fs');
const vm = require('vm');
const path = require('path');

let pass = 0;
let fail = 0;
function check(name, cond, extra) {
  if (cond) {
    pass++;
    console.log('  PASS  ' + name);
  } else {
    fail++;
    console.log('  FAIL  ' + name + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : ''));
  }
}

/* =========================================================
 * 一、插件端
 * ========================================================= */
const BASE = path.resolve(__dirname, '..');

class MockPluginBase {
  constructor(app, manifest) {
    this.app = app;
    this.manifest = manifest || {};
    this._data = {};
  }
  async loadData() {
    return this._data;
  }
  async saveData(d) {
    this._data = d;
  }
  addRibbonIcon() {}
  addCommand() {}
  addSettingTab() {}
}

const mockObsidian = {
  Plugin: MockPluginBase,
  PluginSettingTab: class {
    constructor(app, plugin) {
      this.app = app;
      this.plugin = plugin;
    }
  },
  Setting: class {},
  Modal: class {
    constructor(app) {
      this.app = app;
    }
  },
  Notice: class {
    constructor(m) {
      console.log('    [Notice] ' + m);
    }
  },
  requestUrl: async () => ({ status: 404, arrayBuffer: null }),
  normalizePath: (p) => String(p).replace(/\\/g, '/').replace(/^\/+|\/+$/g, ''),
};

const mockApp = {
  vault: {
    getAbstractFileByPath: () => null,
    adapter: { exists: async () => false, remove: async () => {} },
    createFolder: async () => {},
    createBinary: async () => {},
    read: async () => JSON.stringify({ nodes: [], edges: [] }),
    modify: async () => {},
    getFiles: () => [],
  },
  workspace: { getLeavesOfType: () => [], getActiveFile: () => null },
};

function loadPluginModule() {
  const src = fs.readFileSync(path.join(BASE, 'social-favboard', 'main.js'), 'utf8');
  const sandbox = {
    require: (n) => (n === 'obsidian' ? mockObsidian : require(n)),
    module: { exports: {} },
    exports: {},
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Promise,
    Date,
    Math,
    JSON,
    DataView,
    Uint8Array,
    Set,
    Map,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    Infinity,
    NaN,
    Buffer,
    process,
    window: { require: null },
  };
  vm.createContext(sandbox);
  const expose = `
  ;module.exports.__t = { LocalBridge, buildNodes, buildCardText, estimateTextCardHeight, cardTextHeight, fitUnitsHeight, fitCanvasCardHeights, cleanupCanvasInvalidCards, resolvePlatformCanvasPath, listInboxCanvases, stepIndex, sortUnitsReadingOrder, computeUnitBbox, listNavBoards, parseCardPreview, buildMarkdownNote, markdownNotePath, buildBasesFile, extractIdFromMarkdown, imageSize, uid, fmtDuration, safeName, toVaultPath, isJunkTitle, isInvalidCardUnit, extractIdsFromCanvas, splitKeywords, matchRule, collectUnits, buildClassifiedNodes, organizeCanvas, cardTitleOf, isCardText, aiClassify, parseJsonLoose, resolveAiEndpoint, resolveModelsEndpoint, parseModelsResponse, ensureAiEndpoints, applyActiveAiEndpoint, fetchAiModels, testAiEndpoint, aiCall, splitFolderOf, moveCoverInto, extractConceptCategories, parseCategoryList, summarizeUnitForAi };
  `;
  vm.runInContext(src + expose, sandbox);
  return sandbox.module.exports;
}

(async function run() {
  console.log('\n[1] 插件模块加载');
  const P = loadPluginModule();
  const T = P.__t;
  check('模块导出插件类', typeof P === 'function');
  check('内部函数可访问', !!T && !!T.LocalBridge && !!T.buildNodes);

  const plugin = new P(mockApp, { id: 'social-favboard', dir: '.obsidian/plugins/social-favboard' });
  await plugin.loadSettings();
  plugin.queue = new Map();
  plugin.bridge = new T.LocalBridge(plugin);
  plugin.writeChain = Promise.resolve();

  console.log('\n[2] 启动本地接收端口');
  await plugin.bridge.start();
  check('端口已监听', plugin.bridge.running, plugin.bridge.lastError);
  const port = plugin.bridge.port;
  check('端口落在 27123-27128', port >= 27123 && port <= 27128, port);

  console.log('\n[3] GET /ping');
  const pingRes = await fetch(`http://127.0.0.1:${port}/ping`);
  const ping = await pingRes.json();
  check('ping 返回 200', pingRes.status === 200);
  check('app 标识正确', ping.app === 'social-favboard', ping.app);
  check('返回了配对令牌', typeof ping.token === 'string' && ping.token.length > 10, ping.token);

  console.log('\n[4] POST /collect（正确令牌）');
  const body1 = {
    items: [
      { id: '7300000000000000001', platform: 'douyin', title: '抖音视频一', author: '作者A', cover: '', url: 'https://www.douyin.com/video/7300000000000000001' },
      { id: 'BV1xx411c7mD', platform: 'bilibili', title: 'B站视频一', author: 'UP主', cover: '', url: 'https://www.bilibili.com/video/BV1xx411c7mD' },
      { id: '65f0a1b2c3d4e5f60718293a', platform: 'xhs', title: '小红书一', author: '小红薯', cover: '', url: 'https://www.xiaohongshu.com/explore/65f0a1b2c3d4e5f60718293a' },
    ],
  };
  const r1 = await fetch(`http://127.0.0.1:${port}/collect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-SFB-Token': ping.token },
    body: JSON.stringify(body1),
  });
  const j1 = await r1.json();
  check('返回 200', r1.status === 200, r1.status);
  check('accepted = 3', j1.accepted === 3, j1);
  check('返回 ids 三个平台齐全', Array.isArray(j1.ids) && j1.ids.length === 3, j1.ids);
  check('队列里有 3 条', plugin.queue.size === 3, plugin.queue.size);

  console.log('\n[5] 重复推送去重');
  const r2 = await fetch(`http://127.0.0.1:${port}/collect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-SFB-Token': ping.token },
    body: JSON.stringify(body1),
  });
  const j2 = await r2.json();
  check('重复推送仍返回 accepted（幂等应答）', j2.accepted === 3, j2.accepted);
  check('队列没有膨胀，仍是 3 条', plugin.queue.size === 3, plugin.queue.size);

  console.log('\n[6] 令牌校验');
  const r3 = await fetch(`http://127.0.0.1:${port}/collect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-SFB-Token': 'wrong-token' },
    body: JSON.stringify({ items: [{ id: 'x1', platform: 'douyin' }] }),
  });
  check('错误令牌返回 401', r3.status === 401, r3.status);
  check('错误令牌没有污染队列', plugin.queue.size === 3, plugin.queue.size);

  console.log('\n[7] 跨域预检');
  const r4 = await fetch(`http://127.0.0.1:${port}/collect`, { method: 'OPTIONS' });
  check('OPTIONS 返回 204', r4.status === 204, r4.status);
  check('允许的来源为 *', r4.headers.get('access-control-allow-origin') === '*');

  console.log('\n[8] 畸形请求');
  const r5 = await fetch(`http://127.0.0.1:${port}/collect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-SFB-Token': ping.token },
    body: 'not a json',
  });
  check('坏 JSON 返回 400', r5.status === 400, r5.status);
  const r6 = await fetch(`http://127.0.0.1:${port}/nope`);
  check('未知路径返回 404', r6.status === 404, r6.status);

  console.log('\n[9] 白板布局');
  const settings = { cardWidth: 340, maxPerRow: 4, gapX: 80, gapY: 90, textHeight: 150 };
  const topic = { id: 't', name: 'AI视觉', color: '2' };
  const cards = [
    { platform: 'bilibili', id: 'a', title: '横版', author: 'UP', url: 'u1', duration: 200, imagePath: 'video-covers/a.jpg', imageSize: { w: 1920, h: 1080 } },
    { platform: 'xhs', id: 'b', title: '竖版', author: '小红薯', url: 'u2', imagePath: 'video-covers/b.jpg', imageSize: { w: 900, h: 1200 } },
    { platform: 'douyin', id: 'c', title: '无封面', author: '抖音er', url: 'u3' },
  ];
  const existing = [{ id: 'e1', type: 'text', x: 0, y: 0, width: 400, height: 300 }];
  const nodes = T.buildNodes(existing, cards, settings, topic);

  check('共 5 个节点（2图3文）', nodes.length === 5, nodes.length);
  check('全部在已有内容右侧', nodes.every((n) => n.x >= 600), Math.min(...nodes.map((n) => n.x)));
  check('id 全唯一且 16 位 hex', new Set(nodes.map((n) => n.id)).size === 5 && nodes.every((n) => /^[0-9a-f]{16}$/.test(n.id)));
  check('横版封面高 191', Math.round(nodes[0].height) === 191, nodes[0].height);
  check('竖版封面高 453', Math.round(nodes[2].height) === 453, nodes[2].height);
  check('第 2 张卡的文字在图片下方', nodes[3].y === nodes[2].y + nodes[2].height + 10, { imgY: nodes[2].y, imgH: nodes[2].height, textY: nodes[3].y });
  check('文字卡用了主题色 2', nodes.filter((n) => n.type === 'text').every((n) => n.color === '2'));
  check('文字卡带主题标签', nodes.some((n) => n.type === 'text' && n.text.includes('#AI视觉')));

  let overlap = false;
  const byCol = {};
  for (const n of nodes) {
    const k = n.x;
    (byCol[k] = byCol[k] || []).push(n);
  }
  for (const k of Object.keys(byCol)) {
    const arr = byCol[k].sort((a, b) => a.y - b.y);
    for (let i = 1; i < arr.length; i++) {
      if (arr[i - 1].y + arr[i - 1].height > arr[i].y + 0.5) overlap = true;
    }
  }
  check('同列不垂直重叠', !overlap);

  const many = [];
  for (let i = 0; i < 5; i++) many.push({ platform: 'bilibili', id: 'm' + i, title: 't' + i, url: 'u' + i });
  const n2 = T.buildNodes([], many, settings, topic);
  check('第 5 张换行回到起始 x', n2[4].x === n2[0].x, { x0: n2[0].x, x4: n2[4].x });
  check('第 5 张 y 在下一行', n2[4].y > n2[0].y, { y0: n2[0].y, y4: n2[4].y });

  console.log('\n[10] 图片尺寸探测');
  const png = new Uint8Array(30);
  png[0] = 0x89; png[1] = 0x50; png[2] = 0x4e; png[3] = 0x47;
  png[4] = 0x0d; png[5] = 0x0a; png[6] = 0x1a; png[7] = 0x0a;
  const dv = new DataView(png.buffer);
  dv.setUint32(16, 200); dv.setUint32(20, 300);
  const s1 = T.imageSize(png.buffer);
  check('PNG 200x300', s1 && s1.w === 200 && s1.h === 300, s1);

  const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x48, 0x00, 0x80, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const s2 = T.imageSize(jpg.buffer);
  check('JPEG 128x72', s2 && s2.w === 128 && s2.h === 72, s2);

  console.log('\n[11] 时长格式与文件名');
  check('65s -> 1:05', T.fmtDuration(65) === '1:05', T.fmtDuration(65));
  check('3725s -> 1:02:05', T.fmtDuration(3725) === '1:02:05', T.fmtDuration(3725));
  check('非法字符被替换', T.safeName('a/b:c*d?e') === 'a_b_c_d_e', T.safeName('a/b:c*d?e'));

  plugin.bridge.stop();
  check('端口已关闭', !plugin.bridge.running);

  /* =========================================================
   * 二、扩展端解析
   * ========================================================= */
  console.log('\n[12] 扩展端解析：抖音');
  const contentSrc = fs.readFileSync(path.join(BASE, 'browser-extension', 'content.js'), 'utf8');
  const cs = {
    console,
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    MutationObserver: class {
      observe() {}
    },
    location: { hostname: 'www.douyin.com' },
    chrome: { runtime: { sendMessage() {}, lastError: null } },
    document: { body: null, querySelectorAll: () => [], addEventListener: () => {} },
    JSON, Object, Array, String, Number, Math, Date, RegExp, Map, Set, Promise, Error,
  };
  cs.window = cs;
  cs.addEventListener = () => {};
  vm.createContext(cs);
  vm.runInContext(contentSrc, cs);
  const CT = cs.__sfbTest;
  check('扩展解析函数可取到', !!CT && !!CT.parsePayload);

  const douyinPayload = {
    aweme_list: [
      {
        aweme_id: '7300000000000000001',
        desc: '这个转场好厉害  #剪辑',
        author: { nickname: '某某导演' },
        video: { duration: 15200, cover: { url_list: ['http://p3-sign.douyinpic.com/a.jpeg'] } },
      },
    ],
  };
  const dOut = CT.parsePayload('https://www.douyin.com/aweme/v1/web/aweme/favorite/?x=1', douyinPayload);
  check('抖音解析出 1 条', dOut.length === 1, dOut.length);
  check('抖音标题正确', dOut[0] && dOut[0].title === '这个转场好厉害 #剪辑', dOut[0] && dOut[0].title);
  check('抖音作者正确', dOut[0] && dOut[0].author === '某某导演');
  check('抖音封面转 https', dOut[0] && dOut[0].cover.startsWith('https://'), dOut[0] && dOut[0].cover);
  check('抖音时长换算成秒', dOut[0] && dOut[0].duration === 15, dOut[0] && dOut[0].duration);
  check('抖音链接正确', dOut[0] && dOut[0].url === 'https://www.douyin.com/video/7300000000000000001');

  console.log('\n[13] 扩展端解析：B站');
  const biliPayload = {
    code: 0,
    data: {
      medias: [
        { bvid: 'BV1xx411c7mD', title: '【教程】低多边形建模', cover: 'http://i0.hdslb.com/bfs/a.jpg', duration: 305, upper: { name: '建模UP' } },
      ],
    },
  };
  const bOut = CT.parsePayload('https://api.bilibili.com/x/v3/fav/resource/list?media_id=1', biliPayload);
  check('B站解析出 1 条', bOut.length === 1, bOut.length);
  check('B站标题正确', bOut[0] && bOut[0].title === '【教程】低多边形建模');
  check('B站作者正确', bOut[0] && bOut[0].author === '建模UP');
  check('B站封面转 https', bOut[0] && bOut[0].cover.startsWith('https://'));
  check('B站时长 305 秒', bOut[0] && bOut[0].duration === 305);

  console.log('\n[14] 扩展端解析：小红书');
  const xhsPayload = {
    code: 0,
    data: {
      notes: [
        {
          note_id: '65f0a1b2c3d4e5f60718293a',
          display_title: '配色参考合集',
          cover: { url_default: 'http://sns-webpic-qc.xhscdn.com/x.jpg' },
          user: { nickname: '设计薯' },
        },
      ],
    },
  };
  const xOut = CT.parsePayload('https://edith.xiaohongshu.com/api/sns/web/v1/user/collected', xhsPayload);
  check('小红书解析出 1 条', xOut.length === 1, xOut.length);
  check('小红书标题正确', xOut[0] && xOut[0].title === '配色参考合集');
  check('小红书作者正确', xOut[0] && xOut[0].author === '设计薯');
  check('小红书链接正确', xOut[0] && xOut[0].url === 'https://www.xiaohongshu.com/explore/65f0a1b2c3d4e5f60718293a');

  console.log('\n[13b] 小红书 xsec_token 链接');
  const xOut2 = CT.parsePayload('https://edith.xiaohongshu.com/api/sns/web/v2/note/user/collected?num=30', {
    code: 0,
    data: {
      notes: [
        {
          note_id: '65f0a1b2c3d4e5f60718293a',
          display_title: '带令牌的收藏',
          xsec_token: 'ABToken_123/',
          cover: { url_default: 'http://sns-webpic-qc.xhscdn.com/x.jpg' },
        },
      ],
    },
  });
  check(
    '响应里有 token → 链接带 xsec_token（collect 页用 pc_collect）',
    xOut2[0] &&
      xOut2[0].url ===
        'https://www.xiaohongshu.com/explore/65f0a1b2c3d4e5f60718293a?xsec_token=' +
          encodeURIComponent('ABToken_123/') +
          '&xsec_source=pc_collect',
    xOut2[0] && xOut2[0].url
  );
  const xOut3 = CT.parsePayload('https://edith.xiaohongshu.com/api/sns/web/v1/note/liked', {
    code: 0,
    data: { notes: [{ note_id: 'aaaabbbbccccddddeeee1111', display_title: '赞过的', xsec_token: 'T2', user: {} }] },
  });
  check('非收藏页 source 用 pc_user', xOut3[0].url.indexOf('xsec_source=pc_user') > 0, xOut3[0].url);
  check(
    'xhsUrl：裸 id 无 token → 仍回退成裸链接',
    CT.xhsUrl('aaa', '', '') === 'https://www.xiaohongshu.com/explore/aaa'
  );
  check(
    'xhsUrl：href 里已带 token → 原样采用',
    CT.xhsUrl('aaa', 'https://www.xiaohongshu.com/explore/aaa?xsec_token=XY&xsec_source=pc_feed', 'ZZ') ===
      'https://www.xiaohongshu.com/explore/aaa?xsec_token=XY&xsec_source=pc_feed'
  );
  check(
    'xhsUrl：href 没有 token 但响应有 → 拼接 token',
    CT.xhsUrl('aaa', 'https://www.xiaohongshu.com/explore/aaa', 'TT') ===
      'https://www.xiaohongshu.com/explore/aaa?xsec_token=TT&xsec_source=pc_user'
  );

  console.log('\n[13c] 小红书 token 补齐（DOM href 优先）');
  {
    const xhsAnchors = [
      { href: 'https://www.xiaohongshu.com/explore/65f0a1b2c3d4e5f607180001?xsec_token=TOK_A&xsec_source=pc_collect' },
      { href: 'https://www.xiaohongshu.com/explore/65f0a1b2c3d4e5f607180002?xsec_token=TOK_B&xsec_source=pc_collect' },
      { href: 'https://www.xiaohongshu.com/explore/65f0a1b2c3d4e5f607180003' },
    ];
    const c2 = Object.assign({}, cs);
    /* 新上下文不能带上一个上下文留下的 __sfbContentReady，否则脚本会直接 return */
    delete c2.__sfbContentReady;
    delete c2.__sfbTest;
    c2.location = { hostname: 'www.xiaohongshu.com', pathname: '/user/profile/abc' };
    c2.document = {
      body: null,
      querySelectorAll: (sel) => (String(sel).indexOf('a[href]') >= 0 ? xhsAnchors : []),
      addEventListener: () => {},
    };
    c2.window = c2;
    vm.createContext(c2);
    vm.runInContext(contentSrc, c2);
    const X = c2.__sfbTest;

    const batch = [
      { id: '65f0a1b2c3d4e5f607180001', platform: 'xhs', url: 'https://www.xiaohongshu.com/explore/65f0a1b2c3d4e5f607180001' },
      { id: '65f0a1b2c3d4e5f607180009', platform: 'xhs', url: 'https://www.xiaohongshu.com/explore/65f0a1b2c3d4e5f607180009' },
      { id: 'BV1xx', platform: 'bilibili', url: 'https://www.bilibili.com/video/BV1xx' },
    ];
    X.repairXhsUrls(batch);
    check(
      '发送前用页面 href 补上 token',
      batch[0].url === 'https://www.xiaohongshu.com/explore/65f0a1b2c3d4e5f607180001?xsec_token=TOK_A&xsec_source=pc_collect',
      batch[0].url
    );
    check('页面里找不到对应 href 的保持原样', batch[1].url === 'https://www.xiaohongshu.com/explore/65f0a1b2c3d4e5f607180009', batch[1].url);
    check('非小红书条目不受影响', batch[2].url === 'https://www.bilibili.com/video/BV1xx', batch[2].url);
    check('href 里没 token 的不采用', batch.some((b) => b.id === '65f0a1b2c3d4e5f607180003') === false);

    /* 先到的裸链接会被后来的带 token 版本升级 */
    X.add({ id: 'MERGE1', platform: 'xhs', title: '先到的', url: 'https://www.xiaohongshu.com/explore/MERGE1' });
    X.add({
      id: 'MERGE1',
      platform: 'xhs',
      title: '先到的',
      url: 'https://www.xiaohongshu.com/explore/MERGE1?xsec_token=TOK_C&xsec_source=pc_collect',
    });
    const merged = X.pending.get('MERGE1');
    check('同一 id 后到的带 token 链接会覆盖裸链接', merged && merged.url.indexOf('xsec_token=TOK_C') > 0, merged && merged.url);
    check('pending 里只留一条', X.pending.size === 1, X.pending.size);

    /* 接口响应里挖 token（页面卡片 href 没有的情况下的主来源） */
    X.harvestTokens({
      data: { notes: [{ note_id: '65f0a1b2c3d4e5f60718000a', xsec_token: 'TOK_FROM_API', user: {} }] },
    });
    const b2 = [{ id: '65f0a1b2c3d4e5f60718000a', platform: 'xhs', url: 'https://www.xiaohongshu.com/explore/65f0a1b2c3d4e5f60718000a' }];
    X.repairXhsUrls(b2);
    check('接口数据里的 token 能补上', b2[0].url.indexOf('xsec_token=TOK_FROM_API') > 0, b2[0].url);

    X.harvestTokens({ data: { items: [{ id: '65f0a1b2c3d4e5f60718000b', xsec_token: 'TOK_DEEP' }] } });
    check('深层嵌套也能挖到', X.tokenMap.get('65f0a1b2c3d4e5f60718000b') === 'TOK_DEEP');

    X.harvestTokens({ note_id: '65f0a1b2c3d4e5f60718000c' });
    check('没有 token 字段就不会误记', !X.tokenMap.has('65f0a1b2c3d4e5f60718000c'));

    X.harvestTokens({ note_id: '65f0a1b2c3d4e5f60718000d', xsec_token: 'TOK_D' });
    const b3 = [{ id: '65f0a1b2c3d4e5f60718000d', platform: 'xhs', url: 'https://www.xiaohongshu.com/explore/65f0a1b2c3d4e5f60718000d?xsec_token=ALREADY' }];
    X.repairXhsUrls(b3);
    check('已有 token 的链接不被覆盖', b3[0].url === 'https://www.xiaohongshu.com/explore/65f0a1b2c3d4e5f60718000d?xsec_token=ALREADY', b3[0].url);

    /* 地址栏兜底：点开笔记时前端把带 token 的地址推进 history */
    const navOk = X.harvestNav(
      'https://www.xiaohongshu.com/explore/65f0a1b2c3d4e5f60718000e?xsec_token=TOK_NAV&xsec_source=pc_collect'
    );
    check('从地址栏捞到 token', navOk === true && X.tokenMap.get('65f0a1b2c3d4e5f60718000e') === 'TOK_NAV');
    check('没有 token 的地址不记', X.harvestNav('https://www.xiaohongshu.com/explore/65f0a1b2c3d4e5f60718000f') === false);

    const b4 = [{ id: '65f0a1b2c3d4e5f60718000e', platform: 'xhs', url: 'https://www.xiaohongshu.com/explore/65f0a1b2c3d4e5f60718000e' }];
    X.repairXhsUrls(b4);
    check('地址栏来源的 token 也能补进链接', b4[0].url.indexOf('xsec_token=TOK_NAV') > 0, b4[0].url);
  }

  console.log('\n[15] 扩展端容错');
  check('空响应返回空数组', CT.parsePayload('https://www.douyin.com/aweme/v1/web/aweme/favorite/', {}).length === 0);
  check('无关 URL 返回空数组', CT.parsePayload('https://www.douyin.com/other', { aweme_list: [{ aweme_id: '1' }] }).length === 0);
  check('缺字段不抛异常', CT.parsePayload('https://www.douyin.com/aweme/v1/web/aweme/favorite/', { aweme_list: [{ desc: 'no id' }] }).length === 0);

  console.log('\n[16] 单次同步上限');
  {
    const canvasPath = 'test/白板.canvas';
    const fakeFile = { path: canvasPath };
    const written = { canvas: null };
    const app2 = {
      vault: {
        getAbstractFileByPath: (p) => (p === canvasPath ? fakeFile : null),
        adapter: { exists: async () => false, remove: async () => {} },
        createFolder: async () => {},
        createBinary: async () => {},
        read: async () => JSON.stringify(written.canvas || { nodes: [], edges: [] }),
        modify: async (f, d) => {
          written.canvas = JSON.parse(d);
        },
        getFiles: () => [],
      },
      workspace: { getLeavesOfType: () => [], getActiveFile: () => null },
    };

    const p2 = new P(app2, { id: 'social-favboard' });
    await p2.loadSettings();
    p2.queue = new Map();
    p2.settings.targetCanvas = canvasPath;
    p2.settings.batchLimit = 3;

    for (let i = 0; i < 7; i++) {
      p2.queue.set(`douyin:${i}`, {
        id: String(i),
        platform: 'douyin',
        title: 'T' + i,
        author: 'A',
        cover: '',
        url: 'https://www.douyin.com/video/' + i,
        duration: 0,
      });
    }

    const n = await p2.flushQueue({ force: true });
    check('上限 3：只写入 3 张', n === 3, n);
    check('队列剩 4 条等待下次', p2.queue.size === 4, p2.queue.size);
    check('白板节点数 = 3（无封面时每卡 1 个文字节点）', written.canvas && written.canvas.nodes.length === 3, written.canvas && written.canvas.nodes.length);

    const n2 = await p2.flushQueue({ force: true });
    check('第二次：4 条超上限，仍只写 3 条', n2 === 3, n2);
    check('队列剩 1 条', p2.queue.size === 1, p2.queue.size);

    const n3 = await p2.flushQueue({ force: true });
    check('第三次：剩 1 条全部写完', n3 === 1, n3);
    check('队列已清空', p2.queue.size === 0, p2.queue.size);
    check('白板累计 7 张 = 7 节点', written.canvas.nodes.length === 7, written.canvas.nodes.length);

    const pZero = new P(app2, { id: 'sfb' });
    pZero._data = { batchLimit: 0 };
    await pZero.loadSettings();
    check('batchLimit=0 回落 30', pZero.settings.batchLimit === 30, pZero.settings.batchLimit);

    const pOld = new P(app2, { id: 'sfb' });
    await pOld.loadSettings();
    check('旧配置无此字段默认 30', pOld.settings.batchLimit === 30, pOld.settings.batchLimit);

    const pHuge = new P(app2, { id: 'sfb' });
    pHuge._data = { batchLimit: 99999 };
    await pHuge.loadSettings();
    check('超大值被压到 50', pHuge.settings.batchLimit === 50, pHuge.settings.batchLimit);
  }

  console.log('\n[17] 白板路径清洗');
  {
    const base = 'C:\\Users\\User\\Documents\\Obsidian Vault';
    const ty = T.toVaultPath;

    check(
      '绝对路径剥成相对路径',
      ty('C:\\Users\\User\\Documents\\Obsidian Vault\\卡片\\我的收藏.canvas', base) ===
        '卡片/我的收藏.canvas',
      ty('C:\\Users\\User\\Documents\\Obsidian Vault\\卡片\\我的收藏.canvas', base)
    );

    check('正斜杠绝对路径也能剥', ty('C:/Users/User/Documents/Obsidian Vault/a/b.canvas', base) === 'a/b.canvas');

    check('已经是相对路径时原样保留', ty('卡片/我的收藏.canvas', base) === '卡片/我的收藏.canvas');

    check('去掉前导斜杠', ty('/a/b.canvas', base) === 'a/b.canvas');

    check('空值返回空串', ty('', base) === '');

    check('大小写不同的 base 也能匹配', ty('c:/users/user/documents/obsidian vault/x.canvas', base) === 'x.canvas');

    check('拿不到 basePath 时至少转成相对形式', ty('C:\\a\\b.canvas', '') === 'C:/a/b.canvas', ty('C:\\a\\b.canvas', ''));
  }

  console.log('\n[18] DOM 扫描防误抓');
  {
    check('icon 是垃圾标题', CT.isJunkTitle('icon') === true);
    check('头像 是垃圾标题', CT.isJunkTitle('头像') === true);
    check('真实标题不是垃圾', CT.isJunkTitle('这个转场好厉害') === false);
    check('空标题是垃圾', CT.isJunkTitle('') === true);

    const imgEl = {
      currentSrc: 'https://p3-sign.douyinpic.com/a.jpeg',
      src: 'https://p3-sign.douyinpic.com/a.jpeg',
      className: '',
      alt: 'icon',
      naturalWidth: 200,
      naturalHeight: 200,
    };
    const titleEl = { textContent: '  真实的视频标题内容  ' };
    const box = {
      querySelector: (sel) => (sel === 'img' ? imgEl : titleEl),
      querySelectorAll: () => [imgEl],
      innerText: 'icon\n真实的视频标题内容',
      parentElement: null,
    };
    const anchor = {
      href: 'https://www.douyin.com/video/1234567890123456',
      getAttribute: () => null,
      title: '',
      parentElement: box,
    };

    cs.location.pathname = '/user/self?x=1';
    cs.document.querySelectorAll = () => [anchor];
    const n1 = CT.scanDom();
    check('喜欢页上能扫到 1 条', n1 === 1, n1);

    cs.location.pathname = '/recommend';
    const n2 = CT.scanDom();
    check('首页/播放页不扫描', n2 === 0, n2);

    cs.location.pathname = '/user/self?x=1';
    cs.document.querySelectorAll = () => [];
    check('恢复现场不残留', CT.scanDom() === 0);
  }

  console.log('\n[19] 小红书「赞过」页面');
  {
    cs.location.pathname = '/user/profile/abc123/collected';
    check('收藏页允许扫描', CT.PAGE_OK.xhs() === true);

    cs.location.pathname = '/user/profile/abc123/liked';
    check('赞过页允许扫描', CT.PAGE_OK.xhs() === true);

    cs.location.pathname = '/explore/65f0a1b2c3d4e5f60718293a';
    check('笔记详情页不扫描', CT.PAGE_OK.xhs() === false);

    const likedPayload = {
      data: {
        notes: [
          {
            note_id: '65f0a1b2c3d4e5f60718293a',
            display_title: '赞过的配色笔记',
            cover: { url_default: 'http://sns-webpic-qc.xhscdn.com/y.jpg' },
            user: { nickname: '配色博主' },
          },
        ],
      },
    };

    const likedOut = CT.parsePayload(
      'https://edith.xiaohongshu.com/api/sns/web/v1/user/liked',
      likedPayload
    );
    check('赞过接口能解析出 1 条', likedOut.length === 1, likedOut.length);
    check('赞过标题正确', likedOut[0] && likedOut[0].title === '赞过的配色笔记');

    const collectOut = CT.parsePayload(
      'https://edith.xiaohongshu.com/api/sns/web/v1/note/collect_list',
      likedPayload
    );
    check('collect_list 接口也能解析', collectOut.length === 1, collectOut.length);
  }

  console.log('\n[20] 插件端最后一道闸');
  {
    check('插件端识别 icon 垃圾标题', T.isJunkTitle('icon') === true);
    check('插件端识别空标题', T.isJunkTitle('   ') === true);
    check('插件端放行真实标题', T.isJunkTitle('这个转场好厉害') === false);

    const app3 = {
      vault: {
        getAbstractFileByPath: () => null,
        adapter: { exists: async () => false, remove: async () => {}, basePath: '' },
        createFolder: async () => {},
        createBinary: async () => {},
        read: async () => JSON.stringify({ nodes: [], edges: [] }),
        modify: async () => {},
        getFiles: () => [],
      },
      workspace: { getLeavesOfType: () => [], getActiveFile: () => null },
    };

    const p5 = new P(app3, { id: 'sfb' });
    await p5.loadSettings();
    p5.queue = new Map();
    p5.settings.autoWrite = false;

    await p5.ingest([
      { id: '1', platform: 'douyin', title: 'icon', cover: 'https://x/avatar.png', url: 'u1' },
      { id: '2', platform: 'douyin', title: '真实标题一', cover: 'https://x/dup.png', url: 'u2' },
      { id: '3', platform: 'douyin', title: '真实标题二', cover: 'https://x/dup.png', url: 'u3' },
      { id: '4', platform: 'douyin', title: '', cover: '', url: 'u4' },
    ]);

    check('icon 标题被拦下（不入队）', !p5.queue.has('douyin:1'));
    check('空标题被拦下', !p5.queue.has('douyin:4'));
    check('真实标题正常入队', p5.queue.has('douyin:2') && p5.queue.has('douyin:3'), p5.queue.size);
    check('首条正常封面保留', p5.queue.get('douyin:2').cover === 'https://x/dup.png');
    check('重复封面被清空（疑似头像）', p5.queue.get('douyin:3').cover === '', p5.queue.get('douyin:3').cover);
  }

  console.log('\n[21] 总开关（暂停 / 恢复）');
  {
    check('默认为未暂停', CT.isPaused() === false);

    CT.setPaused(true);
    check('已切到暂停', CT.isPaused() === true);

    const added = CT.add({
      id: '999000111',
      platform: 'douyin',
      title: '暂停期间不该进来的视频',
      cover: '',
      url: 'u',
    });
    check('暂停时 add 被拒绝', added === false);

    const covImg = {
      currentSrc: 'https://p3-sign.douyinpic.com/b.jpeg',
      src: 'https://p3-sign.douyinpic.com/b.jpeg',
      className: '',
      alt: '',
      naturalWidth: 300,
      naturalHeight: 400,
    };
    const box2 = {
      querySelector: (sel) => (sel === 'img' ? covImg : { textContent: '暂停期间不该扫到的标题' }),
      querySelectorAll: () => [covImg],
      innerText: '暂停期间不该扫到的标题',
      parentElement: null,
    };
    const anchor2 = {
      href: 'https://www.douyin.com/video/9988776655443322',
      getAttribute: () => null,
      title: '',
      parentElement: box2,
    };
    cs.location.pathname = '/user/self?x=1';
    cs.document.querySelectorAll = () => [anchor2];
    const pausedScan = CT.scanDom();
    check('暂停时 DOM 扫描不产出', pausedScan === 0, pausedScan);

    CT.setPaused(false);
    check('恢复后未暂停', CT.isPaused() === false);
    const resumedScan = CT.scanDom();
    check('恢复后同一页面能扫到', resumedScan >= 1, resumedScan);

    cs.document.querySelectorAll = () => [];
    CT.setPaused(false);
  }

  console.log('\n[22] 去重开关与「从白板重建记录」');
  {
    /* --- 22-1 从白板节点认出已收过的 id --- */
    const board = {
      nodes: [
        { type: 'file', file: 'video-covers/douyin-7624861045890288942.jpg' },
        {
          type: 'text',
          text:
            '**标题**\n\n4.8万 · 抖音\n\n[▶ 打开原视频](https://www.douyin.com/video/7624861045890288942)',
        },
        { type: 'text', text: '[▶ 打开原视频](https://www.bilibili.com/video/BV1xx411c7mD)' },
        { type: 'file', file: 'video-covers/xhs-65f1a2b3000000001e02c3d4.webp' },
        { type: 'text', text: '这里是我自己写的一段话，完全不含链接' },
        { type: 'text', text: '参考 https://www.douyin.com/video/123456789' },
      ],
    };
    const ids = T.extractIdsFromCanvas(board);

    check('抖音：封面与正文指向同一 id 只算一条', ids.douyin.filter((x) => x === '7624861045890288942').length === 1);
    check('抖音：正文另外提到的 id 也能认出来', ids.douyin.length === 2, ids.douyin);
    check('B站 BV 号提取', ids.bilibili[0] === 'BV1xx411c7mD', ids.bilibili);
    check('小红书：从封面文件名提取', ids.xhs[0] === '65f1a2b3000000001e02c3d4', ids.xhs);
    check('纯文字节点不产生记录', ids.bilibili.length === 1 && ids.xhs.length === 1);

    const empty = T.extractIdsFromCanvas({ nodes: [] });
    check('空白板返回空记录', empty.douyin.length === 0 && empty.bilibili.length === 0 && empty.xhs.length === 0);
    check('坏数据不崩', T.extractIdsFromCanvas(null).douyin.length === 0);

    /* --- 22-2 去重开关 --- */
    const mkApp = () => ({
      vault: {
        getAbstractFileByPath: () => null,
        adapter: { exists: async () => false, remove: async () => {}, basePath: '' },
        createFolder: async () => {},
        createBinary: async () => {},
        read: async () => JSON.stringify({ nodes: [], edges: [] }),
        modify: async () => {},
        getFiles: () => [],
      },
      workspace: { getLeavesOfType: () => [], getActiveFile: () => null },
    });

    const p6 = new P(mkApp(), { id: 'sfb' });
    await p6.loadSettings();
    p6.queue = new Map();
    p6.settings.autoWrite = false;
    p6.settings.synced = { douyin: ['555'], bilibili: [], xhs: [] };

    p6.settings.dedupe = true;
    await p6.ingest([{ id: '555', platform: 'douyin', title: '已经收过的视频', cover: '', url: 'u' }]);
    check('去重开着：收过的被跳过', !p6.queue.has('douyin:555'), p6.queue.size);

    p6.settings.dedupe = false;
    await p6.ingest([{ id: '555', platform: 'douyin', title: '已经收过的视频', cover: '', url: 'u' }]);
    check('去重关掉：同一视频能再进来', p6.queue.has('douyin:555'));

    /* --- 22-3 从白板重建 --- */
    const idA = '7624861045890288942';
    const idB = '7624861045890288943';
    const canvasA = JSON.stringify({
      nodes: [{ type: 'file', file: `video-covers/douyin-${idA}.jpg` }],
      edges: [],
    });
    const canvasB = JSON.stringify({
      nodes: [{ type: 'text', text: `[▶](https://www.douyin.com/video/${idB})` }],
      edges: [],
    });
    const app7 = mkApp();
    app7.vault.read = async (f) => (f.path === 'a.canvas' ? canvasA : canvasB);
    app7.vault.getFiles = () => [
      { path: 'a.canvas', extension: 'canvas' },
      { path: 'b.canvas', extension: 'canvas' },
      { path: 'note.md', extension: 'md' },
    ];

    const p7 = new P(app7, { id: 'sfb' });
    await p7.loadSettings();
    p7.settings.synced = { douyin: [idA, idB, '999'], bilibili: [], xhs: [] };

    const r = await p7.rebuildSynced();
    check('只扫 canvas，跳过 md', r.canvases === 2, r.canvases);
    check('重建后只留白板上存在的 2 条', r.after === 2, r.after);
    check('白板上不存在的 999 被清掉', p7.settings.synced.douyin.indexOf('999') === -1, p7.settings.synced.douyin);
    check('保留下来的正是白板上那两条', p7.settings.synced.douyin.slice().sort().join(',') === [idA, idB].sort().join(','), p7.settings.synced.douyin);
    check('重建已写回配置', (p7._data && p7._data.synced && p7._data.synced.douyin.length) === 2);
  }

  /* =========================================================
   * 二十三、关键词分类与白板分组
   * ========================================================= */
  console.log('\n[23] 关键词分类与白板分组');
  {
    const cardText = (title, pid, id) =>
      `**${title}**\n\n某某作者 · 抖音\n\n[▶ 打开原视频](https://www.douyin.com/video/${id})\n<!-- ${pid}:${id} -->`;
    const mkCanvasApp = (nodes) => {
      const state = { json: JSON.stringify({ nodes, edges: [] }) };
      const file = { path: 'x.canvas', extension: 'canvas' };
      const app = {
        vault: {
          getAbstractFileByPath: (p) => (p === 'x.canvas' ? file : null),
          read: async () => state.json,
          modify: async (f, s) => {
            state.json = s;
          },
          adapter: { exists: async () => false, remove: async () => {} },
          createFolder: async () => {},
          createBinary: async () => {},
          getFiles: () => [],
        },
        workspace: { getLeavesOfType: () => [], getActiveFile: () => null },
      };
      return { app, state };
    };

    check('关键词按中英文逗号/空格拆分', T.splitKeywords('探店, 菜谱；好吃、下饭 合集').join('|') === '探店|菜谱|好吃|下饭|合集', T.splitKeywords('探店, 菜谱；好吃、下饭 合集'));

    const rules = [
      { id: 'r1', name: '美食', keywords: '探店,菜谱', color: '4' },
      { id: 'r2', name: '旅行', keywords: 'vlog,攻略', color: '2' },
    ];

    check('标题命中就归该类', T.matchRule({ title: '这家店探店真香' }, rules).name === '美食');
    check('标题都没中再退回正文', T.matchRule({ title: '随便', text: '一段旅行vlog' }, rules).name === '旅行');
    check('都没命中返回 null', T.matchRule({ title: '猫猫日常' }, rules) === null);
    check('英文不区分大小写', T.matchRule({ title: '周末 VLOG 记录' }, rules).name === '旅行');
    check(
      '多条都命中时按规则顺序取第一条',
      T.matchRule({ title: '旅行探店' }, rules).name === '美食',
      T.matchRule({ title: '旅行探店' }, rules).name
    );

    /* 卡片单元 = 封面图 + 文字卡 */
    const imgNode = { id: 'img1', type: 'file', file: 'covers/a.jpg', x: 0, y: 0, width: 340, height: 200 };
    const card1 = { id: 't1', type: 'text', text: cardText('探店合集', 'douyin', '111'), x: 0, y: 210, width: 340, height: 150 };
    const userNote = { id: 'u1', type: 'text', text: '我自己的笔记', x: 900, y: 900, width: 300, height: 100 };

    const units = T.collectUnits([imgNode, card1, userNote]);
    check('图片与文字配成一个单元', units.length === 1 && units[0].nodes.length === 2);
    check('单元高度覆盖图 + 文', units[0].h === 360, units[0].h);
    check('用户手写的卡片不算进来', units.every((u) => u.nodes.every((n) => n.id !== 'u1')));

    /* 写入时自动分类：两张卡各进各的组 */
    const p8 = new P(mockApp, { id: 'sfb' });
    await p8.loadSettings();
    const cards = [
      { id: '1', platform: 'douyin', title: '深夜食堂探店', url: 'https://x/1', imagePath: 'covers/1.jpg', imageSize: { w: 16, h: 9 } },
      { id: '2', platform: 'douyin', title: '川西旅行攻略', url: 'https://x/2' },
    ];
    const built = T.buildClassifiedNodes([], cards, p8.settings, rules);
    const groups = built.nodes.filter((n) => n.type === 'group');
    check('两条规则各建一个分组框', groups.length === 2, groups.map((g) => g.label));
    check('分组框带颜色', groups[0].color === '4' && groups[1].color === '2', groups.map((g) => g.color));

    const gFood = groups.find((g) => g.label === '美食');
    const gTrip = groups.find((g) => g.label === '旅行');
    const foodText = built.nodes.find((n) => n.type === 'text' && n.text.indexOf('深夜食堂') >= 0);
    const tripText = built.nodes.find((n) => n.type === 'text' && n.text.indexOf('川西') >= 0);
    const inside = (n, g) =>
      n.x >= g.x && n.y >= g.y && n.x + n.width <= g.x + g.width && n.y + n.height <= g.y + g.height;
    check('美食卡落在美食框里', inside(foodText, gFood));
    check('旅行卡落在旅行框里', inside(tripText, gTrip));
    check('两框互不重叠', gFood.y + gFood.height <= gTrip.y);
    check('卡片带分类标签', foodText.text.indexOf('#美食') >= 0, foodText.text);

    /* 整理整块白板 */
    const messy = [
      { id: 't1', type: 'text', text: cardText('探店合集', 'douyin', '111'), x: 2000, y: 800, width: 340, height: 150 },
      { id: 't2', type: 'text', text: cardText('川西旅行攻略', 'douyin', '222'), x: 2600, y: 1200, width: 340, height: 150 },
      { id: 't3', type: 'text', text: cardText('猫猫日常', 'douyin', '333'), x: 3000, y: 400, width: 340, height: 150 },
      { id: 'u1', type: 'text', text: '我自己的笔记', x: 4000, y: 100, width: 300, height: 100 },
    ];
    const { app: appO, state: stateO } = mkCanvasApp(messy);
    const p9 = new P(mockApp, { id: 'sfb' });
    await p9.loadSettings();
    p9.settings.classifyRules = rules;

    const r1 = await T.organizeCanvas(appO, 'x.canvas', p9.settings);
    check('整理了 3 张卡片', r1.cards === 3, r1);
    check('分成 3 个框（含「其他」）', r1.groups === 3, r1.groups);

    const out1 = JSON.parse(stateO.json);
    const og = out1.nodes.filter((n) => n.type === 'group');
    check('结果写回了白板文件', og.length === 3, og.map((g) => g.label));
    check('「其他」框在', og.some((g) => g.label === '其他'));
    const note = out1.nodes.find((n) => n.id === 'u1');
    check('用户手写卡片原位没动', note && note.x === 4000 && note.y === 100, note && [note.x, note.y]);
    check('分组框在卡片下方空白处，不压原有内容', og.every((g) => g.y > 300), og.map((g) => g.y));

    /* 再整理一次：不会叠加出重复的框 */
    const r2 = await T.organizeCanvas(appO, 'x.canvas', p9.settings);
    const out2 = JSON.parse(stateO.json);
    check('重复整理不叠加分组框', out2.nodes.filter((n) => n.type === 'group').length === 3, out2.nodes.filter((n) => n.type === 'group').length);
    check('重复整理卡片数不变', r2.cards === 3, r2.cards);
    check('重复整理后卡片仍在框里', out2.nodes.filter((n) => n.type === 'text' && n.text.indexOf('打开原视频') >= 0).every((t) => og.some((g) => t.x >= g.x && t.y >= g.y)));
  }

  console.log('\n[24] 小红书卡片链接兜底');
  {
    const topic = { name: '收藏', color: '5' };

    const withTok = T.buildCardText(
      {
        platform: 'xhs',
        title: '露营装备清单',
        author: '某人',
        url: 'https://www.xiaohongshu.com/explore/aaa?xsec_token=TOK&xsec_source=pc_user',
      },
      topic
    );
    check('带 token 时有原帖链接', withTok.indexOf('打开原帖') >= 0, withTok);
    check('带 token 链接原样保留', withTok.indexOf('xsec_token=TOK') >= 0, withTok);
    check('带 token 时仍留搜索兜底', withTok.indexOf('按标题搜索') >= 0, withTok);

    const noTok = T.buildCardText(
      { platform: 'xhs', title: '露营装备清单', url: 'https://www.xiaohongshu.com/explore/aaa' },
      topic
    );
    check('没 token 时不放必然 404 的原链接', noTok.indexOf('explore/aaa') < 0, noTok);
    check('没 token 时给搜索入口', noTok.indexOf('在小红书搜索这条') >= 0, noTok);
    check(
      '搜索链接带标题关键词',
      noTok.indexOf(encodeURIComponent('露营装备清单')) >= 0,
      noTok
    );

    const dy = T.buildCardText(
      { platform: 'douyin', title: '一段视频', url: 'https://www.douyin.com/video/123' },
      topic
    );
    check('抖音卡片照旧给原视频链接', dy.indexOf('[▶ 打开原视频](https://www.douyin.com/video/123)') >= 0, dy);

    const bi = T.buildCardText(
      { platform: 'bilibili', title: '一个视频', url: 'https://www.bilibili.com/video/BV1xx' },
      topic
    );
    check('B站卡片照旧给原视频链接', bi.indexOf('[▶ 打开原视频](https://www.bilibili.com/video/BV1xx)') >= 0, bi);
  }

  console.log('\n[25] 卡片收录日期');
  {
    const topic = { name: '收藏', color: '5' };
    const at = new Date(2026, 9, 31, 12, 0, 0).getTime();

    const withDay = T.buildCardText({ platform: 'douyin', title: 'A', url: 'https://x/1', at }, topic);
    check('抓取时间显示为日期', withDay.indexOf('收录 2026-10-31') >= 0, withDay);
    check('日期在标题下方，链接之前', withDay.indexOf('收录 2026-10-31') < withDay.indexOf('打开原视频'), withDay);

    const noDay = T.buildCardText({ platform: 'douyin', title: 'A', url: 'https://x/1' }, topic);
    check('旧数据没有时间就不显示', noDay.indexOf('收录') < 0, noDay);

    const bad = T.buildCardText({ platform: 'douyin', title: 'A', url: 'https://x/1', at: 'abc' }, topic);
    check('非法时间戳不显示', bad.indexOf('收录') < 0, bad);

    const zero = T.buildCardText({ platform: 'douyin', title: 'A', url: 'https://x/1', at: 0 }, topic);
    check('时间为 0 不显示', zero.indexOf('收录') < 0, zero);
  }

  console.log('\n[26] 平台占位声明过滤');
  {
    const DECL = '｜ 违法和不良信息举报：400-140-2108 feedback@douyin.com ｜ 算法推荐专项举报：sfjubao@bytedance.com | 体育饭圈专项举报：tyfq@bytedance.com';
    check('插件端识别举报声明为垃圾', T.isJunkTitle(DECL) === true);
    check('扩展端识别举报声明为垃圾', CT.isJunkTitle(DECL) === true);
    check('插件端识别许可证占位为垃圾', T.isJunkTitle('｜ 网络文化经营许可证 京网文〔2025〕0181-061号 ｜') === true);
    check('扩展端识别许可证占位为垃圾', CT.isJunkTitle('｜ 网络文化经营许可证 京网文〔2025〕0181-061号 ｜') === true);
    check('正常标题含「许可证」不误伤', T.isJunkTitle('考下一个许可证要多久') === false);
    check('宗教许可证占位（｜…｜包裹）为垃圾', T.isJunkTitle('｜ 互联网宗教信息服务许可证 京（2025）0000017 ｜') === true);
    check('扩展端 ｜…｜ 包裹也为垃圾', CT.isJunkTitle('｜ 互联网宗教信息服务许可证 京（2025）0000017 ｜') === true);
    check('普通句子不含包裹不算垃圾', T.isJunkTitle('今天聊聊｜choose 的事') === false);
    check('含 bytedance 邮箱的标题被过滤', T.isJunkTitle('联系我 sfjubao@bytedance.com 看详情') === true);
    check('正常读书标题不受影响', T.isJunkTitle('认知觉醒 我推荐所有渴望向上的人去读这本书') === false);
    check('正常音乐标题不受影响', T.isJunkTitle('夏天一直循环 直到地球毁灭') === false);
    check('空标题仍是垃圾', T.isJunkTitle('') === true && T.isJunkTitle('a') === true);
  }

  console.log('\n[27] 自动分类不再压到已有卡片上');
  {
    const cardText = (title, id) =>
      `**${title}**\n\n某某 · 抖音\n\n[▶ 打开原视频](https://www.douyin.com/video/${id})`;
    const rules = [{ id: 'r1', name: '美食', keywords: '探店', color: '4' }];

    const hits = (a, b) =>
      a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;

    const mkApp = (nodes) => {
      const state = { json: JSON.stringify({ nodes, edges: [] }) };
      const file = { path: 'x.canvas', extension: 'canvas' };
      return {
        state,
        app: {
          vault: {
            getAbstractFileByPath: (p) => (p === 'x.canvas' ? file : null),
            read: async () => state.json,
            modify: async (f, s2) => {
              state.json = s2;
            },
            adapter: { exists: async () => false, remove: async () => {} },
            createFolder: async () => {},
            createBinary: async () => {},
            getFiles: () => [],
          },
          workspace: { getLeavesOfType: () => [], getActiveFile: () => null },
        },
      };
    };

    /* 一批老卡片：中途就有一列很长的卡，底部延伸得很低 */
    const old = [];
    for (let i = 0; i < 12; i++) {
      old.push({ id: 'old' + i, type: 'text', text: cardText('旧卡' + i, 900 + i), x: 0, y: i * 700, width: 340, height: 500 });
    }

    const p = new P(mockApp, { id: 'sfb' });
    await p.loadSettings();

    const cards = [
      { id: 'a1', platform: 'douyin', title: '深夜探店合集', url: 'https://x/a1' },
      { id: 'a2', platform: 'douyin', title: '街边探店第二弹', url: 'https://x/a2' },
    ];
    const built = T.buildClassifiedNodes(old, cards, p.settings, rules);
    const g = built.nodes.filter((n) => n.type === 'group');
    check('只建了一个框', g.length === 1, g.length);

    const foreign = built.nodes.filter((n) => n.type !== 'group' && n.id.indexOf('old') === 0);
    check('新框没有压住任何旧卡', g.every((box) => foreign.every((n) => !hits(box, n))) === true);

    /* 第二批复用已有框，一张张往下排，也不能互相压 */
    const more = [
      { id: 'b1', platform: 'douyin', title: '探店第三集', url: 'https://x/b1' },
      { id: 'b2', platform: 'douyin', title: '探店第四集', url: 'https://x/b2' },
    ];
    const built2 = T.buildClassifiedNodes(built.nodes, more, p.settings, rules);
    const g2 = built2.nodes.filter((n) => n.type === 'group');
    check('复用原来的框，不新建', g2.length === 1, g2.length);
    const inBox = (t) => t.x >= g2[0].x && t.y >= g2[0].y && t.x + t.width <= g2[0].x + g2[0].width;
    const texts = built2.nodes.filter((n) => n.type === 'text' && n.text.indexOf('打开原视频') >= 0 && inBox(n));
    check('第一批 + 第二批共 4 张都在框内', texts.length === 4, texts.length);
    let cross = 0;
    for (let i = 0; i < texts.length; i++) {
      for (let k = i + 1; k < texts.length; k++) if (hits(texts[i], texts[k])) cross++;
    }
    check('卡片之间一个都不重叠', cross === 0, cross);
    check('框高度能装下所有卡', g2[0].height >= Math.max(...texts.map((t) => t.y + t.height)) - g2[0].y, g2[0].height);
    check('旧卡一张都没被挪动', built2.nodes.filter((n) => n.id.indexOf('old') === 0).every((n, i) => n.x === 0 && n.y === i * 700));

    /* 整理：白板里散乱的卡 + 一个落在很下面的节点 */
    const messy = [
      { id: 't1', type: 'text', text: cardText('探店合集', 111), x: 2000, y: 800, width: 340, height: 150 },
      { id: 't2', type: 'text', text: cardText('猫猫日常', 222), x: 2600, y: 1200, width: 340, height: 150 },
      { id: 't3', type: 'text', text: cardText('探店第二弹', 333), x: 3000, y: 400, width: 340, height: 150 },
      { id: 'u1', type: 'text', text: '我的笔记', x: 4000, y: 100, width: 300, height: 100 },
      { id: 'u2', type: 'group', label: '我自己的框', x: 2100, y: 3000, width: 900, height: 600, color: '3' },
    ];
    const { app: appO, state: stateO } = mkApp(messy);
    const p2 = new P(mockApp, { id: 'sfb' });
    await p2.loadSettings();
    p2.settings.classifyRules = rules;
    await T.organizeCanvas(appO, 'x.canvas', p2.settings);

    const out = JSON.parse(stateO.json);
    const newGroups = out.nodes.filter((n) => n.type === 'group' && n.id !== 'u2');
    const mine = out.nodes.find((n) => n.id === 'u2');
    check('用户自己的框还在原位', mine && mine.x === 2100 && mine.y === 3000, mine && [mine.x, mine.y]);
    check('自动框没有压住用户自己的框', newGroups.every((b) => !hits(b, mine)) === true);
    check('自动框之间不重叠', (() => {
      for (let i = 0; i < newGroups.length; i++)
        for (let k = i + 1; k < newGroups.length; k++) if (hits(newGroups[i], newGroups[k])) return false;
      return true;
    })());
    const cardNodes = out.nodes.filter((n) => n.type === 'text' && n.text.indexOf('打开原视频') >= 0);
    check('卡片都落在某个框里', cardNodes.every((t) => newGroups.concat([mine]).some((b) => hits(t, b))));
  }

  console.log('\n[28] 小红书卡片也认得出来（整理时不漏卡）');
  {
    const dou = '**探店vlog**\n\n某某 · 抖音\n\n[▶ 打开原视频](https://www.douyin.com/video/7300000000000000001)';
    const xhsTok = '**笔记标题**\n\n某某 · 小红书\n\n[▶ 打开原帖](https://www.xiaohongshu.com/explore/65f0a1b2c3d4e5f60718293a?xsec_token=ABC)\n[🔍 按标题搜索](https://www.xiaohongshu.com/search_result?keyword=x)';
    const xhsNoTok = '**没 token 的笔记**\n\n某某 · 小红书\n\n[🔍 在小红书搜索这条](https://www.xiaohongshu.com/search_result?keyword=y)';

    check('抖音卡认得出', T.isCardText(dou) === true);
    check('小红书带 token 卡认得出', T.isCardText(xhsTok) === true);
    check('小红书无 token 卡也认得出', T.isCardText(xhsNoTok) === true);
    check('自己写的笔记不算卡片', T.isCardText('我自己的笔记\n随便写点什么') === false);
    check('空文本不算卡片', T.isCardText('') === false);

    /* 小红书的图 + 文要配成一个单元（封面在文字上方 10px） */
    const img = { id: 'xi', type: 'file', file: 'video-covers/xhs-65f0a1b2c3d4e5f60718293a.webp', x: 0, y: 0, width: 340, height: 400 };
    const txt = { id: 'xt', type: 'text', text: xhsNoTok, x: 0, y: 410, width: 340, height: 176 };
    const units = T.collectUnits([img, txt]);
    check('小红书卡片被识别成一个单元', units.length === 1, units.length);
    check('封面和文字都跟着搬', units.length === 1 && units[0].nodes.length === 2);

    /* 整理整块白板：抖音 + 小红书 + 用户笔记，一张都不能少 */
    const state = { json: '' };
    const nodes = [
      { id: 'd1', type: 'text', text: dou, x: 0, y: 0, width: 340, height: 176 },
      { id: 'x1', type: 'text', text: xhsNoTok, x: 0, y: 300, width: 340, height: 176 },
      { id: 'u1', type: 'text', text: '我的笔记', x: 1200, y: 0, width: 300, height: 100 },
    ];
    state.json = JSON.stringify({ nodes, edges: [] });
    const file = { path: 'x.canvas', extension: 'canvas' };
    const app = {
      vault: {
        getAbstractFileByPath: () => file,
        read: async () => state.json,
        modify: async (f, s2) => {
          state.json = s2;
        },
        adapter: { exists: async () => false, remove: async () => {} },
        createFolder: async () => {},
        createBinary: async () => {},
        getFiles: () => [],
      },
      workspace: { getLeavesOfType: () => [], getActiveFile: () => null },
    };
    const p = new P(mockApp, { id: 'sfb' });
    await p.loadSettings();
    p.settings.classifyRules = [{ id: 'r1', name: '美食', keywords: '探店', color: '4' }];

    const r = await T.organizeCanvas(app, 'x.canvas', p.settings);
    check('两张卡都被整理（小红书没被落下）', r.cards === 2, r);
    const out = JSON.parse(state.json);
    const kept = out.nodes.filter((n) => n.type === 'text');
    check('节点总数没变少：3 个文本节点都在', kept.length === 3, kept.map((n) => n.id));
    check('小红书卡进了分组框', (() => {
      const g = out.nodes.find((n) => n.type === 'group' && n.label === '其他');
      const t = out.nodes.find((n) => n.id === 'x1');
      return !!g && t.x >= g.x && t.y >= g.y && t.x + t.width <= g.x + g.width && t.y + t.height <= g.y + g.height;
    })());
    check('用户笔记原位不动', out.nodes.some((n) => n.id === 'u1' && n.x === 1200 && n.y === 0));
  }

  /* =========================================================
   * 推特（X）书签
   * ========================================================= */
  const mkUserLegacy = (name, handle) => ({ user_results: { result: { legacy: { name, screen_name: handle } } } });
  /* 2025 年起用户名挪到了 core 里 */
  const mkUserCore = (name, handle) => ({ user_results: { result: { core: { name, screen_name: handle }, legacy: {} } } });
  const mkEntry = (result) => ({
    entryId: 'tweet-' + ((result && (result.rest_id || (result.tweet && result.tweet.rest_id))) || 'x'),
    content: { entryType: 'TimelineTimelineItem', itemContent: { itemType: 'TimelineTweet', tweet_results: { result } } },
  });
  const xTweets = [
    /* 0 图片推文，带 t.co 短链和话题 */
    {
      __typename: 'Tweet',
      rest_id: '1800000000000000001',
      core: mkUserLegacy('设计师小王', 'wang_design'),
      legacy: {
        full_text: '这套配色 &amp; 排版太好了\n参考 https://t.co/aaa111 #设计 https://t.co/pic111',
        created_at: 'Wed Oct 28 12:30:00 +0000 2026',
        entities: {
          hashtags: [{ text: '设计' }],
          urls: [{ url: 'https://t.co/aaa111', expanded_url: 'https://example.com/palette' }],
        },
        extended_entities: {
          media: [
            { type: 'photo', url: 'https://t.co/pic111', media_url_https: 'https://pbs.twimg.com/media/AAA.jpg' },
            { type: 'photo', url: 'https://t.co/pic111', media_url_https: 'https://pbs.twimg.com/media/BBB.jpg' },
          ],
        },
        /* 引用的推文不是书签，不能被算进去 */
      },
      quoted_status_result: { result: { __typename: 'Tweet', rest_id: '1700000000000000999', legacy: { full_text: '被引用的' } } },
    },
    /* 1 视频推文，受限可见包装 + 新版用户字段，正文只有媒体占位 */
    {
      __typename: 'TweetWithVisibilityResults',
      tweet: {
        rest_id: '1800000000000000002',
        core: mkUserCore('Video Guy', 'videoguy'),
        legacy: {
          full_text: 'https://t.co/vid222',
          entities: {},
          extended_entities: {
            media: [
              {
                type: 'video',
                url: 'https://t.co/vid222',
                media_url_https: 'https://pbs.twimg.com/ext_tw_video_thumb/1/pu/img/v.jpg',
                video_info: { duration_millis: 83500 },
              },
            ],
          },
        },
      },
    },
    /* 2 长推文：全文在 note_tweet */
    {
      __typename: 'Tweet',
      rest_id: '1800000000000000003',
      core: mkUserLegacy('Long Writer', 'longwriter'),
      legacy: { full_text: '开头被截断…', entities: {} },
      note_tweet: { note_tweet_results: { result: { text: '长文'.repeat(200), entity_set: { hashtags: [{ text: 'thread' }] } } } },
    },
    /* 3 已删除 */
    { __typename: 'TweetTombstone', tombstone: { text: { text: 'This Post was deleted' } } },
    /* 4 纯文字 + 链接卡片 */
    {
      __typename: 'Tweet',
      rest_id: '1800000000000000005',
      core: mkUserLegacy('Link Poster', 'linkposter'),
      legacy: { full_text: '一篇好文章', entities: {} },
      card: { legacy: { binding_values: [{ key: 'thumbnail_image_original', value: { image_value: { url: 'https://pbs.twimg.com/card_img/1/c.jpg' } } }] } },
    },
  ];
  const xPayload = {
    data: {
      bookmark_timeline_v2: {
        timeline: {
          instructions: [
            {
              type: 'TimelineAddEntries',
              entries: xTweets.map(mkEntry).concat([{ entryId: 'cursor-bottom-1', content: { entryType: 'TimelineTimelineCursor', value: 'CUR' } }]),
            },
          ],
        },
      },
    },
  };
  const X_API = 'https://x.com/i/api/graphql/AbCdEf123_-/Bookmarks?variables=%7B%22count%22%3A20%7D';

  console.log('\n[36] 扩展端解析：推特书签');
  {
    const out = CT.parsePayload(X_API, xPayload);
    check('解析出 4 条（墓碑跳过、引用推文不算）', out.length === 4, out.map((o) => o.id));
    const a = out[0] || {};
    check('平台标记为 twitter', a.platform === 'twitter');
    check('id 取 rest_id', a.id === '1800000000000000001', a.id);
    check('标题：去掉媒体短链、还原实体、压成一行', a.title === '这套配色 & 排版太好了 参考 https://example.com/palette #设计', a.title);
    check('导出用正文保留换行', a.text === '这套配色 & 排版太好了\n参考 https://example.com/palette #设计', a.text);
    check('作者 = 昵称 + @用户名', a.author === '设计师小王 @wang_design', a.author);
    check('链接带用户名', a.url === 'https://x.com/wang_design/status/1800000000000000001', a.url);
    check('封面取第一张图', a.cover === 'https://pbs.twimg.com/media/AAA.jpg', a.cover);
    check('多图都记下', a.media && a.media.length === 2, a.media);
    check('话题进 tags', a.tags && a.tags[0] === '设计', a.tags);
    check('发推时间转成 ISO', a.createdAt === '2026-10-28T12:30:00.000Z', a.createdAt);

    const b = out[1] || {};
    check('受限可见包装能拆开', b.id === '1800000000000000002', b.id);
    check('新版用户字段（core）认得', b.author === 'Video Guy @videoguy', b.author);
    check('视频时长换算成秒', b.duration === 84, b.duration);
    check('视频封面取缩略图', /ext_tw_video_thumb/.test(b.cover || ''), b.cover);
    check('纯媒体推文有兜底标题', b.title === 'Video Guy 的推文', b.title);
    check('兜底标题不会被当垃圾过滤', CT.isJunkTitle(b.title) === false && T.isJunkTitle(b.title) === false);

    const c = out[2] || {};
    check('长推文取 note_tweet 全文', c.text && c.text.length === 400, c.text && c.text.length);
    check('长推文标题截到 140 字', c.title && c.title.length === 140 && c.title.endsWith('…'), c.title && c.title.length);
    check('长推文话题取 note_tweet 的', c.tags && c.tags[0] === 'thread', c.tags);

    const d = out[3] || {};
    check('纯文字推文用链接卡片缩略图当封面', d.cover === 'https://pbs.twimg.com/card_img/1/c.jpg', d.cover);

    const folder = CT.parsePayload('https://x.com/i/api/graphql/XyZ/BookmarkFolderTimeline?variables=x', {
      data: { bookmark_collection_timeline: { timeline: { instructions: [{ entries: [mkEntry(xTweets[0])] }] } } },
    });
    check('书签文件夹接口也能解析', folder.length === 1, folder.length);

    const home = CT.parsePayload('https://x.com/i/api/graphql/XyZ/HomeTimeline?variables=x', xPayload);
    check('首页时间线不解析', home.length === 0, home.length);
    const mut = CT.parsePayload('https://x.com/i/api/graphql/XyZ/CreateBookmark', xPayload);
    check('加书签的写操作不解析', mut.length === 0, mut.length);

    check('没有用户名时退回 /i/status/', CT.tweetUrl('123456', '') === 'https://x.com/i/status/123456');
    check('用户名不合法时退回 /i/status/', CT.tweetUrl('123456', 'a/b?c') === 'https://x.com/i/status/123456');
    check('坏数据不崩', CT.parsePayload(X_API, null).length === 0 && CT.parsePayload(X_API, { data: 'x' }).length === 0);
  }

  console.log('\n[37] 推特：页面白名单 + DOM 兜底');
  {
    const xs = {
      console,
      setTimeout: () => 0,
      clearTimeout: () => {},
      setInterval: () => 0,
      clearInterval: () => {},
      MutationObserver: class {
        observe() {}
      },
      location: { hostname: 'x.com', pathname: '/i/bookmarks' },
      chrome: { runtime: { sendMessage() {}, lastError: null } },
      document: { body: null, querySelectorAll: () => [], addEventListener: () => {} },
      JSON, Object, Array, String, Number, Math, Date, RegExp, Map, Set, Promise, Error, isNaN,
    };
    xs.window = xs;
    xs.addEventListener = () => {};
    vm.createContext(xs);
    vm.runInContext(contentSrc, xs);
    const XT = xs.__sfbTest;
    check('x.com 被识别成平台', !!XT && !!XT.scanDom);

    const notX = { location: { hostname: 'netflix.com' }, console };
    notX.window = notX;
    vm.createContext(notX);
    vm.runInContext(contentSrc, notX);
    check('netflix.com 这类 x.com 结尾的域名不误判', notX.__sfbTest === undefined);

    check('书签页允许扫描', XT.PAGE_OK.twitter() === true);
    xs.location.pathname = '/i/bookmarks/1234567890';
    check('书签文件夹允许扫描', XT.PAGE_OK.twitter() === true);
    xs.location.pathname = '/home';
    check('首页不扫描', XT.PAGE_OK.twitter() === false);
    xs.location.pathname = '/wang_design/status/1800000000000000001';
    check('推文详情页不扫描', XT.PAGE_OK.twitter() === false);

    const mkArticle = (o) => ({
      querySelectorAll: (sel) =>
        /status/.test(sel)
          ? [
              /* 「查看数据」这类链接也含 /status/，但里面没有 <time> */
              { href: `https://x.com/${o.handle}/status/${o.id}/analytics`, querySelector: () => null },
              { href: `https://x.com/${o.handle}/status/${o.id}`, querySelector: (s) => (s === 'time' ? {} : null) },
            ]
          : [],
      querySelector: (sel) => {
        if (/tweetText/.test(sel)) return o.text ? { innerText: o.text } : null;
        if (/User-Name/.test(sel)) return { innerText: `${o.name}\n@${o.handle}\n·\n2h` };
        if (/tweetPhoto/.test(sel)) return o.img ? { src: o.img } : null;
        if (/video/.test(sel)) return o.poster ? { poster: o.poster } : null;
        return null;
      },
    });
    const arts = [
      mkArticle({ id: '1900000000000000001', handle: 'dom_user', name: 'DOM 用户', text: '页面上\n读到的推文', img: 'https://pbs.twimg.com/media/DOM?format=jpg&name=small' }),
      mkArticle({ id: '1900000000000000002', handle: 'vid_user', name: 'Vid', text: '', poster: 'https://pbs.twimg.com/amplify_video_thumb/1/img/p.jpg' }),
    ];
    xs.document.querySelectorAll = (sel) => (/article/.test(sel) ? arts : []);

    xs.location.pathname = '/home';
    check('不在书签页：DOM 一条不收', XT.scanDom() === 0);

    xs.location.pathname = '/i/bookmarks';
    const n = XT.scanDom();
    check('书签页 DOM 扫到 2 条', n === 2, n);
    const p1 = XT.pending.get('1900000000000000001') || {};
    check('DOM：id 取带 <time> 的链接', !!p1.id);
    check('DOM：标题压成一行', p1.title === '页面上 读到的推文', p1.title);
    check('DOM：作者', p1.author === 'DOM 用户 @dom_user', p1.author);
    check('DOM：链接', p1.url === 'https://x.com/dom_user/status/1900000000000000001', p1.url);
    check('DOM：封面取推文图片', /twimg\.com\/media\/DOM/.test(p1.cover || ''), p1.cover);
    const p2 = XT.pending.get('1900000000000000002') || {};
    check('DOM：视频取 poster', /amplify_video_thumb/.test(p2.cover || ''), p2.cover);
    check('DOM：无正文有兜底标题', p2.title === 'Vid 的推文', p2.title);
    check('重复扫描不重复计', XT.scanDom() === 0);

    /* DOM 先到、接口后到：用接口的全量字段补齐 */
    XT.add({ id: '1900000000000000001', platform: 'twitter', title: 't', text: 'x', createdAt: '2026-01-02T03:04:05.000Z', media: ['a', 'b'], duration: 12 });
    const merged = XT.pending.get('1900000000000000001');
    check('接口数据补上发推时间', merged.createdAt === '2026-01-02T03:04:05.000Z');
    check('接口数据补上多图', merged.media.length === 2, merged.media);
    check('先到的标题不被覆盖', merged.title === '页面上 读到的推文');
  }

  console.log('\n[38] 推特：主世界钩子只旁听书签接口');
  {
    const posted = [];
    const mkRes = (j) => ({ clone: () => ({ json: async () => j }) });
    const iw = {
      console,
      location: { href: 'https://x.com/i/bookmarks' },
      history: {},
      postMessage: (m) => posted.push(m),
      addEventListener: () => {},
      fetch: async () => mkRes({ data: { hello: 1 } }),
      XMLHttpRequest: function () {},
      JSON, String, Object,
    };
    iw.XMLHttpRequest.prototype.open = function () {};
    iw.XMLHttpRequest.prototype.send = function () {};
    iw.XMLHttpRequest.prototype.addEventListener = function (ev, fn) {
      this._onload = fn;
    };
    iw.window = iw;
    vm.createContext(iw);
    vm.runInContext(fs.readFileSync(path.join(BASE, 'browser-extension', 'inject.js'), 'utf8'), iw);

    await iw.fetch('https://x.com/i/api/graphql/XyZ/HomeTimeline?variables=x');
    await iw.fetch('https://x.com/i/api/graphql/XyZ/CreateBookmark');
    await iw.fetch('https://x.com/i/api/1.1/account/settings.json');
    await new Promise((r) => setImmediate(r));
    check('首页时间线 / 写操作 / 其他接口不转发', posted.length === 0, posted.length);

    await iw.fetch(X_API);
    await new Promise((r) => setImmediate(r));
    check('fetch：书签接口响应被转发', posted.length === 1 && posted[0].__sfbBridge === 1 && /Bookmarks/.test(posted[0].u), posted);

    /* X 实际走的是 XHR */
    const xhr = new iw.XMLHttpRequest();
    xhr.open('GET', 'https://x.com/i/api/graphql/XyZ/BookmarkFolderTimeline?variables=x');
    xhr.send();
    xhr.responseText = JSON.stringify(xPayload);
    xhr._onload();
    check('XHR：书签文件夹响应被转发', posted.length === 2 && !!posted[1].d.data.bookmark_timeline_v2, posted.length);

    const xhr2 = new iw.XMLHttpRequest();
    xhr2.open('GET', 'https://x.com/i/api/graphql/XyZ/TweetDetail?variables=x');
    xhr2.send();
    xhr2.responseText = '{}';
    xhr2._onload();
    check('XHR：推文详情不转发', posted.length === 2, posted.length);

    /* 文件夹元数据查询不转发 */
    await iw.fetch('https://x.com/i/api/graphql/XyZ/BookmarkFoldersSlice?variables=x');
    await new Promise((r) => setImmediate(r));
    check('书签文件夹元数据查询 BookmarkFoldersSlice 不转发', posted.length === 2, posted.length);

    /* 首页 /home 上任何接口（包括预取的书签接口）都不转发、不记 gql */
    iw.location.href = 'https://x.com/home';
    iw.location.pathname = '/home';
    await iw.fetch(X_API);
    await iw.fetch('https://x.com/i/api/graphql/XyZ/BookmarkFoldersSlice?variables=x');
    await new Promise((r) => setImmediate(r));
    check('首页 /home 不转发任何接口响应', posted.length === 2, posted.length);
  }

  console.log('\n[39] 推特：后台存档（导出用）');
  {
    const store = {};
    let listener = null;
    const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
    const chromeMock = {
      storage: {
        local: {
          get: async (q) => {
            const out = {};
            if (typeof q === 'string') q = [q];
            if (Array.isArray(q)) {
              for (const k of q) if (k in store) out[k] = clone(store[k]);
            } else {
              for (const k in q) out[k] = k in store ? clone(store[k]) : q[k];
            }
            return out;
          },
          set: async (o) => {
            for (const k in o) store[k] = clone(o[k]);
          },
          remove: async (k) => {
            for (const x of [].concat(k)) delete store[x];
          },
        },
      },
      action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {}, setTitle: async () => {} },
      runtime: { onMessage: { addListener: (fn) => (listener = fn) }, onInstalled: { addListener: () => {} } },
    };
    const bg = {
      console,
      chrome: chromeMock,
      /* Obsidian 没开：所有本机端口都连不上 */
      fetch: async () => {
        throw new Error('ECONNREFUSED');
      },
      Promise, Date, JSON, Map, Set, Array, Object, String, Number, Error,
    };
    vm.createContext(bg);
    vm.runInContext(fs.readFileSync(path.join(BASE, 'browser-extension', 'background.js'), 'utf8'), bg);
    const send = (msg) =>
      new Promise((resolve) => {
        if (listener(msg, {}, resolve) !== true) resolve(undefined);
      });

    const items = CT.parsePayload(X_API, xPayload).map((it) => Object.assign({ at: 1790000000000 }, it));
    const mixed = items.concat([{ id: '7300000000000000001', platform: 'douyin', title: '抖音', url: 'u' }]);
    const r = await send({ type: 'sfb-items', items: mixed });
    check('Obsidian 没开：ok 为 false', r && r.ok === false, r);
    check('但 stored 为 true（页面可以清队列）', r && r.stored === true, r);
    check('待发送队列里是全部 5 条', r && r.total === 5, r && r.total);

    const ex = await send({ type: 'sfb-x-export' });
    check('存档里只有推特的 4 条', ex.ok && ex.items.length === 4, ex.items && ex.items.length);
    check('存档顺序 = 书签顺序', ex.items[0].id === '1800000000000000001' && ex.items[3].id === '1800000000000000005', ex.items.map((i) => i.id));
    check('存档带全文 / 链接 / 多图', ex.items[0].text.indexOf('example.com/palette') > 0 && ex.items[0].url.indexOf('/wang_design/status/') > 0 && ex.items[0].media.length === 2);
    check('存档记下收录时间', ex.items[0].savedAt === 1790000000000, ex.items[0].savedAt);

    /* 同一条再来一次（比如 DOM 兜底只有残缺字段）：不重复、不丢已有字段 */
    await send({ type: 'sfb-items', items: [{ id: '1800000000000000001', platform: 'twitter', title: 't', url: '', media: [] }] });
    /* 之前缺字段的，后来的补上 */
    await send({ type: 'sfb-items', items: [{ id: '1900000000000000009', platform: 'twitter', title: 'dom', text: 'dom', url: 'https://x.com/i/status/1900000000000000009' }] });
    await send({ type: 'sfb-items', items: [{ id: '1900000000000000009', platform: 'twitter', title: 'dom', text: 'full', createdAt: '2026-01-01T00:00:00.000Z', media: ['m1'] }] });
    const ex2 = await send({ type: 'sfb-x-export' });
    check('重复条目不重复存', ex2.items.length === 5, ex2.items.length);
    check('残缺数据不覆盖已有字段', ex2.items[0].media.length === 2 && ex2.items[0].url.indexOf('wang_design') > 0);
    check('后到的字段能补上', ex2.items[4].createdAt === '2026-01-01T00:00:00.000Z' && ex2.items[4].media.length === 1 && ex2.items[4].text === 'dom', ex2.items[4]);

    const st = await send({ type: 'sfb-status' });
    check('状态里带存档条数', st && st.xCount === 5 && st.connected === false, st);

    /* ---- 下载原图 ---- */
    const o1 = bg.xOrigUrl('https://pbs.twimg.com/media/AAA.jpg');
    check('原图地址：.jpg 结尾的换成 name=orig', o1 && o1.url === 'https://pbs.twimg.com/media/AAA?format=jpg&name=orig', o1);
    const o2 = bg.xOrigUrl('https://pbs.twimg.com/media/Gx-_9?format=png&name=small');
    check('原图地址：带参数的保留格式、换掉尺寸', o2 && o2.url === 'https://pbs.twimg.com/media/Gx-_9?format=png&name=orig' && o2.ext === 'png', o2);
    check('视频缩略图不算原图', bg.xOrigUrl('https://pbs.twimg.com/ext_tw_video_thumb/1/pu/img/v.jpg') === null);
    check('别的域名不下载', bg.xOrigUrl('https://evil.example/media/AAA.jpg') === null);

    const noPerm = await send({ type: 'sfb-x-download' });
    check('没有下载权限时给出明确报错', noPerm.ok === false && /重新加载/.test(noPerm.error), noPerm);

    const dl = [];
    bg.setTimeout = (fn) => {
      fn();
      return 0;
    };
    chromeMock.downloads = {
      download: async (o) => {
        dl.push(o);
        return dl.length;
      },
    };
    const waitDl = async () => {
      for (let i = 0; i < 200; i++) {
        await new Promise((r) => setImmediate(r));
        if (!(await send({ type: 'sfb-status' })).xDl.running) return;
      }
    };
    const d1 = await send({ type: 'sfb-x-download' });
    await waitDl();
    check('只下图片推文的 2 张图（视频缩略图、非推特地址跳过）', d1.ok && d1.total === 2 && dl.length === 2, [d1, dl.length]);
    check('下载的是原图地址', dl[0] && dl[0].url === 'https://pbs.twimg.com/media/AAA?format=jpg&name=orig', dl[0]);
    check('文件名 = 用户名-推文id-序号', dl[1] && dl[1].filename === 'twitter-bookmarks/wang_design-1800000000000000001-2.jpg', dl[1]);
    check('不弹另存为对话框', dl[0] && dl[0].saveAs === false);
    const d2 = await send({ type: 'sfb-x-download' });
    check('下过的不重复下', d2.ok && d2.total === 0 && dl.length === 2, d2);

    await send({ type: 'sfb-clear' });
    check('清空待发送不影响存档', (await send({ type: 'sfb-x-export' })).items.length === 5);
    await send({ type: 'sfb-x-clear' });
    check('清空存档', (await send({ type: 'sfb-x-export' })).items.length === 0);
    check('清空存档时一并清掉「已下载」记录', store.sfbXDone === undefined, store.sfbXDone);
  }

  console.log('\n[40] 推特：Obsidian 插件端');
  {
    const card = {
      platform: 'twitter',
      id: '1800000000000000001',
      title: '这套配色 & 排版太好了',
      author: '设计师小王 @wang_design',
      url: 'https://x.com/wang_design/status/1800000000000000001',
      duration: 0,
    };
    const text = T.buildCardText(card, { name: '设计', color: '4' });
    check('卡片平台标签是「推特」', text.indexOf('设计师小王 @wang_design · 推特') >= 0, text);
    check('卡片入口是「打开原帖」', text.indexOf('[▶ 打开原帖](https://x.com/wang_design/status/1800000000000000001)') >= 0, text);
    check('推特卡不带小红书搜索链接', text.indexOf('xiaohongshu') < 0);
    check('推特卡被认作本项目卡片', T.isCardText(text) === true);
    check('旧域名 twitter.com 的链接也认', T.isCardText('随便写的 [原帖](https://twitter.com/a/status/12345678)') === true);

    const ids = T.extractIdsFromCanvas({
      nodes: [
        { type: 'text', text },
        { type: 'file', file: 'video-covers/twitter-1800000000000000002.jpg' },
        { type: 'text', text: '[▶ 打开原帖](https://twitter.com/i/status/1800000000000000003)' },
        { type: 'text', text: '[▶ 打开原视频](https://www.douyin.com/video/7300000000000000001)' },
      ],
    });
    check('从白板认出 3 条推特（正文链接 / 封面文件名 / 旧域名）', ids.twitter.length === 3, ids.twitter);
    check('其他平台不受影响', ids.douyin.length === 1 && ids.xhs.length === 0, ids);

    /* 老用户的配置里没有 twitter 这一桶，升级后要自动补上，否则去重记录写不进去 */
    const pOld = new P(mockApp, { id: 'sfb' });
    pOld._data = { synced: { douyin: ['1'], bilibili: [], xhs: [] } };
    await pOld.loadSettings();
    pOld.queue = new Map();
    check('旧配置自动补上 twitter 去重桶', Array.isArray(pOld.settings.synced.twitter) && pOld.settings.synced.douyin[0] === '1', pOld.settings.synced);

    const res = await pOld.ingest([Object.assign({}, card, { cover: '' })]);
    check('推特条目进队列', res.accepted === 1 && pOld.queue.has('twitter:1800000000000000001'), res);
    pOld.markSynced([card]);
    pOld.queue.clear();
    await pOld.ingest([card]);
    check('写过白板的推特不再重复进队列', pOld.queue.size === 0, pOld.queue.size);
  }

  console.log('\n[41] 自动滚动');
  {
    let onMsg = null;
    let scrolls = 0;
    const scroller = {
      scrollHeight: 2000,
      scrollTop: 0,
      clientHeight: 800,
      scrollBy(o) {
        scrolls++;
        this.scrollTop = Math.max(0, Math.min(this.scrollTop + o.top, this.scrollHeight - 800));
      },
      scrollTo(o) {
        scrolls++;
        this.scrollTop = o.top;
      },
    };
    const as = {
      console,
      setTimeout: () => 0,
      clearTimeout: () => {},
      setInterval: () => 0,
      clearInterval: () => {},
      MutationObserver: class {
        observe() {}
      },
      location: { hostname: 'x.com', pathname: '/home' },
      innerHeight: 800,
      chrome: { runtime: { sendMessage() {}, lastError: null, onMessage: { addListener: (fn) => (onMsg = fn) } } },
      document: { body: null, scrollingElement: scroller, querySelectorAll: () => [], addEventListener: () => {} },
      JSON, Object, Array, String, Number, Math, Date, RegExp, Map, Set, Promise, Error, isNaN,
    };
    as.window = as;
    as.addEventListener = () => {};
    vm.createContext(as);
    vm.runInContext(contentSrc, as);
    const AT = as.__sfbTest;
    const ask = (cmd, sec) => {
      let r;
      onMsg({ type: 'sfb-auto', cmd, sec }, {}, (x) => (r = x));
      return r;
    };

    check('注册了弹窗消息监听', typeof onMsg === 'function');
    check('默认不滚动', ask('status').running === false && scrolls === 0);

    let st = ask('start', 8);
    check('不在列表页：拒绝开始', st.running === false && st.reason === 'notpage' && st.pageOk === false, st);

    as.location.pathname = '/i/bookmarks';
    st = ask('start', 1);
    check('书签页可以开始', st.running === true && st.pageOk === true, st);
    check('间隔下限 3 秒，不让刷太快', st.sec === 3, st.sec);
    check('间隔上限 300 秒', (ask('start', 99999).sec === 300));
    check('间隔乱填回落到默认 8 秒', ask('start', 'abc').sec === 8);

    /* 推特：直接滚到列表底部，不再一屏一屏地滚 */
    const BM = 'https://x.com/i/api/graphql/XyZ/Bookmarks?variables=';
    const urlAt = (cur) => BM + encodeURIComponent(JSON.stringify(cur ? { count: 20, cursor: cur } : { count: 20 }));
    const withBottom = (cur) => {
      const d = JSON.parse(JSON.stringify(xPayload));
      d.data.__cursor = { entries: [{ content: { cursorType: 'Bottom', value: cur } }] };
      return d;
    };
    const ids = (a, b) => Array.from({ length: b - a }, (_, i) => ({ id: String(9000 + a + i) }));
    const page = (url, d, items) => AT.onXPage(url, d, items);

    AT.autoStep();
    check('一步直接滚到列表底部', scroller.scrollTop === 2000 && scrolls === 1, scroller.scrollTop);
    check('计数：已滚 1 次', ask('status').rounds === 1);
    check('滚完进入等待接口', AT.auto.mode === 'wait');

    AT.autoStep();
    AT.autoStep();
    check('接口没返回前不再滚', scrolls === 1 && AT.auto.mode === 'wait');

    page(urlAt(''), withBottom('C1'), ids(0, 20));
    AT.autoStep();
    check('接口返回一页后回到滚动（先睡用户设的秒数）', AT.auto.mode === 'scroll' && scrolls === 1);
    scroller.scrollHeight = 5000;
    AT.autoStep();
    check('再滚到新的底部', scroller.scrollTop === 5000 && scrolls === 2, scroller.scrollTop);
    check('第一次全是新书签', ask('status').fresh === 20);

    /* 等了 15 秒还没新的一页：上下晃一下 */
    AT.auto.waitSince = Date.now() - 16000;
    AT.autoStep();
    check('等 15 秒没新页：往上晃一下再滚回底', AT.auto.nudges === 1 && scrolls === 3 && ask('status').running === true);

    /* 页面滚动、页面高度都不再决定到底；只有接口返回空页才算 */
    page(urlAt('C1'), withBottom('C2'), ids(20, 40));
    AT.autoStep();
    AT.autoStep();
    page(urlAt('C2'), { data: { bookmark_timeline_v2: { timeline: { instructions: [] } } } }, []);
    st = ask('status');
    check('接口返回 0 条推文 → 真到底，原因 = end', st.running === false && st.reason === 'end', st);
    check('到底后记下存档已完整', st.complete === true && st.fresh === 40, st);
    const before = scrolls;
    AT.autoStep();
    check('停止后不再滚动', scrolls === before);

    ask('start', 5);
    AT.auto.mode = 'wait';
    AT.auto.waitSeq = AT.xPage.seq;
    page(urlAt('C3'), withBottom('C3'), ids(40, 44));
    check('返回的下一页游标和请求的相同 → 也算到底', ask('status').reason === 'end');

    /* 等了 2 分钟都没新页 → 停下，但不说「到底」 */
    ask('start', 5);
    AT.autoStep();
    AT.auto.waitSince = Date.now() - 121000;
    AT.autoStep();
    check('2 分钟等不到下一页 → stalled，不当成到底', ask('status').reason === 'stalled');
    ask('start', 5);
    page(urlAt('C9'), { errors: [{ message: 'Rate limit' }] }, []);
    AT.autoStep();
    AT.auto.waitSince = Date.now() - 121000;
    AT.autoStep();
    check('接口报错 / 限流 → limited，不算到底', ask('status').reason === 'limited');

    /* 增量：从顶部再滚一次，新书签在前，连续 2 页全是旧的 → 接上进度 */
    ask('start', 5);
    AT.xPage.fresh = 0;
    AT.xPage.caught = false;
    AT.xPage.oldStreak = 0;
    page(urlAt(''), withBottom('D1'), ids(100, 103).concat(ids(0, 17)));
    check('混着新书签的一页不算接上', ask('status').running === true && AT.xPage.oldStreak === 0);
    page(urlAt('D1'), withBottom('D2'), ids(17, 37));
    check('只 1 页全是旧的还继续', ask('status').running === true);
    page(urlAt('D2'), withBottom('D3'), ids(37, 44));
    st = ask('status');
    check('连续 2 页全是旧的 → 已接上进度，自动停 caught', st.running === false && st.reason === 'caught', st);
    check('本次新增 = 3', st.fresh === 3, st.fresh);

    /* 关掉增量模式：接上了也继续往下 */
    onMsg({ type: 'sfb-auto', cmd: 'start', sec: 5, incr: false }, {}, () => {});
    AT.xPage.caught = false;
    AT.xPage.oldStreak = 0;
    page(urlAt('E1'), withBottom('E2'), ids(0, 20));
    page(urlAt('E2'), withBottom('E3'), ids(20, 40));
    check('关掉增量模式时接上进度也不停', ask('status').running === true);
    ask('stop');

    /* 书签页收到不含时间线结构的元数据接口（如 BookmarkFoldersSlice）不当成到底 */
    const seqBeforeMeta = AT.xPage.seq;
    AT.xPage.empty = false;
    page('https://x.com/i/api/graphql/XyZ/BookmarkFoldersSlice?variables=x', { data: { bookmark_folders_slice: { items: [] } } }, []);
    page(urlAt('M1'), { data: { bookmark_folders_slice: { items: [] } } }, []);
    check('不含时间线结构的元数据响应不误判为书签滚完', AT.xPage.empty === false && AT.xPage.seq === seqBeforeMeta + 1, AT.xPage);

    /* 切回首页 /home：onXPage 直接忽略，不弹提示不改状态 */
    as.location.pathname = '/home';
    const seqBeforeHome = AT.xPage.seq;
    page(urlAt('H1'), { data: { bookmark_timeline_v2: { timeline: { instructions: [] } } } }, []);
    check('首页 /home 不触发书签页进度判定与弹窗', AT.xPage.seq === seqBeforeHome && AT.xPage.empty === false, AT.xPage);
    as.location.pathname = '/i/bookmarks';

    ask('start', 5);
    AT.setPaused(true);
    AT.autoStep();
    check('暂停收集时自动滚动跟着停', ask('status').running === false && ask('status').reason === 'paused');
    check('暂停状态下不能开始', ask('start', 5).running === false);
    AT.setPaused(false);

    ask('start', 5);
    as.location.pathname = '/home';
    AT.autoStep();
    check('离开书签页自动停止', ask('status').running === false && ask('status').reason === 'left');

    as.location.pathname = '/i/bookmarks';
    ask('start', 5);
    st = ask('stop');
    check('手动停止', st.running === false && st.reason === 'user', st);

    /* 2026 年 X 把书签并进了「历史」页 */
    as.location.pathname = '/i/history';
    check('历史页允许自动滚动', ask('start', 5).running === true);
    ask('stop');
    check('历史页不开 DOM 兜底（免得把点赞当书签）', AT.PAGE_OK.twitter() === false && AT.scanDom() === 0);
    as.location.pathname = '/i/history/bookmarks';
    check('历史页的书签标签开 DOM 兜底', AT.PAGE_OK.twitter() === true);
    const hist = AT.parsePayload('https://x.com/i/api/graphql/XyZ/HistoryBookmarksTimeline?variables=x', xPayload);
    check('带前缀的书签查询名也能解析', hist.length === 4, hist.length);
    check('删书签的写操作仍不解析', AT.parsePayload('https://x.com/i/api/graphql/XyZ/DeleteBookmark', xPayload).length === 0);
  }

  console.log('\n[42] 连续采集时写入不被饿死');
  {
    const p = new P(mockApp, { id: 'sfb' });
    await p.loadSettings();
    p.queue = new Map();
    p.writeChain = Promise.resolve();
    p.scheduleWrite();
    const t1 = p.writeTimer;
    p.scheduleWrite();
    check('已排好的写入不会被后来的采集往后推', !!t1 && p.writeTimer === t1);
    clearTimeout(p.writeTimer);
  }

  console.log('\n[43] 钩子：内容脚本就绪前的响应不丢');
  {
    const posted = [];
    let onMsg = null;
    const iw = {
      console,
      location: { href: 'https://x.com/i/bookmarks', hostname: 'x.com' },
      history: {},
      postMessage: (m) => posted.push(m),
      addEventListener: (ev, fn) => {
        if (ev === 'message') onMsg = fn;
      },
      fetch: async () => ({ clone: () => ({ json: async () => ({ data: 1 }) }) }),
      XMLHttpRequest: function () {},
      JSON, String, Object,
    };
    iw.XMLHttpRequest.prototype.open = function () {};
    iw.XMLHttpRequest.prototype.send = function () {};
    iw.XMLHttpRequest.prototype.addEventListener = function (ev, fn) {
      this._onload = fn;
    };
    iw.window = iw;
    vm.createContext(iw);
    vm.runInContext(fs.readFileSync(path.join(BASE, 'browser-extension', 'inject.js'), 'utf8'), iw);

    await iw.fetch(X_API);
    await new Promise((r) => setImmediate(r));
    const before = posted.length;
    onMsg({ source: vm.runInContext('window', iw), data: { __sfbReady: 1 } });
    check('就绪后补发缓存的早期响应', before === 2 && posted.length === 4 && !!posted[3].d, [before, posted.length]);
    onMsg({ source: vm.runInContext('window', iw), data: { __sfbReady: 1 } });
    check('只补发一次', posted.length === 4, posted.length);

    const xhr = new iw.XMLHttpRequest();
    xhr.open('GET', X_API);
    xhr.send();
    xhr.responseType = 'json';
    xhr.response = xPayload;
    xhr._onload();
    check('XHR responseType=json 的响应也能转发', posted[posted.length - 1].d === xPayload, posted.length);
  }

  console.log('\n[44] AI 整理');
  {
    const mkText = (title, handle, id) => `**${title}**\n\n${handle} @${handle} · 推特\n\n[▶ 打开原帖](https://x.com/${handle}/status/${id})`;
    const units = [
      { title: '开源下载器', text: mkText('开源下载器', 'a', '11111') },
      { title: '早睡的好处', text: mkText('早睡的好处', 'b', '22222') },
      { title: '说不清的东西', text: mkText('说不清的东西', 'c', '33333') },
    ];
    const prompts = [];
    const fake = async (sys, user) => {
      prompts.push(user);
      if (user.indexOf('"categories"') >= 0) return '好的：{"categories":["工具","生活/日常","工具"]}';
      return '```json\n{"assign":{"0":"工具","1":"生活 日常","2":"不存在的类","9":"工具"}}\n```';
    };
    const r = await T.aiClassify({ aiCategories: '', aiGroups: [] }, units, fake);
    check('AI 定的分类去重、去掉路径字符', r.categories.length === 2 && r.categories[1] === '生活 日常', r.categories);
    check('按 AI 的结果归类；不认识的类和越界序号落到「其他」', r.assign.join('|') === '工具|生活 日常|其他', r.assign);
    check('只发标题和作者，不发链接', prompts.every((p) => p.indexOf('x.com') < 0) && prompts[1].indexOf('开源下载器') > 0);
    check('一次定分类 + 一批归类 = 2 次请求', prompts.length === 2, prompts.length);

    prompts.length = 0;
    const r2 = await T.aiClassify({ aiCategories: '甲，乙', aiGroups: [], aiAllowNewCategories: false }, units, async (s, u) => (prompts.push(u), '乱码'));
    check('填了已有分类组就不再让 AI 定分类（单批失败自动重试 1 次）', prompts.length === 2 && prompts.every((x) => x.indexOf('"categories"') < 0) && r2.categories.join() === '甲,乙', prompts.length);
    check('返回解析不了时计入失败、归「其他」', r2.failed === 3 && r2.assign.every((x) => x === '其他') && r2.failedIndices.length === 3, r2);

    let threw = false;
    try {
      await T.aiClassify({ aiCategories: '甲' }, units, async () => {
        throw new Error('HTTP 401');
      });
    } catch (e) {
      threw = true;
    }
    check('接口报错直接抛出，不带着半截结果去动白板', threw);

    /* --- 按 AI 的结果重排白板 + 移封面 --- */
    const state = { json: '' };
    const renames = [];
    const nodes = [
      { id: 'i1', type: 'file', file: 'video-covers/twitter-11111.jpg', x: 0, y: 0, width: 340, height: 200 },
      { id: 't1', type: 'text', text: units[0].text, x: 0, y: 210, width: 340, height: 176 },
      { id: 't2', type: 'text', text: units[1].text, x: 500, y: 0, width: 340, height: 176 },
      /* AI 分类期间新写进来的卡：plan 里没有它 */
      { id: 't3', type: 'text', text: units[2].text, x: 1000, y: 0, width: 340, height: 176 },
      { id: 'u1', type: 'text', text: '我自己写的笔记', x: 1500, y: 0, width: 300, height: 100 },
      { id: 'mine', type: 'file', file: 'attachments/my.png', x: 1900, y: 0, width: 300, height: 100 },
      { id: 'old', type: 'group', label: '旧AI框', x: -500, y: -500, width: 100, height: 100 },
    ];
    state.json = JSON.stringify({ nodes, edges: [] });
    const app = {
      vault: {
        getAbstractFileByPath: (p) => ({ path: p, extension: 'canvas' }),
        read: async () => state.json,
        modify: async (f, s2) => {
          state.json = s2;
        },
        rename: async (f, to) => {
          renames.push([f.path, to]);
        },
        adapter: { exists: async () => false, remove: async () => {}, write: async () => {} },
        createFolder: async () => {},
        createBinary: async () => {},
        getFiles: () => [],
      },
      workspace: { getLeavesOfType: () => [], getActiveFile: () => null },
    };
    const p = new P(app, { id: 'sfb' });
    await p.loadSettings();
    const res = await T.organizeCanvas(app, 'x.canvas', p.settings, {
      categories: [{ name: '工具', color: '1' }, { name: '其他', color: '5' }],
      assign: new Map([['t1', '工具'], ['t2', '其他']]),
      remove: ['旧AI框'],
      moveCovers: true,
    });
    const out = JSON.parse(state.json).nodes;
    const byId = (id) => out.find((n) => n.id === id);
    check('两张卡进了两个分组框', res.cards === 2 && res.groups === 2, res);
    check('封面移进分类文件夹，白板里的路径同步改', res.covers === 1 && byId('i1').file === 'video-covers/工具/twitter-11111.jpg' && renames.length === 1, [res.covers, byId('i1').file]);
    check('封面和文字一起搬、相对位置不变', byId('t1').y - byId('i1').y === 210 && byId('t1').x === byId('i1').x);
    check('卡片落在自己的分组框里', (() => {
      const g = out.find((n) => n.type === 'group' && n.label === '工具');
      const t = byId('t1');
      return !!g && t.x >= g.x && t.y + t.height <= g.y + g.height;
    })());
    check('plan 里没有的新卡原地不动', byId('t3').x === 1000 && byId('t3').y === 0);
    check('用户自己的笔记和图片不动', byId('u1').x === 1500 && byId('mine').file === 'attachments/my.png');
    check('上一次 AI 建的旧框被拆掉', !byId('old'));
    check('整理后的封面文件名仍能认出 id（去重不受影响）', T.extractIdsFromCanvas({ nodes: out }).twitter.indexOf('11111') >= 0);

    /* --- 图文配对与排版：实测两千多张卡片时出过「只剩图片没有文字」 --- */
    {
      const link = (id) => `**推文${id}**\n\n作者 · 推特\n[▶ 打开原帖](https://x.com/a/status/${id})`;
      const st2 = { json: '' };
      const ns = [
        /* 封面比文字卡窄：以前因为宽度对不上而配不上 */
        { id: 'ia', type: 'file', file: 'video-covers/twitter-70001.jpg', x: 0, y: 0, width: 250, height: 180 },
        { id: 'ta', type: 'text', text: link('70001'), x: 0, y: 190, width: 340, height: 176 },
        /* 封面和文字被拖开了很远：按 id 认回来 */
        { id: 'ib', type: 'file', file: 'video-covers/twitter-70002.jpg', x: 9000, y: -3000, width: 220, height: 120 },
        { id: 'tb', type: 'text', text: link('70002'), x: 600, y: 0, width: 220, height: 176 },
        /* 紧挨着 tc 上方的其实是 70002 的另一份封面，不能被 tc 抢走 */
        { id: 'tc', type: 'text', text: link('70003'), x: 1200, y: 400, width: 220, height: 176 },
        { id: 'td', type: 'text', text: link('70004'), x: 1800, y: 0, width: 440, height: 176 },
        { id: 'te', type: 'text', text: link('70005'), x: 2400, y: 0, width: 220, height: 176 },
        { id: 'emptyOld', type: 'group', label: '以前的空框', x: -3000, y: -3000, width: 500, height: 500 },
        { id: 'keepG', type: 'group', label: '我的框', x: 20000, y: 20000, width: 600, height: 400 },
        { id: 'note', type: 'text', text: '框里的笔记', x: 20050, y: 20050, width: 200, height: 100 },
      ];
      st2.json = JSON.stringify({ nodes: ns, edges: [] });
      const us = T.collectUnits(JSON.parse(st2.json).nodes);
      const uOf = (id) => us.find((u) => u.nodes[u.nodes.length - 1].id === id);
      check('窄封面也能和下面的文字卡配上', uOf('ta').nodes.length === 2 && uOf('ta').nodes[0].id === 'ia');
      check('拖开的封面按 id 配回文字卡', uOf('tb').nodes.length === 2 && uOf('tb').nodes[0].id === 'ib');

      const app2 = {
        vault: Object.assign({}, app.vault, {
          read: async () => st2.json,
          modify: async (f, s2) => {
            st2.json = s2;
          },
        }),
        workspace: app.workspace,
      };
      const r2 = await T.organizeCanvas(app2, 'x.canvas', p.settings, {
        categories: [{ name: '甲', color: '1' }, { name: '乙', color: '2' }],
        assign: new Map([['ta', '甲'], ['tb', '甲'], ['tc', '甲'], ['td', '乙'], ['te', '乙']]),
        remove: [],
        moveCovers: false,
      });
      const o2 = JSON.parse(st2.json).nodes;
      const n2 = (id) => o2.find((n) => n.id === id);
      const g2 = (label) => o2.find((n) => n.type === 'group' && n.label === label);
      const inside = (n, g) => n.x >= g.x && n.y >= g.y && n.x + n.width <= g.x + g.width && n.y + n.height <= g.y + g.height;
      check('五张卡两个分组', r2.cards === 5 && r2.groups === 2, r2);
      check('拖开的封面重新叠回文字正上方', n2('ib').x === n2('tb').x && n2('tb').y === n2('ib').y + n2('ib').height + 10, [n2('ib'), n2('tb')]);
      check('所有卡片节点都在自己的分组框里（含比设置宽的卡）',
        ['ia', 'ta', 'ib', 'tb', 'tc'].every((id) => inside(n2(id), g2('甲'))) && ['td', 'te'].every((id) => inside(n2(id), g2('乙'))));
      check('同组卡片互不重叠', (() => {
        const cs = ['ia', 'ta', 'ib', 'tb', 'tc', 'td', 'te'].map(n2);
        for (let i = 0; i < cs.length; i++)
          for (let j = i + 1; j < cs.length; j++) {
            const a = cs[i];
            const b = cs[j];
            if (a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y) return false;
          }
        return true;
      })());
      check('分组并排铺开，不是一列到底', g2('甲').y === g2('乙').y && g2('乙').x >= g2('甲').x + g2('甲').width);
      check('新分组落在原来内容所在的位置，不往下掉', g2('甲').y < 1000, g2('甲').y);
      check('搬空的旧框被清掉，用户有内容的框保留', !n2('emptyOld') && !!n2('keepG') && n2('note').x === 20050);
    }

    /* --- 插件入口（同画板分组框模式） --- */
    p.settings.aiSplit = false;
    const noKey = await p.aiOrganize('x.canvas');
    check('没填 API Key 时给出明确提示、不动白板', noKey.ok === false && /API Key/.test(noKey.message), noKey);

    p.settings.aiApiKey = 'k';
    p.settings.aiCategories = '工具';
    p.settings.aiAllowNewCategories = false;
    p.writeChain = Promise.resolve();
    p.aiCallOverride = async () => '{"assign":{"0":"工具","1":"工具","2":"工具"}}';
    const done = await p.aiOrganize('x.canvas');
    check('整套流程跑通', done.ok === true && /3 张卡片/.test(done.message), done);
    check('记下这次建的框名，下次先拆再排', p.settings.aiGroups.join() === '工具', p.settings.aiGroups);
    check('重复整理不叠出重复的框', JSON.parse(state.json).nodes.filter((n) => n.type === 'group').length === 1);

    /* --- 每个分类单独一块白板 --- */
    {
      const link = (id, title) => `**${title}**\n\n作者 · 推特\n[▶ 打开原帖](https://x.com/a/status/${id})`;
      const files = new Map();
      const renamed = [];
      const vault = {
        getAbstractFileByPath: (pp) => (files.has(pp) || /\.(jpg|png)$/.test(pp) ? { path: pp } : null),
        read: async (f) => files.get(f.path),
        modify: async (f, s2) => {
          files.set(f.path, s2);
        },
        create: async (pp, s2) => {
          files.set(pp, s2);
        },
        rename: async (f, to) => {
          renamed.push([f.path, to]);
        },
        getFiles: () => Array.from(files.keys()).map((pp) => ({ path: pp, extension: pp.split('.').pop() })),
        adapter: { exists: async () => false, remove: async () => {}, write: async () => {}, append: async () => {} },
        createFolder: async () => {},
        createBinary: async () => {},
      };
      const appS = { vault, workspace: { getLeavesOfType: () => [], getActiveFile: () => null } };
      const pS = new P(appS, { id: 'sfb' });
      await pS.loadSettings();
      pS.settings.targetCanvas = 'fav.canvas';
      pS.settings.aiApiKey = 'k';
      pS.settings.aiSplit = true;
      pS.settings.aiGroups = ['工具'];
      pS.writeChain = Promise.resolve();
      const main = (ns) => files.set('fav.canvas', JSON.stringify({ nodes: ns, edges: [] }));
      const nodesOf = (pp) => JSON.parse(files.get(pp)).nodes;

      main([
        { id: 'g', type: 'group', label: '工具', x: -50, y: -100, width: 700, height: 600 },
        { id: 'i1', type: 'file', file: 'video-covers/twitter-80001.jpg', x: 0, y: 0, width: 220, height: 120 },
        { id: 't1', type: 'text', text: link('80001', '开源工具'), x: 0, y: 130, width: 220, height: 176 },
        { id: 't2', type: 'text', text: link('80002', '炒股心得'), x: 2000, y: 0, width: 220, height: 176 },
        { id: 't3', type: 'text', text: link('80003', '基金定投'), x: 2400, y: 0, width: 220, height: 176 },
        { id: 'u1', type: 'text', text: '我自己的笔记', x: 5000, y: 0, width: 200, height: 100 },
        { id: 'ug', type: 'group', label: '我的空框', x: 6000, y: 0, width: 300, height: 300 },
      ]);
      const asks = [];
      pS.aiCallOverride = async (sys, user) => {
        asks.push(user);
        return '{"assign":{"0":"理财","1":"理财"}}';
      };
      const r1 = await pS.aiOrganize();
      check('分类白板：整套流程跑通', r1.ok === true && /3 张卡片/.test(r1.message) && /2 块/.test(r1.message), r1);
      check('已在分组框里的卡片直接沿用分类，只把剩下的发给 AI', asks.length === 1 && !/开源工具/.test(asks[0]) && /炒股心得/.test(asks[0]), asks);
      check('已有分类不合适时 AI 可以新建分类', /新建分类：.*理财/.test(r1.message) && files.has('fav-分类/理财.canvas'), r1.message);
      check('每个分类一块白板，卡片（含封面）都搬进去了',
        nodesOf('fav-分类/工具.canvas').map((n) => n.id).sort().join() === 'i1,t1' && nodesOf('fav-分类/理财.canvas').map((n) => n.id).sort().join() === 't2,t3');
      check('封面跟着移进分类文件夹', renamed.length === 1 && nodesOf('fav-分类/工具.canvas').find((n) => n.id === 'i1').file === 'video-covers/工具/twitter-80001.jpg', renamed);
      const m1 = nodesOf('fav.canvas');
      check('默认白板上卡片已拿走、搬空的框拆掉、用户自己的东西不动',
        !m1.some((n) => ['i1', 't1', 't2', 't3', 'g'].indexOf(n.id) >= 0) && !!m1.find((n) => n.id === 'u1') && !!m1.find((n) => n.id === 'ug'), m1.map((n) => n.id));
      const idx = m1.find((n) => n.id === 'sfb-ai-index');
      check('默认白板留一张目录卡，链到各分类白板', !!idx && /\[\[fav-分类\/工具\.canvas\|工具\]\]/.test(idx.text) && /理财/.test(idx.text), idx);
      check('去重记录仍能从分类白板里认出来', T.extractIdsFromCanvas({ nodes: nodesOf('fav-分类/理财.canvas') }).twitter.length === 2);

      /* 第二轮：新收的卡片进默认白板，再整理 → 归进已有的分类白板 / 新建一块 */
      main(nodesOf('fav.canvas').concat([
        { id: 't4', type: 'text', text: link('80004', '指数基金'), x: 0, y: 0, width: 220, height: 176 },
        { id: 't5', type: 'text', text: link('80005', '健身计划'), x: 400, y: 0, width: 220, height: 176 },
        /* 同一条推文又收了一次：分类白板里已经有了 */
        { id: 't6', type: 'text', text: link('80002', '炒股心得'), x: 800, y: 0, width: 220, height: 176 },
      ]));
      asks.length = 0;
      pS.aiCallOverride = async (sys, user) => {
        asks.push(user);
        return '{"assign":{"0":"理财","1":"健身","2":"理财"}}';
      };
      const r2 = await pS.aiOrganize();
      check('第二轮把已有的分类白板告诉 AI', /已有分类组：.*工具/.test(asks[0]) && /理财/.test(asks[0]) && asks.length === 1, asks[0]);
      const fin = nodesOf('fav-分类/理财.canvas');
      check('新卡片接进已有的分类白板，原有卡片位置不变', fin.map((n) => n.id).sort().join() === 't2,t3,t4' && fin.find((n) => n.id === 't4').y > fin.find((n) => n.id === 't2').y, fin);
      check('重复的推文不在分类白板里放第二份，默认白板上也清掉', /1 张在分类白板里已经有了/.test(r2.message) && !nodesOf('fav.canvas').some((n) => n.id === 't6'), r2.message);
      check('没有合适的已有分类时新建一块白板', files.has('fav-分类/健身.canvas') && /新建分类：健身/.test(r2.message), r2.message);
      check('目录卡跟着更新、只有一张', nodesOf('fav.canvas').filter((n) => n.id === 'sfb-ai-index').length === 1 && /健身/.test(nodesOf('fav.canvas').find((n) => n.id === 'sfb-ai-index').text));
      check('记下全部分类名并同步写回已有分类组',
        pS.settings.aiGroups.slice().sort().join() === ['健身', '工具', '理财'].sort().join() &&
        T.parseCategoryList(pS.settings.aiCategories).sort().join() === ['健身', '工具', '理财'].sort().join(),
        [pS.settings.aiGroups, pS.settings.aiCategories]);

      /* 分类白板写不进去时，卡片必须留在默认白板上 */
      main(nodesOf('fav.canvas').concat([{ id: 't7', type: 'text', text: link('80007', '跑步'), x: 0, y: 0, width: 220, height: 176 }]));
      pS.aiCallOverride = async () => '{"assign":{"0":"健身"}}';
      const realModify = vault.modify;
      vault.modify = async (f, s2) => {
        if (/健身/.test(f.path)) throw new Error('disk full');
        return realModify(f, s2);
      };
      const r3 = await pS.aiOrganize();
      vault.modify = realModify;
      check('分类白板写失败：卡片留在默认白板、如实报告', r3.ok === false && /健身/.test(r3.message) && nodesOf('fav.canvas').some((n) => n.id === 't7'), r3);
    }

    /* =========================================================
     * [45] OpenAI 兼容接口、已有分类组读写、封面移动回滚与标签透传
     * ========================================================= */
    console.log('\n[45] OpenAI 兼容接口 + 已有分类组读写 + 封面回滚与标签');
    {
      /* 1) OpenAI / Anthropic 端点拼接 */
      check('OpenAI 地址自动补 /v1/chat/completions',
        T.resolveAiEndpoint('openai', 'https://api.openai.com') === 'https://api.openai.com/v1/chat/completions');
      check('OpenAI 带 /v1 时不重复拼 v1',
        T.resolveAiEndpoint('openai', 'https://api.deepseek.com/v1/') === 'https://api.deepseek.com/v1/chat/completions');
      check('OpenAI 带 /v4（如智谱）正确拼接',
        T.resolveAiEndpoint('openai', 'https://open.bigmodel.cn/api/paas/v4') === 'https://open.bigmodel.cn/api/paas/v4/chat/completions');
      check('OpenAI 完整地址原样保留',
        T.resolveAiEndpoint('openai', 'https://proxy.example.com/custom/chat/completions') === 'https://proxy.example.com/custom/chat/completions');
      check('Anthropic 地址补全与去重',
        T.resolveAiEndpoint('anthropic', 'https://api.anthropic.com') === 'https://api.anthropic.com/v1/messages' &&
        T.resolveAiEndpoint('anthropic', 'https://relay.example.com/v1') === 'https://relay.example.com/v1/messages');

      /* 2) aiCall 实际请求与解析：OpenAI 兼容（字符串 + 多段数组 + 本地免 Key） */
      const seenReqs = [];
      const fakeReq = async (opts) => {
        seenReqs.push(opts);
        const body = JSON.parse(opts.body);
        if (opts.url.endsWith('/chat/completions')) {
          if (body.model === 'arr-model') {
            return { status: 200, json: { choices: [{ message: { content: [{ type: 'text', text: '{"ok":true}' }] } }] } };
          }
          return { status: 200, json: { choices: [{ message: { content: '{"assign":{"0":"编程"}}' } }] } };
        }
        return { status: 200, json: { content: [{ type: 'text', text: '{"assign":{"0":"工具"}}' }] } };
      };

      const oRes = await T.aiCall(
        { aiProvider: 'openai', aiApiKey: 'sk-test', aiBaseUrl: 'https://api.openai.com/v1', aiModel: 'gpt-4o-mini' },
        'sys prompt',
        'user prompt',
        512,
        fakeReq
      );
      const req0 = seenReqs[0];
      const req0Body = JSON.parse(req0.body);
      check('OpenAI 兼容接口发送 Bearer 头和 system/user messages',
        req0.url === 'https://api.openai.com/v1/chat/completions' &&
        req0.headers.Authorization === 'Bearer sk-test' &&
        req0Body.messages.length === 2 &&
        req0Body.messages[0].role === 'system' &&
        oRes === '{"assign":{"0":"编程"}}',
        [req0, oRes]);

      const oArr = await T.aiCall(
        { aiProvider: 'openai', aiApiKey: '', aiBaseUrl: 'http://127.0.0.1:11434/v1', aiModel: 'arr-model' },
        'sys',
        'usr',
        64,
        fakeReq
      );
      check('OpenAI 本机模型（127.0.0.1）允许不填 API Key 且支持数组 content',
        oArr === '{"ok":true}' && !seenReqs[1].headers.Authorization,
        [seenReqs[1], oArr]);

      const aRes = await T.aiCall(
        { aiProvider: 'anthropic', aiApiKey: 'sk-ant-x', aiBaseUrl: 'https://api.anthropic.com', aiModel: 'claude-sonnet-4-5' },
        'sys',
        'usr',
        128,
        fakeReq
      );
      check('Anthropic 接口仍走 /v1/messages + x-api-key',
        seenReqs[2].url === 'https://api.anthropic.com/v1/messages' &&
        seenReqs[2].headers['x-api-key'] === 'sk-ant-x' &&
        aRes === '{"assign":{"0":"工具"}}',
        [seenReqs[2], aRes]);

      /* 3) splitFolderOf 真实 Obsidian normalizePath('') === '/' 防护 */
      const origNorm = mockObsidian.normalizePath;
      mockObsidian.normalizePath = (pp) => {
        const s = String(pp || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
        return s || '/';
      };
      const PRealNorm = loadPluginModule();
      mockObsidian.normalizePath = origNorm;
      const TReal = PRealNorm.__t;
      check('真实 Obsidian normalizePath("") 返回 "/" 时，留空分类目录仍正确回退',
        TReal.splitFolderOf({ aiSplitFolder: '' }, 'cards/fav.canvas') === 'cards/fav-分类',
        TReal.splitFolderOf({ aiSplitFolder: '' }, 'cards/fav.canvas'));
      check('分类白板目录支持清洗绝对路径',
        TReal.splitFolderOf({ aiSplitFolder: 'D:\\Vault\\话题白板' }, 'fav.canvas', 'D:\\Vault') === '话题白板',
        TReal.splitFolderOf({ aiSplitFolder: 'D:\\Vault\\话题白板' }, 'fav.canvas', 'D:\\Vault'));

      /* 4) 读取已有分类组（设置项 + 概念库 + 用户手建分组框），新分类自动添加进去 + 失败封面回滚 */
      const link = (id, title, tagLine) =>
        `**${title}**\n\n作者 · 小红书${tagLine ? '\n' + tagLine : ''}\n[▶ 打开原帖](https://www.xiaohongshu.com/explore/${id})`;
      const vFiles = new Map();
      const vCovers = new Set(['video-covers/xhs-101.jpg', 'video-covers/xhs-102.jpg', 'video-covers/xhs-103.jpg']);
      const createdDirs = [];
      const vault2 = {
        getAbstractFileByPath: (pp) => {
          if (vFiles.has(pp) || vCovers.has(pp)) return { path: pp };
          return null;
        },
        read: async (f) => vFiles.get(f.path),
        modify: async (f, s2) => {
          vFiles.set(f.path, s2);
        },
        create: async (pp, s2) => {
          vFiles.set(pp, s2);
        },
        rename: async (f, to) => {
          vCovers.delete(f.path);
          vCovers.add(to);
        },
        getFiles: () => Array.from(vFiles.keys()).map((pp) => ({ path: pp, extension: pp.split('.').pop() })),
        adapter: {
          exists: async (pp) => vFiles.has(pp) || vCovers.has(pp) || createdDirs.indexOf(pp) >= 0,
          remove: async () => {},
          write: async () => {},
          append: async () => {},
          basePath: 'D:\\MyVault',
        },
        createFolder: async (d) => {
          createdDirs.push(d);
        },
        createBinary: async () => {},
      };
      const app2 = { vault: vault2, workspace: { getLeavesOfType: () => [], getActiveFile: () => null } };
      const p2 = new P(app2, { id: 'sfb' });
      await p2.loadSettings();
      check('新配置默认开启独立分类白板且默认接口为 OpenAI 兼容',
        p2.settings.aiSplit === true && p2.settings.aiProvider === 'openai' && p2.settings.aiAllowNewCategories === true,
        [p2.settings.aiSplit, p2.settings.aiProvider, p2.settings.aiAllowNewCategories]);

      p2.settings.targetCanvas = 'inbox.canvas';
      p2.settings.aiSplitFolder = '收藏/按话题';
      p2.settings.aiCategories = '编程, 设计';
      p2.settings.aiApiKey = 'sk-oai';
      p2.conceptText = '# 分类类型-灵感体系\n\n## 体：生活\n- 面：咖啡\n';
      p2.writeChain = Promise.resolve();

      /* 用户自己手建的分组框（不在 aiGroups 里）+ 框外带 #标签 的散卡 */
      vFiles.set('inbox.canvas', JSON.stringify({
        nodes: [
          { id: 'ug_manual', type: 'group', label: '手建摄影', x: -20, y: -80, width: 500, height: 500 },
          { id: 'c1', type: 'file', file: 'video-covers/xhs-101.jpg', x: 0, y: 0, width: 300, height: 200 },
          { id: 't1', type: 'text', text: link('101', '扫街构图技巧'), x: 0, y: 210, width: 300, height: 176 },
          { id: 'c2', type: 'file', file: 'video-covers/xhs-102.jpg', x: 900, y: 0, width: 300, height: 200 },
          { id: 't2', type: 'text', text: link('102', '周末手冲记录', '#咖啡 #手冲'), x: 900, y: 210, width: 300, height: 176 },
          { id: 'c3', type: 'file', file: 'video-covers/xhs-103.jpg', x: 1400, y: 0, width: 300, height: 200 },
          { id: 't3', type: 'text', text: link('103', '零基础做播客剪辑', '#播客'), x: 1400, y: 210, width: 300, height: 176 },
        ],
        edges: [],
      }));

      const seenPrompts2 = [];
      p2.aiCallOverride = async (sys, user) => {
        seenPrompts2.push(user);
        return '{"assign":{"0":"咖啡","1":"音频播客"}}';
      };
      const resA = await p2.aiOrganize();
      check('读取已有分类组（设置项 + 手建分组框 + 概念库）并透传 #标签 给 AI',
        resA.ok === true &&
        /编程/.test(seenPrompts2[0]) &&
        /设计/.test(seenPrompts2[0]) &&
        /手建摄影/.test(seenPrompts2[0]) &&
        /咖啡/.test(seenPrompts2[0]) &&
        /#播客/.test(seenPrompts2[0]),
        seenPrompts2[0]);
      check('手建分组框里的卡片免 AI 直接拆进独立白板并移动封面',
        vFiles.has('收藏/按话题/手建摄影.canvas') &&
        vCovers.has('video-covers/手建摄影/xhs-101.jpg') &&
        !/扫街构图技巧/.test(seenPrompts2[0]));
      check('嵌套目录逐级创建成功', createdDirs.indexOf('收藏') >= 0 && createdDirs.indexOf('收藏/按话题') >= 0, createdDirs);
      check('AI 新建的话题自动追加到设置里的「已有分类组」',
        T.parseCategoryList(p2.settings.aiCategories).indexOf('音频播客') >= 0 &&
        T.parseCategoryList(p2.settings.aiCategories).indexOf('手建摄影') >= 0 &&
        vFiles.has('收藏/按话题/音频播客.canvas') &&
        vCovers.has('video-covers/音频播客/xhs-103.jpg'),
        p2.settings.aiCategories);

      /* 5) 同封面目标已存在时修复路径不破图 + 写入失败时封面自动回滚 */
      const dupNode = { id: 'c_dup', type: 'file', file: 'video-covers/xhs-103.jpg' };
      const mrDup = await T.moveCoverInto(app2, p2.settings, dupNode, '音频播客');
      check('原封面已移走但目标已存在时，自动修复 node.file 防止破图',
        mrDup.repaired === true && dupNode.file === 'video-covers/音频播客/xhs-103.jpg',
        [mrDup, dupNode.file]);

      vCovers.add('video-covers/xhs-104.jpg');
      vFiles.set('inbox.canvas', JSON.stringify({
        nodes: [
          { id: 'c4', type: 'file', file: 'video-covers/xhs-104.jpg', x: 0, y: 0, width: 300, height: 200 },
          { id: 't4', type: 'text', text: link('104', '失败回滚测试'), x: 0, y: 210, width: 300, height: 176 },
        ],
        edges: [],
      }));
      p2.aiCallOverride = async () => '{"assign":{"0":"新话题失败"}}';
      const origCreate = vault2.create;
      vault2.create = async (pp, s2) => {
        if (/新话题失败/.test(pp)) throw new Error('permission denied');
        return origCreate(pp, s2);
      };
      const resFail = await p2.aiOrganize();
      vault2.create = origCreate;
      check('分类白板写入失败时，已移动的封面自动回滚到原路径，主白板不破图',
        resFail.ok === false &&
        vCovers.has('video-covers/xhs-104.jpg') &&
        !vCovers.has('video-covers/新话题失败/xhs-104.jpg'),
        Array.from(vCovers));

      /* 6) ingest 保留 tags 字段 */
      p2.queue = new Map();
      await p2.ingest([{ id: '999', platform: 'xhs', title: '带标签测试', author: '作者', tags: ['美食', '探店'], url: 'https://www.xiaohongshu.com/explore/999' }]);
      const queued = p2.queue.get('xhs:999');
      check('ingest 透传 tags 字段，生成卡片正文包含 #标签',
        queued && queued.tags.join(',') === '美食,探店' && /#美食 #探店/.test(T.buildCardText(queued)),
        queued);

      /* 7) 老配置迁移：未设 aiProvider 但含 Anthropic 特征时自动保持 anthropic */
      const pOld = new P(app2, { id: 'sfb' });
      pOld.loadData = async () => ({ aiApiKey: 'sk-ant-old', aiBaseUrl: 'https://api.anthropic.com', aiModel: 'claude-3-7-sonnet' });
      await pOld.loadSettings();
      check('老配置自动识别为 anthropic 不破坏原有设置', pOld.settings.aiProvider === 'anthropic', pOld.settings.aiProvider);
    }
  }

  console.log('\n[46] 抖音 / 小红书 / B站 增量更新与 /synced 端点');
  {
    /* 1) 插件端 GET /synced 端点：鉴权、按平台返回、合并待写入队列 */
    const pSync = new P(mockApp, { id: 'social-favboard', dir: '.obsidian/plugins/social-favboard' });
    await pSync.loadSettings();
    pSync.settings.synced.douyin = ['7001', '7002'];
    pSync.settings.synced.xhs = ['aaa111111111111111111111'];
    pSync.settings.synced.bilibili = ['BV1xx411c7mD'];
    pSync.queue = new Map([
      ['douyin:7003', { id: '7003', platform: 'douyin' }],
      ['douyin:7002', { id: '7002', platform: 'douyin' }],
      ['xhs:bbb222222222222222222222', { id: 'bbb222222222222222222222', platform: 'xhs' }],
    ]);
    pSync.bridge = new T.LocalBridge(pSync);
    await pSync.bridge.start();
    const sPort = pSync.bridge.port;
    const sTok = pSync.bridge.token;

    const r401 = await fetch(`http://127.0.0.1:${sPort}/synced?platform=douyin`, { headers: { 'X-SFB-Token': 'wrong' } });
    check('/synced 错误令牌返回 401', r401.status === 401, r401.status);

    const rDy = await fetch(`http://127.0.0.1:${sPort}/synced?platform=douyin`, { headers: { 'X-SFB-Token': sTok } });
    const jDy = await rDy.json();
    check('/synced?platform=douyin 合并已同步和队列且去重',
      rDy.status === 200 && jDy.ok === true && jDy.ids.length === 3 &&
      jDy.ids.includes('7001') && jDy.ids.includes('7002') && jDy.ids.includes('7003'),
      jDy);

    const rAll = await fetch(`http://127.0.0.1:${sPort}/synced`, { headers: { 'X-SFB-Token': sTok } });
    const jAll = await rAll.json();
    check('/synced 不传平台返回全部分桶',
      rAll.status === 200 && jAll.ok === true &&
      jAll.synced.douyin.length === 3 && jAll.synced.xhs.length === 2 && jAll.synced.bilibili.length === 1,
      jAll);

    const rBad = await fetch(`http://127.0.0.1:${sPort}/synced?platform=unknown`, { headers: { 'X-SFB-Token': sTok } });
    check('/synced 未知平台返回空数组', rBad.status === 200 && (await rBad.json()).ids.length === 0);

    /* 2) background.js：在线同步 /synced、清空后刷新缓存、离线降级本地缓存 */
    const store = {};
    const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
    let bgListener = null;
    let online = false;
    let remoteSynced = ['7001', '7002'];
    const bgCtx = {
      console,
      chrome: {
        storage: {
          local: {
            get: async (q) => {
              const out = {};
              if (typeof q === 'string') q = [q];
              if (Array.isArray(q)) {
                for (const k of q) if (k in store) out[k] = clone(store[k]);
              } else {
                for (const k in q) out[k] = k in store ? clone(store[k]) : q[k];
              }
              return out;
            },
            set: async (o) => {
              for (const k in o) store[k] = clone(o[k]);
            },
            remove: async (k) => {
              for (const x of [].concat(k)) delete store[x];
            },
          },
        },
        action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {}, setTitle: async () => {} },
        runtime: { onMessage: { addListener: (fn) => (bgListener = fn) }, onInstalled: { addListener: () => {} } },
      },
      fetch: async (u) => {
        if (!online) throw new Error('ECONNREFUSED');
        if (/\/ping$/.test(u)) {
          return { ok: true, status: 200, json: async () => ({ app: 'social-favboard', token: 'tok-1' }) };
        }
        if (/\/synced\?platform=douyin/.test(u)) {
          return { ok: true, status: 200, json: async () => ({ ok: true, platform: 'douyin', ids: remoteSynced }) };
        }
        if (/\/collect$/.test(u)) {
          return { ok: true, status: 200, json: async () => ({ ok: true, accepted: 1 }) };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      },
      Promise, Date, JSON, Map, Set, Array, Object, String, Number, Error, encodeURIComponent,
    };
    vm.createContext(bgCtx);
    vm.runInContext(fs.readFileSync(path.join(BASE, 'browser-extension', 'background.js'), 'utf8'), bgCtx);
    const bgSend = (msg) =>
      new Promise((resolve) => {
        if (bgListener(msg, {}, resolve) !== true) resolve(undefined);
      });

    /* 离线采集先写入本地已知缓存 + pending */
    await bgSend({
      type: 'sfb-items',
      items: [
        { id: '7100', platform: 'douyin', title: '离线抖音', url: 'u' },
        { id: 'xhs001', platform: 'xhs', title: '离线小红书', url: 'u' },
        { id: 'BV1aaa111111', platform: 'bilibili', title: '离线B站', url: 'u' },
      ],
    });
    const kOff = await bgSend({ type: 'sfb-known', platform: 'douyin' });
    check('离线时 sfb-known 降级读本地缓存', kOff && kOff.source === 'local' && kOff.ids.includes('7100'), kOff);
    const kXhs = await bgSend({ type: 'sfb-known', platform: 'xhs' });
    check('离线时小红书也能读到本地已知 ID', kXhs && kXhs.source === 'local' && kXhs.ids.includes('xhs001'), kXhs);
    const kBili = await bgSend({ type: 'sfb-known', platform: 'bilibili' });
    check('离线时 B 站也能读到本地已知 ID', kBili && kBili.source === 'local' && kBili.ids.includes('BV1aaa111111'), kBili);

    /* 连上 Obsidian 后以 /synced 为准并合并未送出的 pending */
    online = true;
    const kOn = await bgSend({ type: 'sfb-known', platform: 'douyin' });
    check('在线时 sfb-known 优先从 Obsidian /synced 拉取并合并待发送',
      kOn && kOn.source === 'obsidian' && kOn.ids.includes('7001') && kOn.ids.includes('7002') && kOn.ids.includes('7100'),
      kOn);

    /* 清空暂存 + Obsidian 清空记录后，本地缓存同步清掉旧记录 */
    await bgSend({ type: 'sfb-clear' });
    remoteSynced = [];
    const kCleared = await bgSend({ type: 'sfb-known', platform: 'douyin' });
    check('Obsidian 清空去重记录后，sfb-known 同步返回空列表', kCleared && kCleared.source === 'obsidian' && kCleared.ids.length === 0, kCleared);

    pSync.bridge.stop();

    /* 3) content.js：抖音增量自动停滚、切换 Tab 重置、has_more=0 到底、报错不误判 */
    const mkPlatformEnv = (hostname, pathname, initialKnown) => {
      let onMsg = null;
      let banners = [];
      let scrolls = 0;
      const scroller = {
        scrollTop: 0,
        scrollHeight: 2400,
        clientHeight: 800,
        scrollTo(o) {
          this.scrollTop = o.top;
          scrolls++;
        },
        scrollBy(o) {
          this.scrollTop += o.top;
          scrolls++;
        },
      };
      const bannerEl = {
        style: {},
        addEventListener: () => {},
        remove: () => {},
        set textContent(v) {
          banners.push(v);
        },
      };
      const env = {
        console,
        setTimeout: () => 1,
        clearTimeout: () => {},
        setInterval: () => 1,
        clearInterval: () => {},
        location: { hostname, pathname, href: `https://${hostname}${pathname}` },
        innerHeight: 800,
        getComputedStyle: () => ({ overflowY: 'visible' }),
        postMessage: () => {},
        chrome: {
          runtime: {
            lastError: null,
            sendMessage: (m, cb) => {
              if (m && m.type === 'sfb-known' && cb) cb({ ids: initialKnown || [], source: 'obsidian' });
              else if (cb) cb({ ok: true });
            },
            onMessage: { addListener: (fn) => (onMsg = fn) },
          },
          storage: { local: { get: (d, cb) => cb && cb(d) }, onChanged: { addListener: () => {} } },
        },
        document: {
          body: { appendChild: () => {} },
          scrollingElement: scroller,
          getElementById: () => bannerEl,
          createElement: () => bannerEl,
          querySelectorAll: () => [],
          addEventListener: () => {},
        },
        JSON, Object, Array, String, Number, Math, Date, RegExp, Map, Set, Promise, Error, isNaN, decodeURIComponent,
      };
      env.window = env;
      env.addEventListener = () => {};
      vm.createContext(env);
      vm.runInContext(contentSrc, env);
      const ask = (cmd, sec, incr) => {
        let r;
        onMsg({ type: 'sfb-auto', cmd, sec, incr }, {}, (x) => (r = x));
        return r;
      };
      return { env, T: env.__sfbTest, ask, scroller, banners, getScrolls: () => scrolls };
    };

    /* 抖音 */
    {
      const dyOld = ['7101', '7102', '7103', '7104', '7105', '7106'];
      const dy = mkPlatformEnv('www.douyin.com', '/user/self', dyOld);
      const FAV_URL = 'https://www.douyin.com/aweme/v1/web/aweme/favorite/?count=18';
      const COL_URL = 'https://www.douyin.com/aweme/v1/web/aweme/collection/?count=18';
      check('抖音打开页面即加载历史已知 ID', dy.T.knownIds.size === dyOld.length, dy.T.knownIds.size);

      dy.ask('start', 5, true);
      /* 第 1 页：2 新 + 2 旧 → 不停 */
      dy.T.onListPage(FAV_URL, { status_code: 0, has_more: 1, aweme_list: [] }, [
        { id: '7201' }, { id: '7202' }, { id: '7101' }, { id: '7102' },
      ]);
      check('抖音混有新视频的一页不停且统计新增 2 条',
        dy.ask('status').running === true && dy.T.listPage.oldStreak === 0 && dy.ask('status').fresh === 2,
        dy.T.listPage);

      /* 第 2 页：全旧 → oldStreak = 1，继续 */
      dy.T.onListPage(FAV_URL, { status_code: 0, has_more: 1, aweme_list: [] }, [{ id: '7103' }, { id: '7104' }]);
      check('抖音仅 1 页全旧时继续滚动', dy.ask('status').running === true && dy.T.listPage.oldStreak === 1);

      /* 第 3 页：全旧 → 连续 2 页全旧，自动停 caught */
      dy.T.onListPage(FAV_URL, { status_code: 0, has_more: 1, aweme_list: [] }, [{ id: '7105' }, { id: '7106' }]);
      const stCaught = dy.ask('status');
      check('抖音连续 2 页全旧 → 触发增量停止 caught', stCaught.running === false && stCaught.reason === 'caught' && stCaught.fresh === 2, stCaught);

      /* 关掉增量模式：连续 2 页全旧也不停 */
      dy.ask('start', 5, false);
      dy.T.listPage.oldStreak = 0;
      dy.T.onListPage(FAV_URL, { status_code: 0, has_more: 1, aweme_list: [] }, [{ id: '7101' }, { id: '7102' }]);
      dy.T.onListPage(FAV_URL, { status_code: 0, has_more: 1, aweme_list: [] }, [{ id: '7103' }, { id: '7104' }]);
      check('抖音关闭增量模式时连续全旧也不停', dy.ask('status').running === true);

      /* 切到「收藏」Tab：scope 变化自动重置 oldStreak */
      dy.ask('start', 5, true);
      dy.T.listPage.oldStreak = 1;
      dy.T.onListPage(COL_URL, { status_code: 0, has_more: 1, aweme_list: [] }, [{ id: '7105' }]);
      check('抖音从喜欢切到收藏时重置旧页计数不误停', dy.ask('status').running === true && dy.T.listPage.oldStreak === 1);

      /* 接口报错不误判到底；has_more = 0 立即判定真到底 */
      dy.T.onListPage(COL_URL, { status_code: 8, has_more: 0, aweme_list: [] }, []);
      check('抖音接口 status_code 非 0 时不误判到底', dy.ask('status').running === true);
      dy.T.onListPage(COL_URL, { status_code: 0, has_more: 0, aweme_list: [] }, [{ id: '7203' }]);
      const stEnd = dy.ask('status');
      check('抖音 has_more=0 直接判定真到底 end 且计入新增', stEnd.running === false && stEnd.reason === 'end' && stEnd.fresh === 3, stEnd);
    }

    /* 小红书 */
    {
      const xhsOld = ['a001', 'a002', 'a003', 'a004'];
      const xhs = mkPlatformEnv('www.xiaohongshu.com', '/user/profile/123/collected', xhsOld);
      const XHS_URL = 'https://edith.xiaohongshu.com/api/sns/web/v2/note/collect/page?num=30';
      xhs.ask('start', 5, true);
      xhs.T.onListPage(XHS_URL, { code: 0, success: true, data: { has_more: true, notes: [] } }, [{ id: 'n001' }, { id: 'a001' }]);
      xhs.T.onListPage(XHS_URL, { code: 0, success: true, data: { has_more: true, notes: [] } }, [{ id: 'a002' }]);
      xhs.T.onListPage(XHS_URL, { code: 0, success: true, data: { has_more: true, notes: [] } }, [{ id: 'a003' }]);
      const st = xhs.ask('status');
      check('小红书连续 2 页全旧触发 caught 且新增 = 1', st.running === false && st.reason === 'caught' && st.fresh === 1, st);

      xhs.ask('start', 5, true);
      xhs.T.onListPage(XHS_URL, { code: -1, success: false, data: { has_more: false, notes: [] } }, []);
      check('小红书接口 success=false 不误判到底', xhs.ask('status').running === true);
      xhs.T.onListPage(XHS_URL, { code: 0, success: true, data: { has_more: false, notes: [] } }, []);
      check('小红书 has_more=false 立即判定真到底 end', xhs.ask('status').running === false && xhs.ask('status').reason === 'end');
    }

    /* B站收藏夹：切换 media_id 重置 + 连续 2 页全旧提示/停滚 + has_more=false */
    {
      const biliOld = ['BV1old111111', 'BV1old222222', 'BV1old333333'];
      const bili = mkPlatformEnv('space.bilibili.com', '/12345/favlist', biliOld);
      const BILI_A = 'https://api.bilibili.com/x/v3/fav/resource/list?media_id=101&pn=1';
      const BILI_B = 'https://api.bilibili.com/x/v3/fav/resource/list?media_id=202&pn=1';
      bili.ask('start', 5, true);
      bili.T.onListPage(BILI_A, { code: 0, data: { has_more: true, medias: [] } }, [{ id: 'BV1old111111' }]);
      /* 切到收藏夹 B：第一页全旧不应立刻接上收藏夹 A 的 oldStreak=1 */
      bili.T.onListPage(BILI_B, { code: 0, data: { has_more: true, medias: [] } }, [{ id: 'BV1old222222' }]);
      check('B站切换收藏夹 media_id 时重置进度不串扰', bili.ask('status').running === true && bili.T.listPage.oldStreak === 1);
      bili.T.onListPage(BILI_B, { code: 0, data: { has_more: true, medias: [] } }, [{ id: 'BV1old333333' }]);
      check('B站同一收藏夹连续 2 页全旧触发 caught', bili.ask('status').running === false && bili.ask('status').reason === 'caught');
      bili.ask('start', 5, true);
      bili.T.onListPage(BILI_B, { code: 0, data: { has_more: false, medias: [] } }, [{ id: 'BV1new111111' }]);
      check('B站 has_more=false 立即判定到底 end', bili.ask('status').running === false && bili.ask('status').reason === 'end' && bili.ask('status').fresh === 1);
    }

    /* 4) 纯 DOM 兜底增量停滚（无接口信号时也能在连续 2 轮全旧后自动停） */
    {
      const domOld = ['7301', '7302', '7303', '7304'];
      const dyDom = mkPlatformEnv('www.douyin.com', '/user/self', domOld);
      dyDom.ask('start', 5, true);
      dyDom.T.add({ id: '7301', platform: 'douyin', title: '旧卡1', url: 'u' });
      dyDom.T.autoStep();
      check('纯 DOM 兜底第 1 轮全旧继续滚', dyDom.ask('status').running === true && dyDom.T.listPage.domOldStreak === 1);
      dyDom.T.add({ id: '7302', platform: 'douyin', title: '旧卡2', url: 'u' });
      dyDom.T.autoStep();
      check('纯 DOM 兜底连续 2 轮全旧自动停 caught', dyDom.ask('status').running === false && dyDom.ask('status').reason === 'caught');
    }
  }

  console.log('\n[47] 可勾选双轨输出（Markdown 资料库 + Bases）与收件箱满额自动 AI 整理');
  {
    /* 1) 纯函数：Markdown 笔记、Bases 视图与 frontmatter ID 提取 */
    const md = T.buildMarkdownNote(
      {
        id: 'BV1q6m1zbEKY',
        platform: 'bilibili',
        title: 'Winhance 系统精简工具',
        author: '乐乐宝藏库',
        url: 'https://www.bilibili.com/video/BV1q6m1zbEKY',
        duration: 95,
        tags: ['Windows', '工具'],
        imagePath: 'video-covers/bilibili-BV1q6m1zbEKY.jpg',
        at: new Date(2026, 11, 24).getTime(),
      },
      { name: '未分类' }
    );
    check('Markdown 笔记包含标准 YAML frontmatter 与短链封面',
      /^---/.test(md) &&
      md.includes('platform_key: "bilibili"') &&
      md.includes('cover: "[[bilibili-BV1q6m1zbEKY.jpg]]"') &&
      md.includes('![[bilibili-BV1q6m1zbEKY.jpg]]') &&
      md.includes('duration: "1:35"'),
      md);
    const extracted = T.extractIdFromMarkdown(md);
    check('extractIdFromMarkdown 能还原 platform 与 id',
      extracted && extracted.platform === 'bilibili' && extracted.id === 'BV1q6m1zbEKY',
      extracted);
    const baseYaml = T.buildBasesFile('收藏资料库');
    check('Bases 文件包含卡片墙视图与四平台分视图',
      baseYaml.includes('file.inFolder("收藏资料库")') &&
      baseYaml.includes('type: cards') &&
      baseYaml.includes('image: note.cover') &&
      baseYaml.includes('platform_key == "bilibili"') &&
      baseYaml.includes('platform_key == "xhs"'),
      baseYaml);

    /* 2) 构造独立 mock vault 测试：仅 Markdown / 双轨 / 不覆盖手写笔记 / rebuildSynced / 自动 AI 整理 */
    const vFiles = new Map();
    const vFolders = new Set();
    const mkFileObj = (p) => ({
      path: p,
      extension: p.includes('.') ? p.split('.').pop() : '',
    });
    const vault47 = {
      adapter: {
        basePath: 'C:\\Vault47',
        exists: async (p) => vFiles.has(p) || vFolders.has(p),
        remove: async (p) => vFiles.delete(p),
      },
      getAbstractFileByPath: (p) => {
        if (vFiles.has(p)) return mkFileObj(p);
        if (vFolders.has(p)) return { path: p };
        return null;
      },
      getFiles: () => Array.from(vFiles.keys()).map(mkFileObj),
      read: async (f) => vFiles.get(f.path),
      modify: async (f, s) => vFiles.set(f.path, s),
      create: async (p, s) => {
        vFiles.set(p, s);
        return mkFileObj(p);
      },
      createBinary: async (p, b) => {
        vFiles.set(p, b);
        return mkFileObj(p);
      },
      createFolder: async (p) => vFolders.add(p),
    };
    const app47 = {
      vault: vault47,
      workspace: { getLeavesOfType: () => [] },
      fileManager: { renameFile: async (f, to) => { vFiles.set(to, vFiles.get(f.path)); vFiles.delete(f.path); } },
    };

    /* 2a) 只勾 Markdown 资料库（关闭 writeToCanvas），不设 targetCanvas 也能正常写入 */
    const pMdOnly = new P(app47, { id: 'sfb' });
    await pMdOnly.loadSettings();
    pMdOnly.settings.writeToCanvas = false;
    pMdOnly.settings.mdArchiveEnabled = true;
    pMdOnly.settings.mdArchiveFolder = '收藏资料库';
    pMdOnly.settings.mdArchiveByPlatform = true;
    pMdOnly.settings.mdArchiveBase = true;
    pMdOnly.settings.targetCanvas = '';
    pMdOnly.queue = new Map();
    await pMdOnly.ingest([
      { id: 'BV1only000001', platform: 'bilibili', title: '仅存Markdown测试', author: 'UP主', url: 'https://www.bilibili.com/video/BV1only000001', at: new Date(2026, 11, 24).getTime() },
      { id: '65f0a1b2c3d4e5f607182999', platform: 'xhs', title: '小红书存档测试', author: '小红薯', url: 'https://www.xiaohongshu.com/explore/65f0a1b2c3d4e5f607182999', at: new Date(2026, 11, 24).getTime() },
    ]);
    const nMdOnly = await pMdOnly.flushQueue({ force: true });
    const biliNotePath = Array.from(vFiles.keys()).find((k) => k.startsWith('收藏资料库/B站/') && k.endsWith('.md'));
    const xhsNotePath = Array.from(vFiles.keys()).find((k) => k.startsWith('收藏资料库/小红书/') && k.endsWith('.md'));
    check('只勾 Markdown 时不填白板也能写入并按平台分目录 + 生成 .base',
      nMdOnly === 2 && !!biliNotePath && !!xhsNotePath && vFiles.has('收藏资料库/收藏总览.base'),
      Array.from(vFiles.keys()));

    /* 保护用户手写笔记：同路径已存在时不覆盖 */
    vFiles.set(biliNotePath, vFiles.get(biliNotePath) + '\n我的手写心得');
    await pMdOnly.writeMarkdownArchive([
      { id: 'BV1only000001', platform: 'bilibili', title: '仅存Markdown测试', author: 'UP主', url: 'https://www.bilibili.com/video/BV1only000001', at: new Date(2026, 11, 24).getTime() },
    ]);
    check('已有同路径 Markdown 笔记不会被覆盖', vFiles.get(biliNotePath).includes('我的手写心得'));

    /* rebuildSynced 同步扫描 Markdown 资料库 */
    pMdOnly.settings.synced = { douyin: [], bilibili: [], xhs: [], twitter: [] };
    await pMdOnly.rebuildSynced();
    check('rebuildSynced 能从 Markdown 资料库恢复去重记录',
      pMdOnly.settings.synced.bilibili.includes('BV1only000001') &&
      pMdOnly.settings.synced.xhs.includes('65f0a1b2c3d4e5f607182999'),
      pMdOnly.settings.synced);

    /* 2b) 两个输出都关掉时返回 0，不丢失队列 */
    pMdOnly.settings.writeToCanvas = false;
    pMdOnly.settings.mdArchiveEnabled = false;
    pMdOnly.queue.set('bilibili:BV1keep000001', { id: 'BV1keep000001', platform: 'bilibili', title: '保留队列', url: 'u' });
    const nNone = await pMdOnly.flushQueue({ force: true });
    check('白板与 Markdown 都关掉时返回 0 且队列不丢失', nNone === 0 && pMdOnly.queue.size === 1);

    /* 3) 方案 3 + 4 双轨联合：写白板 + 写 Markdown，达到阈值自动触发 AI 拆白板 */
    vFiles.set('收件箱.canvas', JSON.stringify({ nodes: [], edges: [] }));
    const pDual = new P(app47, { id: 'sfb' });
    await pDual.loadSettings();
    pDual.settings.writeToCanvas = true;
    pDual.settings.mdArchiveEnabled = true;
    pDual.settings.mdArchiveFolder = '收藏资料库';
    pDual.settings.targetCanvas = '收件箱.canvas';
    pDual.settings.autoAiOrganize = true;
    pDual.settings.autoAiThreshold = 5;
    pDual.settings.aiSplit = true;
    pDual.settings.aiSplitFolder = '分类白板';
    pDual.settings.aiApiKey = 'sk-test';
    let aiTriggered = 0;
    pDual.aiCallOverride = async () => {
      aiTriggered++;
      if (aiTriggered === 1) return '{"categories":["工具","设计"]}';
      return '{"assign":{"0":"工具","1":"工具","2":"工具","3":"设计","4":"设计"}}';
    };
    pDual.queue = new Map();

    /* 先写 3 条（未达阈值 5）→ 不触发 AI */
    await pDual.ingest([
      { id: 'BV1auto000001', platform: 'bilibili', title: '工具1', author: 'A', url: 'https://www.bilibili.com/video/BV1auto000001', at: new Date(2026, 11, 24).getTime() },
      { id: 'BV1auto000002', platform: 'bilibili', title: '工具2', author: 'A', url: 'https://www.bilibili.com/video/BV1auto000002', at: new Date(2026, 11, 24).getTime() },
      { id: 'BV1auto000003', platform: 'bilibili', title: '工具3', author: 'A', url: 'https://www.bilibili.com/video/BV1auto000003', at: new Date(2026, 11, 24).getTime() },
    ]);
    await pDual.flushQueue({ force: true });
    check('收件箱 3 张（< 阈值 5）时不触发自动 AI 整理', aiTriggered === 0 && !vFiles.has('分类白板/工具.canvas'));

    /* 再写 2 条（累计 5 张达到阈值）→ 自动触发 AI 拆成独立白板，同时 Markdown 也落盘 */
    await pDual.ingest([
      { id: 'BV1auto000004', platform: 'bilibili', title: '设计1', author: 'B', url: 'https://www.bilibili.com/video/BV1auto000004', at: new Date(2026, 11, 24).getTime() },
      { id: 'BV1auto000005', platform: 'bilibili', title: '设计2', author: 'B', url: 'https://www.bilibili.com/video/BV1auto000005', at: new Date(2026, 11, 24).getTime() },
    ]);
    await pDual.flushQueue({ force: true });
    const autoMdTool = Array.from(vFiles.keys()).filter((k) => k.startsWith('收藏资料库/工具/') && /BV1auto00000/.test(k));
    const autoMdDesign = Array.from(vFiles.keys()).filter((k) => k.startsWith('收藏资料库/设计/') && /BV1auto00000/.test(k));
    check('收件箱达到阈值 5 自动触发 AI 拆进独立分类白板且双轨 Markdown 自动归入主题文件夹',
      aiTriggered > 0 &&
      vFiles.has('分类白板/工具.canvas') &&
      vFiles.has('分类白板/设计.canvas') &&
      autoMdTool.length === 3 &&
      autoMdDesign.length === 2 &&
      vFiles.get(autoMdTool[0]).includes('category: "工具"') &&
      vFiles.get(autoMdDesign[0]).includes('category: "设计"'),
      { aiTriggered, autoMdTool, autoMdDesign, files: Array.from(vFiles.keys()) });

    /* 4) 纯 Markdown 模式（关闭 writeToCanvas）也能独立运行 AI 整理并自动建主题文件夹 */
    const pPureMd = new P(app47, { id: 'sfb' });
    await pPureMd.loadSettings();
    pPureMd.settings.writeToCanvas = false;
    pPureMd.settings.mdArchiveEnabled = true;
    pPureMd.settings.mdArchiveFolder = '收藏资料库';
    pPureMd.settings.aiApiKey = 'sk-test';
    pPureMd.settings.aiCategories = '工具, 设计';
    let pureCalls = 0;
    pPureMd.aiCallOverride = async () => {
      pureCalls++;
      return '{"assign":{"0":"效率工具","1":"生活方式"}}';
    };
    const rPure = await pPureMd.aiOrganize();
    const movedEff = Array.from(vFiles.keys()).find((k) => k.startsWith('收藏资料库/效率工具/') && /BV1only000001/.test(k));
    const movedLife = Array.from(vFiles.keys()).find((k) => k.startsWith('收藏资料库/生活方式/') && /65f0a1b2c3d4e5f607182999/.test(k));
    check('纯 Markdown 模式下 AI 整理自动创建主题文件夹、写入 category 并追加回分类组',
      rPure.ok === true &&
      pureCalls > 0 &&
      !!movedEff &&
      !!movedLife &&
      vFiles.get(movedEff).includes('category: "效率工具"') &&
      vFiles.get(movedEff).includes('我的手写心得') &&
      pPureMd.settings.aiCategories.includes('效率工具') &&
      pPureMd.settings.aiCategories.includes('生活方式'),
      { rPure, movedEff, movedLife, cats: pPureMd.settings.aiCategories });
  }

  console.log('\n[48] 多 API 端点管理、拉取服务端模型列表与响应测试');
  {
    check('resolveModelsEndpoint：裸地址自动补 /v1/models',
      T.resolveModelsEndpoint('openai', 'http://127.0.0.1:3425') === 'http://127.0.0.1:3425/v1/models');
    check('resolveModelsEndpoint：带 /v1 不重复拼接',
      T.resolveModelsEndpoint('openai', 'http://127.0.0.1:3425/v1') === 'http://127.0.0.1:3425/v1/models');
    check('resolveModelsEndpoint：完整 chat/completions 自动剥离后拼 /models',
      T.resolveModelsEndpoint('openai', 'http://127.0.0.1:3425/v1/chat/completions') === 'http://127.0.0.1:3425/v1/models');
    check('resolveModelsEndpoint：保留 /v4 版本前缀',
      T.resolveModelsEndpoint('openai', 'https://open.bigmodel.cn/api/paas/v4') === 'https://open.bigmodel.cn/api/paas/v4/models');
    check('resolveModelsEndpoint：Anthropic /v1/messages 转 /v1/models',
      T.resolveModelsEndpoint('anthropic', 'https://api.anthropic.com/v1/messages') === 'https://api.anthropic.com/v1/models');

    check('parseModelsResponse：解析 OpenAI {data:[{id}]} 且保留顺序去重',
      T.parseModelsResponse({ data: [{ id: 'auto/deepseek-flash' }, { id: 'gemini/gemini-2.5-flash' }, { id: 'auto/deepseek-flash' }] }).join(',') ===
      'auto/deepseek-flash,gemini/gemini-2.5-flash');
    check('parseModelsResponse：兼容 Ollama {models:[{name}]}',
      T.parseModelsResponse({ models: [{ name: 'qwen3:8b' }, { model: 'llama3' }] }).join(',') === 'qwen3:8b,llama3');

    /* fetchAiModels：OpenAI Bearer / 错误处理 */
    let gotReq = null;
    const fm = await T.fetchAiModels(
      { provider: 'openai', baseUrl: 'http://127.0.0.1:3425', apiKey: 'sk-test-key' },
      async (req) => {
        gotReq = req;
        return { status: 200, json: { data: [{ id: 'auto/deepseek-flash' }, { id: 'group/local' }] } };
      }
    );
    check('fetchAiModels 发 GET /v1/models + Bearer 头并返回模型列表',
      fm.ok === true &&
      gotReq &&
      gotReq.method === 'GET' &&
      gotReq.url === 'http://127.0.0.1:3425/v1/models' &&
      gotReq.headers.Authorization === 'Bearer sk-test-key' &&
      fm.models.length === 2,
      { fm, gotReq });

    let authErr = '';
    try {
      await T.fetchAiModels(
        { provider: 'openai', baseUrl: 'http://127.0.0.1:3425', apiKey: 'bad' },
        async () => ({ status: 401, text: 'Unauthorized' })
      );
    } catch (e) {
      authErr = e.message;
    }
    check('fetchAiModels 遇 401 抛出明确错误', /401/.test(authErr), authErr);

    /* testAiEndpoint：测延迟 + 兼容仅返回 reasoning_content 的思考模型 */
    let testBody = null;
    const tr = await T.testAiEndpoint(
      { provider: 'openai', baseUrl: 'http://127.0.0.1:3425', apiKey: 'sk-test', model: 'auto/deepseek-flash' },
      async (req) => {
        testBody = JSON.parse(req.body);
        return {
          status: 200,
          json: { choices: [{ message: { content: '', reasoning_content: '{"ok":true}' } }] },
        };
      }
    );
    check('testAiEndpoint 使用 256 max_tokens 且兼容 reasoning_content 思考模型',
      tr.ok === true && testBody && testBody.max_tokens === 256 && tr.preview === '{"ok":true}' && typeof tr.latencyMs === 'number',
      { tr, testBody });

    /* 多端点加载迁移与切换同步 */
    const pEp = new P(mockApp, { id: 'sfb' });
    pEp.loadData = async () => ({
      aiProvider: 'openai',
      aiBaseUrl: 'http://127.0.0.1:11434',
      aiApiKey: 'old-key',
      aiModel: 'claude-haiku-5-5',
    });
    await pEp.loadSettings();
    check('老配置自动迁移进 aiEndpoints 列表',
      Array.isArray(pEp.settings.aiEndpoints) &&
      pEp.settings.aiEndpoints.length === 1 &&
      pEp.settings.aiEndpoints[0].baseUrl === 'http://127.0.0.1:11434',
      pEp.settings.aiEndpoints);

    const macEp = {
      id: 'ep_local_gw',
      name: 'Local Gateway',
      provider: 'openai',
      baseUrl: 'http://127.0.0.1:3425',
      apiKey: 'sk-lan',
      model: 'auto/deepseek-flash',
      models: ['auto/deepseek-flash', 'group/local'],
    };
    pEp.settings.aiEndpoints.push(macEp);
    T.applyActiveAiEndpoint(pEp.settings, macEp);
    check('切换端点后同步更新顶层 aiBaseUrl / aiApiKey / aiModel',
      pEp.settings.activeAiEndpointId === 'ep_local_gw' &&
      pEp.settings.aiBaseUrl === 'http://127.0.0.1:3425' &&
      pEp.settings.aiApiKey === 'sk-lan' &&
      pEp.settings.aiModel === 'auto/deepseek-flash',
      pEp.settings);
  }

  console.log('\n[49] 文字卡片自适应高度与已有白板一键适配');
  {
    const shortTxt = '**短标题**\n\n作者 · 推特\n\n[▶ 打开原帖](https://x.com/a/status/1)';
    const longTxt =
      '**默默做了个决定，以后尽量不看中文账号的内容了，然后努力咬牙把每一篇深度技术文章都认真精读一遍，并且整理出完整的实验笔记和对比测试结论。**\n\n' +
      '作者名很长 @author_handle · 推特\n收录 2026-12-24\n#AI工具 #深度阅读 #效率\n\n' +
      '[▶ 打开原帖](https://x.com/author_handle/status/2037213353689702762?very_long_query_param=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa)';
    const hShort = T.estimateTextCardHeight(shortTxt, 220);
    const hLong = T.estimateTextCardHeight(longTxt, 220);
    const hLongWide = T.estimateTextCardHeight(longTxt, 420);
    check('长文卡片在 220px 窄宽下高度显著大于短文卡片', hLong > hShort + 100 && hLong >= 300, { hShort, hLong });
    check('同一段长文在更宽卡片下所需高度更低', hLongWide < hLong, { hLong, hLongWide });

    const urlShort = '[▶ 打开原帖](https://x.com/a/status/1)';
    const urlHuge = '[▶ 打开原帖](https://x.com/a/status/1?' + 'x=1&'.repeat(80) + ')';
    check('超长 URL 不虚增 Markdown 链接显示高度',
      T.estimateTextCardHeight(urlShort, 220) === T.estimateTextCardHeight(urlHuge, 220));

    /* buildNodes：关闭自适应回落固定 textHeight，开启自适应按各自文本计算 */
    const sFixed = { cardWidth: 220, maxPerRow: 2, gapX: 80, gapY: 90, textHeight: 176, autoCardHeight: false };
    const nFixed = T.buildNodes([], [{ id: '1', platform: 'twitter', title: longTxt.slice(2, 90), author: 'A', url: 'https://x.com/a/status/1' }], sFixed);
    check('关闭 autoCardHeight 时保持固定 textHeight=176', nFixed[0].height === 176, nFixed[0].height);

    const sAuto = { cardWidth: 220, maxPerRow: 2, gapX: 80, gapY: 90, textHeight: 176, autoCardHeight: true };
    const nAuto = T.buildNodes(
      [],
      [
        { id: '1', platform: 'twitter', title: '短卡', author: 'A', url: 'https://x.com/a/status/1' },
        { id: '2', platform: 'twitter', title: '这是一条非常非常长的中文标题用来测试窄卡片自适应折行高度是否足够完整显示所有文字而不会出现内部滚动条截断', author: '长作者名', url: 'https://x.com/a/status/2' },
        { id: '3', platform: 'twitter', title: '第二行第一张', author: 'B', url: 'https://x.com/a/status/3' },
      ],
      sAuto
    );
    check('开启 autoCardHeight 时长卡更高且第二行卡片不与第一行重叠',
      nAuto[1].height > nAuto[0].height + 60 && nAuto[2].y >= nAuto[1].y + nAuto[1].height + sAuto.gapY,
      nAuto.map((x) => ({ y: x.y, h: x.height })));

    /* fitCanvasCardHeights：对已有固定 176px 的白板一键重算高度并无重叠重排 */
    const fMap = new Map();
    fMap.set(
      'board.canvas',
      JSON.stringify({
        nodes: [
          { id: 'img1', type: 'file', file: 'video-covers/twitter-1.jpg', x: 0, y: 0, width: 220, height: 150 },
          { id: 't1', type: 'text', text: longTxt, x: 0, y: 160, width: 220, height: 176, color: '5' },
          { id: 't2', type: 'text', text: shortTxt, x: 0, y: 400, width: 220, height: 176, color: '5' },
          { id: 'sfb-ai-index', type: 'text', text: '**分类白板**\n\n' + Array.from({ length: 12 }, (_, i) => `- [[x-fav-分类/分类${i}.canvas|分类${i}]]`).join('\n'), x: -450, y: 0, width: 360, height: 120, color: '4' },
        ],
        edges: [],
      })
    );
    const mockFitApp = {
      vault: {
        getAbstractFileByPath: (p) => (fMap.has(p) ? { path: p } : null),
        read: async (f) => fMap.get(f.path),
        modify: async (f, s) => fMap.set(f.path, s),
      },
      workspace: { getLeavesOfType: () => [] },
    };
    const fitRes = await T.fitCanvasCardHeights(mockFitApp, 'board.canvas', sAuto);
    const fitted = JSON.parse(fMap.get('board.canvas')).nodes;
    const ft1 = fitted.find((n) => n.id === 't1');
    const fi1 = fitted.find((n) => n.id === 'img1');
    const fIdx = fitted.find((n) => n.id === 'sfb-ai-index');
    check('fitCanvasCardHeights 更新卡片与目录卡高度且图卡文字卡保持对齐',
      fitRes.cards === 2 &&
      fitRes.updated >= 2 &&
      ft1.height >= 300 &&
      ft1.y === fi1.y + fi1.height + 10 &&
      fIdx.height > 300,
      { fitRes, ft1H: ft1.height, fIdxH: fIdx.height });
  }

  console.log('\n[50] 白板二合一左右切换导航（分类白板切换 + 卡片逐张聚焦）');
  {
    check('stepIndex：未选中时向右从第 0 项开始、向左从末尾开始',
      T.stepIndex(-1, 1, 5) === 0 && T.stepIndex(-1, -1, 5) === 4);
    check('stepIndex：首尾循环回绕且空列表返回 -1',
      T.stepIndex(4, 1, 5) === 0 && T.stepIndex(0, -1, 5) === 4 && T.stepIndex(0, 1, 0) === -1);

    const sorted = T.sortUnitsReadingOrder([
      { id: 'c', x: 600, y: 20 },
      { id: 'd', x: 0, y: 400 },
      { id: 'a', x: 0, y: 0 },
      { id: 'b', x: 300, y: 30 },
    ]);
    check('sortUnitsReadingOrder：同行容差内按 x 升序，跨行按 y 升序',
      sorted.map((u) => u.id).join(',') === 'a,b,c,d',
      sorted.map((u) => u.id));

    const bbox = T.computeUnitBbox(
      {
        nodes: [
          { x: 100, y: 200, width: 220, height: 180 },
          { x: 100, y: 390, width: 220, height: 240 },
        ],
      },
      80
    );
    check('computeUnitBbox：包住封面与文字卡并保留 80px 留白',
      bbox.minX === 20 && bbox.minY === 120 && bbox.maxX === 400 && bbox.maxY === 710,
      bbox);

    /* 模拟分类白板切换与卡片逐张聚焦 */
    let openedFile = '';
    let lastBbox = null;
    let selectedId = '';
    const catFiles = [
      { path: 'x-fav.canvas', extension: 'canvas' },
      { path: 'x-fav-分类/编程.canvas', extension: 'canvas' },
      { path: 'x-fav-分类/工具.canvas', extension: 'canvas' },
      { path: 'x-fav-分类/其他.canvas', extension: 'canvas' },
    ];
    const mockLeaf = {
      view: {
        getViewType: () => 'canvas',
        file: catFiles[1],
        canvas: {
          nodes: new Map([
            ['t1', { id: 't1' }],
            ['t2', { id: 't2' }],
          ]),
          getData: () => ({
            nodes: [
              { id: 't2', type: 'text', text: '**卡片二**\n\n[▶ 打开原帖](https://x.com/a/status/2)', x: 330, y: 0, width: 220, height: 200 },
              { id: 't1', type: 'text', text: '**卡片一**\n\n[▶ 打开原帖](https://x.com/a/status/1)', x: 0, y: 0, width: 220, height: 200 },
            ],
          }),
          selectOnly: (n) => (selectedId = n.id),
          zoomToBbox: (b) => (lastBbox = b),
        },
      },
      openFile: async (f) => {
        openedFile = f.path;
        mockLeaf.view.file = f;
      },
    };
    const navApp = {
      vault: {
        adapter: { basePath: '' },
        getFiles: () => catFiles,
        getAbstractFileByPath: (p) => catFiles.find((f) => f.path === p) || null,
      },
      workspace: {
        activeLeaf: mockLeaf,
        getLeavesOfType: () => [mockLeaf],
      },
    };
    const pNav = new P(navApp, { id: 'sfb' });
    await pNav.loadSettings();
    pNav.settings.targetCanvas = 'x-fav.canvas';
    pNav.cardNavIndex = new Map();

    const navList = T.listNavBoards(navApp, pNav.settings);
    check('listNavBoards：「其他」排在末尾，其余按名称稳定排序',
      navList.boards.length === 3 && navList.boards[2].name === '其他',
      navList.boards);

    await pNav.stepCategoryBoard(1, mockLeaf);
    check('stepCategoryBoard(+1) 原地切换到下一块分类白板',
      openedFile === 'x-fav-分类/其他.canvas' || openedFile === 'x-fav-分类/工具.canvas',
      openedFile);

    pNav.stepFocusedCard(1, mockLeaf);
    check('stepFocusedCard(+1) 首次聚焦阅读顺序第 1 张卡并计算包围盒',
      selectedId === 't1' && lastBbox && lastBbox.minX === -80 && lastBbox.maxX === 300,
      { selectedId, lastBbox });

    pNav.stepFocusedCard(1, mockLeaf);
    check('stepFocusedCard(+1) 再点一次切到第 2 张卡',
      selectedId === 't2' && lastBbox && lastBbox.minX === 250,
      { selectedId, lastBbox });
  }

  console.log('\n[51] 按平台分收件箱白板（可覆盖默认文件名）+ 全平台统一 AI 话题总结');
  {
    /* 1) 路径解析：默认文件名、继承主白板子目录、自定义覆盖 */
    const sDef = { splitInboxByPlatform: true, targetCanvas: '收藏/x-fav.canvas', platformCanvases: {} };
    check('各平台留空时自动用默认文件名并跟随主白板子目录',
      T.resolvePlatformCanvasPath(sDef, 'bilibili') === '收藏/bilibili-fav.canvas' &&
      T.resolvePlatformCanvasPath(sDef, 'xhs') === '收藏/xhs-fav.canvas' &&
      T.resolvePlatformCanvasPath(sDef, 'douyin') === '收藏/douyin-fav.canvas' &&
      T.resolvePlatformCanvasPath(sDef, 'twitter') === '收藏/x-fav.canvas');

    const sCustom = {
      splitInboxByPlatform: true,
      targetCanvas: 'x-fav.canvas',
      platformCanvases: { bilibili: '我的B站收藏', xhs: '小红书/精选.canvas', douyin: '', twitter: '' },
    };
    check('自定义文件名可覆盖默认设置（缺 .canvas 自动补全）',
      T.resolvePlatformCanvasPath(sCustom, 'bilibili') === '我的B站收藏.canvas' &&
      T.resolvePlatformCanvasPath(sCustom, 'xhs') === '小红书/精选.canvas' &&
      T.resolvePlatformCanvasPath(sCustom, 'douyin') === 'douyin-fav.canvas' &&
      T.resolvePlatformCanvasPath(sCustom, 'twitter') === 'x-fav.canvas');

    /* 2) 分平台写入自动建白板 + 全平台收件箱统一 AI 话题拆分到同一目录 */
    const pFiles = new Map();
    const pFolders = new Set();
    const mkF = (p) => ({ path: p, extension: p.includes('.') ? p.split('.').pop() : '' });
    const pApp = {
      vault: {
        adapter: {
          basePath: '',
          exists: async (p) => pFiles.has(p) || pFolders.has(p),
          write: async (p, s) => pFiles.set(p, s),
          remove: async (p) => pFiles.delete(p),
        },
        getAbstractFileByPath: (p) => (pFiles.has(p) ? mkF(p) : pFolders.has(p) ? { path: p } : null),
        getFiles: () => Array.from(pFiles.keys()).map(mkF),
        read: async (f) => pFiles.get(f.path),
        modify: async (f, s) => pFiles.set(f.path, s),
        create: async (p, s) => {
          pFiles.set(p, s);
          return mkF(p);
        },
        createFolder: async (p) => pFolders.add(p),
      },
      workspace: { getLeavesOfType: () => [] },
    };

    const pMulti = new P(pApp, { id: 'sfb' });
    await pMulti.loadSettings();
    pMulti.settings.targetCanvas = 'x-fav.canvas';
    pMulti.settings.splitInboxByPlatform = true;
    pMulti.settings.platformCanvases = {
      douyin: 'douyin-fav.canvas',
      bilibili: 'bilibili-fav.canvas',
      xhs: '自定义小红书.canvas',
      twitter: 'x-fav.canvas',
    };
    pMulti.settings.aiSplit = true;
    pMulti.settings.aiSplitFolder = '';
    pMulti.settings.aiApiKey = 'sk-test';
    pMulti.queue = new Map();

    await pMulti.ingest([
      { id: 'BV1plat000001', platform: 'bilibili', title: 'B站 AI Agent 教程', author: 'UP', url: 'https://www.bilibili.com/video/BV1plat000001' },
      { id: '65f0a1b2c3d4e5f607182888', platform: 'xhs', title: '小红书 AI 工具分享', author: '薯', url: 'https://www.xiaohongshu.com/explore/65f0a1b2c3d4e5f607182888' },
      { id: '2000000000000000099', platform: 'twitter', title: '推特 美食探店', author: 'T', url: 'https://x.com/t/status/2000000000000000099' },
    ]);
    const writtenN = await pMulti.flushQueue({ force: true });
    check('分平台写入自动创建各平台独立收件箱白板且不混杂',
      writtenN === 3 &&
      pFiles.has('bilibili-fav.canvas') &&
      pFiles.has('自定义小红书.canvas') &&
      pFiles.has('x-fav.canvas') &&
      JSON.parse(pFiles.get('bilibili-fav.canvas')).nodes.length === 1 &&
      JSON.parse(pFiles.get('自定义小红书.canvas')).nodes.length === 1 &&
      JSON.parse(pFiles.get('x-fav.canvas')).nodes.length === 1,
      Array.from(pFiles.keys()));

    /* 3) 全平台统一 AI 整理：一次性汇总 3 个收件箱，把 B站和小红书同话题归进同一块全平台主题白板 */
    let calls = 0;
    let promptSeen = '';
    pMulti.aiCallOverride = async (_sys, user) => {
      calls++;
      if (calls === 1) {
        promptSeen = user;
        return '{"categories":["AI工具","美食"]}';
      }
      return '{"assign":{"0":"美食","1":"AI工具","2":"AI工具"}}';
    };
    const rUni = await pMulti.aiOrganize();
    const aiBoardNodes = JSON.parse(pFiles.get('x-fav-分类/AI工具.canvas') || '{"nodes":[]}').nodes;
    const foodBoardNodes = JSON.parse(pFiles.get('x-fav-分类/美食.canvas') || '{"nodes":[]}').nodes;
    check('全平台 AI 话题总结一次性汇总全部收件箱并拆进统一分类白板目录',
      rUni.ok === true &&
      promptSeen.includes('B站 AI Agent 教程') &&
      promptSeen.includes('小红书 AI 工具分享') &&
      promptSeen.includes('推特 美食探店') &&
      aiBoardNodes.length === 2 &&
      foodBoardNodes.length === 1,
      { rUni, aiCount: aiBoardNodes.length, foodCount: foodBoardNodes.length, keys: Array.from(pFiles.keys()) });

    /* 4) 跨平台收件箱累计满额触发自动 AI 整理 */
    pMulti.settings.autoAiOrganize = true;
    pMulti.settings.autoAiThreshold = 5;
    let autoCalls = 0;
    pMulti.aiCallOverride = async () => {
      autoCalls++;
      return '{"assign":{"0":"AI工具","1":"AI工具","2":"AI工具","3":"AI工具","4":"AI工具"}}';
    };
    await pMulti.ingest([
      { id: 'BV1plat000002', platform: 'bilibili', title: 'B1', author: 'U', url: 'https://www.bilibili.com/video/BV1plat000002' },
      { id: 'BV1plat000003', platform: 'bilibili', title: 'B2', author: 'U', url: 'https://www.bilibili.com/video/BV1plat000003' },
      { id: '65f0a1b2c3d4e5f607182889', platform: 'xhs', title: 'X1', author: 'S', url: 'https://www.xiaohongshu.com/explore/65f0a1b2c3d4e5f607182889' },
      { id: '65f0a1b2c3d4e5f607182890', platform: 'xhs', title: 'X2', author: 'S', url: 'https://www.xiaohongshu.com/explore/65f0a1b2c3d4e5f607182890' },
      { id: '2000000000000000100', platform: 'twitter', title: 'T1', author: 'T', url: 'https://x.com/t/status/2000000000000000100' },
    ]);
    await pMulti.flushQueue({ force: true });
    check('分平台收件箱累计张数达到阈值时自动触发全平台 AI 整理', autoCalls > 0, autoCalls);
  }

  console.log('\n[52] 推文样式悬浮预览卡片解析（Twitter / B站 / 小红书）');
  {
    const tw = T.parseCardPreview({
      nodes: [
        { type: 'file', file: 'video-covers/AI工具开源/twitter-2134157034715054248.jpg' },
        {
          type: 'text',
          text:
            '**开源安全工具集更新 #Security #OSS**\n\n' +
            '☣ KitPloit - Hacker Tools @KitPloit · 推特\n' +
            '收录 2026-12-20\n' +
            '#未分类\n' +
            '#AI工具\n\n' +
            '[▶ 打开原帖](https://x.com/KitPloit/status/2134157034715054248)',
        },
      ],
    });
    check('parseCardPreview 精确拆出推特作者名、@handle、封面、日期与非未分类标签',
      tw.platform === 'twitter' &&
      tw.authorName === '☣ KitPloit - Hacker Tools' &&
      tw.handle === '@KitPloit' &&
      tw.date === '2026-12-20' &&
      tw.coverPath === 'video-covers/AI工具开源/twitter-2134157034715054248.jpg' &&
      tw.tags.join(',') === 'AI工具' &&
      tw.url === 'https://x.com/KitPloit/status/2134157034715054248',
      tw);

    const bili = T.parseCardPreview({
      nodes: [
        {
          type: 'text',
          text:
            '**Winhance 系统设置工具**\n\n' +
            '乐乐宝藏库 · B站 · 0:33\n' +
            '收录 2026-12-24\n' +
            '#未分类\n\n' +
            '[▶ 打开原视频](https://www.bilibili.com/video/BV1q6m1zbEKY)',
        },
      ],
    });
    check('parseCardPreview 解析 B 站 UP 主、时长与链接',
      bili.platform === 'bilibili' &&
      bili.authorName === '乐乐宝藏库' &&
      bili.duration === '0:33' &&
      bili.url === 'https://www.bilibili.com/video/BV1q6m1zbEKY',
      bili);

    const xhs = T.parseCardPreview({
      nodes: [
        {
          type: 'text',
          text:
            '**iOS 永久签开源了**\n\n' +
            '就像风 · 小红书\n' +
            '收录 2026-12-24\n\n' +
            '[▶ 打开原帖](https://www.xiaohongshu.com/explore/6b27f70c000000002802082e?xsec_token=abc)\n' +
            '[🔍 按标题搜索](https://www.xiaohongshu.com/search_result?keyword=iOS)',
        },
      ],
    });
    check('parseCardPreview 同时提取小红书原帖与搜索兜底链接',
      xhs.platform === 'xhs' &&
      xhs.authorName === '就像风' &&
      /xsec_token=abc/.test(xhs.url) &&
      /search_result/.test(xhs.searchUrl),
      xhs);
  }

  console.log('\n[53] 过滤与清理失效收藏卡片（B 站已失效视频等）');
  {
    check('isJunkTitle 拦截「已失效视频 / 视频已失效 / 作品已删除」',
      T.isJunkTitle('已失效视频') === true &&
      T.isJunkTitle('视频已失效') === true &&
      T.isJunkTitle('作品已删除') === true &&
      T.isJunkTitle('正常教程标题') === false);

    const cFiles = new Map();
    const mkFile = (p) => ({ path: p, extension: p.endsWith('.canvas') ? 'canvas' : 'md' });
    const cApp = {
      vault: {
        getAbstractFileByPath: (p) => (cFiles.has(p) ? mkFile(p) : null),
        read: async (f) => cFiles.get(f.path),
        modify: async (f, s) => { cFiles.set(f.path, s); },
        create: async (p, s) => { cFiles.set(p, s); return mkFile(p); },
        createFolder: async () => {},
        adapter: { exists: async () => false, remove: async () => {} },
        getFiles: () => Array.from(cFiles.keys()).map(mkFile),
      },
      workspace: { getLeavesOfType: () => [], getActiveFile: () => null },
    };

    const pClean = new P(cApp, { id: 'social-favboard', dir: '.obsidian/plugins/social-favboard' });
    await pClean.loadSettings();
    pClean.queue = new Map();
    pClean.settings.autoWrite = false;
    await pClean.ingest([
      { id: 'BV1dead000001', platform: 'bilibili', title: '已失效视频', author: '账号已注销', url: 'https://www.bilibili.com/video/BV1dead000001' },
      { id: 'BV1good000001', platform: 'bilibili', title: '仍然可看的旧视频', author: '账号已注销', url: 'https://www.bilibili.com/video/BV1good000001' },
    ]);
    check('ingest 自动拦截「已失效视频」并保留标题正常的卡片',
      !pClean.queue.has('bilibili:BV1dead000001') && pClean.queue.has('bilibili:BV1good000001'),
      Array.from(pClean.queue.keys()));

    cFiles.set('bilibili-fav.canvas', JSON.stringify({
      nodes: [
        { id: 'img-dead', type: 'file', file: 'video-covers/bilibili-BV1dead000001.jpg', x: 0, y: 0, width: 220, height: 137 },
        { id: 'txt-dead', type: 'text', x: 0, y: 147, width: 220, height: 220, text: '**已失效视频**\n\n账号已注销 · B站 · 1:17:42\n收录 2026-12-24\n#未分类\n\n[▶ 打开原视频](https://www.bilibili.com/video/BV1dead000001)' },
        { id: 'txt-ok', type: 'text', x: 260, y: 0, width: 220, height: 220, text: '**辛德拉皮肤绘制过程**\n\n账号已注销 · B站 · 41:15\n收录 2026-12-24\n#未分类\n\n[▶ 打开原视频](https://www.bilibili.com/video/BV1jW411H7JT)' },
        { id: 'txt-short', type: 'text', x: 520, y: 0, width: 220, height: 180, text: '**赞**\n\nAlice @alice · 推特\n\n[▶ 打开原帖](https://x.com/alice/status/123)' },
      ],
      edges: [],
    }));

    const rClean = await T.cleanupCanvasInvalidCards(cApp, 'bilibili-fav.canvas', pClean.settings);
    const after = JSON.parse(cFiles.get('bilibili-fav.canvas'));
    check('cleanupCanvasInvalidCards 移除已失效视频及其配对封面，保留有效卡片与短标题推文',
      rClean.removed === 1 &&
      rClean.remaining === 2 &&
      after.nodes.length === 2 &&
      !after.nodes.some((n) => n.id === 'img-dead' || n.id === 'txt-dead') &&
      after.nodes.some((n) => n.id === 'txt-ok') &&
      after.nodes.some((n) => n.id === 'txt-short'),
      { rClean, ids: after.nodes.map((n) => n.id) });
  }

  console.log('\n[54] OpenCLI 初始全量模式 + 定时增量自动切换');
  {
    const { pathToFileURL } = require('url');
    const syncMod = await import(pathToFileURL(path.join(BASE, 'opencli-sync', 'sync.mjs')).href);

    const pInit = syncMod.parseArgs(['--init', '--only', 'bilibili,twitter', '--limit', '2000']);
    const pInc = syncMod.parseArgs(['--incremental', '--status', '--reset-init']);
    check('parseArgs 正确解析 --init / --incremental / --status / --reset-init 与大上限 --limit',
      pInit.full === true &&
      pInit.only.join(',') === 'bilibili,twitter' &&
      pInit.limit === 2000 &&
      pInc.incremental === true &&
      pInc.status === true &&
      pInc.resetInit === true,
      { pInit, pInc });

    const cfgAuto = { autoInit: true, limit: 30, fullLimit: 5000 };
    const stPartial = { initialized: { bilibili: { doneAt: '2026-12-25T00:00:00.000Z', total: 161 } } };
    const srcBili = { name: 'bilibili', platform: 'bilibili', allFolders: true, limit: 30 };
    const srcXhs = { name: 'xhs-saved', platform: 'xhs', tab: 'saved', limit: 30 };
    const srcTw = { name: 'twitter', platform: 'twitter', limit: 30 };

    check('autoInit 开启时：未初始化源自动走 full，已初始化源自动切回 incremental',
      syncMod.decideSourceMode(srcXhs, {}, cfgAuto, stPartial) === 'full' &&
      syncMod.decideSourceMode(srcBili, {}, cfgAuto, stPartial) === 'incremental',
      {
        xhs: syncMod.decideSourceMode(srcXhs, {}, cfgAuto, stPartial),
        bili: syncMod.decideSourceMode(srcBili, {}, cfgAuto, stPartial),
      });

    check('--init 强制全量、--incremental 强制增量均优先于 autoInit 状态',
      syncMod.decideSourceMode(srcBili, { full: true }, cfgAuto, stPartial) === 'full' &&
      syncMod.decideSourceMode(srcXhs, { incremental: true }, cfgAuto, stPartial) === 'incremental');

    const biliFullArgs = syncMod.buildOpenCliArgs(srcBili, 'full', cfgAuto, 0);
    const biliIncArgs = syncMod.buildOpenCliArgs(srcBili, 'incremental', cfgAuto, 0);
    const twFullArgs = syncMod.buildOpenCliArgs(srcTw, 'full', cfgAuto, 0, { resumeFile: 'r.json', outFile: 'o.jsonl' });
    const twIncArgs = syncMod.buildOpenCliArgs(srcTw, 'incremental', cfgAuto, 0);
    check('buildOpenCliArgs 为全量模式附加 --full / --all（推特带断点文件），增量模式只带小 limit',
      biliFullArgs.includes('--full') && biliFullArgs.includes('5000') &&
      !biliIncArgs.includes('--full') && biliIncArgs.includes('30') &&
      twFullArgs.includes('--all') && twFullArgs.includes('--resume-file') && twFullArgs.includes('--output-file') &&
      !twIncArgs.includes('--all') && twIncArgs.includes('30'),
      { biliFullArgs, biliIncArgs, twFullArgs, twIncArgs });

    const parsedJsonl = syncMod.parseJsonlRows('{"id":"1","text":"hi"}\n{"id":"1","text":"dup"}\nbad-line\n{"id":"2","text":"ok"}\n');
    check('parseJsonlRows 正确去重并忽略坏行',
      parsedJsonl.length === 2 && parsedJsonl[0].id === '1' && parsedJsonl[1].id === '2',
      parsedJsonl);
  }

  console.log(`\n========== ${pass} passed, ${fail} failed ==========`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('\n测试崩了：', e);
  process.exit(1);
});
