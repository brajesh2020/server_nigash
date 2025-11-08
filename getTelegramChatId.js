import axios from 'axios';

async function getChatId(botToken) {
  try {
    console.log('🤖 Getting updates from your bot... (send a message to your bot first)');

    const response = await axios.get(`https://api.telegram.org/bot${botToken}/getUpdates`);
    
    if (response.data.ok && response.data.result.length > 0) {
      const updates = response.data.result;
      const latest = updates[updates.length - 1];
      const chatId = latest.message.chat.id;

      console.log(`✅ Your Chat ID is: ${chatId}`);
      console.log(`📝 Add this to your .env file: TELEGRAM_CHAT_ID=${chatId}`);
      return chatId;
    } else {
      console.log('❌ No messages found. Please send a message to your bot and try again.');
      return null;
    }
  } catch (error) {
    console.error('❌ Error getting chat ID:', error.message);
    return null;
  }
}

// Run directly with: node getChatId.js <your_bot_token>
const botToken = process.argv[2];
if (!botToken) {
  console.error('❌ Please provide your bot token: node getChatId.js <BOT_TOKEN>');
  process.exit(1);
}

getChatId(botToken);
