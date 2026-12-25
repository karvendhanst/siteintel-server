module.exports = {
  apps: [
    {
      name: 'siteintel-api',
      script: './server.js',
      cwd: __dirname,
      instances: 1,
      exec_mode: 'fork',
      watch: false,
      autorestart: true,
      kill_timeout: 30000,
      env_production: {
        NODE_ENV: 'production',
      },
    },
    {
      name: 'siteintel-analytics-worker',
      script: './worker/index.js',
      cwd: __dirname,
      instances: 1,
      exec_mode: 'fork',
      watch: false,
      autorestart: true,
      kill_timeout: 30000,
      env_production: {
        NODE_ENV: 'production',
      },
    },
    {
      name: 'siteintel-audit-worker',
      script: './site-audit/worker/worker.js',
      cwd: __dirname,
      instances: 1,
      exec_mode: 'fork',
      watch: false,
      autorestart: true,
      kill_timeout: 30000,
      env_production: {
        NODE_ENV: 'production',
      },
    },
  ],
};
