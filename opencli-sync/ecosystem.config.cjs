const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const logDir = path.join(os.homedir(), '.opencli');

/* 优先使用本机 nvm 下的 Node v26，避免 Windows 符号链接失效；其他环境自动回退 PATH 中的 node */
const nvmNode = path.join(os.homedir(), 'AppData', 'Local', 'nvm', 'v26.15.0', 'node.exe');
const interpreter = fs.existsSync(nvmNode) ? nvmNode : 'node';

module.exports = {
  apps: [
    {
      name: 'social-favboard-sync',
      script: path.join(__dirname, 'sync.mjs'),
      cwd: path.resolve(__dirname, '..'),
      interpreter,
      /* 每 6 小时整点运行一次；想改每天晚上 21:00 可改成 '0 21 * * *' */
      cron_restart: '0 */6 * * *',
      /* 定时脚本跑完即退出，必须关闭 autorestart，仅由 cron_restart 定时唤醒 */
      autorestart: false,
      watch: false,
      windowsHide: true,
      out_file: path.join(logDir, 'pm2-favboard-out.log'),
      error_file: path.join(logDir, 'pm2-favboard-err.log'),
      merge_logs: true,
      time: false,
    },
  ],
};
