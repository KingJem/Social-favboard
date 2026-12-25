#!/usr/bin/env node
/**
 * Social Favboard × OpenCLI 初始全量 + 定时增量同步脚本（零第三方依赖）
 *
 * 用法：
 *   node opencli-sync/sync.mjs                       按 config.json 运行（若开启 autoInit，未初始化源自动走初始全量，之后定时均走增量）
 *   node opencli-sync/sync.mjs --init                强制对启用源执行「初始全量模式」（加载收藏夹全部条目直到末尾）
 *   node opencli-sync/sync.mjs --full --only bilibili  仅对指定源强制全量同步
 *   node opencli-sync/sync.mjs --incremental         强制只走「增量模式」（即使尚未完成初始全量）
 *   node opencli-sync/sync.mjs --status              查看各同步源初始化状态与离线暂存数量
 *   node opencli-sync/sync.mjs --reset-init          清除初始化记录（可配合 --only 仅重置某平台）
 *   node opencli-sync/sync.mjs --dry-run             试跑：只抓并统计新增，不推送不落盘
 *   node opencli-sync/sync.mjs --only bilibili,xhs-saved --limit 10
 *   node opencli-sync/sync.mjs --install-adapters    安装/更新 favboard 适配器到 ~/.opencli/clis/favboard
 *   node opencli-sync/sync.mjs --install-schedule --every-hours 6
 *   node opencli-sync/sync.mjs --install-schedule --daily 21:00
 *   node opencli-sync/sync.mjs --uninstall-schedule
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const OPENCLI_HOME = path.join(os.homedir(), '.opencli');
const PENDING_FILE = path.join(OPENCLI_HOME, 'favboard-pending.json');
const KNOWN_FILE = path.join(OPENCLI_HOME, 'favboard-known.json');
const STATE_FILE = path.join(OPENCLI_HOME, 'favboard-state.json');
const LOG_FILE = path.join(OPENCLI_HOME, 'favboard-sync.log');
const ADAPTER_SRC_DIR = path.join(__dirname, 'adapters', 'favboard');
const ADAPTER_DST_DIR = path.join(OPENCLI_HOME, 'clis', 'favboard');
const CONFIG_FILE = path.join(__dirname, 'config.json');
const EXAMPLE_CONFIG = path.join(__dirname, 'config.example.json');
const TASK_NAME = 'SocialFavboardOpenCliSync';
const APP_TAG = 'social-favboard';

function nowStr() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function log(msg) {
  const line = `[${nowStr()}] ${msg}`;
  console.log(line);
  try {
    fs.mkdirSync(OPENCLI_HOME, { recursive: true });
    fs.appendFileSync(LOG_FILE, line + '\n', 'utf8');
  } catch {
    /* ignore */
  }
}

export function parseArgs(argv) {
  const out = {
    dryRun: false,
    full: false,
    incremental: false,
    status: false,
    resetInit: false,
    only: null,
    limit: 0,
    installAdapters: false,
    installSchedule: false,
    uninstallSchedule: false,
    everyHours: 0,
    daily: '',
    configPath: CONFIG_FILE,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') out.dryRun = true;
    else if (a === '--init' || a === '--full') out.full = true;
    else if (a === '--incremental') out.incremental = true;
    else if (a === '--status') out.status = true;
    else if (a === '--reset-init') out.resetInit = true;
    else if (a === '--install-adapters') out.installAdapters = true;
    else if (a === '--install-schedule') out.installSchedule = true;
    else if (a === '--uninstall-schedule') out.uninstallSchedule = true;
    else if (a === '--only' && argv[i + 1]) out.only = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--limit' && argv[i + 1]) out.limit = Math.max(1, Math.min(10000, Number(argv[++i]) || 0));
    else if (a === '--every-hours' && argv[i + 1]) out.everyHours = Math.max(1, Math.min(24, Number(argv[++i]) || 0));
    else if (a === '--daily' && argv[i + 1]) out.daily = String(argv[++i]).trim();
    else if (a === '--config' && argv[i + 1]) out.configPath = path.resolve(argv[++i]);
  }
  return out;
}

