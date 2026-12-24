const $ = (id) => document.getElementById(id);

let paused = false;

function setMsg(text, isErr) {
  const el = $('msg');
  el.textContent = text || '';
  el.className = 'msg' + (isErr ? ' err' : '');
}

function renderPower() {
  const b = $('toggle');
  b.textContent = paused ? '恢复收集' : '暂停收集';
  b.className = 'power' + (paused ? ' paused' : '');
  $('powerHint').textContent = paused
    ? '已暂停，不扫描、不抓取、不发送'
    : '正在收集，滚动页面时自动抓取';
}

chrome.storage.local.get({ sfbPaused: false }, (v) => {
  paused = !!(v && v.sfbPaused);
  renderPower();
});

$('toggle').addEventListener('click', () => {
  paused = !paused;
  renderPower();
  chrome.storage.local.set({ sfbPaused: paused }, () => {
    chrome.runtime.sendMessage({ type: 'sfb-badge', paused: paused });
    setMsg(paused ? '已暂停，所有标签页立即停止抓取' : '已恢复收集');
  });
});

async function refresh() {
  chrome.runtime.sendMessage({ type: 'sfb-status' }, (res) => {
    if (chrome.runtime.lastError || !res) {
      $('statusText').textContent = '无法读取状态';
      return;
    }
    const dot = $('dot');
    dot.className = 'dot ' + (res.connected ? 'on' : 'off');
    $('statusText').textContent = res.connected
      ? '已连接 Obsidian 插件'
      : '未连接，请先启用 Obsidian 插件';
    const pending = res.pending || 0;
    $('pending').textContent = pending;
    $('tally').textContent = res.tally || 0;
    $('flush').disabled = pending === 0;
    $('port').textContent = res.port ? '127.0.0.1:' + res.port : '—';
    renderXCount(res.xCount || 0);
    renderXDl(res.xDl, res.xCount || 0);
  });

  askAuto('status');

  $('ver').textContent = 'v' + (chrome.runtime.getManifest ? chrome.runtime.getManifest().version : '?');

  /* 自检：最近抓到的一条链接长什么样，小红书有没有带上 xsec_token */
  chrome.storage.local.get('sfbLast', (st) => {
    const raw = (st && st.sfbLast && st.sfbLast.url) || '';
    const el = $('lastUrl');
    if (!raw) {
      el.textContent = '—';
      el.title = '';
      return;
    }
    if (/xiaohongshu\.com/.test(raw)) {
      el.textContent = /xsec_token=/.test(raw) ? '小红书 · 带 token ✓' : '小红书 · 缺 token ✗';
    } else if (/douyin\.com/.test(raw)) {
      el.textContent = '抖音 · 正常';
    } else if (/bilibili\.com/.test(raw)) {
      el.textContent = 'B站 · 正常';
    } else if (/\/\/(x|twitter)\.com\//.test(raw)) {
      el.textContent = '推特 · 正常';
    } else {
      el.textContent = raw.slice(0, 40);
    }
    el.title = raw;
  });
}

$('flush').addEventListener('click', () => {
  if ($('flush').disabled) return;
  setMsg('发送中…');
  chrome.runtime.sendMessage({ type: 'sfb-flush' }, (res) => {
    if (chrome.runtime.lastError || !res) {
      setMsg('发送失败', true);
      refresh();
      return;
    }
    if (!res.ok) {
      setMsg(res.error || '发送失败', true);
    } else if (!res.sent && !res.total) {
      setMsg('暂存里没有内容，无需重试');
    } else {
      setMsg(`已送达 ${res.sent} 条，暂存剩 ${res.total} 条。写入白板请在插件面板操作`);
    }
    refresh();
  });
});

$('clear').addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'sfb-clear' }, () => {
    setMsg('已清空暂存');
    refresh();
  });
});

/* ---------- 自动滚动 ----------
 * 状态存在页面那一侧（content.js），弹窗只是遥控器：关掉弹窗不影响滚动。
 * 只控制当前标签页，其他标签页不受影响。 */
