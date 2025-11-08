import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import dotenv from 'dotenv';
import axios from 'axios';
import { v4 as uuidv4 } from 'uuid';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import WhatsAppService from './whatsappService.js';

dotenv.config();

const app = express();
const server = createServer(app);
const io = new Server(server, {
  cors: {
    origin: (origin, callback) => {
      const allowed = process.env.ALLOWED_ORIGINS ? process.env.ALLOWED_ORIGINS.split(',').map(o => o.trim()) : ["*"];
      if (!origin || allowed.includes("*") || allowed.includes(origin)) {
        callback(null, true);
      } else {
        callback(new Error('Not allowed by CORS'));
      }
    },
    methods: ["GET", "POST"]
  }
});

const PORT = process.env.PORT || process.env.LIVE_CHAT_PORT || 3002;

// Security headers
app.use(helmet());

// CORS with allowlist via ALLOWED_ORIGINS (comma-separated). Defaults to * for dev.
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

// Rate limiting for /api and webhook endpoints
const apiLimiter = rateLimit({ windowMs: 60 * 1000, max: 60 });
app.use('/api', apiLimiter);
const webhookLimiter = rateLimit({ windowMs: 60 * 1000, max: 30 });

// API key protection for /api routes (optional if API_KEY not set)
const REQUIRED_API_KEY = process.env.API_KEY;
app.use('/api', (req, res, next) => {
  if (!REQUIRED_API_KEY) return next();
  const key = req.headers['x-api-key'];
  if (key !== REQUIRED_API_KEY) {
    return res.status(401).json({ success: false, message: 'Invalid API key' });
  }
  next();
});

// Store active conversations and employee status
const activeConversations = new Map();
const employeeStatus = {
  isOnline: false,
  currentConversationId: null,
  lastActivity: null
};

// Store OTP data
const otpStore = new Map(); // employeeName -> { otp, timestamp, attempts }

// Store typing indicators
const typingUsers = new Map(); // conversationId -> Set of typing user IDs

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

// Telegram Bot configuration (alternative to WhatsApp)
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TELEGRAM_CHAT_IDS = process.env.TELEGRAM_CHAT_IDS ? process.env.TELEGRAM_CHAT_IDS.split(',').map(id => id.trim()) : [];

