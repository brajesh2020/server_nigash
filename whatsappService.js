import axios from 'axios';
import dotenv from 'dotenv';

dotenv.config();

class WhatsAppService {
  constructor() {
    // WhatsApp Business API configuration
    this.apiUrl = process.env.WHATSAPP_API_URL;
    this.token = process.env.WHATSAPP_TOKEN;
    this.phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
    this.businessAccountId = process.env.WHATSAPP_BUSINESS_ACCOUNT_ID;
    
    // Employee numbers configuration
    this.employeeNumbers = this.getEmployeeNumbers();
    
    if (this.apiUrl && this.token && this.phoneNumberId) {
      this.isConfigured = true;
      console.log('✅ WhatsApp Business API service initialized');
      console.log(`📱 Phone Number ID: ${this.phoneNumberId}`);
      console.log(`👥 Employee numbers configured: ${this.employeeNumbers.length}`);
    } else {
      this.isConfigured = false;
      console.warn('⚠️ WhatsApp Business API not configured. Check environment variables.');
      console.warn('Required: WHATSAPP_API_URL, WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID');
    }
  }

  cleanWhatsAppNumber(number) {
    if (!number) return null;
    
    // Remove whatsapp: prefix if present
    let cleanNumber = number.replace(/^whatsapp:/, '');
    
    // Ensure number starts with +
    if (!cleanNumber.startsWith('+')) {
      cleanNumber = '+' + cleanNumber;
    }
    
    // Remove any spaces or special characters except + and digits
    cleanNumber = cleanNumber.replace(/[^\d+]/g, '');
    
    return cleanNumber;
  }

  getEmployeeNumbers() {
    const numbers = [];
    
    // Add individual employee numbers
    if (process.env.EMPLOYEE_WHATSAPP_1) numbers.push(process.env.EMPLOYEE_WHATSAPP_1);
    if (process.env.EMPLOYEE_WHATSAPP_2) numbers.push(process.env.EMPLOYEE_WHATSAPP_2);
    if (process.env.EMPLOYEE_WHATSAPP_3) numbers.push(process.env.EMPLOYEE_WHATSAPP_3);
    if (process.env.EMPLOYEE_WHATSAPP_4) numbers.push(process.env.EMPLOYEE_WHATSAPP_4);
    if (process.env.EMPLOYEE_WHATSAPP_5) numbers.push(process.env.EMPLOYEE_WHATSAPP_5);
    
    // Add admin number
    if (process.env.ADMIN_WHATSAPP) numbers.push(process.env.ADMIN_WHATSAPP);
    
    // Add any additional numbers from comma-separated list
    if (process.env.EMPLOYEE_WHATSAPP_NUMBERS) {
      const additionalNumbers = process.env.EMPLOYEE_WHATSAPP_NUMBERS.split(',').map(n => n.trim()).filter(Boolean);
      numbers.push(...additionalNumbers);
    }
    
    // Clean and validate phone numbers for WhatsApp Business API
    return numbers.map(number => {
      // Remove any existing whatsapp: prefix
      let cleanNumber = number.replace(/^whatsapp:/, '');
      
      // Ensure number starts with +
      if (!cleanNumber.startsWith('+')) {
        cleanNumber = '+' + cleanNumber;
      }
      
      // Remove any spaces or special characters except + and digits
      cleanNumber = cleanNumber.replace(/[^\d+]/g, '');
      
      return cleanNumber;
    }).filter(number => {
      // Basic validation: must be at least 10 digits and start with +
      return number.length >= 11 && number.startsWith('+') && /^\+\d{10,}$/.test(number);
    });
  }