const AUTO_REASON = {
  end: '到底了，已自动停止',
  caught: '已接上上次的进度，往下都是已收过的内容，已自动停止',
  stalled: '滚到底后 2 分钟都没加载出下一页，已停止（可以手动滚一下再开始）',
  limited: '书签接口报错或被限流，已停止，过一会儿再试',
  left: '离开了列表页，已停止',
  paused: '收集已暂停，无法自动滚动',
  notpage: '这个页面不是收藏 / 书签列表页',
  user: '已停止',
};
let autoRunning = false;

function autoSec() {
  const n = Math.round(Number($('autoSec').value));
  if (!Number.isFinite(n)) return 8;
  return Math.max(3, Math.min(300, n));
}

const AUTO_HINT =
  '直接滚到列表底部触发下一页，每页间隔为设定秒数。抖音 / 小红书 / B站 / 推特均支持增量模式，连续 2 页全为已收过的内容或到底自动停。关掉弹窗也会继续，刷新页面即停止。';

function freshText(st) {
  return typeof st.fresh === 'number' && st.fresh > 0 ? ` · 新增 ${st.fresh}` : '';
}

/* 弹窗文件每次打开都从磁盘现读，但注入网页的脚本要「重新加载扩展」才换新。
   只更新了文件、没点刷新箭头时，弹窗是新的、页面脚本是旧的，两边对不上。
   拿磁盘上的 manifest 版本和浏览器已加载的版本比一下就能看出来。 */
let extStale = '';
try {
  fetch(chrome.runtime.getURL('manifest.json'))
    .then((r) => r.json())
    .then((m) => {
      const loaded = chrome.runtime.getManifest().version;
      if (m && m.version && m.version !== loaded) extStale = m.version;
    })
    .catch(() => {});
} catch (e) {
  /* 读不到就不提示 */
}

function renderAuto(st, why) {
  const btn = $('autoBtn');
  if (!st) {
    /* 当前标签页联系不上内容脚本。两种情况要分开说，否则用户不知道该干什么：
       reload —— 是支持的网站，但页面是在安装 / 刷新扩展之前打开的，旧脚本已失效
       site   —— 根本不是支持的网站 */
    autoRunning = false;
    btn.disabled = true;
    btn.textContent = '开始自动滚动';
    $('autoSec').disabled = false;
    if (why === 'reload' && extStale) {
      $('autoState').textContent = '请先重新加载扩展';
      $('autoHint').textContent =
        `扩展文件已更新到 v${extStale}，但浏览器里跑的还是旧版。到 chrome://extensions（Edge 是 edge://extensions）点 Social Favboard 卡片上的刷新箭头，再按 F5 刷新这个页面。`;
    } else if (why === 'reload') {
      $('autoState').textContent = '请先刷新此页面';
      $('autoHint').textContent = '这个页面是在安装或刷新扩展之前打开的，按 F5 刷新一下页面，再点开这个弹窗。';
    } else {
      $('autoState').textContent = '不是支持的网站';
      $('autoHint').textContent = '请先切到抖音 / B站 / 小红书的收藏页，或 x.com/i/bookmarks，再点开这个弹窗。';
    }
    return;
  }
  $('autoHint').textContent = AUTO_HINT;
  autoRunning = !!st.running;
  btn.disabled = !autoRunning && !st.pageOk;
  btn.textContent = autoRunning ? '停止自动滚动' : '开始自动滚动';
  $('autoSec').disabled = autoRunning;
  if (autoRunning) {
    $('autoState').textContent = `已滚 ${st.rounds} 次 · 本页 ${st.count} 条${freshText(st)}`;
  } else if (st.reason && AUTO_REASON[st.reason]) {
    $('autoState').textContent =
      st.reason === 'end'
        ? `到底了 · 本页 ${st.count} 条${freshText(st)}`
        : st.reason === 'caught'
          ? `已接上进度${freshText(st) || ' · 没有新内容'}`
          : AUTO_REASON[st.reason];
  } else {
    $('autoState').textContent = st.pageOk ? '未开启' : '不是列表页';
  }
}