/**
 * 决定单个同步源本次应使用的模式：'full'（初始全量）或 'incremental'（定时增量）
 * 优先级：--init/--full > --incremental > (autoInit && 未完成过初始化) > incremental
 */
export function decideSourceMode(src, opts, cfg, state) {
  if (opts && opts.full) return 'full';
  if (opts && opts.incremental) return 'incremental';
  const autoInit =
    src && typeof src.autoInit === 'boolean'
      ? src.autoInit
      : Boolean(cfg && cfg.autoInit);
  const doneMap = (state && state.initialized) || {};
  if (autoInit && src && src.name && !doneMap[src.name]) {
    return 'full';
  }
  return 'incremental';
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
}

function loadState() {
  const st = readJson(STATE_FILE, null);
  if (st && typeof st === 'object' && st.initialized && typeof st.initialized === 'object') {
    return st;
  }
  return { initialized: {} };
}

function loadConfig(configPath) {
  if (!fs.existsSync(configPath) && fs.existsSync(EXAMPLE_CONFIG)) {
    fs.copyFileSync(EXAMPLE_CONFIG, configPath);
  }
  const cfg = readJson(configPath, null);
  if (!cfg || !Array.isArray(cfg.sources)) {
    throw new Error(`配置文件无效: ${configPath}`);
  }
  return cfg;
}

function installAdapters() {
  if (!fs.existsSync(ADAPTER_SRC_DIR)) {
    throw new Error(`未找到适配器源码目录: ${ADAPTER_SRC_DIR}`);
  }
  fs.mkdirSync(ADAPTER_DST_DIR, { recursive: true });
  const files = fs.readdirSync(ADAPTER_SRC_DIR).filter((f) => f.endsWith('.js'));
  for (const f of files) {
    fs.copyFileSync(path.join(ADAPTER_SRC_DIR, f), path.join(ADAPTER_DST_DIR, f));
  }
  log(`已安装 ${files.length} 个 favboard 适配器到 ${ADAPTER_DST_DIR}: ${files.join(', ')}`);
}

function resolveOpenCliBin() {
  if (process.platform === 'win32') {
    const candidates = [
      path.join(os.homedir(), 'bin', 'opencli.cmd'),
      path.join(path.dirname(process.execPath), 'opencli.cmd'),
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
    return 'opencli.cmd';
  }
  return 'opencli';
}

function runOpenCli(args, timeoutMs = 90000, { allowEmptyStdout = false } = {}) {
  const bin = resolveOpenCliBin();
  const spawnOpts = {
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  };
  const res =
    process.platform === 'win32'
      ? spawnSync('cmd.exe', ['/d', '/s', '/c', bin, ...args], spawnOpts)
      : spawnSync(bin, args, spawnOpts);

  const stdout = String(res.stdout || '').trim();
  const stderr = String(res.stderr || '').trim();
  if (res.error) throw res.error;

  let parsed = null;
  const start = stdout.indexOf('{');
  if (start !== -1) {
    try {
      parsed = JSON.parse(stdout.slice(start));
    } catch {
      /* ignore */
    }
  }
  if (!parsed) {
    if (allowEmptyStdout && res.status === 0) return [];
    throw new Error(`opencli 输出无法解析 (exit=${res.status}): ${(stderr || stdout).slice(0, 300)}`);
  }
  if (parsed.ok === false) {
    const err = parsed.error || {};
    throw new Error(`${err.code || 'ERROR'}: ${err.message || 'unknown error'}${err.hint ? ' (' + err.hint + ')' : ''}`);
  }
  return Array.isArray(parsed.data) ? parsed.data : [];
}

export function parseJsonlRows(text) {
  const out = [];
  const seen = new Set();
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    try {
      const obj = JSON.parse(line);
      if (!obj || typeof obj !== 'object') continue;
      const id = obj.id != null ? String(obj.id) : '';
      if (id && seen.has(id)) continue;
      if (id) seen.add(id);
      out.push(obj);
    } catch {
      /* ignore malformed line */
    }
  }
  return out;
}

