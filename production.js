import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { google } from 'googleapis';
import { JWT } from 'google-auth-library';
import { Server } from 'socket.io';
import { createServer } from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import axios from 'axios';
import { v4 as uuidv4 } from 'uuid';
import WhatsAppService from './whatsappService.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config();

const app = express();
const server = createServer(app);
const io = new Server(server, {
  cors: {
    origin: process.env.ALLOWED_ORIGINS ? process.env.ALLOWED_ORIGINS.split(',').map(o => o.trim()) : ["*"],
    methods: ["GET", "POST"],
    credentials: true
  }
});

const PORT = process.env.PORT || 3000;

// Security headers
app.use(helmet());

// Trust proxy for rate limiting behind load balancers
app.set('trust proxy', 1);

// CORS configuration
const allowedOrigins = process.env.ALLOWED_ORIGINS ? process.env.ALLOWED_ORIGINS.split(',').map(o => o.trim()) : ["*"];
app.use(cors({
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.includes("*") || allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      callback(new Error('Not allowed by CORS'));
    }
  },
  credentials: true
}));

app.use(express.json());

// Rate limiting
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100 // limit each IP to 100 requests per windowMs
});
app.use(limiter);

// Calendar-specific rate limiting
const calendarLimiter = rateLimit({ windowMs: 60 * 1000, max: 60 });
app.use(['/calendar'], calendarLimiter);

// Webhook rate limiting
const webhookLimiter = rateLimit({ windowMs: 60 * 1000, max: 10 });



// Google Calendar configuration using Service Account
let auth = null;
let calendar = null;

// Initialize Google Calendar with Service Account
function initializeGoogleCalendar() {
  try {
    console.log('=== INITIALIZING GOOGLE CALENDAR WITH SERVICE ACCOUNT ===');
    
    // Get service account credentials from environment variable
    const serviceAccountJson = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
    const calendarId = process.env.GOOGLE_CALENDAR_ID || 'primary';
    
    if (!serviceAccountJson) {
      console.error('❌ GOOGLE_SERVICE_ACCOUNT_JSON environment variable not set');
      console.warn('⚠️  Google Calendar credentials not configured. Calendar features will be disabled.');
      console.warn('   Set GOOGLE_SERVICE_ACCOUNT_JSON environment variable to enable calendar features.');
      return false;
    }
    
    // Parse service account credentials
    const credentials = JSON.parse(serviceAccountJson);
    
    // Create JWT client
    auth = new JWT({
      email: credentials.client_email,
      key: credentials.private_key,
      scopes: ['https://www.googleapis.com/auth/calendar'],
    });
    
    // Create calendar service
    calendar = google.calendar({ version: 'v3', auth });
    
    console.log('✅ Google Calendar initialized with service account');
    console.log('📅 Calendar ID:', calendarId);
    console.log('👤 Service Account Email:', credentials.client_email);
    
    return true;
  } catch (error) {
    console.error('❌ Failed to initialize Google Calendar:', error);
    console.warn('⚠️  Google Calendar initialization failed. Calendar features will be disabled.');
    return false;
  }
}

// Initialize on startup
if (!initializeGoogleCalendar()) {
  console.error('❌ Google Calendar initialization failed. Check your environment variables.');
}

// Check if calendar service is ready
app.get('/calendar/status', (req, res) => {
  const isReady = auth !== null && calendar !== null;
  res.json({ 
    ready: isReady,
    message: isReady ? 'Calendar service is ready' : 'Calendar service not initialized'
  });
});

// Store active conversations and employee status
const activeConversations = new Map();
const employeeStatus = {
  isOnline: false,
  currentConversationId: null,
  lastActivity: null
};

// Conversation session management
const CONVERSATION_TIMEOUTS = {
  INACTIVE_TIMEOUT: parseInt(process.env.CONVERSATION_INACTIVE_TIMEOUT) || 30 * 60 * 1000, // Default: 30 minutes
  MAX_SESSION_TIME: parseInt(process.env.CONVERSATION_MAX_SESSION_TIME) || 24 * 60 * 60 * 1000, // Default: 24 hours
  CLEANUP_INTERVAL: parseInt(process.env.CONVERSATION_CLEANUP_INTERVAL) || 5 * 60 * 1000 // Default: 5 minutes
};

// Track conversation activity
const conversationActivity = new Map(); // conversationId -> { lastActivity, createdAt }

// Cleanup inactive conversations
function cleanupInactiveConversations() {
  const now = Date.now();
  const toDelete = [];

  for (const [conversationId, activity] of conversationActivity.entries()) {
    const timeSinceLastActivity = now - activity.lastActivity;
    const totalSessionTime = now - activity.createdAt;

    // Delete if inactive for too long OR session has exceeded maximum time
    if (timeSinceLastActivity > CONVERSATION_TIMEOUTS.INACTIVE_TIMEOUT || 
        totalSessionTime > CONVERSATION_TIMEOUTS.MAX_SESSION_TIME) {
      toDelete.push(conversationId);
    }
  }

  // Delete expired conversations
  toDelete.forEach(conversationId => {
    console.log(`🗑️ Cleaning up expired conversation: ${conversationId}`);
    activeConversations.delete(conversationId);
    conversationActivity.delete(conversationId);
    
    // Notify clients that conversation has expired
    io.to(conversationId).emit('conversation_expired', {
      message: 'This conversation has expired due to inactivity. Please start a new conversation.',
      timestamp: new Date()
    });
  });

  if (toDelete.length > 0) {
    console.log(`🧹 Cleaned up ${toDelete.length} expired conversations`);
  }
}

