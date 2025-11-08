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
import DatabaseManager from './database-postgresql.js';
import WhatsAppService from './whatsappService.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config();

const app = express();
const server = createServer(app);
const io = new Server(server, {
  cors: {
    origin: process.env.ALLOWED_ORIGINS ? 
      process.env.ALLOWED_ORIGINS.split(',').map(o => o.trim()) : 
      ["*", "https://allytech.in", "http://localhost:3000", "http://localhost:8080"],
    methods: ["GET", "POST", "OPTIONS"],
    credentials: true,
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With']
  }
});

const PORT = process.env.PORT || 3000;

// Initialize database
const db = new DatabaseManager();

// Security headers
app.use(helmet());

// Trust proxy for rate limiting behind load balancers
app.set('trust proxy', 1);

// CORS configuration
const allowedOrigins = process.env.ALLOWED_ORIGINS ? 
  process.env.ALLOWED_ORIGINS.split(',').map(o => o.trim()) : 
  ["*", "https://allytech.in", "http://localhost:3000", "http://localhost:8080"];

app.use(cors({
  origin: (origin, callback) => {
    // Allow requests with no origin (like mobile apps or curl requests)
    if (!origin) {
      return callback(null, true);
    }
    
    // Check if origin is in allowed list
    if (allowedOrigins.includes("*") || allowedOrigins.includes(origin)) {
      return callback(null, true);
    }
    
    console.log(`❌ CORS blocked origin: ${origin}`);
    console.log(`✅ Allowed origins: ${allowedOrigins.join(', ')}`);
    return callback(new Error('Not allowed by CORS'));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With']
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
    
    const serviceAccountJson = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
    const calendarId = process.env.GOOGLE_CALENDAR_ID || 'primary';
    
    if (!serviceAccountJson) {
      console.error('❌ GOOGLE_SERVICE_ACCOUNT_JSON environment variable not set');
      console.warn('⚠️  Google Calendar credentials not configured. Calendar features will be disabled.');
      return false;
    }
    
    const credentials = JSON.parse(serviceAccountJson);
    
    auth = new JWT({
      email: credentials.client_email,
      key: credentials.private_key,
      scopes: ['https://www.googleapis.com/auth/calendar'],
    });
    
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

// Store active conversations and employee status (for real-time operations)
const activeConversations = new Map();
const employeeStatus = {
  isOnline: false,
  currentConversationId: null,
  lastActivity: null
};

// Conversation session management
const CONVERSATION_TIMEOUTS = {
  INACTIVE_TIMEOUT: parseInt(process.env.CONVERSATION_INACTIVE_TIMEOUT) || 30 * 60 * 1000,
  MAX_SESSION_TIME: parseInt(process.env.CONVERSATION_MAX_SESSION_TIME) || 24 * 60 * 60 * 1000,
  CLEANUP_INTERVAL: parseInt(process.env.CONVERSATION_CLEANUP_INTERVAL) || 5 * 60 * 1000
};

// Track conversation activity
const conversationActivity = new Map();

// Store OTP data
const otpStore = new Map();

// Store typing indicators
const typingUsers = new Map();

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

// Service Account functions
function isCalendarReady() {
  return auth !== null && calendar !== null;
}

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
    const results = [];
    
    // Send to WhatsApp if configured
    if (whatsappService.isConfigured) {
      try {
        const whatsappResult = await whatsappService.sendOTP(employeeName, otp);
        if (whatsappResult.success) {
          console.log(`✅ WhatsApp OTP sent: ${whatsappResult.sentCount} successful, ${whatsappResult.failedCount} failed`);
          results.push({ service: 'WhatsApp', success: true, sentCount: whatsappResult.sentCount });
        } else {
          results.push({ service: 'WhatsApp', success: false, error: whatsappResult.error });
        }
      } catch (error) {
        console.error('WhatsApp OTP failed:', error.message);
        results.push({ service: 'WhatsApp', success: false, error: error.message });
      }
    }
    
    // Send to Telegram if configured
    if (TELEGRAM_CHAT_IDS.length === 0) {
      if (results.length === 0) {
        throw new Error('No notification service configured (WhatsApp or Telegram)');
      }
      return { success: results.some(r => r.success), results };
    }

    // Send to Telegram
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

    const telegramResults = await Promise.allSettled(otpPromises);
    const successful = telegramResults.filter(result => result.status === 'fulfilled' && result.value.success).length;
    const failed = telegramResults.filter(result => result.status === 'rejected' || (result.status === 'fulfilled' && !result.value.success)).length;
    
    console.log(`📱 Telegram OTP notifications: ${successful} sent successfully, ${failed} failed`);
    
    results.push({ service: 'Telegram', success: successful > 0, sentCount: successful, failedCount: failed });
    
    return { success: results.some(r => r.success), results };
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

// Cleanup inactive conversations
function cleanupInactiveConversations() {
  const now = Date.now();
  const toDelete = [];

  for (const [conversationId, activity] of conversationActivity.entries()) {
    const timeSinceLastActivity = now - activity.lastActivity;
    const totalSessionTime = now - activity.createdAt;

    if (timeSinceLastActivity > CONVERSATION_TIMEOUTS.INACTIVE_TIMEOUT || 
        totalSessionTime > CONVERSATION_TIMEOUTS.MAX_SESSION_TIME) {
      toDelete.push(conversationId);
    }
  }

  toDelete.forEach(async (conversationId) => {
    console.log(`🗑️ Cleaning up expired conversation: ${conversationId}`);
    
    // Save conversation to database before cleanup
    const conversation = activeConversations.get(conversationId);
    if (conversation) {
      await db.saveConversation(conversation);
      await db.endConversation(conversationId);
      await db.logAnalytics(conversationId, 'conversation_ended', { reason: 'timeout' });
    }
    
    activeConversations.delete(conversationId);
    conversationActivity.delete(conversationId);
    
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

// Socket.IO connection handling
io.on('connection', (socket) => {
  console.log('Client connected:', socket.id);

  socket.on('start_conversation', async (data) => {
    const { userId, userMessage, userIp, userAgent, pageUrl } = data;
    const conversationId = uuidv4();
    
    const conversation = {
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
      createdAt: new Date(),
      userIp: userIp || socket.handshake.address,
      userAgent: userAgent || socket.handshake.headers['user-agent'],
      pageUrl: pageUrl || null
    };

    // Store in memory for real-time operations
    activeConversations.set(conversationId, conversation);
    updateConversationActivity(conversationId);

    // Save to database
    await db.saveConversation(conversation);
    await db.logAnalytics(conversationId, 'conversation_started', { userId, userMessage });

    const notificationMessage = `New customer inquiry: "${userMessage.substring(0, 100)}${userMessage.length > 100 ? '...' : ''}"`;
    sendEmployeeNotification(notificationMessage, conversationId);

    socket.join(conversationId);
    socket.emit('conversation_started', { conversationId });
    
    console.log(`✅ Conversation started: ${conversationId}`);
    console.log(`📊 Total active conversations: ${activeConversations.size}`);
  });

  socket.on('join_conversation', async (data) => {
    const { conversationId } = data;
    
    // Try to load from memory first, then database
    let conversation = activeConversations.get(conversationId);
    
    if (!conversation) {
      conversation = await db.loadConversation(conversationId);
      if (conversation) {
        activeConversations.set(conversationId, conversation);
        updateConversationActivity(conversationId);
      }
    }
    
    if (conversation) {
      socket.join(conversationId);
      console.log(`Client joined conversation room: ${conversationId}`);
    } else {
      console.log(`Conversation not found: ${conversationId}`);
    }
  });

  socket.on('typing_start', (data) => {
    const { conversationId, userId, userType } = data;
    const conversation = activeConversations.get(conversationId);
    
    if (conversation) {
      if (!typingUsers.has(conversationId)) {
        typingUsers.set(conversationId, new Set());
      }
      
      const typingSet = typingUsers.get(conversationId);
      typingSet.add(`${userType}_${userId}`);
      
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
      
      if (typingSet.size === 0) {
        typingUsers.delete(conversationId);
      }
      
      socket.to(conversationId).emit('user_typing', {
        conversationId,
        userId,
        userType,
        isTyping: false
      });
      
      console.log(`${userType} ${userId} stopped typing in conversation ${conversationId}`);
    }
  });

  socket.on('ai_response', async (data) => {
    const { conversationId, message, isFallback, userQuestion } = data;
    const conversation = activeConversations.get(conversationId);
    
    if (conversation && conversation.status === 'ai_responding') {
      updateConversationActivity(conversationId);
      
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

      // Save to database
      await db.saveMessage(conversationId, aiMessage);
      await db.logAnalytics(conversationId, 'ai_response', { messageId, messageLength: message.length });

      // If this is a fallback response, save as unanswered question
      console.log('🔍 Socket.IO fallback detection:', {
        isFallback: isFallback,
        userQuestion: userQuestion,
        conversationId: conversationId,
        message: message.substring(0, 100) + '...'
      });
      
      if (isFallback && userQuestion) {
        try {
          await db.saveUnansweredQuestion({
            conversationId: conversationId,
            userQuestion: userQuestion,
            aiResponse: message,
            userIp: conversation.userIp || null,
            userAgent: conversation.userAgent || null,
            pageUrl: conversation.pageUrl || null
          });
          console.log(`📝 Unanswered question saved via Socket.IO: "${userQuestion}"`);
        } catch (error) {
          console.error('Error saving unanswered question via Socket.IO:', error);
          // Don't fail the response if saving unanswered question fails
        }
      } else {
        console.log('❌ Not saving as unanswered question via Socket.IO:', {
          isFallback: isFallback,
          hasUserQuestion: !!userQuestion
        });
      }

      // Emit the AI response back to the frontend
      io.to(conversationId).emit('new_message', aiMessage);

      sendEmployeeNotification(`AI responded: "${message.substring(0, 100)}${message.length > 100 ? '...' : ''}"`, conversationId);
      
      io.emit('employee_status', employeeStatus);
    }
  });

  socket.on('employee_join', async (data) => {
    const { conversationId, employeeId } = data;
    const conversation = activeConversations.get(conversationId);
    
    if (conversation) {
      conversation.status = 'employee_responding';
      conversation.employeeId = employeeId;
      employeeStatus.isOnline = true;
      employeeStatus.currentConversationId = conversationId;
      employeeStatus.lastActivity = new Date();

      // Update database
      await db.updateConversationStatus(conversationId, 'employee_responding', employeeId);
      await db.logAnalytics(conversationId, 'employee_joined', { employeeId });

      // Notify all clients in conversation (employee join event for internal tracking)
      io.to(conversationId).emit('employee_joined', {
        employeeId,
        timestamp: new Date()
      });

      // Note: Employee join message is hidden from users to avoid confusion
      // Users will only see employee messages when they actually start typing

      io.emit('employee_status', employeeStatus);
    }
  });

  socket.on('employee_message', async (data) => {
    const { conversationId, message, employeeId } = data;
    const conversation = activeConversations.get(conversationId);
    
    if (conversation && conversation.status === 'employee_responding') {
      updateConversationActivity(conversationId);
      
      const messageId = conversation.messages.length + 1;
      const employeeMessage = {
        id: messageId,
        text: message,
        isUser: false,
        timestamp: new Date(),
        sender: 'employee'
      };
      
      conversation.messages.push(employeeMessage);

      // Save to database
      await db.saveMessage(conversationId, employeeMessage);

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

  socket.on('employee_leave', async (data) => {
    const { conversationId } = data;
    const conversation = activeConversations.get(conversationId);
    
    if (conversation) {
      conversation.status = 'ai_responding';
      conversation.employeeId = null;
      employeeStatus.isOnline = false;
      employeeStatus.currentConversationId = null;

      // Update database
      await db.updateConversationStatus(conversationId, 'ai_responding', null);
      await db.logAnalytics(conversationId, 'employee_left', { employeeId: conversation.employeeId });

      // Notify all clients in conversation (employee leave event for internal tracking)
      io.to(conversationId).emit('employee_left', { timestamp: new Date() });

      // Note: Employee leave message is hidden from users to avoid confusion
      // Users will continue chatting with AI seamlessly

      io.emit('employee_status', employeeStatus);
    }
  });

  socket.on('user_message', async (data) => {
    const { conversationId, message } = data;
    const conversation = activeConversations.get(conversationId);
    
    if (conversation) {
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

      // Save to database
      await db.saveMessage(conversationId, userMessage);

      io.to(conversationId).emit('new_message', userMessage);

      if (conversation.status === 'employee_responding' && conversation.employeeId) {
        sendEmployeeNotification(`Customer message: "${message}"`, conversationId);
      }
    }
  });

  socket.on('end_conversation', async (data) => {
    const { conversationId } = data;
    const conversation = activeConversations.get(conversationId);
    
    if (conversation) {
      if (conversation.employeeId) {
        sendEmployeeNotification('Customer ended the conversation', conversationId);
      }

      // Save to database and end conversation
      await db.saveConversation(conversation);
      await db.endConversation(conversationId);
      await db.logAnalytics(conversationId, 'conversation_ended', { reason: 'user_ended' });

      activeConversations.delete(conversationId);
      io.to(conversationId).emit('conversation_ended', { timestamp: new Date() });
    }
  });

  socket.on('get_employee_status', () => {
    socket.emit('employee_status', employeeStatus);
  });

  socket.on('get_conversation', async (data) => {
    const { conversationId } = data;
    let conversation = activeConversations.get(conversationId);
    
    if (!conversation) {
      conversation = await db.loadConversation(conversationId);
    }
    
    if (conversation) {
      socket.emit('conversation_data', conversation);
    }
  });

  socket.on('get_active_conversations', () => {
    const conversations = Array.from(activeConversations.values());
    socket.emit('active_conversations', conversations);
  });

  socket.on('disconnect', () => {
    console.log('Client disconnected:', socket.id);
    
    // Clean up typing indicators for disconnected user
    for (const [conversationId, typingSet] of typingUsers.entries()) {
      const disconnectedUser = Array.from(typingSet).find(user => 
        user.includes(socket.id)
      );
      
      if (disconnectedUser) {
        typingSet.delete(disconnectedUser);
        if (typingSet.size === 0) {
          typingUsers.delete(conversationId);
        }
        
        socket.to(conversationId).emit('user_typing', {
          conversationId,
          userId: socket.id,
          userType: 'user',
          isTyping: false
        });
      }
    }
  });
});

// Database API endpoints
app.get('/api/conversations', async (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 50;
    const offset = parseInt(req.query.offset) || 0;
    const statusFilter = req.query.status || null;
    const statusList = statusFilter ? statusFilter.split(',').map(s => s.trim()) : [];
    
    let allConversations = [];
    
    // 1. Get active conversations from memory (always check this for real-time)
    const activeInMemory = Array.from(activeConversations.values());
    console.log(`🔍 Active conversations in memory: ${activeInMemory.length}`);
    if (activeInMemory.length > 0) {
      console.log('📱 Sample in-memory conversation:', {
        id: activeInMemory[0].id,
        userMobileNumber: activeInMemory[0].userMobileNumber,
        hasMobile: !!activeInMemory[0].userMobileNumber
      });
    }
    
    // 2. Get historical/persisted conversations from database
    const historicalFromDb = await db.getConversations(limit, offset, statusFilter);
    console.log(`🔍 Historical conversations from database (with filter ${statusFilter}): ${historicalFromDb.length}`);
    if (historicalFromDb.length > 0) {
      console.log('📱 Sample database conversation:', {
        id: historicalFromDb[0].id,
        user_mobile_number: historicalFromDb[0].user_mobile_number,
        hasMobile: !!historicalFromDb[0].user_mobile_number
      });
    }
    
    // Combine in-memory and database results
    allConversations = [...activeInMemory];
    
    const inMemoryIds = new Set(activeInMemory.map(conv => conv.id));
    historicalFromDb.forEach(histConv => {
      if (!inMemoryIds.has(histConv.id)) {
        const formattedConv = {
          id: histConv.id,
          userId: histConv.user_id,
          status: histConv.status,
          employeeId: histConv.employee_id,
          createdAt: histConv.created_at,
          updatedAt: histConv.updated_at,
          endedAt: histConv.ended_at,
          userIp: histConv.user_ip,
          userAgent: histConv.user_agent,
          pageUrl: histConv.page_url,
          userMobileNumber: histConv.user_mobile_number,
          messages: histConv.messages || []
        };
        allConversations.push(formattedConv);
      }
    });
    
    // Apply status filter if provided
    let finalFilteredConversations = allConversations;
    if (statusList.length > 0) {
      finalFilteredConversations = allConversations.filter(conv => statusList.includes(conv.status));
      console.log(`🔍 Final client-side filter by statuses '${statusList.join(', ')}': ${finalFilteredConversations.length} conversations`);
    }
    
    // Sort by creation date (newest first)
    finalFilteredConversations.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    
    // Apply pagination
    const paginatedConversations = finalFilteredConversations.slice(offset, offset + limit);
    
    console.log(`📊 Returning ${paginatedConversations.length} conversations (total combined: ${finalFilteredConversations.length})`);
    res.json(paginatedConversations);
  } catch (error) {
    console.error('Error getting conversations:', error);
    res.status(500).json({ success: false, error: 'Failed to get conversations' });
  }
});

app.get('/api/conversations/:conversationId', async (req, res) => {
  try {
    const { conversationId } = req.params;
    
    // First check active conversations in memory
    let conversation = activeConversations.get(conversationId);
    
    // If not found in memory, try database
    if (!conversation) {
      conversation = await db.loadConversation(conversationId);
    }
    
    if (!conversation) {
      return res.status(404).json({ success: false, error: 'Conversation not found' });
    }
    
    res.json(conversation);
  } catch (error) {
    console.error('Error getting conversation:', error);
    res.status(500).json({ success: false, error: 'Failed to get conversation' });
  }
});

app.get('/api/conversation-stats', async (req, res) => {
  try {
    const stats = await db.getConversationStats();
    res.json(stats);
  } catch (error) {
    console.error('Error getting conversation stats:', error);
    res.status(500).json({ success: false, error: 'Failed to get conversation stats' });
  }
});

// Calendar API endpoints
app.get('/calendar/status', (req, res) => {
  const isReady = auth !== null && calendar !== null;
  res.json({ 
    ready: isReady,
    message: isReady ? 'Calendar service is ready' : 'Calendar service not initialized'
  });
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
    
    const response = await calendar.events.insert({
      calendarId: calendarId,
      resource: event,
    });

    console.log('✅ Calendar event created successfully:', response.data.id);

    if (attendeeEmail) {
      try {
        const updatedEvent = {
          ...event,
          attendees: [{ email: attendeeEmail }]
        };

        await calendar.events.update({
          calendarId: calendarId,
          eventId: response.data.id,
          resource: updatedEvent,
          sendUpdates: 'all'
        });

        console.log('✅ Attendee added successfully:', attendeeEmail);
      } catch (attendeeError) {
        console.warn('⚠️ Could not add attendee automatically:', attendeeError.message);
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
    
    const startTime = `${parseInt(year)}-${parseInt(month).toString().padStart(2, '0')}-${parseInt(day).toString().padStart(2, '0')}T${hour24.toString().padStart(2, '0')}:00:00+05:30`;
    const endTime = `${parseInt(year)}-${parseInt(month).toString().padStart(2, '0')}-${parseInt(day).toString().padStart(2, '0')}T${(hour24 + 1).toString().padStart(2, '0')}:00:00+05:30`;
    
    res.json({ success: true, startTime: startTime, endTime: endTime });
  } catch (error) {
    console.error('Error parsing datetime:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to parse datetime' });
  }
});

// Live Chat API endpoints
app.post('/api/start-conversation', async (req, res) => {
  try {
    const { userId, userMessage, userIp, userAgent, pageUrl } = req.body;
    const conversationId = uuidv4();
    
    const conversation = {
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
      createdAt: new Date(),
      userIp: userIp || req.ip,
      userAgent: userAgent || req.headers['user-agent'],
      pageUrl: pageUrl || req.headers.referer
    };

    activeConversations.set(conversationId, conversation);
    updateConversationActivity(conversationId);

    await db.saveConversation(conversation);
    await db.logAnalytics(conversationId, 'conversation_started', { userId, userMessage });

    const notificationMessage = `New customer inquiry: "${userMessage.substring(0, 100)}${userMessage.length > 100 ? '...' : ''}"`;
    sendEmployeeNotification(notificationMessage, conversationId);
    
    console.log(`✅ HTTP Conversation started: ${conversationId}`);
    console.log(`📊 Total active conversations: ${activeConversations.size}`);
    res.json({ success: true, conversationId });
  } catch (error) {
    console.error('Error starting conversation:', error);
    res.status(500).json({ success: false, error: 'Failed to start conversation' });
  }
});

app.post('/api/user-message', async (req, res) => {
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
    updateConversationActivity(conversationId);

    await db.saveMessage(conversationId, userMessage);
    
    io.to(conversationId).emit('new_message', userMessage);
    
    if (conversation.status === 'employee_responding' && conversation.employeeId) {
      sendEmployeeNotification(`Customer message: "${message}"`, conversationId);
    }
    
    res.json({ success: true, messageId });
  } catch (error) {
    console.error('Error processing user message:', error);
    res.status(500).json({ success: false, error: 'Failed to process message' });
  }
});

app.get('/api/employee-status', (req, res) => {
  res.json(employeeStatus);
});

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

app.post('/api/ai-response', async (req, res) => {
  try {
    const { conversationId, message, isFallback, userQuestion } = req.body;
    
    console.log('🔍 HTTP API ai-response called:', {
      conversationId,
      isFallback,
      userQuestion,
      messageLength: message ? message.length : 0
    });
    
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
    updateConversationActivity(conversationId);

    await db.saveMessage(conversationId, aiMessage);
    await db.logAnalytics(conversationId, 'ai_response', { messageId, messageLength: message.length });
    
    // If this is a fallback response, save as unanswered question
    console.log('🔍 Server fallback detection:', {
      isFallback: isFallback,
      userQuestion: userQuestion,
      conversationId: conversationId,
      message: message.substring(0, 100) + '...'
    });
    
    if (isFallback && userQuestion) {
      try {
        await db.saveUnansweredQuestion({
          conversationId: conversationId,
          userQuestion: userQuestion,
          aiResponse: message,
          userIp: conversation.userIp || null,
          userAgent: conversation.userAgent || null,
          pageUrl: conversation.pageUrl || null
        });
        console.log(`📝 Unanswered question saved: "${userQuestion}"`);
      } catch (error) {
        console.error('Error saving unanswered question:', error);
        // Don't fail the response if saving unanswered question fails
      }
    } else {
      console.log('❌ Not saving as unanswered question:', {
        isFallback: isFallback,
        hasUserQuestion: !!userQuestion
      });
    }
    
    io.to(conversationId).emit('new_message', aiMessage);
    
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

// Save mobile number API endpoint
app.post('/api/save-mobile-number', async (req, res) => {
  try {
    const { conversationId, mobileNumber } = req.body;
    
    console.log('📱 Saving mobile number:', {
      conversationId,
      mobileNumber: mobileNumber ? mobileNumber.substring(0, 3) + '****' + mobileNumber.substring(7) : null
    });
    
    if (!conversationId || !mobileNumber) {
      return res.status(400).json({ 
        success: false, 
        message: 'Conversation ID and mobile number are required' 
      });
    }
    
    const conversation = activeConversations.get(conversationId);
    
    if (!conversation) {
      return res.status(404).json({ 
        success: false, 
        message: 'Conversation not found' 
      });
    }
    
    // Store mobile number in conversation
    conversation.userMobileNumber = mobileNumber;
    
    // Update conversation in database
    await db.updateConversationMobileNumber(conversationId, mobileNumber);
    
    console.log(`✅ Mobile number saved for conversation: ${conversationId}`);
    
    res.json({ 
      success: true, 
      message: 'Mobile number saved successfully' 
    });
    
  } catch (error) {
    console.error('Error saving mobile number:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Failed to save mobile number. Please try again.' 
    });
  }
});

app.post('/api/employee-message', async (req, res) => {
  try {
    const { conversationId, message, employeeId } = req.body;
    
    if (!conversationId || !message || !employeeId) {
      return res.status(400).json({ 
        success: false, 
        message: 'Conversation ID, message, and employee ID are required' 
      });
    }
    
    // First check active conversations in memory
    let conversation = activeConversations.get(conversationId);
    
    // If not found in memory, try to load from database
    if (!conversation) {
      conversation = await db.loadConversation(conversationId);
      if (conversation) {
        // Add to active conversations map
        activeConversations.set(conversationId, conversation);
        updateConversationActivity(conversationId);
        console.log(`✅ Loaded conversation ${conversationId} from database and added to active conversations`);
      }
    }
    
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
    updateConversationActivity(conversationId);

    await db.saveMessage(conversationId, employeeMessage);
    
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

app.post('/api/employee-join/:conversationId', async (req, res) => {
  const { conversationId } = req.params;
  const { employeeId } = req.body || {};
  
  console.log(`🔍 Attempting to join conversation: ${conversationId} by employee: ${employeeId}`);
  
  // First check active conversations in memory
  let conversation = activeConversations.get(conversationId);
  
  if (conversation) {
    console.log(`✅ Found conversation ${conversationId} in active conversations`);
  } else {
    console.log(`🔍 Conversation ${conversationId} not found in active conversations, checking database...`);
    
    // If not found in memory, try to load from database
    conversation = await db.loadConversation(conversationId);
    if (conversation) {
      // Add to active conversations map
      activeConversations.set(conversationId, conversation);
      updateConversationActivity(conversationId);
      console.log(`✅ Loaded conversation ${conversationId} from database and added to active conversations`);
    } else {
      console.log(`❌ Conversation ${conversationId} not found in database either`);
    }
  }
  
  if (conversation) {
    conversation.status = 'employee_responding';
    conversation.employeeId = employeeId || 'external_employee';
    employeeStatus.isOnline = true;
    employeeStatus.currentConversationId = conversationId;
    employeeStatus.lastActivity = new Date();
    
    // Update database
    await db.updateConversationStatus(conversationId, 'employee_responding', employeeId);
    await db.logAnalytics(conversationId, 'employee_joined', { employeeId });
    
    // Emit employee joined event
    io.to(conversationId).emit('employee_joined', { employeeId: conversation.employeeId, timestamp: new Date() });
    
    // Note: Employee join message is hidden from users to avoid confusion
    // Users will only see employee messages when they actually start typing
    
    console.log(`✅ Successfully joined conversation ${conversationId}`);
    return res.json({ success: true, message: 'Employee joined conversation' });
  }
  
  console.log(`❌ Failed to join conversation ${conversationId} - conversation not found`);
  return res.status(404).json({ success: false, message: 'Conversation not found' });
});

app.post('/api/employee-leave/:conversationId', async (req, res) => {
  const { conversationId } = req.params;
  
  console.log(`🔍 Attempting to leave conversation: ${conversationId}`);
  
  // First check active conversations in memory
  let conversation = activeConversations.get(conversationId);
  
  if (conversation) {
    console.log(`✅ Found conversation ${conversationId} in active conversations`);
  } else {
    console.log(`🔍 Conversation ${conversationId} not found in active conversations, checking database...`);
    
    // If not found in memory, try to load from database
    conversation = await db.loadConversation(conversationId);
    if (conversation) {
      // Add to active conversations map
      activeConversations.set(conversationId, conversation);
      updateConversationActivity(conversationId);
      console.log(`✅ Loaded conversation ${conversationId} from database and added to active conversations`);
    } else {
      console.log(`❌ Conversation ${conversationId} not found in database either`);
    }
  }
  
  if (conversation) {
    conversation.status = 'ai_responding';
    conversation.employeeId = null;
    employeeStatus.isOnline = false;
    employeeStatus.currentConversationId = null;
    
    // Update database
    await db.updateConversationStatus(conversationId, 'ai_responding', null);
    await db.logAnalytics(conversationId, 'employee_left', { employeeId: conversation.employeeId });
    
    // Emit employee left event
    io.to(conversationId).emit('employee_left', { timestamp: new Date() });
    
    // Note: Employee leave message is hidden from users to avoid confusion
    // Users will continue chatting with AI seamlessly
    
    console.log(`✅ Successfully left conversation ${conversationId}`);
    return res.json({ success: true, message: 'Employee left conversation' });
  }
  
  console.log(`❌ Failed to leave conversation ${conversationId} - conversation not found`);
  return res.status(404).json({ success: false, message: 'Conversation not found' });
});

// Delete conversation API endpoints
app.delete('/api/conversations/:conversationId', async (req, res) => {
  try {
    const { conversationId } = req.params;
    
    // Also remove from active conversations if present
    if (activeConversations.has(conversationId)) {
      activeConversations.delete(conversationId);
      conversationActivity.delete(conversationId);
      console.log(`🗑️ Removed conversation ${conversationId} from active conversations`);
    }
    
    const result = await db.deleteConversation(conversationId);
    
    if (result.success) {
      res.json({ 
        success: true, 
        message: `Conversation deleted successfully. Deleted ${result.deletedCount} conversation(s).`,
        deletedCount: result.deletedCount
      });
    } else {
      res.status(404).json({ 
        success: false, 
        message: result.error || 'Failed to delete conversation' 
      });
    }
  } catch (error) {
    console.error('Error deleting conversation:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Internal server error while deleting conversation' 
    });
  }
});

app.delete('/api/conversations/user/:userId', async (req, res) => {
  try {
    const { userId } = req.params;
    
    // Get count before deletion for confirmation
    const countBefore = await db.getConversationCountByUser(userId);
    
    if (countBefore === 0) {
      return res.status(404).json({ 
        success: false, 
        message: 'No conversations found for this user' 
      });
    }
    
    const result = await db.deleteUserConversations(userId);
    
    if (result.success) {
      res.json({ 
        success: true, 
        message: `Deleted ${result.deletedCount} conversations for user ${userId}`,
        deletedCount: result.deletedCount,
        userId: userId
      });
    } else {
      res.status(500).json({ 
        success: false, 
        message: result.error || 'Failed to delete user conversations' 
      });
    }
  } catch (error) {
    console.error('Error deleting user conversations:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Internal server error while deleting user conversations' 
    });
  }
});

app.delete('/api/conversations/date-range', async (req, res) => {
  try {
    const { startDate, endDate } = req.body;
    
    console.log('🗑️ Date range deletion request:', { startDate, endDate });
    
    if (!startDate || !endDate) {
      console.log('❌ Missing start or end date');
      return res.status(400).json({ 
        success: false, 
        message: 'Start date and end date are required' 
      });
    }
    
    // Validate date format
    const start = new Date(startDate);
    const end = new Date(endDate);
    
    console.log('📅 Parsed dates:', { 
      startDate, 
      endDate, 
      start: start.toISOString(), 
      end: end.toISOString(),
      startValid: !isNaN(start.getTime()),
      endValid: !isNaN(end.getTime())
    });
    
    if (isNaN(start.getTime()) || isNaN(end.getTime())) {
      console.log('❌ Invalid date format');
      return res.status(400).json({ 
        success: false, 
        message: 'Invalid date format. Use ISO 8601 format (YYYY-MM-DDTHH:mm:ss.sssZ)' 
      });
    }
    
    if (start > end) {
      console.log('❌ Start date is after end date');
      return res.status(400).json({ 
        success: false, 
        message: 'Start date must be before end date' 
      });
    }
    
    console.log('✅ Date validation passed, calling database method');
    const result = await db.deleteConversationsByDateRange(startDate, endDate);
    
    console.log('🗄️ Database result:', result);
    
    if (result.success) {
      res.json({ 
        success: true, 
        message: `Deleted ${result.deletedCount} conversations between ${startDate} and ${endDate}`,
        deletedCount: result.deletedCount,
        startDate: startDate,
        endDate: endDate
      });
    } else {
      res.status(500).json({ 
        success: false, 
        message: result.error || 'Failed to delete conversations by date range' 
      });
    }
  } catch (error) {
    console.error('❌ Error deleting conversations by date range:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Internal server error while deleting conversations by date range' 
    });
  }
});

app.delete('/api/conversations/status/:status', async (req, res) => {
  try {
    const { status } = req.params;
    
    // Validate status
    const validStatuses = ['ai_responding', 'employee_responding', 'ended'];
    if (!validStatuses.includes(status)) {
      return res.status(400).json({ 
        success: false, 
        message: 'Invalid status. Must be one of: ai_responding, employee_responding, ended' 
      });
    }
    
    const result = await db.deleteConversationsByStatus(status);
    
    if (result.success) {
      res.json({ 
        success: true, 
        message: `Deleted ${result.deletedCount} conversations with status: ${status}`,
        deletedCount: result.deletedCount,
        status: status
      });
    } else {
      res.status(500).json({ 
        success: false, 
        message: result.error || 'Failed to delete conversations by status' 
      });
    }
  } catch (error) {
    console.error('Error deleting conversations by status:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Internal server error while deleting conversations by status' 
    });
  }
});

app.delete('/api/conversations/old/:days', async (req, res) => {
  try {
    const { days } = req.params;
    const daysOld = parseInt(days);
    
    if (isNaN(daysOld) || daysOld < 1) {
      return res.status(400).json({ 
        success: false, 
        message: 'Days must be a positive number' 
      });
    }
    
    const result = await db.deleteOldConversations(daysOld);
    
    if (result.success) {
      res.json({ 
        success: true, 
        message: `Deleted ${result.deletedCount} conversations older than ${daysOld} days`,
        deletedCount: result.deletedCount,
        daysOld: daysOld
      });
    } else {
      res.status(500).json({ 
        success: false, 
        message: result.error || 'Failed to delete old conversations' 
      });
    }
  } catch (error) {
    console.error('Error deleting old conversations:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Internal server error while deleting old conversations' 
    });
  }
});

// Get unanswered questions
app.get('/api/unanswered-questions', async (req, res) => {
  try {
    const { limit = 50, offset = 0, status = 'unanswered' } = req.query;
    
    const questions = await db.getUnansweredQuestions(
      parseInt(limit), 
      parseInt(offset), 
      status
    );
    
    const totalCount = await db.getUnansweredQuestionsCount(status);
    
    res.json({
      success: true,
      questions: questions,
      totalCount: totalCount,
      limit: parseInt(limit),
      offset: parseInt(offset)
    });
    
  } catch (error) {
    console.error('Error fetching unanswered questions:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch unanswered questions'
    });
  }
});

// Update unanswered question status
app.post('/api/unanswered-questions/:id/status', async (req, res) => {
  try {
    const { id } = req.params;
    const { status, answeredBy, answerText } = req.body;
    
    if (!status || !['unanswered', 'answered', 'ignored'].includes(status)) {
      return res.status(400).json({
        success: false,
        message: 'Valid status is required (unanswered, answered, ignored)'
      });
    }
    
    const success = await db.updateUnansweredQuestionStatus(
      parseInt(id), 
      status, 
      answeredBy, 
      answerText
    );
    
    if (success) {
      res.json({
        success: true,
        message: `Question status updated to ${status}`
      });
    } else {
      res.status(500).json({
        success: false,
        message: 'Failed to update question status'
      });
    }
    
  } catch (error) {
    console.error('Error updating unanswered question status:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to update question status'
    });
  }
});

// Get unanswered questions count
app.get('/api/unanswered-questions/count', async (req, res) => {
  try {
    const { status = 'unanswered' } = req.query;
    const count = await db.getUnansweredQuestionsCount(status);
    
    res.json({
      success: true,
      count: count,
      status: status
    });
    
  } catch (error) {
    console.error('Error getting unanswered questions count:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to get unanswered questions count'
    });
  }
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
app.get('/health', async (req, res) => {
  const authStatus = getAuthStatus();
  const stats = await db.getConversationStats();
  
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
      liveChat: 'ready',
      database: 'connected'
    },
    auth: {
      status: authStatus.status,
      authenticated: authStatus.authenticated,
      minutesUntilExpiry: authStatus.minutesUntilExpiry
    },
    stats: stats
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

// Initialize database connection on startup
async function initializeDatabase() {
  console.log('🔌 Initializing database connection...');
  const dbConnected = await db.connect();
  
  if (dbConnected) {
    console.log('✅ Database initialized successfully');
  } else {
    console.error('❌ Database initialization failed');
    console.warn('⚠️  Chatbot will continue without database storage');
  }
}

// Initialize everything on startup
initializeDatabase().then(() => {
  server.listen(PORT, () => {
    console.log(`🚀 Production server with database running on port ${PORT}`);
    console.log(`📅 Calendar service: ${isCalendarReady() ? 'Ready' : 'Needs authentication'}`);
    console.log(`💬 Live chat service: Ready`);
    console.log(`🔐 OTP service: ${TELEGRAM_BOT_TOKEN ? 'Ready' : 'Not configured'}`);
    console.log(`📱 Telegram bot: ${TELEGRAM_BOT_TOKEN ? 'Configured' : 'Not configured'}`);
    console.log(`🗄️ Database: Connected`);
    
    // Log authentication status on startup
    const authStatus = getAuthStatus();
    console.log(`🔑 Authentication status: ${authStatus.status}`);
  });
});

// Graceful shutdown
process.on('SIGINT', async () => {
  console.log('\n🛑 Shutting down server...');
  await db.close();
  process.exit(0);
});

process.on('SIGTERM', async () => {
  console.log('\n🛑 Shutting down server...');
  await db.close();
  process.exit(0);
});