export function normalizeTwitterRow(row) {
  if (!row || !row.id) return null;
  const text = String(row.text || '').replace(/\s+/g, ' ').trim();
  const posters = Array.isArray(row.media_posters) ? row.media_posters : [];
  const mediaUrls = Array.isArray(row.media_urls) ? row.media_urls : [];
  const media = Array.isArray(row.media)
    ? row.media
    : Array.isArray(row.photos)
      ? row.photos
      : [];
  const firstMedia = posters[0] || mediaUrls[0] || media[0];
  const cover =
    (typeof firstMedia === 'string'
      ? firstMedia
      : firstMedia && (firstMedia.url || firstMedia.media_url_https || firstMedia.thumbnail)) ||
    (typeof row.thumbnail === 'string' ? row.thumbnail : '') ||
    '';
  const durMs = Array.isArray(row.media_durations) ? Number(row.media_durations[0]) || 0 : 0;
  const handle = String(row.author || '').replace(/^@/, '');
  const display = String(row.name || '').trim();
  return {
    id: String(row.id),
    platform: 'twitter',
    title: text.slice(0, 140) || `推文 ${row.id}`,
    author: display && handle ? `${display} (@${handle})` : display || (handle ? `@${handle}` : ''),
    cover: String(cover).replace(/^http:/, 'https:'),
    url: String(row.url || (handle ? `https://x.com/${handle}/status/${row.id}` : `https://x.com/i/status/${row.id}`)),
    duration: durMs > 0 ? Math.round(durMs / 1000) : 0,
    tags: (text.match(/#[^\s#]+/g) || []).map((s) => s.slice(1)).slice(0, 10),
  };
}

export function buildOpenCliArgs(src, mode, cfg, overrideLimit, twitterFiles) {
  const isFull = mode === 'full';
  const incLimit = overrideLimit || Number(src.limit) || Number(cfg && cfg.limit) || 30;
  const fullLimit = overrideLimit || Number(src.fullLimit) || Number(cfg && cfg.fullLimit) || 5000;
  const limit = isFull ? fullLimit : incLimit;

  if (src.platform === 'bilibili') {
    const args = ['favboard', 'bilibili', '--limit', String(limit)];
    if (isFull) args.push('--full');
    if (src.fid) args.push('--fid', String(src.fid));
    else if (src.allFolders !== false) args.push('--all');
    return args;
  }
  if (src.platform === 'xhs') {
    const tab = src.tab === 'liked' ? 'liked' : 'saved';
    const args = ['favboard', 'xhs', '--tab', tab, '--limit', String(limit)];
    if (isFull) args.push('--full');
    return args;
  }
  if (src.platform === 'douyin') {
    const tab = src.tab === 'collection' ? 'collection' : 'favorite';
    const args = ['favboard', 'douyin', '--tab', tab, '--limit', String(limit)];
    if (isFull) args.push('--full');
    return args;
  }
  if (src.platform === 'twitter') {
    if (isFull) {
      const maxPages = Math.max(10, Number(src.maxPages) || Number(cfg && cfg.fullMaxPages) || 150);
      const args = ['twitter', 'bookmarks', '--all', '--max-pages', String(maxPages)];
      if (twitterFiles && twitterFiles.resumeFile && twitterFiles.outFile) {
        args.push('--resume-file', twitterFiles.resumeFile, '--output-file', twitterFiles.outFile);
      }
      return args;
    }
    return ['twitter', 'bookmarks', '--limit', String(limit)];
  }
  throw new Error(`不支持的平台: ${src.platform}`);
}

function fetchSource(src, mode, cfg, overrideLimit) {
  const isFull = mode === 'full';
  const timeoutMs = isFull
    ? Math.max(120000, (Number(src.fullTimeoutSec) || Number(cfg && cfg.fullTimeoutSec) || 600) * 1000)
    : 90000;

  if (src.platform === 'twitter' && isFull) {
    fs.mkdirSync(OPENCLI_HOME, { recursive: true });
    const resumeFile = path.join(OPENCLI_HOME, `twitter-${src.name || 'bookmarks'}-resume.json`);
    const outFile = path.join(OPENCLI_HOME, `twitter-${src.name || 'bookmarks'}-full.jsonl`);
    const args = buildOpenCliArgs(src, mode, cfg, overrideLimit, { resumeFile, outFile });
    const stdoutRows = runOpenCli(args, timeoutMs, { allowEmptyStdout: true });
    let rows = stdoutRows;
    if (fs.existsSync(outFile)) {
      const fileRows = parseJsonlRows(fs.readFileSync(outFile, 'utf8'));
      if (fileRows.length >= rows.length) rows = fileRows;
    }
    /* 全量成功后再清理断点文件，这样中途失败时下次重跑可断点续传 */
    for (const tmp of [resumeFile, outFile]) {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {
        /* ignore */
      }
    }
    return rows.map(normalizeTwitterRow).filter(Boolean);
  }

  const args = buildOpenCliArgs(src, mode, cfg, overrideLimit);
  const rows = runOpenCli(args, timeoutMs);
  if (src.platform === 'twitter') {
    return rows.map(normalizeTwitterRow).filter(Boolean);
  }
  return rows;
}

async function discoverObsidian(ports) {
  for (const port of ports || [27123, 27124, 27125, 27126, 27127, 27128]) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/ping`, { signal: AbortSignal.timeout(1500) });
      if (!r.ok) continue;
      const j = await r.json();
      if (j && j.app === APP_TAG) {
        return { port, token: j.token || '' };
      }
    } catch {
      /* next port */
    }
  }
  return null;
}

async function fetchRemoteSynced(bridge, platform) {
  if (!bridge) return null;
  try {
    const r = await fetch(
      `http://127.0.0.1:${bridge.port}/synced?platform=${encodeURIComponent(platform)}`,
      {
        headers: { 'X-SFB-Token': bridge.token },
        signal: AbortSignal.timeout(3000),
      }
    );
    if (!r.ok) return null;
    const j = await r.json();
    if (j && j.ok && Array.isArray(j.ids)) return j.ids.map(String);
  } catch {
    /* ignore */
  }
  return null;
}