// Start cleanup interval
setInterval(cleanupInactiveConversations, CONVERSATION_TIMEOUTS.CLEANUP_INTERVAL);

// Update conversation activity
function updateConversationActivity(conversationId) {
  const now = Date.now();
  const activity = conversationActivity.get(conversationId);
  
  if (activity) {
    activity.lastActivity = now;
  } else {
    conversationActivity.set(conversationId, {
      lastActivity: now,
      createdAt: now
    });
  }
}

// Store OTP data
const otpStore = new Map();

// Store typing indicators
const typingUsers = new Map(); // conversationId -> Set of typing user IDs

// Telegram Bot configuration
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TELEGRAM_CHAT_IDS = process.env.TELEGRAM_CHAT_IDS ? process.env.TELEGRAM_CHAT_IDS.split(',').map(id => id.trim()) : [];

// WhatsApp Business API configuration
const WHATSAPP_API_URL = process.env.WHATSAPP_API_URL;
const WHATSAPP_TOKEN = process.env.WHATSAPP_TOKEN;
const WHATSAPP_PHONE_NUMBER_ID = process.env.WHATSAPP_PHONE_NUMBER_ID;
const WHATSAPP_BUSINESS_ACCOUNT_ID = process.env.WHATSAPP_BUSINESS_ACCOUNT_ID;

// Initialize WhatsApp service
const whatsappService = new WhatsAppService();

// WhatsApp Webhook configuration
const WHATSAPP_WEBHOOK_VERIFY_TOKEN = process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN || 'allytech_whatsapp_webhook_2024';
const WHATSAPP_WEBHOOK_SECRET = process.env.WHATSAPP_WEBHOOK_SECRET;

// Service Account functions - no token management needed
function isCalendarReady() {
  return auth !== null && calendar !== null;
}

// Service Account functions - no token management needed
function getAuthStatus() {
  return { 
    authenticated: isCalendarReady(), 
    status: isCalendarReady() ? 'Service Account Ready' : 'Service Account Not Configured' 
  };
}

// Send Telegram notification
async function sendTelegramNotification(message, conversationId) {
  try {
    const notificationPromises = TELEGRAM_CHAT_IDS.map(async (chatId) => {
      try {
        const response = await axios.post(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
          chat_id: chatId,
          text: `*Ally Tech Bot*\n\nHello,\nA new chat has been initiated by a user.\nConversation ID: \`${conversationId}\`\nPlease log in to your dashboard to view and respond.\n\n*From Allytech.bot*`,
          parse_mode: 'Markdown',
          reply_markup: {
            inline_keyboard: [
              [
                {
                  text: "View Dashboard",
                  url: "https://allytech.in/employee-dashboard/"
                }
              ]
            ]
          }
        });
        console.log(`✅ Telegram notification sent successfully to chat ID: ${chatId}`);
        return { success: true, chatId, data: response.data };
      } catch (error) {
        console.error(`❌ Failed to send Telegram notification to chat ID ${chatId}:`, error.response?.data || error.message);
        return { success: false, chatId, error: error.message };
      }
    });

    const results = await Promise.allSettled(notificationPromises);
    const successful = results.filter(result => result.status === 'fulfilled' && result.value.success).length;
    const failed = results.filter(result => result.status === 'rejected' || (result.status === 'fulfilled' && !result.value.success)).length;
    
    console.log(`📱 Telegram notifications: ${successful} sent successfully, ${failed} failed`);
    
    if (successful > 0) {
      return { success: true, sentCount: successful, failedCount: failed };
    } else {
      throw new Error('All Telegram notifications failed');
    }
  } catch (error) {
    console.error('❌ All Telegram notifications failed:', error.message);
    throw error;
  }
}

// Send WhatsApp notification
async function sendWhatsAppNotification(message, conversationId) {
  try {
    // Use the WhatsApp service for sending notifications to multiple employees
    const result = await whatsappService.sendNotification(message, conversationId);
    if (result.success) {
      console.log(`✅ WhatsApp notifications sent: ${result.sentCount} successful, ${result.failedCount} failed`);
    } else {
      console.error('❌ WhatsApp notification failed:', result.error);
      throw new Error(result.error);
    }
    return result;
  } catch (error) {
    console.error('❌ WhatsApp notification failed:', error.message);
    throw error;
  }
}

// Unified employee notification - Send to both WhatsApp and Telegram
async function sendEmployeeNotification(message, conversationId) {
  try {
    const results = [];
    
    // Send to WhatsApp if configured
    if (whatsappService.isConfigured) {
      try {
        const whatsappResult = await sendWhatsAppNotification(message, conversationId);
        results.push({ service: 'WhatsApp', success: whatsappResult.success });
      } catch (error) {
        console.error('WhatsApp notification failed:', error.message);
        results.push({ service: 'WhatsApp', success: false, error: error.message });
      }
    }
    
    // Send to Telegram if configured
    if (TELEGRAM_BOT_TOKEN && TELEGRAM_CHAT_IDS.length > 0) {
      try {
        const telegramResult = await sendTelegramNotification(message, conversationId);
        results.push({ service: 'Telegram', success: telegramResult.success });
      } catch (error) {
        console.error('Telegram notification failed:', error.message);
        results.push({ service: 'Telegram', success: false, error: error.message });
      }
    }
    
    // If neither service is configured, log to console
    if (results.length === 0) {
      console.log('🔔 EMPLOYEE NOTIFICATION:', message);
      console.log('📱 Conversation ID:', conversationId);
    } else {
      console.log('📱 Notification results:', results);
    }
  } catch (error) {
    console.error('Failed to send notification:', error);
  }
}

