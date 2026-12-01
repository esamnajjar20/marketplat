/**
 * PM2 config for the disposable local dual-backend load-test environment.
 * Unlike ecosystem.config.js, this deliberately inherits NODE_ENV from the
 * container so the test can disable global rate limiting without production
 * environment validation. CPU is still hard-capped by Docker --cpus.
 */
const configuredInstances = Number.parseInt(process.env.PM2_INSTANCES || '1', 10);
const instances = Number.isInteger(configuredInstances)
  ? Math.max(1, Math.min(8, configuredInstances))
  : 1;

module.exports = {
  apps: [
    {
      name: 'marketplat-express-loadtest',
      script: './dist/server.js',
      instances,
      exec_mode: 'cluster',
      autorestart: true,
      watch: false,
      max_memory_restart: '768M',
      max_restarts: 5,
      min_uptime: '10s',
      kill_timeout: 12_000,
    },
  ],
};
