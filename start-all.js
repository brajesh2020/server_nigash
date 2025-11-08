import { spawn } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

console.log('🚀 Starting Ally Tech Server Services...\n');

// Start the calendar server (Google Calendar integration)
console.log('📅 Starting Calendar Server (Port 3001)...');
const calendarServer = spawn('npm', ['run', 'dev'], { 
  cwd: __dirname, 
  stdio: 'inherit',
  shell: true,
  env: { ...process.env, PORT: '3001' }
});

// Wait a moment, then start the live chat server (includes OTP and Telegram features)
setTimeout(() => {
  console.log('\n💬 Starting Live Chat Server (Port 3002)...');
  console.log('🔐 OTP Authentication: Enabled');
  console.log('📱 Telegram Integration: Enabled');
  
  const liveChatServer = spawn('node', ['liveChatServer.js'], { 
    cwd: __dirname, 
    stdio: 'inherit',
    shell: true,
    env: { ...process.env, PORT: '3002' }
  });

  liveChatServer.on('error', (error) => {
    console.error('❌ Live Chat Server Error:', error);
  });

  liveChatServer.on('close', (code) => {
    console.log(`💬 Live Chat Server exited with code ${code}`);
  });

}, 2000);

// Handle process termination
process.on('SIGINT', () => {
  console.log('\n🛑 Shutting down all server services...');
  calendarServer.kill();
  process.exit(0);
});

process.on('SIGTERM', () => {
  console.log('\n🛑 Shutting down all server services...');
  calendarServer.kill();
  process.exit(0);
});

calendarServer.on('error', (error) => {
  console.error('❌ Calendar Server Error:', error);
});

calendarServer.on('close', (code) => {
  console.log(`📅 Calendar Server exited with code ${code}`);
});

console.log('\n✅ All server services starting...');
console.log('📅 Calendar Server: http://localhost:3001');
console.log('💬 Live Chat Server: http://localhost:3002');
console.log('🔐 OTP System: Available on Live Chat Server');
console.log('📱 Telegram Bot: Integrated with Live Chat Server');
console.log('\nPress Ctrl+C to stop all services');