// Generate OTP
function generateOTP() {
  return Math.floor(1000 + Math.random() * 9000).toString();
}

// Send OTP via Telegram
async function sendOTP(employeeName, otp) {
  try {
    // Try WhatsApp Business API first (supports multiple employees)
    if (whatsappService.isConfigured) {
      const result = await whatsappService.sendOTP(employeeName, otp);
      if (result.success) {
        console.log(`✅ WhatsApp OTP sent: ${result.sentCount} successful, ${result.failedCount} failed`);
        return result;
      }
    }
    
    // Fallback to Telegram
    if (TELEGRAM_CHAT_IDS.length === 0) {
      throw new Error('No notification service configured (WhatsApp or Telegram)');
    }

    const otpPromises = TELEGRAM_CHAT_IDS.map(async (chatId, index) => {
      try {
        const response = await axios.post(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
          chat_id: chatId,
          text: `🔐 *Employee Login OTP*\n\n*Employee:* ${employeeName}\n*OTP:* \`${otp}\`\n\n⏰ This OTP is valid for 1 minute only.`,
          parse_mode: 'Markdown'
        });
        console.log(`✅ OTP sent to Telegram for ${employeeName} (chat ID ${index + 1}: ${chatId})`);
        return { success: true, chatId, index: index + 1, data: response.data };
      } catch (error) {
        console.error(`❌ Failed to send OTP to chat ID ${chatId}:`, error.response?.data || error.message);
        return { success: false, chatId, index: index + 1, error: error.message };
      }
    });

    const results = await Promise.allSettled(otpPromises);
    const successful = results.filter(result => result.status === 'fulfilled' && result.value.success).length;
    const failed = results.filter(result => result.status === 'rejected' || (result.status === 'fulfilled' && !result.value.success)).length;
    
    console.log(`📱 Telegram OTP notifications: ${successful} sent successfully, ${failed} failed`);
    
    if (successful > 0) {
      return { success: true, sentCount: successful, failedCount: failed };
    } else {
      throw new Error('All OTP notifications failed');
    }
  } catch (error) {
    console.error('❌ Failed to send OTP:', error.message);
    throw error;
  }
}

// Verify OTP
function verifyOTP(employeeName, inputOTP) {
  const otpData = otpStore.get(employeeName);
  
  if (!otpData) {
    return { valid: false, message: 'No OTP found. Please generate OTP first.' };
  }
  
  const now = Date.now();
  const otpAge = now - otpData.timestamp;
  
  if (otpAge > 60000) {
    otpStore.delete(employeeName);
    return { valid: false, message: 'OTP has expired. Please generate a new OTP.' };
  }
  
  if (otpData.attempts >= 3) {
    otpStore.delete(employeeName);
    return { valid: false, message: 'Too many failed attempts. Please generate a new OTP.' };
  }
  
  if (otpData.otp === inputOTP) {
    otpStore.delete(employeeName);
    return { valid: true, message: 'OTP verified successfully!' };
  } else {
    otpData.attempts += 1;
    otpStore.set(employeeName, otpData);
    return { valid: false, message: `Invalid OTP. ${3 - otpData.attempts} attempts remaining.` };
  }
}

