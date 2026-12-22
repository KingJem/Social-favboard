/**
 * inject.js —— 运行在页面主世界（MAIN world）
 *
 * 挂在真实页面的 fetch / XHR 上，把页面自己拉到的列表响应抄一份。
 * 它不发任何请求，只是旁听。
 */
(function () {
  if (window.__sfbInjected) return;
  window.__sfbInjected = true;

  /* 末尾一段是推特（X）书签：/i/api/graphql/<hash>/Bookmarks、BookmarkFolderTimeline、BookmarkSearchTimeline。
     只认书签列表查询，排除写操作和 BookmarkFoldersSlice 等文件夹元数据查询；且仅在书签/历史页生效。 */
  var WATCH = /aweme\/v1\/web\/aweme\/(favorite|collection)|fav\/resource\/list|note\/user_posted|user_posted|user\/collected|user\/liked|note\/feed|liked_list|collect_list|\/graphql\/[^\/?]+\/(?!Create|Delete|Remove|Add|Edit|Update)[A-Za-z]*Bookmark/i;
  var X_META = /\/graphql\/[^\/?]+\/[A-Za-z]*Bookmark(?:Folders?Slice|Folders?List|Folders?(?:[?#]|$))/i;

  /* 小红书的接口全在 /api/sns/web 下，但路径改得很勤。
     这里把整段 API 都旁听：响应里只要出现 xsec_token，会被 content.js 的
     通用挖掘逻辑捡出来，不用猜具体字段、也不额外发请求。 */
  var TOKEN_WATCH = /\/api\/sns\/web|edith\.xiaohongshu\.com/i;

  var IS_X = /(^|\.)(x|twitter)\.com$/i.test((location && location.hostname) || '');
  var IS_X_PAGE = IS_X || /^https?:\/\/([^\/]+\.)?(x|twitter)\.com(\/|$)/i.test((location && location.href) || '');

  function xPath() {
    try {
      if (location && location.pathname) return String(location.pathname);
      return String((location && location.href) || '').replace(/^https?:\/\/[^\/?#]+/i, '');
    } catch (e) {
      return '';
    }
  }

  function isXBookmarkPage() {
    return /^\/i\/(bookmarks|history)(\/|$)/i.test(xPath());
  }

  function shouldWatch(u) {
    var s = String(u || '');
    if (IS_X_PAGE) {
      if (!isXBookmarkPage()) return false;
      if (X_META.test(s)) return false;
    }
    return WATCH.test(s) || TOKEN_WATCH.test(s);
  }

  /* 本脚本在 document_start 就挂上了，content.js 要到 document_idle 才开始听。
     这中间页面发的请求（通常正是列表的第一页）以前会直接丢掉。
     现在先缓存，等 content.js 说「我好了」再补发一遍；那边按 id 去重，重复无害。 */
  var ready = false;
  var buffer = [];

  function post(msg) {
    if (!ready && buffer.length < 60) buffer.push(msg);
    try {
      window.postMessage(msg, '*');
    } catch (e) {
      /* 循环引用等，忽略这一条 */
    }
  }

  window.addEventListener('message', function (ev) {
    if (ev.source !== window || !ev.data || ev.data.__sfbReady !== 1 || ready) return;
    ready = true;
    var old = buffer;
    buffer = [];
    for (var i = 0; i < old.length; i++) {
      try {
        window.postMessage(old[i], '*');
      } catch (e) {}
    }
  });

  function relay(url, data) {
    if (!data) return;
    post({ __sfbBridge: 1, u: String(url).slice(0, 300), d: data });
  }

  /* 诊断用：只在推特书签/历史页，把页面发过的 graphql 查询「名字」报给 content.js（不含任何内容）。
     X 改了书签接口的名字时，靠这个才知道该认哪个。 */
  function noteGql(u) {
    if (!IS_X || !isXBookmarkPage()) return;
    try {
      var m = String(u || '').match(/\/graphql\/[^\/?]+\/([A-Za-z0-9_]+)/);
      if (m) post({ __sfbBridge: 1, gql: m[1] });
    } catch (e) {}
  }

  /* ---------- fetch ---------- */
  var origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function () {
      var args = arguments;
      var p = origFetch.apply(this, args);
      try {
        var u = typeof args[0] === 'string' ? args[0] : args[0] && args[0].url;
        noteGql(u);
        if (shouldWatch(u || '')) {
          p.then(function (res) {
            try {
              res.clone().json().then(function (j) {
                relay(u, j);
              }).catch(function () {});
            } catch (e) {}
          }).catch(function () {});
        }
      } catch (e) {}
      return p;
    };
  }

  /* ---------- XMLHttpRequest ---------- */
  var XO = XMLHttpRequest.prototype.open;
  var XS = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (method, url) {
    this.__sfbUrl = url;
    noteGql(url);
    return XO.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function () {
    var self = this;
    try {
      self.addEventListener('load', function () {
        try {
          if (!shouldWatch(self.__sfbUrl || '')) return;
          /* responseType 为 json 时读 responseText 会抛异常，以前这种响应整条丢掉 */
          var rt = self.responseType;
          if (rt === 'json') {
            relay(self.__sfbUrl, self.response);
          } else if ((!rt || rt === 'text') && self.responseText) {
            relay(self.__sfbUrl, JSON.parse(self.responseText));
          }
        } catch (e) {}
      });
    } catch (e) {}
    return XS.apply(this, arguments);
  };

  /* ---------- 地址栏 ----------
     点开笔记时，前端会把带 xsec_token 的地址推进 history。
     这是 token 最可靠的来源：只看当前地址，不发任何请求。 */
  function sendNav() {
    try {
      var h = String(location.href || '');
      if (h.indexOf('xsec_token=') >= 0) {
        window.postMessage({ __sfbBridge: 1, nav: h.slice(0, 1500) }, '*');
      }
    } catch (e) {
      /* ignore */
    }
  }

  ['pushState', 'replaceState'].forEach(function (k) {
    var orig = history[k];
    if (typeof orig === 'function') {
      history[k] = function () {
        var r = orig.apply(this, arguments);
        sendNav();
        return r;
      };
    }
  });

  window.addEventListener('popstate', sendNav);
  window.addEventListener('hashchange', sendNav);
  sendNav();
})();