function askAuto(cmd, done) {
  try {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs && tabs[0];
      if (chrome.runtime.lastError || !tab || tab.id === undefined) {
        renderAuto(null, 'site');
        return;
      }
      /* 没申请 tabs 权限时，只有 host_permissions 里的网站才看得到 tab.url ——
         正好用来判断「是支持的网站但脚本没在跑」 */
      const supported = !!tab.url;
      chrome.tabs.sendMessage(tab.id, { type: 'sfb-auto', cmd: cmd, sec: autoSec(), incr: $('autoIncr').checked }, (res) => {
        if (chrome.runtime.lastError || !res) {
          renderAuto(null, supported ? 'reload' : 'site');
          return;
        }
        renderAuto(res);
        if (done) done(res);
      });
    });
  } catch (e) {
    renderAuto(null);
  }
}

chrome.storage.local.get({ sfbAutoSec: 8, sfbAutoIncr: true }, (v) => {
  $('autoSec').value = Math.max(3, Math.min(300, Number(v && v.sfbAutoSec) || 8));
  $('autoIncr').checked = !v || v.sfbAutoIncr !== false;
});

$('autoIncr').addEventListener('change', () => {
  chrome.storage.local.set({ sfbAutoIncr: $('autoIncr').checked });
});

$('autoSec').addEventListener('change', () => {
  const n = autoSec();
  $('autoSec').value = n;
  chrome.storage.local.set({ sfbAutoSec: n });
});

$('autoBtn').addEventListener('click', () => {
  if ($('autoBtn').disabled) return;
  askAuto(autoRunning ? 'stop' : 'start', (st) => {
    if (st.running) setMsg(`已开始自动滚动，每加载一页后等约 ${st.sec} 秒`);
    else setMsg(AUTO_REASON[st.reason] || '已停止', st.reason === 'paused' || st.reason === 'notpage');
  });
});

/* ---------- 导出推特书签 ----------
 * 数据来自后台的存档（sfbXArchive），在弹窗里拼成文件直接下载，不经过任何服务器。 */
function renderXCount(n) {
  $('xCount').textContent = n;
  for (const id of ['xJson', 'xCsv', 'xMd', 'xClear']) $(id).disabled = n === 0;
}

function csvCell(v) {
  let s = String(v === undefined || v === null ? '' : v);
  /* 以 = + - @ 开头的单元格会被 Excel 当公式执行，推文正文是别人写的，前面垫个单引号 */
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
}

const X_FORMATS = {
  json: {
    ext: 'json',
    mime: 'application/json',
    build: (items) => JSON.stringify(items, null, 2),
  },
  csv: {
    ext: 'csv',
    mime: 'text/csv',
    build: (items) => {
      const head = ['id', 'url', 'author', 'handle', 'text', 'createdAt', 'savedAt', 'media', 'tags'];
      const rows = items.map((it) =>
        [
          it.id,
          it.url,
          it.author,
          it.handle,
          it.text,
          it.createdAt,
          it.savedAt ? new Date(it.savedAt).toISOString() : '',
          (it.media || []).join(' '),
          (it.tags || []).join(' '),
        ]
          .map(csvCell)
          .join(',')
      );
      /* BOM：没有它 Excel 打开中文是乱码 */
      return '﻿' + [head.join(',')].concat(rows).join('\r\n');
    },
  },
  md: {
    ext: 'md',
    mime: 'text/markdown',
    build: (items) => {
      const out = ['# 推特书签', '', `共 ${items.length} 条，导出于 ${new Date().toLocaleString()}`, ''];
      for (const it of items) {
        const day = it.createdAt ? ' · ' + it.createdAt.slice(0, 10) : '';
        out.push(`## ${it.author || '@' + (it.handle || '?')}${day}`, '');
        if (it.text) out.push(it.text.split('\n').map((l) => '> ' + l).join('\n'), '');
        for (const m of it.media || []) out.push(`![](${m})`);
        if ((it.media || []).length) out.push('');
        if ((it.tags || []).length) out.push(it.tags.map((t) => '#' + t).join(' '), '');
        out.push(`[打开原帖](${it.url})`, '');
      }
      return out.join('\n');
    },
  },
};