// Socket.IO connection handling
io.on('connection', (socket) => {
  console.log('Client connected:', socket.id);

  socket.on('start_conversation', (data) => {
    const { userId, userMessage } = data;
    const conversationId = uuidv4();
    
    activeConversations.set(conversationId, {
      id: conversationId,
      userId,
      messages: [{
        id: 1,
        text: userMessage,
        isUser: true,
        timestamp: new Date(),
        sender: 'user'
      }],
      status: 'ai_responding',
      employeeId: null,
      createdAt: new Date()
    });

    // Track conversation activity
    updateConversationActivity(conversationId);

    const notificationMessage = `New customer inquiry: "${userMessage.substring(0, 100)}${userMessage.length > 100 ? '...' : ''}"`;
    sendEmployeeNotification(notificationMessage, conversationId);

    socket.join(conversationId);
    socket.emit('conversation_started', { conversationId });
    
    console.log(`Conversation started: ${conversationId}`);
  });

  // Handle joining existing conversation
  socket.on('join_conversation', (data) => {
    const { conversationId } = data;
    const conversation = activeConversations.get(conversationId);
    
    if (conversation) {
      socket.join(conversationId);
      console.log(`Client joined conversation room: ${conversationId}`);
    } else {
      console.log(`Conversation not found: ${conversationId}`);
    }
  });

  // Handle typing indicators
  socket.on('typing_start', (data) => {
    const { conversationId, userId, userType } = data; // userType: 'user' or 'employee'
    const conversation = activeConversations.get(conversationId);
    
    if (conversation) {
      if (!typingUsers.has(conversationId)) {
        typingUsers.set(conversationId, new Set());
      }
      
      const typingSet = typingUsers.get(conversationId);
      typingSet.add(`${userType}_${userId}`);
      
      // Broadcast typing indicator to all clients in conversation except sender
      socket.to(conversationId).emit('user_typing', {
        conversationId,
        userId,
        userType,
        isTyping: true
      });
      
      console.log(`${userType} ${userId} started typing in conversation ${conversationId}`);
    }
  });

  socket.on('typing_stop', (data) => {
    const { conversationId, userId, userType } = data;
    const conversation = activeConversations.get(conversationId);
    
    if (conversation && typingUsers.has(conversationId)) {
      const typingSet = typingUsers.get(conversationId);
      typingSet.delete(`${userType}_${userId}`);
      
      // If no one is typing in this conversation, remove the entry
      if (typingSet.size === 0) {
        typingUsers.delete(conversationId);
      }
      
      // Broadcast typing stop to all clients in conversation except sender
      socket.to(conversationId).emit('user_typing', {
        conversationId,
        userId,
        userType,
        isTyping: false
      });
      
      console.log(`${userType} ${userId} stopped typing in conversation ${conversationId}`);
    }
  });

  // Handle AI response
  socket.on('ai_response', (data) => {
    const { conversationId, message } = data;
    const conversation = activeConversations.get(conversationId);
    
    if (conversation && conversation.status === 'ai_responding') {
      // Update conversation activity
      updateConversationActivity(conversationId);
      
      const messageId = conversation.messages.length + 1;
      conversation.messages.push({
        id: messageId,
        text: message,
        isUser: false,
        timestamp: new Date(),
        sender: 'ai'
      });

      // Notify employee of AI response
      sendEmployeeNotification(`AI responded: "${message.substring(0, 100)}${message.length > 100 ? '...' : ''}"`, conversationId);
      
      // Broadcast employee status update to all clients
      io.emit('employee_status', employeeStatus);
    }
  });

  // Handle employee joining conversation
  socket.on('employee_join', (data) => {
    const { conversationId, employeeId } = data;
    const conversation = activeConversations.get(conversationId);
    
    if (conversation) {
      conversation.status = 'employee_responding';
      conversation.employeeId = employeeId;
      employeeStatus.isOnline = true;
      employeeStatus.currentConversationId = conversationId;
      employeeStatus.lastActivity = new Date();

      // Notify all clients in conversation (employee join event for internal tracking)
      io.to(conversationId).emit('employee_joined', {
        employeeId,
        timestamp: new Date()
      });

      // Note: Employee join message is hidden from users to avoid confusion
      // Users will only see employee messages when they actually start typing

      // Broadcast employee status update to all clients
      io.emit('employee_status', employeeStatus);
    }
  });

  // Handle employee message
  socket.on('employee_message', (data) => {
    const { conversationId, message, employeeId } = data;
    const conversation = activeConversations.get(conversationId);
    
    if (conversation && conversation.status === 'employee_responding') {
      // Update conversation activity
      updateConversationActivity(conversationId);
      
      const messageId = conversation.messages.length + 1;
      conversation.messages.push({
        id: messageId,
        text: message,
        isUser: false,
        timestamp: new Date(),
        sender: 'employee'
      });

      io.to(conversationId).emit('new_message', {
        id: messageId,
        text: message,
        isUser: false,
        timestamp: new Date(),
        sender: 'employee',
        conversationId: conversationId
      });

      employeeStatus.lastActivity = new Date();
    }
  });

  // Handle employee leaving conversation
  socket.on('employee_leave', (data) => {
    const { conversationId } = data;
    const conversation = activeConversations.get(conversationId);
    
    if (conversation) {
      conversation.status = 'ai_responding';
      conversation.employeeId = null;
      employeeStatus.isOnline = false;
      employeeStatus.currentConversationId = null;

      // Notify all clients in conversation (employee leave event for internal tracking)
      io.to(conversationId).emit('employee_left', { timestamp: new Date() });

      // Note: Employee leave message is hidden from users to avoid confusion
      // Users will continue chatting with AI seamlessly

      io.emit('employee_status', employeeStatus);
    }
  });

  // Handle user message
  socket.on('user_message', (data) => {
    const { conversationId, message } = data;
    const conversation = activeConversations.get(conversationId);
    
    if (conversation) {
      // Update conversation activity
      updateConversationActivity(conversationId);
      
      const messageId = conversation.messages.length + 1;
      const userMessage = {
        id: messageId,
        text: message,
        isUser: true,
        timestamp: new Date(),
        sender: 'user',
        conversationId: conversationId
      };
      conversation.messages.push(userMessage);
      io.to(conversationId).emit('new_message', userMessage);

      if (conversation.status === 'employee_responding' && conversation.employeeId) {
        sendEmployeeNotification(`Customer message: "${message}"`, conversationId);
      }
    }
  });

  // Handle conversation end
  socket.on('end_conversation', (data) => {
    const { conversationId } = data;
    const conversation = activeConversations.get(conversationId);
    
    if (conversation) {
      if (conversation.employeeId) {
        sendEmployeeNotification('Customer ended the conversation', conversationId);
      }
      activeConversations.delete(conversationId);
      io.to(conversationId).emit('conversation_ended', { timestamp: new Date() });
    }
  });

  // Handle employee status check
  socket.on('get_employee_status', () => {
    socket.emit('employee_status', employeeStatus);
  });

  // Handle get conversation
  socket.on('get_conversation', (data) => {
    const { conversationId } = data;
    const conversation = activeConversations.get(conversationId);
    if (conversation) {
      socket.emit('conversation_data', conversation);
    }
  });

  // Handle get all active conversations
  socket.on('get_active_conversations', () => {
    const conversations = Array.from(activeConversations.values());
    socket.emit('active_conversations', conversations);
  });
});

// Calendar API endpoints
app.get('/auth/url', (req, res) => {
  const authUrl = oAuth2Client.generateAuthUrl({
    access_type: 'offline',
    scope: SCOPES,
  });
  res.json({ authUrl });
});

// Auth status endpoint
app.get('/auth/status', (req, res) => {
  const isAuthenticated = loadExistingToken();
  res.json({ 
    authenticated: isAuthenticated,
    authUrl: isAuthenticated ? null : oAuth2Client.generateAuthUrl({
      access_type: 'offline',
      scope: SCOPES,
    })
  });
});

