/* global module */
// Alternative to systemd: PM2. The main path is systemd (deploy/medtablo.service);
// use PM2 only if the customer already runs it in FastPanel.
// Start as the medtablo user: pm2 start deploy/ecosystem.config.cjs && pm2 save && pm2 startup
// PM2 does not read systemd's EnvironmentFile: use `node --env-file` (Node 20.6+; the project requires Node 22).
// No secrets here: they live only in /etc/medtablo/medtablo.env.
// Exactly ONE instance on the server: never PM2 and the systemd unit together (deploy/README.md, 11).
module.exports = {
  apps: [
    {
      name: 'medtablo',
      cwd: '/opt/medtablo/current',
      script: 'apps/server/dist/index.js',
      node_args: '--enable-source-maps --env-file=/etc/medtablo/medtablo.env',
      // Real environment variables win over `node --env-file`, so the file cannot override this.
      env: { NODE_ENV: 'production' },
      autorestart: true,
      // Same reason as RestartSec in medtablo.service: a crash loop must stay within the alert API budget.
      restart_delay: 30000,
      max_restarts: 50,
      kill_timeout: 15000, // the server shuts down within 10 s on SIGTERM
      max_memory_restart: '400M',
      time: true,
    },
  ],
};