// Send notification to employee - Send to both WhatsApp and Telegram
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
                  url: "https://allytech.in/employee-dashboard"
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
  
  // Check if OTP is expired (1 minute = 60000ms)
  if (otpAge > 60000) {
    otpStore.delete(employeeName);
    return { valid: false, message: 'OTP has expired. Please generate a new OTP.' };
  }
  
  // Check if too many attempts
  if (otpData.attempts >= 3) {
    otpStore.delete(employeeName);
    return { valid: false, message: 'Too many failed attempts. Please generate a new OTP.' };
  }
  
  // Verify OTP
  if (otpData.otp === inputOTP) {
    otpStore.delete(employeeName); // Clear OTP after successful verification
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

  // Handle new conversation
  socket.on('start_conversation', (data) => {
    const { userId, userMessage } = data;
    const conversationId = uuidv4();
    
    // Store conversation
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

    // Send notification to employee
    const notificationMessage = `New customer inquiry: "${userMessage.substring(0, 100)}${userMessage.length > 100 ? '...' : ''}"`;
    sendEmployeeNotification(notificationMessage, conversationId);

    // Join socket to conversation room
    socket.join(conversationId);
    
    // Send conversation ID back to client
    socket.emit('conversation_started', { conversationId });
    
    console.log(`Conversation started: ${conversationId}`);
  });

  // Handle AI response
  socket.on('ai_response', (data) => {
    const { conversationId, message } = data;
    const conversation = activeConversations.get(conversationId);
    
    if (conversation && conversation.status === 'ai_responding') {
      const messageId = conversation.messages.length + 1;
      conversation.messages.push({
        id: messageId,
        text: message,
        isUser: false,
        timestamp: new Date(),
        sender: 'ai'
      });

      // Don't broadcast AI responses back to clients to avoid duplicates
      // The frontend already adds the AI response locally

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

      console.log(`Employee ${employeeId} joined conversation ${conversationId}`);
      
      // Broadcast employee status update to all clients
      io.emit('employee_status', employeeStatus);
    }
  });

  // Handle employee message
  socket.on('employee_message', (data) => {
    const { conversationId, message, employeeId } = data;
    const conversation = activeConversations.get(conversationId);
    
    if (conversation && conversation.status === 'employee_responding') {
      const messageId = conversation.messages.length + 1;
      conversation.messages.push({
        id: messageId,
        text: message,
        isUser: false,
        timestamp: new Date(),
        sender: 'employee'
      });

      // Broadcast to all clients in the conversation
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
      io.to(conversationId).emit('employee_left', {
        timestamp: new Date()
      });

      // Note: Employee leave message is hidden from users to avoid confusion
      // Users will continue chatting with AI seamlessly

      console.log(`Employee left conversation ${conversationId}`);
      
      // Broadcast employee status update to all clients
      io.emit('employee_status', employeeStatus);
    }
  });

  // Handle user message
  socket.on('user_message', (data) => {
    const { conversationId, message } = data;
    const conversation = activeConversations.get(conversationId);
    
    if (conversation) {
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

      // Broadcast user message to all clients in the conversation (for employee dashboard)
      // The main chatbot will filter this out to avoid duplicates
      io.to(conversationId).emit('new_message', userMessage);

      // If employee is active, notify them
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
      // Notify employee if they're in the conversation
      if (conversation.employeeId) {
        sendEmployeeNotification('Customer ended the conversation', conversationId);
      }

      // Remove conversation from active list
      activeConversations.delete(conversationId);
      
      // Notify all clients
      io.to(conversationId).emit('conversation_ended', {
        timestamp: new Date()
      });

      console.log(`Conversation ended: ${conversationId}`);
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

  // Handle disconnect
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
        
        // Notify others that user stopped typing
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

// API endpoints for external integrations
app.get('/api/conversations', (req, res) => {
  const conversations = Array.from(activeConversations.values());
  res.json(conversations);
});

app.get('/api/employee-status', (req, res) => {
  res.json(employeeStatus);
});

app.post('/api/employee-join/:conversationId', (req, res) => {
  const { conversationId } = req.params;
  const { employeeId } = req.body;
  
  const conversation = activeConversations.get(conversationId);
  if (conversation) {
    conversation.status = 'employee_responding';
    conversation.employeeId = employeeId;
    employeeStatus.isOnline = true;
    employeeStatus.currentConversationId = conversationId;
    employeeStatus.lastActivity = new Date();

    // Notify all clients
    io.to(conversationId).emit('employee_joined', {
      employeeId,
      timestamp: new Date()
    });

    res.json({ success: true, message: 'Employee joined conversation' });
  } else {
    res.status(404).json({ success: false, message: 'Conversation not found' });
  }
});

app.post('/api/employee-leave/:conversationId', (req, res) => {
  const { conversationId } = req.params;
  const conversation = activeConversations.get(conversationId);
  
  if (conversation) {
    conversation.status = 'ai_responding';
    conversation.employeeId = null;
    employeeStatus.isOnline = false;
    employeeStatus.currentConversationId = null;

    // Notify all clients
    io.to(conversationId).emit('employee_left', {
      timestamp: new Date()
    });

    res.json({ success: true, message: 'Employee left conversation' });
  } else {
    res.status(404).json({ success: false, message: 'Conversation not found' });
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

// Health check endpoint
app.get('/health', (req, res) => {
  res.json({ 
    status: 'healthy', 
    activeConversations: activeConversations.size,
    employeeStatus 
  });
});

// Generate OTP endpoint
app.post('/api/generate-otp', async (req, res) => {
  try {
    const { employeeName } = req.body;
    
    if (!employeeName || employeeName.trim() === '') {
      return res.status(400).json({ 
        success: false, 
        message: 'Employee name is required' 
      });
    }
    
    // Check if Telegram bot is configured
    if (!TELEGRAM_BOT_TOKEN || TELEGRAM_CHAT_IDS.length === 0) {
      return res.status(500).json({ 
        success: false, 
        message: 'Telegram bot not configured. Please contact administrator.' 
      });
    }
    
    // Generate OTP
    const otp = generateOTP();
    const timestamp = Date.now();
    
    // Store OTP data
    otpStore.set(employeeName, {
      otp,
      timestamp,
      attempts: 0
    });
    
    // Send OTP via Telegram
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

// Verify OTP endpoint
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

// Telegram webhook for button clicks
const TELEGRAM_WEBHOOK_SECRET = process.env.TELEGRAM_WEBHOOK_SECRET;
const telegramWebhookPath = TELEGRAM_WEBHOOK_SECRET ? `/telegram-webhook/${TELEGRAM_WEBHOOK_SECRET}` : '/telegram-webhook';
app.post(telegramWebhookPath, webhookLimiter, express.json(), (req, res) => {
  const { callback_query } = req.body;
  
  if (callback_query) {
    const { data } = callback_query;
    
    if (data.startsWith('join_')) {
      const conversationId = data.replace('join_', '');
      const conversation = activeConversations.get(conversationId);
      
      if (conversation) {
        conversation.status = 'employee_responding';
        conversation.employeeId = 'telegram_user';
        employeeStatus.isOnline = true;
        employeeStatus.currentConversationId = conversationId;
        employeeStatus.lastActivity = new Date();

        io.to(conversationId).emit('employee_joined', {
          employeeId: 'telegram_user',
          timestamp: new Date()
        });

        axios.post(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/answerCallbackQuery`, {
          callback_query_id: callback_query.id,
          text: `✅ Joined conversation ${conversationId.substring(0, 8)}...`
        });

        // Note: Employee join message is hidden from users to avoid confusion
        // Users will only see employee messages when they actually start typing

        console.log(`📱 Telegram user joined conversation ${conversationId}`);
      }
    }
  }
  
  res.sendStatus(200);
});

server.listen(PORT, () => {
  console.log(`🚀 Live Chat Server running on http://localhost:${PORT}`);
  console.log(`📱 WebSocket server ready for real-time communication`);
  console.log(`🔔 Notification system: ${whatsappService.isConfigured ? 'WhatsApp Business API' : TELEGRAM_BOT_TOKEN ? 'Telegram' : 'Console Log'}`);
});