// Force re-authentication endpoint
app.post('/auth/reauth', (req, res) => {
  try {
    console.log('🔄 Clearing existing authentication...');
    
    // Clear existing token
    if (fs.existsSync(TOKEN_PATH)) {
      fs.unlinkSync(TOKEN_PATH);
      console.log('🗑️ Token file deleted');
    }
    oAuth2Client.credentials = null;
    console.log('🧹 Token cleared from memory');
    
    // Check if credentials are properly configured
    if (!CREDENTIALS.client_id || !CREDENTIALS.client_secret) {
      console.error('❌ Google Calendar credentials not configured for re-authentication');
      return res.status(500).json({
        success: false,
        error: 'Google Calendar credentials not configured',
        debug: {
          client_id: CREDENTIALS.client_id ? 'Set' : 'Not set',
          client_secret: CREDENTIALS.client_secret ? 'Set' : 'Not set',
          redirect_uri: CREDENTIALS.redirect_uri
        }
      });
    }
    
    // Generate new authorization URL
    const authUrl = oAuth2Client.generateAuthUrl({
      access_type: 'offline',
      scope: SCOPES,
      prompt: 'consent'
    });
    
    console.log('📋 New authorization URL generated for re-authentication');
    console.log('🔗 Auth URL:', authUrl);
    console.log('📋 Debug info:', {
      client_id: CREDENTIALS.client_id ? 'Set' : 'Not set',
      client_secret: CREDENTIALS.client_secret ? 'Set' : 'Not set',
      redirect_uri: CREDENTIALS.redirect_uri
    });
    
    res.json({ 
      success: true, 
      message: 'Authentication cleared. Please re-authenticate.',
      authUrl,
      debug: {
        client_id: CREDENTIALS.client_id ? 'Set' : 'Not set',
        client_secret: CREDENTIALS.client_secret ? 'Set' : 'Not set',
        redirect_uri: CREDENTIALS.redirect_uri
      }
    });
  } catch (error) {
    console.error('❌ Error clearing authentication:', error);
    res.status(500).json({ 
      success: false, 
      error: 'Failed to clear authentication',
      details: error.message
    });
  }
});

// Service Account - no OAuth callback needed
app.get('/auth/callback', (req, res) => {
  res.send(`
    <html>
      <body>
        <h1>Service Account Authentication</h1>
        <p>This server uses Google Service Account authentication.</p>
        <p>No manual authentication is required.</p>
        <p>You can close this window and return to the chatbot.</p>
      </body>
    </html>
  `);
});

app.post('/calendar/create', async (req, res) => {
  try {
    if (!isCalendarReady()) {
      return res.status(500).json({ 
        success: false, 
        error: 'Calendar service not initialized. Check your service account configuration.' 
      });
    }

    const { summary, description, startTime, endTime, attendeeEmail } = req.body;

    console.log('📅 Creating calendar event:');
    console.log('Summary:', summary);
    console.log('Description:', description);
    console.log('Start Time:', startTime);
    console.log('End Time:', endTime);
    console.log('Attendee Email:', attendeeEmail);

    // Create event without attendees first (to avoid service account permission issues)
    const event = {
      summary: summary,
      description: description,
      start: {
        dateTime: startTime,
        timeZone: 'Asia/Kolkata',
      },
      end: {
        dateTime: endTime,
        timeZone: 'Asia/Kolkata',
      },
      reminders: {
        useDefault: false,
        overrides: [
          { method: 'email', minutes: 24 * 60 },
          { method: 'popup', minutes: 30 },
        ],
      },
    };

    const calendarId = process.env.GOOGLE_CALENDAR_ID || 'primary';
    
    // First, create the event without attendees
    const response = await calendar.events.insert({
      calendarId: calendarId,
      resource: event,
    });

    console.log('✅ Calendar event created successfully:', response.data.id);

    // If there's an attendee email, try to add them separately
    if (attendeeEmail) {
      try {
        // Update the event to include the attendee
        const updatedEvent = {
          ...event,
          attendees: [{ email: attendeeEmail }]
        };

        await calendar.events.update({
          calendarId: calendarId,
          eventId: response.data.id,
          resource: updatedEvent,
          sendUpdates: 'all' // This will send invitations
        });

        console.log('✅ Attendee added successfully:', attendeeEmail);
      } catch (attendeeError) {
        console.warn('⚠️ Could not add attendee automatically:', attendeeError.message);
        console.log('💡 The event was created successfully, but attendee invitation failed.');
        console.log('💡 You may need to manually invite the attendee or set up Domain-Wide Delegation.');
      }
    }

    res.json({
      success: true,
      eventId: response.data.id,
      eventLink: response.data.htmlLink,
      attendeeAdded: attendeeEmail ? true : false
    });

  } catch (error) {
    console.error('❌ Error creating calendar event:', error);
    
    // Provide more helpful error messages
    let errorMessage = error.message || 'Failed to create calendar event';
    
    if (error.message && error.message.includes('Domain-Wide Delegation')) {
      errorMessage = 'Calendar event created successfully, but attendee invitation requires additional setup. The event has been created in your calendar.';
    }
    
    res.status(500).json({
      success: false,
      error: errorMessage
    });
  }
});