  async sendNotification(message, conversationId) {
    if (!this.isConfigured) {
      console.warn('⚠️ WhatsApp Business API not configured, skipping notification');
      return { success: false, error: 'WhatsApp Business API not configured' };
    }

    if (this.employeeNumbers.length === 0) {
      console.warn('⚠️ No employee WhatsApp numbers configured');
      return { success: false, error: 'No employee numbers configured' };
    }

    console.log(`📱 Sending WhatsApp Business API notifications to ${this.employeeNumbers.length} recipients:`, this.employeeNumbers);
    
    const notificationText = `🔔 *New Chat Request!*\n\n${message}\n\n*Conversation ID:* ${conversationId}\n\nReply with /join ${conversationId} to take over\n\n👁️ *View Dashboard:* https://allytech.in/employee-dashboard/\n\n💡 *Quick Actions:*\n• Reply with /join ${conversationId} to take over\n• Click the dashboard link above to view all conversations`;
    
    const results = [];
    let successCount = 0;
    let failureCount = 0;

    for (const number of this.employeeNumbers) {
      try {
        console.log(`📤 Attempting to send to: ${number}`);
        
        // Use template message
        const response = await axios.post(this.apiUrl, {
          messaging_product: "whatsapp",
          to: number,
          type: "template",
          template: {
            name: "chat_noti",
            language: {
              code: "en_IN"
            },
            components: [
              {
                type: "body",
                parameters: [
                  {
                    type: "text",
                    text: conversationId
                  }
                ]
              }
            ]
          }
        }, {
          headers: {
            'Authorization': `Bearer ${this.token}`,
            'Content-Type': 'application/json'
          }
        });
        
        console.log(`✅ WhatsApp notification sent to ${number}: ${response.data.messages[0].id}`);
        results.push({ success: true, number, messageId: response.data.messages[0].id });
        successCount++;
      } catch (error) {
        console.error(`❌ Failed to send WhatsApp notification to ${number}:`, error.response?.data || error.message);
        results.push({ success: false, number, error: error.response?.data || error.message });
        failureCount++;
      }
    }

    console.log(`📱 WhatsApp Business API notifications: ${successCount} sent successfully, ${failureCount} failed`);
    
    return {
      success: successCount > 0,
      sentCount: successCount,
      failedCount: failureCount,
      results
    };
  }

  async sendOTP(employeeName, otp) {
    if (!this.isConfigured) {
      console.warn('⚠️ WhatsApp Business API not configured, skipping OTP');
      return { success: false, error: 'WhatsApp Business API not configured' };
    }

    if (this.employeeNumbers.length === 0) {
      console.warn('⚠️ No employee WhatsApp numbers configured');
      return { success: false, error: 'No employee numbers configured' };
    }

    const otpText = `🔐 *Employee Login OTP*\n\n*Employee:* ${employeeName}\n*OTP:* ${otp}\n\n⏰ This OTP is valid for 1 minute only.`;
    
    const results = [];
    let successCount = 0;
    let failureCount = 0;

    for (const number of this.employeeNumbers) {
      try {
        // Use approved OTP template
        const response = await axios.post(this.apiUrl, {
          messaging_product: "whatsapp",
          to: number,
          type: "template",
          template: {
            name: "employee_verification",
            language: {
              code: "en_AU"
            },
            components: [
              {
                type: "body",
                parameters: [
                  {
                    type: "text",
                    text: otp
                  }
                ]
              },
              {
                type: "button",
                sub_type: "url",
                index: 0,
                parameters: [
                  {
                    type: "text",
                    text: otp
                  }
                ]
              }
            ]
          }
        }, {
          headers: {
            'Authorization': `Bearer ${this.token}`,
            'Content-Type': 'application/json'
          }
        });
        
        console.log(`✅ WhatsApp OTP sent to ${number}: ${response.data.messages[0].id}`);
        results.push({ success: true, number, messageId: response.data.messages[0].id });
        successCount++;
      } catch (error) {
        console.error(`❌ Failed to send WhatsApp OTP to ${number}:`, error.response?.data || error.message);
        results.push({ success: false, number, error: error.response?.data || error.message });
        failureCount++;
      }
    }

    console.log(`📱 WhatsApp Business API OTP notifications: ${successCount} sent successfully, ${failureCount} failed`);
    
    return {
      success: successCount > 0,
      sentCount: successCount,
      failedCount: failureCount,
      results
    };
  }

