const http = require('http');
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
let sessionId = '';
let port = 7777;
let outdir = '.dbg';
let clean = false;
let idle = 0;
let remote = false;

for (let i = 0; i < args.length; i++) {
  switch (args[i]) {
    case '--session': sessionId = args[++i]; break;
    case '--port': port = parseInt(args[++i]); break;
    case '--outdir': outdir = args[++i]; break;
    case '--clean': clean = true; break;
    case '--idle': idle = parseInt(args[++i]); break;
    case '--remote': remote = true; break;
  }
}

if (!sessionId) {
  console.error('Error: --session is required');
  process.exit(1);
}

const outDirAbs = path.resolve(outdir);
if (!fs.existsSync(outDirAbs)) {
  fs.mkdirSync(outDirAbs, { recursive: true });
}

const logFile = path.join(outDirAbs, `trae-debug-log-${sessionId}.ndjson`);
const envFile = path.join(outDirAbs, `${sessionId}.env`);

if (clean && fs.existsSync(logFile)) {
  fs.unlinkSync(logFile);
}

let idleTimer = null;
function resetIdleTimer() {
  if (idle > 0) {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      console.log(`Idle timeout after ${idle}s, exiting...`);
      process.exit(0);
    }, idle * 1000);
  }
}

function tryListen(server, startPort, maxRetries = 10) {
  return new Promise((resolve, reject) => {
    let currentPort = startPort;
    const tryPort = () => {
      server.listen(currentPort, remote ? '0.0.0.0' : '127.0.0.1')
        .once('listening', () => resolve(currentPort))
        .once('error', (err) => {
          if (err.code === 'EADDRINUSE' && maxRetries > 0) {
            currentPort++;
            maxRetries--;
            tryPort();
          } else {
            reject(err);
          }
        });
    };
    tryPort();
  });
}

const server = http.createServer((req, res) => {
  resetIdleTimer();

  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS, GET, DELETE');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method === 'GET' && req.url === '/health') {
    let count = 0;
    if (fs.existsSync(logFile)) {
      const content = fs.readFileSync(logFile, 'utf8');
      count = content.trim() ? content.trim().split('\n').length : 0;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', uptime: process.uptime(), logCount: count }));
    return;
  }

  if (req.method === 'GET' && req.url === '/logs') {
    if (fs.existsSync(logFile)) {
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      fs.createReadStream(logFile).pipe(res);
    } else {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('[]');
    }
    return;
  }

  if (req.method === 'DELETE' && req.url === '/logs') {
    if (fs.existsSync(logFile)) {
      fs.unlinkSync(logFile);
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true }));
    return;
  }

  if (req.method === 'POST' && req.url === '/event') {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      try {
        const event = JSON.parse(body);
        if (!event.ts) event.ts = Date.now();
        if (!event.sessionId) event.sessionId = sessionId;
        
        fs.appendFileSync(logFile, JSON.stringify(event) + '\n');
        
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid JSON' }));
      }
    });
    return;
  }

  res.writeHead(404);
  res.end('Not found');
});

(async () => {
  const actualPort = await tryListen(server, port);
  const host = remote ? '0.0.0.0' : '127.0.0.1';
  const apiUrl = `http://${host}:${actualPort}/event`;
  
  fs.writeFileSync(envFile, `DEBUG_SERVER_URL=${apiUrl}\nDEBUG_SESSION_ID=${sessionId}\n`);
  
  console.log('@@DEBUG_SERVER_INFO');
  console.log(JSON.stringify({
    api_url: apiUrl,
    session_id: sessionId,
    log_dir: outDirAbs,
    log_file: path.join(outDirAbs, `trae-debug-log-${sessionId}.ndjson`),
    env_file: envFile
  }, null, 2));
  console.log('@@END_DEBUG_SERVER_INFO');
  
  resetIdleTimer();
})();