// Check calendar availability
app.post('/calendar/check-availability', async (req, res) => {
  try {
    if (!isCalendarReady()) {
      return res.status(500).json({ 
        success: false, 
        error: 'Calendar service not initialized' 
      });
    }

    const { startTime, endTime } = req.body;

    console.log('🔍 Checking availability:', startTime, 'to', endTime);

    const calendarId = process.env.GOOGLE_CALENDAR_ID || 'primary';
    const response = await calendar.events.list({
      calendarId: calendarId,
      timeMin: startTime,
      timeMax: endTime,
      singleEvents: true,
      orderBy: 'startTime'
    });

    const events = response.data.items || [];
    const conflictingEvents = events.filter(event => {
      const eventStart = new Date(event.start.dateTime || event.start.date);
      const eventEnd = new Date(event.end.dateTime || event.end.date);
      const requestedStart = new Date(startTime);
      const requestedEnd = new Date(endTime);
      
      // Check for overlap
      return (eventStart < requestedEnd && eventEnd > requestedStart);
    });

    const available = conflictingEvents.length === 0;

    console.log('📅 Availability check result:', available ? 'Available' : 'Not available');
    if (!available) {
      console.log('⚠️ Conflicting events:', conflictingEvents.length);
    }

    res.json({
      success: true,
      available: available,
      conflictingEvents: conflictingEvents
    });

  } catch (error) {
    console.error('❌ Error checking availability:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to check availability'
    });
  }
});

// Parse date time
app.post('/calendar/parse-datetime', (req, res) => {
  try {
    const { userInput } = req.body;
    const regex = /^(\d{2})-(\d{2})-(\d{4}),\s*(\d{1,2})(AM|PM)$/i;
    const match = userInput.match(regex);
    if (!match) {
      return res.json({ success: false, error: 'Invalid date/time format. Please use DD-MM-YYYY, TIME (e.g., 15-12-2024, 4PM)' });
    }
    const [, day, month, year, hour, period] = match;
    const hour24 = period.toUpperCase() === 'PM' && parseInt(hour) !== 12
      ? parseInt(hour) + 12
      : period.toUpperCase() === 'AM' && parseInt(hour) === 12
        ? 0
        : parseInt(hour);
    
    // Create date in Asia/Kolkata timezone and format it correctly for Google Calendar
    // Use the local timezone format that Google Calendar expects
    const startTime = `${parseInt(year)}-${parseInt(month).toString().padStart(2, '0')}-${parseInt(day).toString().padStart(2, '0')}T${hour24.toString().padStart(2, '0')}:00:00+05:30`;
    const endTime = `${parseInt(year)}-${parseInt(month).toString().padStart(2, '0')}-${parseInt(day).toString().padStart(2, '0')}T${(hour24 + 1).toString().padStart(2, '0')}:00:00+05:30`;
    
    res.json({ success: true, startTime: startTime, endTime: endTime });
  } catch (error) {
    console.error('Error parsing datetime:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to parse datetime' });
  }
});
// Live Chat API endpoints
app.post('/api/start-conversation', (req, res) => {
  try {
    const { userId, userMessage } = req.body;
    const conversationId = uuidv4();
    
    activeConversations.set(conversationId, {
      id: conversationId,
      userId,
      messages: [{
        id: 1,
        text: userMessage,
        isUser: true,
        timestamp: new Date(),
        sender: 'user'
      }],
      status: 'ai_responding',
      employeeId: null,
      createdAt: new Date()
    });

    const notificationMessage = `New customer inquiry: "${userMessage.substring(0, 100)}${userMessage.length > 100 ? '...' : ''}"`;
    sendEmployeeNotification(notificationMessage, conversationId);
    
    console.log(`Conversation started: ${conversationId}`);
    res.json({ success: true, conversationId });
  } catch (error) {
    console.error('Error starting conversation:', error);
    res.status(500).json({ success: false, error: 'Failed to start conversation' });
  }
});

app.post('/api/user-message', (req, res) => {
  try {
    const { conversationId, message } = req.body;
    const conversation = activeConversations.get(conversationId);
    
    if (!conversation) {
      return res.status(404).json({ success: false, error: 'Conversation not found' });
    }
    
    const messageId = conversation.messages.length + 1;
    const userMessage = {
      id: messageId,
      text: message,
      isUser: true,
      timestamp: new Date(),
      sender: 'user',
      conversationId: conversationId
    };
    conversation.messages.push(userMessage);
    
    // Send message to all clients in conversation via WebSocket
    io.to(conversationId).emit('new_message', userMessage);
    
    // Notify employee if they're active
    if (conversation.status === 'employee_responding' && conversation.employeeId) {
      sendEmployeeNotification(`Customer message: "${message}"`, conversationId);
    }
    
    res.json({ success: true, messageId });
  } catch (error) {
    console.error('Error processing user message:', error);
    res.status(500).json({ success: false, error: 'Failed to process message' });
  }
});

app.get('/api/conversations', (req, res) => {
  const conversations = Array.from(activeConversations.values());
  res.json(conversations);
});

app.get('/api/conversations/:conversationId', (req, res) => {
  const { conversationId } = req.params;
  const conversation = activeConversations.get(conversationId);
  
  if (!conversation) {
    return res.status(404).json({ success: false, error: 'Conversation not found' });
  }
  
  res.json(conversation);
});

app.get('/api/employee-status', (req, res) => {
  res.json(employeeStatus);
});