async function postCollect(bridge, items) {
  const r = await fetch(`http://127.0.0.1:${bridge.port}/collect`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-SFB-Token': bridge.token,
    },
    body: JSON.stringify({ items }),
    signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) throw new Error(`Obsidian /collect 返回 HTTP ${r.status}`);
  return await r.json();
}

/** 大批量初始同步时分片推送，避免单次请求体过大；中途失败返回未发送余量 */
async function postCollectBatched(bridge, items, chunkSize = 100) {
  let accepted = 0;
  for (let i = 0; i < items.length; i += chunkSize) {
    const slice = items.slice(i, i + chunkSize);
    try {
      const r = await postCollect(bridge, slice);
      accepted += r.accepted ?? slice.length;
      if (items.length > chunkSize) {
        log(`  分片推送进度: ${Math.min(i + slice.length, items.length)}/${items.length}`);
      }
    } catch (e) {
      return { accepted, remaining: items.slice(i), error: e };
    }
  }
  return { accepted, remaining: [], error: null };
}

function mergePending(pending, items) {
  const map = new Map(pending.map((x) => [`${x.platform}:${x.id}`, x]));
  for (const it of items) map.set(`${it.platform}:${it.id}`, it);
  return Array.from(map.values()).slice(-20000);
}

function registerSchedule(opts) {
  if (process.platform !== 'win32') {
    throw new Error('自动注册定时任务目前仅支持 Windows（macOS/Linux 请使用 crontab）');
  }
  const nodeExe = process.execPath;
  const tr = `"${nodeExe}" "${__filename}"`;
  const cmdArgs = ['/Create', '/TN', TASK_NAME, '/TR', tr, '/F'];
  if (opts.daily) {
    if (!/^\d{2}:\d{2}$/.test(opts.daily)) {
      throw new Error(`--daily 格式需为 HH:MM（例如 21:00），收到: ${opts.daily}`);
    }
    cmdArgs.push('/SC', 'DAILY', '/ST', opts.daily);
  } else {
    const hours = opts.everyHours || 6;
    cmdArgs.push('/SC', 'HOURLY', '/MO', String(hours));
  }
  execFileSync('schtasks', cmdArgs, { stdio: 'inherit' });
  log(
    `已注册 Windows 定时任务 "${TASK_NAME}"（${opts.daily ? `每天 ${opts.daily}` : `每 ${opts.everyHours || 6} 小时`}执行一次）`
  );
}

