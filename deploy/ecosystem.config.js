// pm2 start deploy/ecosystem.config.js && pm2 save && pm2 startup
// IMPORTANT: keep exactly ONE instance. Presence and sockets live in memory and the database is SQLite.
module.exports = {
  apps: [{
    name: 'squad-room',
    script: 'server.js',
    cwd: __dirname + '/..',
    node_args: '--env-file-if-exists=.env',
    instances: 1,
    exec_mode: 'fork',
    autorestart: true,
    max_memory_restart: '400M',
    env: { NODE_ENV: 'production' },
  }],
};