// Get conversation status and timeout information
app.get('/api/conversation-status/:conversationId', (req, res) => {
  const { conversationId } = req.params;
  const conversation = activeConversations.get(conversationId);
  const activity = conversationActivity.get(conversationId);
  
  if (!conversation || !activity) {
    return res.status(404).json({ 
      success: false, 
      error: 'Conversation not found' 
    });
  }
  
  const now = Date.now();
  const timeSinceLastActivity = now - activity.lastActivity;
  const totalSessionTime = now - activity.createdAt;
  const timeUntilInactive = CONVERSATION_TIMEOUTS.INACTIVE_TIMEOUT - timeSinceLastActivity;
  const timeUntilMaxSession = CONVERSATION_TIMEOUTS.MAX_SESSION_TIME - totalSessionTime;
  
  res.json({
    success: true,
    conversationId,
    status: conversation.status,
    lastActivity: new Date(activity.lastActivity),
    createdAt: new Date(activity.createdAt),
    timeouts: {
      inactiveTimeout: CONVERSATION_TIMEOUTS.INACTIVE_TIMEOUT,
      maxSessionTime: CONVERSATION_TIMEOUTS.MAX_SESSION_TIME,
      timeSinceLastActivity,
      totalSessionTime,
      timeUntilInactive: Math.max(0, timeUntilInactive),
      timeUntilMaxSession: Math.max(0, timeUntilMaxSession)
    },
    willExpire: timeUntilInactive <= 0 || timeUntilMaxSession <= 0
  });
});

app.post('/api/generate-otp', async (req, res) => {
  try {
    const { employeeName } = req.body;
    
    if (!employeeName || employeeName.trim() === '') {
      return res.status(400).json({ 
        success: false, 
        message: 'Employee name is required' 
      });
    }
    
    if (!TELEGRAM_BOT_TOKEN || TELEGRAM_CHAT_IDS.length === 0) {
      return res.status(500).json({ 
        success: false, 
        message: 'Telegram bot not configured. Please contact administrator.' 
      });
    }
    
    const otp = generateOTP();
    const timestamp = Date.now();
    
    otpStore.set(employeeName, {
      otp,
      timestamp,
      attempts: 0
    });
    
    await sendOTP(employeeName, otp);
    
    res.json({ 
      success: true, 
      message: 'OTP sent to Telegram successfully. Please check your Telegram bot.' 
    });
    
  } catch (error) {
    console.error('Error generating OTP:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Failed to generate OTP. Please try again.' 
    });
  }
});

app.post('/api/verify-otp', (req, res) => {
  try {
    const { employeeName, otp } = req.body;
    
    if (!employeeName || !otp) {
      return res.status(400).json({ 
        success: false, 
        message: 'Employee name and OTP are required' 
      });
    }
    
    const result = verifyOTP(employeeName, otp);
    
    res.json({ 
      success: result.valid, 
      message: result.message 
    });
    
  } catch (error) {
    console.error('Error verifying OTP:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Failed to verify OTP. Please try again.' 
    });
  }
});

app.post('/api/ai-response', (req, res) => {
  try {
    const { conversationId, message } = req.body;
    
    if (!conversationId || !message) {
      return res.status(400).json({ 
        success: false, 
        message: 'Conversation ID and message are required' 
      });
    }
    
    const conversation = activeConversations.get(conversationId);
    
    if (!conversation) {
      return res.status(404).json({ 
        success: false, 
        message: 'Conversation not found' 
      });
    }
    
    const messageId = conversation.messages.length + 1;
    const aiMessage = {
      id: messageId,
      text: message,
      isUser: false,
      timestamp: new Date(),
      sender: 'ai',
      conversationId: conversationId
    };
    
    conversation.messages.push(aiMessage);
    
    // Send AI message to all clients in conversation via WebSocket
    io.to(conversationId).emit('new_message', aiMessage);
    
    // Notify employee of AI response
    sendEmployeeNotification(`AI responded: "${message.substring(0, 100)}${message.length > 100 ? '...' : ''}"`, conversationId);
    
    res.json({ 
      success: true, 
      messageId 
    });
    
  } catch (error) {
    console.error('Error processing AI response:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Failed to process AI response. Please try again.' 
    });
  }
});

app.post('/api/employee-message', (req, res) => {
  try {
    const { conversationId, message, employeeId } = req.body;
    
    if (!conversationId || !message || !employeeId) {
      return res.status(400).json({ 
        success: false, 
        message: 'Conversation ID, message, and employee ID are required' 
      });
    }
    
    const conversation = activeConversations.get(conversationId);
    
    if (!conversation) {
      return res.status(404).json({ 
        success: false, 
        message: 'Conversation not found' 
      });
    }
    
    if (conversation.status !== 'employee_responding') {
      return res.status(400).json({ 
        success: false, 
        message: 'Employee is not active in this conversation' 
      });
    }
    
    const messageId = conversation.messages.length + 1;
    const employeeMessage = {
      id: messageId,
      text: message,
      isUser: false,
      timestamp: new Date(),
      sender: 'employee',
      conversationId: conversationId
    };
    
    conversation.messages.push(employeeMessage);
    
    // Send message to user via WebSocket
    io.to(conversationId).emit('new_message', employeeMessage);
    
    res.json({ 
      success: true, 
      messageId 
    });
    
  } catch (error) {
    console.error('Error sending employee message:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Failed to send message. Please try again.' 
    });
  }
});

// API endpoints for external integrations to join/leave
app.post('/api/employee-join/:conversationId', (req, res) => {
  const { conversationId } = req.params;
  const { employeeId } = req.body || {};
  const conversation = activeConversations.get(conversationId);
  if (conversation) {
    conversation.status = 'employee_responding';
    conversation.employeeId = employeeId || 'external_employee';
    employeeStatus.isOnline = true;
    employeeStatus.currentConversationId = conversationId;
    employeeStatus.lastActivity = new Date();
    
    // Emit employee joined event
    io.to(conversationId).emit('employee_joined', { employeeId: conversation.employeeId, timestamp: new Date() });
    
    // Note: Employee join message is hidden from users to avoid confusion
    // Users will only see employee messages when they actually start typing
    
    return res.json({ success: true, message: 'Employee joined conversation' });
  }
  return res.status(404).json({ success: false, message: 'Conversation not found' });
});

