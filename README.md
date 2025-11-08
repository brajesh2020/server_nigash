# 🤖 WordPress AI Chatbot Integration Guide

This guide will help you integrate the complete AI chatbot system into your WordPress website using WPCode plugin.

## 📋 Prerequisites

1. **WordPress Website** with admin access
2. **WPCode Plugin** installed and activated
3. **Backend Server** running on Render (https://server-elc9.onrender.com)
4. **Telegram Bot** configured for notifications and OTP

## 🚀 Step-by-Step Setup

### Step 1: Create the AI Chat Page

1. **Go to WordPress Admin** → **Pages** → **Add New**
2. **Page Title**: "AI Chat" or "Chat with AI"
3. **Page Slug**: `ai-chat` (important for the floating button)
4. **Switch to Custom HTML** mode in the editor
5. **Copy and paste** the content from `ai-chat-page.html`
6. **Add the CSS** from `ai-chat-styles.css` in a separate WPCode snippet
7. **Add the JavaScript** from `ai-chat-script.js` in a separate WPCode snippet
8. **Publish** the page

### Step 2: Create the Employee Dashboard Page

1. **Go to WordPress Admin** → **Pages** → **Add New**
2. **Page Title**: "Employee Dashboard"
3. **Page Slug**: `employee-dashboard`
4. **Switch to Custom HTML** mode in the editor
5. **Copy and paste** the content from `employee-dashboard.html`
6. **Add the JavaScript** from `employee-dashboard-script.js` in a separate WPCode snippet
7. **Publish** the page

### Step 3: Add Floating Chat Button

1. **Go to WPCode** → **Add New Snippet**
2. **Snippet Name**: "AI Chat - Floating Button"
3. **Code Type**: HTML
4. **Insert Method**: Header and Footer
5. **Copy and paste** the content from `floating-chat-button.html`
6. **Save and Activate** the snippet

### Step 4: Configure WPCode Snippets

#### Snippet 1: AI Chat Styles
- **Name**: "AI Chat - Styles"
- **Code Type**: CSS
- **Insert Method**: Header and Footer
- **Location**: Header
- **Content**: Copy from `ai-chat-styles.css`

#### Snippet 2: AI Chat Script
- **Name**: "AI Chat - Script"
- **Code Type**: JavaScript
- **Insert Method**: Header and Footer
- **Location**: Footer
- **Content**: Copy from `ai-chat-script.js`

#### Snippet 3: Employee Dashboard Script
- **Name**: "Employee Dashboard - Script"
- **Code Type**: JavaScript
- **Insert Method**: Header and Footer
- **Location**: Footer
- **Content**: Copy from `employee-dashboard-script.js`

## 🔧 Backend Configuration

### Update Your Render Server

Make sure your backend server (https://server-elc9.onrender.com) has the following endpoints:

1. **Conversation Management**:
   - `POST /api/start-conversation`
   - `POST /api/user-message`
   - `GET /api/conversations`

2. **Employee Authentication**:
   - `POST /api/generate-otp`
   - `POST /api/verify-otp`

3. **Employee Actions**:
   - `POST /api/employee-join/:conversationId`
   - `POST /api/employee-leave/:conversationId`
   - `POST /api/employee-message`

4. **Calendar Integration**:
   - `POST /calendar/parse-datetime`
   - `POST /calendar/check-availability`
   - `POST /calendar/create`

### Environment Variables

Ensure your Render server has these environment variables:

```env
# Telegram Bot Configuration
TELEGRAM_BOT_TOKEN=your_bot_token_here
TELEGRAM_CHAT_ID=your_chat_id_here

# Google Calendar Configuration
GOOGLE_CLIENT_ID=your_google_client_id
GOOGLE_CLIENT_SECRET=your_google_client_secret
GOOGLE_REDIRECT_URI=https://server-elc9.onrender.com/auth/callback

# CORS Settings
ALLOWED_ORIGINS=https://your-wordpress-domain.com
```

## 📱 Telegram Bot Setup

### 1. Create Telegram Bot
1. Message @BotFather on Telegram
2. Send `/newbot`
3. Follow instructions to create bot
4. Save the bot token

### 2. Get Chat ID
1. Send a message to your bot
2. Visit: `https://api.telegram.org/bot<YOUR_BOT_TOKEN>/getUpdates`
3. Find your chat ID in the response
4. Save the chat ID

### 3. Test Bot
1. Send a test message to your bot
2. Check if it responds
3. Verify OTP delivery works

## 🎯 Features Included

### ✅ AI Chat Features
- **Predefined Q&A**: Based on course-questions.json
- **Smart Matching**: Keyword-based answer finding
- **Quick Questions**: Pre-built question buttons
- **Booking System**: Counselor and demo session booking
- **Calendar Integration**: Google Calendar event creation
- **Real-time Chat**: WebSocket-based communication

### ✅ Employee Dashboard Features
- **OTP Authentication**: Secure employee login
- **Live Monitoring**: View all active conversations
- **Chat Takeover**: Join conversations as employee
- **Real-time Messaging**: Send messages to customers
- **Status Tracking**: Monitor employee activity
- **Conversation Management**: Join/leave conversations

### ✅ Notification System
- **Telegram Notifications**: Real-time alerts for new conversations
- **OTP Delivery**: Secure OTP via Telegram
- **Employee Alerts**: Notify when customers need help

### ✅ Calendar Integration
- **Meeting Booking**: Schedule counselor sessions
- **Availability Check**: Check calendar conflicts
- **Event Creation**: Create Google Calendar events
- **Email Invitations**: Send calendar invites to customers

## 🔍 Testing the Integration

### 1. Test AI Chat
1. Visit your AI Chat page
2. Ask questions about courses
3. Try booking a meeting
4. Verify calendar integration

### 2. Test Employee Dashboard
1. Visit the Employee Dashboard page
2. Generate OTP (check Telegram)
3. Login with OTP
4. Monitor conversations
5. Join a conversation
6. Send messages

### 3. Test Notifications
1. Start a conversation on AI Chat
2. Check Telegram for notification
3. Verify OTP delivery
4. Test employee login

## 🛠️ Troubleshooting

### Common Issues

#### 1. Floating Button Not Appearing
- Check if WPCode snippet is activated
- Verify snippet is set to "Header and Footer"
- Clear WordPress cache

#### 2. Chat Not Working
- Check browser console for errors
- Verify backend server is running
- Check CORS settings in backend

#### 3. OTP Not Received
- Verify Telegram bot token
- Check chat ID is correct
- Ensure bot is active

#### 4. Calendar Integration Fails
- Check Google Calendar API credentials
- Verify calendar permissions
- Check backend logs

#### 5. Employee Dashboard Issues
- Clear browser cache
- Check localStorage for saved login
- Verify API endpoints are working

### Debug Steps

1. **Check Browser Console**:
   - Open Developer Tools (F12)
   - Look for JavaScript errors
   - Check Network tab for failed requests

2. **Check Backend Logs**:
   - Monitor Render server logs
   - Check for API errors
   - Verify environment variables

3. **Test API Endpoints**:
   ```bash
   curl -X POST https://server-elc9.onrender.com/api/generate-otp \
     -H "Content-Type: application/json" \
     -d '{"employeeName": "Test Employee"}'
   ```

## 📞 Support

If you encounter issues:

1. **Check the troubleshooting section above**
2. **Verify all prerequisites are met**
3. **Test each component individually**
4. **Check browser console and server logs**
5. **Ensure all environment variables are set**

## 🎉 Success Indicators

You'll know the integration is working when:

✅ **AI Chat Page**: Shows welcome message and responds to questions
✅ **Floating Button**: Appears on all pages and navigates to chat
✅ **Employee Dashboard**: Allows OTP login and shows conversations
✅ **Telegram Notifications**: Receive alerts for new conversations
✅ **Calendar Booking**: Successfully creates Google Calendar events
✅ **Employee Takeover**: Can join conversations and chat with customers

## 🔄 Updates and Maintenance

### Regular Maintenance
1. **Monitor server logs** for errors
2. **Update course questions** as needed
3. **Check Telegram bot** functionality
4. **Verify calendar integration** is working
5. **Test employee login** periodically

### Adding New Features
1. **Update course-questions.json** with new Q&A
2. **Modify JavaScript** for new functionality
3. **Test thoroughly** before deploying
4. **Update documentation** as needed



# Google Service Account Setup Guide

## Why Service Account?
The current OAuth2 setup requires users to authenticate with their Google accounts, which is not ideal for a booking system. A Service Account allows your server to act on behalf of your Google account without requiring user authentication.

## Step 1: Create Service Account in Google Cloud Console

### 1.1 Go to Google Cloud Console
1. Visit [Google Cloud Console](https://console.cloud.google.com/)
2. Select your project
3. Go to **APIs & Services** > **Credentials**

### 1.2 Create Service Account
1. Click **+ CREATE CREDENTIALS** > **Service Account**
2. Fill in the details:
   - **Service account name**: `calendar-booking-service`
   - **Service account ID**: `calendar-booking-service@your-project-id`
   - **Description**: `Service account for calendar booking system`
3. Click **CREATE AND CONTINUE**

### 1.3 Grant Permissions
1. **Role**: Select **Calendar API** > **Calendar API Admin**
2. Click **CONTINUE**
3. Click **DONE**

### 1.4 Create and Download Key
1. Click on your new service account
2. Go to **KEYS** tab
3. Click **ADD KEY** > **Create new key**
4. Select **JSON** format
5. Click **CREATE**
6. **IMPORTANT**: Download the JSON file and keep it secure

## Step 2: Share Calendar with Service Account

### 2.1 Get Service Account Email
From the downloaded JSON file, note the `client_email` field. It will look like:
```
calendar-booking-service@your-project-id.iam.gserviceaccount.com
```

### 2.2 Share Your Calendar
1. Go to [Google Calendar](https://calendar.google.com/)
2. Find your calendar in the left sidebar
3. Click the three dots next to your calendar name
4. Select **Settings and sharing**
5. Scroll down to **Share with specific people**
6. Click **+ Add people**
7. Enter the service account email address
8. Set permissions to **Make changes to events**
9. Click **Send**

## Step 3: Update Environment Variables

### 3.1 In Render Dashboard
Add these environment variables to your Render service:

```
GOOGLE_SERVICE_ACCOUNT_JSON={"type":"service_account","project_id":"your-project-id",...}
GOOGLE_CALENDAR_ID=your-email@gmail.com
```

**Important**: The `GOOGLE_SERVICE_ACCOUNT_JSON` should contain the entire JSON content from the downloaded service account key file.

### 3.2 Local Development (.env file)
```
GOOGLE_SERVICE_ACCOUNT_JSON={"type":"service_account","project_id":"your-project-id",...}
GOOGLE_CALENDAR_ID=your-email@gmail.com
```

## Step 4: Update Server Code

The server code will be updated to use service account authentication instead of OAuth2.

## Step 5: Test the Setup

1. Restart your server
2. Try booking a meeting through the chatbot
3. Check if the meeting appears in your Google Calendar

## Benefits of Service Account

✅ **No user authentication required** - Users can book directly
✅ **Always authenticated** - No token expiration issues
✅ **More secure** - No need to handle user tokens
✅ **Simpler setup** - One-time configuration
✅ **Better performance** - No OAuth flow delays

## Troubleshooting

### Issue: "Service account not found"
- Make sure the service account JSON is correctly set in environment variables
- Verify the service account exists in Google Cloud Console

### Issue: "Calendar access denied"
- Make sure you've shared your calendar with the service account email
- Check that the service account has the correct permissions

### Issue: "Invalid JSON format"
- Ensure the entire JSON content is copied correctly
- Don't add extra quotes or formatting

## Security Notes

1. **Keep the service account JSON secure** - Never commit it to version control
2. **Use environment variables** - Store the JSON in environment variables, not in code
3. **Limit permissions** - Only grant the minimum required permissions
4. **Monitor usage** - Check Google Cloud Console for any unusual activity


---

**🎯 Your AI chatbot is now fully integrated into WordPress with all the features from your sample website!**