function uninstallSchedule() {
  if (process.platform !== 'win32') {
    throw new Error('仅支持 Windows');
  }
  execFileSync('schtasks', ['/Delete', '/TN', TASK_NAME, '/F'], { stdio: 'inherit' });
  log(`已删除 Windows 定时任务 "${TASK_NAME}"`);
}

function printStatus(cfg, state, knownMap, pending) {
  console.log(`配置文件: ${CONFIG_FILE}`);
  console.log(`状态文件: ${STATE_FILE}`);
  console.log(`自动初始全量 (autoInit): ${cfg.autoInit ? '开启（未初始化源首跑全量，之后自动增量）' : '关闭（需手动传 --init / --full）'}`);
  console.log(`离线暂存待补发: ${pending.length} 条\n`);
  for (const src of cfg.sources) {
    const st = state.initialized[src.name];
    const knownCount = Array.isArray(knownMap[src.platform]) ? knownMap[src.platform].length : 0;
    const nextMode = decideSourceMode(src, {}, cfg, state);
    const enabledTag = src.enabled === false ? '停用' : '启用';
    const initText = st ? `已全量初始化 (${st.doneAt}, 上次全量 ${st.total} 条)` : '未初始化';
    console.log(
      `  - ${src.name} [${enabledTag}] | ${initText} | 下次模式: ${nextMode === 'full' ? '初始全量' : '增量'} | 已知ID: ${knownCount}`
    );
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.installAdapters) {
    installAdapters();
    if (!opts.installSchedule && !opts.only && !opts.dryRun && !opts.full && !opts.status && !opts.resetInit) return;
  }
  if (opts.uninstallSchedule) {
    uninstallSchedule();
    return;
  }
  if (opts.installSchedule) {
    installAdapters();
    registerSchedule(opts);
    return;
  }

  const cfg = loadConfig(opts.configPath);
  const state = loadState();
  let pending = readJson(PENDING_FILE, []);
  if (!Array.isArray(pending)) pending = [];
  const knownMap = readJson(KNOWN_FILE, {});

  if (opts.resetInit) {
    if (opts.only && opts.only.length) {
      for (const key of opts.only) {
        for (const src of cfg.sources) {
          if (src.name === key || src.platform === key) delete state.initialized[src.name];
        }
        delete state.initialized[key];
      }
      log(`已重置初始化状态: ${opts.only.join(', ')}`);
    } else {
      state.initialized = {};
      log('已重置全部同步源的初始化状态，下次运行将重新执行初始全量同步');
    }
    writeJson(STATE_FILE, state);
    if (!opts.full && !opts.dryRun) return;
  }

  if (opts.status) {
    printStatus(cfg, state, knownMap, pending);
    return;
  }

  // 若适配器还没安装，先自动装一次，免得首次运行找不到 favboard
  if (!fs.existsSync(path.join(ADAPTER_DST_DIR, 'bilibili.js'))) {
    installAdapters();
  }

  const sources = cfg.sources.filter((s) => {
    if (opts.only) return opts.only.includes(s.name) || opts.only.includes(s.platform);
    return s.enabled !== false;
  });

  if (!sources.length) {
    log('没有启用的同步源，请检查 config.json');
    return;
  }

  const bridge = await discoverObsidian(cfg.obsidianPortRange);
  log(bridge ? `已连接 Obsidian 插件 (127.0.0.1:${bridge.port})` : '未检测到运行中的 Obsidian 插件，本次新增将暂存本地待下次补发');

  // 1) 如果连上 Obsidian 且之前有离线暂存，循环分片补发完毕
  if (bridge && pending.length && !opts.dryRun) {
    const res = await postCollectBatched(bridge, pending, 150);
    if (res.accepted > 0) {
      log(`已补发离线暂存 ${res.accepted} 条到 Obsidian（剩余 ${res.remaining.length} 条）`);
    }
    if (res.error) {
      log(`补发离线暂存中断: ${res.error.message}`);
    }
    pending = res.remaining;
    writeJson(PENDING_FILE, pending);
  }

  // 2) 收集各平台历史已知 ID（在线优先用 Obsidian /synced）
  const platforms = Array.from(new Set(sources.map((s) => s.platform)));
  const knownSets = new Map();
  for (const plat of platforms) {
    const remote = await fetchRemoteSynced(bridge, plat);
    const localList = Array.isArray(knownMap[plat]) ? knownMap[plat].map(String) : [];
    const pendingList = pending.filter((x) => x && x.platform === plat && x.id).map((x) => String(x.id));
    if (remote !== null) {
      const merged = Array.from(new Set(remote.concat(pendingList)));
      knownSets.set(plat, new Set(merged));
      knownMap[plat] = merged.slice(-50000);
    } else {
      knownSets.set(plat, new Set(localList.concat(pendingList)));
    }
  }

  // 3) 逐个平台抓取（首次自动全量或 --init 全量；后续定时自动增量）
  const freshAll = [];
  const summary = [];
  let stateChanged = false;

  for (const src of sources) {
    const mode = decideSourceMode(src, opts, cfg, state);
    const modeLabel = mode === 'full' ? '初始全量' : '增量';
    log(`→ 开始抓取 ${src.name}（${modeLabel}模式）...`);
    try {
      const items = fetchSource(src, mode, cfg, opts.limit);
      const known = knownSets.get(src.platform) || new Set();
      const fresh = [];
      for (const it of items) {
        if (!it || !it.id) continue;
        const id = String(it.id);
        if (known.has(id)) continue;
        known.add(id);
        fresh.push(it);
      }
      freshAll.push(...fresh);
      knownMap[src.platform] = Array.from(known).slice(-50000);
      const withCover = fresh.filter((x) => x.cover).length;
      summary.push(`${src.name}[${modeLabel}]: 抓到 ${items.length} / 新增 ${fresh.length}（有封面 ${withCover}）`);
      log(`✓ ${src.name}[${modeLabel}]: 抓到 ${items.length} 条，新增 ${fresh.length} 条（有封面 ${withCover} 条）`);

      if (mode === 'full' && !opts.dryRun) {
        if (items.length > 0) {
          state.initialized[src.name] = {
            doneAt: new Date().toISOString(),
            total: items.length,
          };
          stateChanged = true;
        } else {
          log(`  提示：${src.name} 初始全量返回 0 条，暂不标记为已初始化（下次将重试全量）`);
        }
      }
    } catch (e) {
      summary.push(`${src.name}[${modeLabel}]: 失败 (${e.message})`);
      log(`✗ ${src.name}[${modeLabel}] 失败（已跳过）: ${e.message}`);
    }
  }

  if (opts.dryRun) {
    log(`[dry-run] 本次共发现新增 ${freshAll.length} 条，未推送也未改动本地状态`);
    if (freshAll.length) {
      console.log('新增样例（前 3 条）:', JSON.stringify(freshAll.slice(0, 3), null, 2));
    }
    return;
  }

  // 4) 分片推送或离线暂存
  if (freshAll.length) {
    if (bridge) {
      const res = await postCollectBatched(bridge, freshAll, 100);
      if (res.accepted > 0) {
        log(`已推送 ${res.accepted} 条新增卡片到 Obsidian`);
      }
      if (res.error && res.remaining.length) {
        log(`推送 Obsidian 部分失败，余下 ${res.remaining.length} 条转入本地暂存: ${res.error.message}`);
        pending = mergePending(pending, res.remaining);
        writeJson(PENDING_FILE, pending);
      }
    } else {
      pending = mergePending(pending, freshAll);
      writeJson(PENDING_FILE, pending);
      log(`Obsidian 未开启，已暂存 ${freshAll.length} 条到 ${PENDING_FILE}（当前共 ${pending.length} 条待补发）`);
    }
  } else {
    log('本次无新增内容，跳过推送');
  }

  if (stateChanged) {
    writeJson(STATE_FILE, state);
  }
  writeJson(KNOWN_FILE, knownMap);
  log(`同步结束 | ${summary.join(' ; ')}`);
}

const isDirectRun =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isDirectRun) {
  main().catch((e) => {
    log(`致命错误: ${(e && e.stack) || e}`);
    process.exit(1);
  });
}