app.post('/api/employee-leave/:conversationId', (req, res) => {
  const { conversationId } = req.params;
  const conversation = activeConversations.get(conversationId);
  if (conversation) {
    conversation.status = 'ai_responding';
    conversation.employeeId = null;
    employeeStatus.isOnline = false;
    employeeStatus.currentConversationId = null;
    
    // Emit employee left event
    io.to(conversationId).emit('employee_left', { timestamp: new Date() });
    
    // Note: Employee leave message is hidden from users to avoid confusion
    // Users will continue chatting with AI seamlessly
    
    return res.json({ success: true, message: 'Employee left conversation' });
  }
  return res.status(404).json({ success: false, message: 'Conversation not found' });
});

// WhatsApp Webhook endpoint
app.get('/webhook', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  // Check if a token and mode is in the query string of the request
  if (mode && token) {
    // Check the mode and token sent is correct
    if (mode === 'subscribe' && token === WHATSAPP_WEBHOOK_VERIFY_TOKEN) {
      // Respond with the challenge token from the request
      console.log('✅ WhatsApp webhook verified successfully');
      res.status(200).send(challenge);
    } else {
      // Respond with '403 Forbidden' if verify tokens do not match
      console.log('❌ WhatsApp webhook verification failed - invalid token');
      res.status(403).send('Forbidden');
    }
  } else {
    console.log('❌ WhatsApp webhook verification failed - missing parameters');
    res.status(400).send('Bad Request');
  }
});

// WhatsApp Webhook endpoint for receiving messages
app.post('/webhook', (req, res) => {
  const body = req.body;

  // Check if this is an event from a page subscription
  if (body.object === 'whatsapp_business_account') {
    // Iterate over each entry - there may be multiple if batched
    body.entry.forEach(function(entry) {
      // Get the webhook event. entry.messaging is an array, but 
      // will only ever contain one event, so we get index 0
      const webhook_event = entry.changes[0];
      
      console.log('📱 WhatsApp webhook event received:', webhook_event);

      // Handle different types of events
      if (webhook_event.field === 'messages') {
        const value = webhook_event.value;
        
        if (value.messages) {
          // Handle incoming messages
          value.messages.forEach(function(message) {
            console.log('📨 Incoming WhatsApp message:', message);
            // You can process incoming messages here if needed
          });
        }
        
        if (value.statuses) {
          // Handle message status updates
          value.statuses.forEach(function(status) {
            console.log('📊 WhatsApp message status update:', status);
            // You can track message delivery status here
          });
        }
      }
    });

    // Return a 200 OK response
    res.status(200).send('EVENT_RECEIVED');
  } else {
    // Return a 404 Not Found if event is not from a page subscription
    res.status(404).send('Not Found');
  }
});

// Health check endpoint for Render
app.get('/health', (req, res) => {
  const authStatus = getAuthStatus();
  res.status(200).json({ 
    status: 'healthy', 
    timestamp: new Date().toISOString(),
    activeConversations: activeConversations.size,
    employeeStatus: {
      isOnline: employeeStatus.isOnline,
      currentConversationId: employeeStatus.currentConversationId,
      lastActivity: employeeStatus.lastActivity
    },
    services: {
      calendar: authStatus.authenticated ? 'ready' : 'needs_auth',
      telegram: TELEGRAM_BOT_TOKEN ? 'configured' : 'not_configured',
      liveChat: 'ready'
    },
    auth: {
      status: authStatus.status,
      authenticated: authStatus.authenticated,
      minutesUntilExpiry: authStatus.minutesUntilExpiry
    }
  });
});

// Telegram webhook for button clicks
const TELEGRAM_WEBHOOK_SECRET = process.env.TELEGRAM_WEBHOOK_SECRET;
const telegramWebhookPath = TELEGRAM_WEBHOOK_SECRET ? `/telegram-webhook/${TELEGRAM_WEBHOOK_SECRET}` : '/telegram-webhook';
app.post(telegramWebhookPath, webhookLimiter, express.json(), (req, res) => {
  const { callback_query } = req.body;
  if (callback_query) {
    const { data } = callback_query;
    if (data && data.startsWith('join_')) {
      const conversationId = data.replace('join_', '');
      const conversation = activeConversations.get(conversationId);
      if (conversation) {
        conversation.status = 'employee_responding';
        conversation.employeeId = 'telegram_user';
        employeeStatus.isOnline = true;
        employeeStatus.currentConversationId = conversationId;
        employeeStatus.lastActivity = new Date();
        io.to(conversationId).emit('employee_joined', { employeeId: 'telegram_user', timestamp: new Date() });
        axios.post(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/answerCallbackQuery`, {
          callback_query_id: callback_query.id,
          text: `✅ Joined conversation ${conversationId.substring(0, 8)}...`
        }).catch(() => {});
        // System message will be handled by the employee_joined event
      }
    }
  }
  res.sendStatus(200);
});

server.listen(PORT, () => {
  console.log(`🚀 Production server running on port ${PORT}`);
  console.log(`📅 Calendar service: ${isCalendarReady() ? 'Ready' : 'Needs authentication'}`);
  console.log(`💬 Live chat service: Ready`);
  console.log(`🔐 OTP service: ${TELEGRAM_BOT_TOKEN ? 'Ready' : 'Not configured'}`);
  console.log(`📱 Telegram bot: ${TELEGRAM_BOT_TOKEN ? 'Configured' : 'Not configured'}`);
  
  // Log authentication status on startup
  const authStatus = getAuthStatus();
  console.log(`🔑 Authentication status: ${authStatus.status}`);
});