function exportX(kind) {
  const fmt = X_FORMATS[kind];
  chrome.runtime.sendMessage({ type: 'sfb-x-export' }, (res) => {
    if (chrome.runtime.lastError || !res || !res.ok) {
      setMsg('读取已存书签失败', true);
      return;
    }
    const items = res.items || [];
    if (!items.length) {
      setMsg('还没有存到推特书签，先去书签页往下滚');
      return;
    }
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
    const blobUrl = URL.createObjectURL(new Blob([fmt.build(items)], { type: fmt.mime + ';charset=utf-8' }));
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = `twitter-bookmarks-${stamp}.${fmt.ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
    setMsg(`已导出 ${items.length} 条推特书签`);
  });
}

/* ---------- 下载原图 ----------
 * 实际下载在后台做（弹窗一关就没了），这里只负责开始 / 停止和显示进度。 */
let xDlRunning = false;

function renderXDl(d, count) {
  const b = $('xImg');
  xDlRunning = !!(d && d.running);
  if (xDlRunning) {
    b.disabled = false;
    b.textContent = `停止下载（${d.done + d.failed}/${d.total}）`;
  } else {
    b.disabled = count === 0;
    b.textContent = '下载全部原图';
  }
}

$('xImg').addEventListener('click', () => {
  if ($('xImg').disabled) return;
  if (xDlRunning) {
    chrome.runtime.sendMessage({ type: 'sfb-x-download-stop' }, () => {
      void chrome.runtime.lastError;
      setMsg('已停止下载，再点一次会从没下的继续');
      refresh();
    });
    return;
  }
  chrome.runtime.sendMessage({ type: 'sfb-x-download' }, (res) => {
    if (chrome.runtime.lastError || !res) {
      setMsg('启动下载失败', true);
      return;
    }
    if (!res.ok) setMsg(res.error || '启动下载失败', true);
    else if (!res.total) setMsg('没有需要下载的图片（都下过了，或已存书签里没有图片）');
    else setMsg(`开始下载 ${res.total} 张原图，保存到「下载/twitter-bookmarks」`);
    refresh();
  });
});

/* 诊断文件：最近的书签接口响应（含原文）和统计，用来排查漏抓 */
$('xDebug').addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'sfb-x-debug-export' }, (res) => {
    if (chrome.runtime.lastError || !res || !res.ok) {
      setMsg('读取诊断记录失败', true);
      return;
    }
    const out = {
      version: chrome.runtime.getManifest().version,
      exportedAt: new Date().toISOString(),
      archiveCount: res.archiveCount,
      gql: res.debug.gql || {},
      recs: res.debug.recs || [],
    };
    const blobUrl = URL.createObjectURL(new Blob([JSON.stringify(out, null, 1)], { type: 'application/json;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = 'sfb-x-debug.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
    setMsg(`已导出诊断文件（${out.recs.length} 个响应记录）`);
  });
});

$('xJson').addEventListener('click', () => exportX('json'));
$('xCsv').addEventListener('click', () => exportX('csv'));
$('xMd').addEventListener('click', () => exportX('md'));

/* 清空不可恢复，所以要点两次：第一次只是把按钮变成确认 */
let xClearArmed = null;
$('xClear').addEventListener('click', () => {
  const b = $('xClear');
  if (!xClearArmed) {
    b.textContent = '再点一次确认清空（不可恢复）';
    xClearArmed = setTimeout(() => {
      xClearArmed = null;
      b.textContent = '清空已存推特书签';
    }, 4000);
    return;
  }
  clearTimeout(xClearArmed);
  xClearArmed = null;
  b.textContent = '清空已存推特书签';
  chrome.runtime.sendMessage({ type: 'sfb-x-clear' }, () => {
    setMsg('已清空已存推特书签');
    refresh();
  });
});

/* 数字要「及时」：抓取一发生就更新，不等下一次轮询 */
try {
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== 'local' || !ch) return;
    if (ch.sfbXArchive) {
      const xs = ch.sfbXArchive.newValue;
      renderXCount(Array.isArray(xs) ? xs.length : 0);
    }
    if (ch.sfbTally) {
      const t = ch.sfbTally.newValue || {};
      $('tally').textContent = t.n || 0;
    }
    if (ch.sfbPending) {
      const arr = ch.sfbPending.newValue;
      const n = Array.isArray(arr) ? arr.length : 0;
      $('pending').textContent = n;
      $('flush').disabled = n === 0;
    }
  });
} catch (e) {
  /* 旧内核没有 onChanged，靠 1.5s 轮询兜底 */
}

refresh();
setInterval(refresh, 1500);
