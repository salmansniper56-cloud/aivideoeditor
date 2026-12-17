module.exports = {
  apps: [
    {
      name: 'framecut-api',
      script: 'server/index.mjs',
      interpreter: 'node',
      node_args: '--env-file=.env',
      cwd: __dirname,
      env: {
        NODE_ENV: 'production',
        PORT: '3001'
      },
      error_file: './logs/api-error.log',
      out_file: './logs/api-out.log',
      log_file: './logs/api-combined.log',
      time: true,
      restart_delay: 3000,
      max_restarts: 10,
      min_uptime: '10s',
      watch: false,
      autorestart: true
    },
    {
      name: 'framecut-dev',
      script: 'node_modules/vite/bin/vite.js',
      interpreter: 'node',
      args: '--host 0.0.0.0',
      cwd: __dirname,
      env: {
        NODE_ENV: 'development'
      },
      error_file: './logs/dev-error.log',
      out_file: './logs/dev-out.log',
      log_file: './logs/dev-combined.log',
      time: true,
      restart_delay: 3000,
      max_restarts: 10,
      min_uptime: '10s',
      watch: false,
      autorestart: true
    }
  ]
};