  async sendCustomerMessage(message, conversationId) {
    if (!this.isConfigured) {
      console.warn('⚠️ WhatsApp Business API not configured, skipping customer message');
      return { success: false, error: 'WhatsApp Business API not configured' };
    }

    if (this.employeeNumbers.length === 0) {
      console.warn('⚠️ No employee WhatsApp numbers configured');
      return { success: false, error: 'No employee numbers configured' };
    }

    const messageText = `💬 *Customer Message*\n\n${message}\n\n*Conversation ID:* ${conversationId}\n\n👁️ *View Dashboard:* https://allytech.in/employee-dashboard/\n\n💡 *Quick Actions:*\n• Click the dashboard link above to view conversation\n• Reply to this message to respond to customer`;
    
    const results = [];
    let successCount = 0;
    let failureCount = 0;

    for (const number of this.employeeNumbers) {
      try {
        const response = await axios.post(this.apiUrl, {
          messaging_product: "whatsapp",
          to: number,
          type: "text",
          text: {
            body: messageText
          }
        }, {
          headers: {
            'Authorization': `Bearer ${this.token}`,
            'Content-Type': 'application/json'
          }
        });
        
        console.log(`✅ WhatsApp customer message sent to ${number}: ${response.data.messages[0].id}`);
        results.push({ success: true, number, messageId: response.data.messages[0].id });
        successCount++;
      } catch (error) {
        console.error(`❌ Failed to send WhatsApp customer message to ${number}:`, error.response?.data || error.message);
        results.push({ success: false, number, error: error.response?.data || error.message });
        failureCount++;
      }
    }

    console.log(`📱 WhatsApp Business API customer messages: ${successCount} sent successfully, ${failureCount} failed`);
    
    return {
      success: successCount > 0,
      sentCount: successCount,
      failedCount: failureCount,
      results
    };
  }

  getStatus() {
    return {
      configured: this.isConfigured,
      apiUrl: this.apiUrl ? '✅ Set' : '❌ Not set',
      token: this.token ? '✅ Set' : '❌ Not set',
      phoneNumberId: this.phoneNumberId || '❌ Not set',
      businessAccountId: this.businessAccountId || '❌ Not set',
      employeeNumbers: this.employeeNumbers.length,
      employeeNumbersList: this.employeeNumbers,
      service: 'WhatsApp Business API'
    };
  }

  testConnection() {
    if (!this.isConfigured) {
      return { success: false, error: 'WhatsApp Business API not configured' };
    }

    return { success: true, message: 'WhatsApp Business API is configured and ready' };
  }

  // Test phone number formatting
  testPhoneNumbers() {
    const originalNumbers = [];
    
    // Collect original numbers from environment
    if (process.env.EMPLOYEE_WHATSAPP_1) originalNumbers.push(process.env.EMPLOYEE_WHATSAPP_1);
    if (process.env.EMPLOYEE_WHATSAPP_2) originalNumbers.push(process.env.EMPLOYEE_WHATSAPP_2);
    if (process.env.EMPLOYEE_WHATSAPP_3) originalNumbers.push(process.env.EMPLOYEE_WHATSAPP_3);
    if (process.env.EMPLOYEE_WHATSAPP_4) originalNumbers.push(process.env.EMPLOYEE_WHATSAPP_4);
    if (process.env.EMPLOYEE_WHATSAPP_5) originalNumbers.push(process.env.EMPLOYEE_WHATSAPP_5);
    if (process.env.ADMIN_WHATSAPP) originalNumbers.push(process.env.ADMIN_WHATSAPP);
    
    if (process.env.EMPLOYEE_WHATSAPP_NUMBERS) {
      const additionalNumbers = process.env.EMPLOYEE_WHATSAPP_NUMBERS.split(',').map(n => n.trim()).filter(Boolean);
      originalNumbers.push(...additionalNumbers);
    }

    return {
      original: originalNumbers,
      cleaned: this.employeeNumbers,
      count: this.employeeNumbers.length
    };
  }

  // Test with different WhatsApp numbers
  async testWithNumber(testNumber) {
    if (!this.isConfigured) {
      return { success: false, error: 'WhatsApp Business API not configured' };
    }

    if (this.employeeNumbers.length === 0) {
      return { success: false, error: 'No employee numbers configured for testing' };
    }

    try {
      const testMessage = `🧪 Test message from AllyTech Chatbot\n\nThis is a test to verify WhatsApp Business API integration.\n\nTimestamp: ${new Date().toLocaleString()}`;
      
      const response = await axios.post(this.apiUrl, {
        messaging_product: "whatsapp",
        to: this.employeeNumbers[0], // Test with first employee number
        type: "text",
        text: {
          body: testMessage
        }
      }, {
        headers: {
          'Authorization': `Bearer ${this.token}`,
          'Content-Type': 'application/json'
        }
      });
      
      return { 
        success: true, 
        message: 'Test message sent successfully',
        messageId: response.data.messages[0].id,
        from: 'WhatsApp Business API',
        to: this.employeeNumbers[0]
      };
    } catch (error) {
      return { 
        success: false, 
        error: error.response?.data || error.message,
        from: 'WhatsApp Business API',
        to: this.employeeNumbers[0]
      };
    }
  }
}

export default WhatsAppService;
