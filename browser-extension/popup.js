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
  });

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
