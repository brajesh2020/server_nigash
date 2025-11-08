import dotenv from 'dotenv';
import { google } from 'googleapis';
import { JWT } from 'google-auth-library';

dotenv.config();

console.log('🔍 Google Service Account Configuration Checker');
console.log('==============================================\n');

async function checkServiceAccount() {
  try {
    // Check environment variables
    console.log('📋 Checking Environment Variables:');
    console.log('-----------------------------------');
    
    const serviceAccountJson = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
    const calendarId = process.env.GOOGLE_CALENDAR_ID;
    
    console.log('✅ GOOGLE_SERVICE_ACCOUNT_JSON:', serviceAccountJson ? 'Set' : '❌ NOT SET');
    console.log('✅ GOOGLE_CALENDAR_ID:', calendarId || '❌ NOT SET (will use primary)');
    
    if (!serviceAccountJson) {
      console.log('\n❌ ERROR: GOOGLE_SERVICE_ACCOUNT_JSON is not set');
      console.log('Please set this environment variable with your service account JSON');
      return false;
    }
    
    // Parse service account JSON
    console.log('\n🔐 Parsing Service Account JSON:');
    console.log('--------------------------------');
    
    let credentials;
    try {
      credentials = JSON.parse(serviceAccountJson);
      console.log('✅ Service account JSON parsed successfully');
      console.log('📧 Service Account Email:', credentials.client_email);
      console.log('🆔 Project ID:', credentials.project_id);
    } catch (error) {
      console.log('❌ ERROR: Invalid JSON format in GOOGLE_SERVICE_ACCOUNT_JSON');
      console.log('Error:', error.message);
      return false;
    }
    
    // Test Google Calendar API connection
    console.log('\n🌐 Testing Google Calendar API Connection:');
    console.log('------------------------------------------');
    
    const auth = new JWT({
      email: credentials.client_email,
      key: credentials.private_key,
      scopes: ['https://www.googleapis.com/auth/calendar'],
    });
    
    const calendar = google.calendar({ version: 'v3', auth });
    
    // Test calendar access
    try {
      const testCalendarId = calendarId || 'primary';
      const response = await calendar.calendars.get({
        calendarId: testCalendarId
      });
      
      console.log('✅ Successfully connected to Google Calendar API');
      console.log('📅 Calendar ID:', testCalendarId);
      console.log('📝 Calendar Summary:', response.data.summary);
      console.log('🆔 Calendar ID (from API):', response.data.id);
      
    } catch (error) {
      console.log('❌ ERROR: Failed to access Google Calendar');
      console.log('Error:', error.message);
      
      if (error.code === 404) {
        console.log('💡 TIP: Calendar not found. Make sure you\'ve shared your calendar with the service account email');
        console.log('Service Account Email:', credentials.client_email);
      } else if (error.code === 403) {
        console.log('💡 TIP: Access denied. Make sure the service account has the correct permissions');
      }
      
      return false;
    }
    
    // Test creating a test event (optional)
    console.log('\n🧪 Testing Calendar Event Creation:');
    console.log('-----------------------------------');
    
    const testEvent = {
      summary: 'Test Event - Service Account Check',
      description: 'This is a test event to verify service account permissions',
      start: {
        dateTime: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(), // Tomorrow
        timeZone: 'Asia/Kolkata',
      },
      end: {
        dateTime: new Date(Date.now() + 24 * 60 * 60 * 1000 + 60 * 60 * 1000).toISOString(), // Tomorrow + 1 hour
        timeZone: 'Asia/Kolkata',
      },
    };
    
    try {
      const testCalendarId = calendarId || 'primary';
      const response = await calendar.events.insert({
        calendarId: testCalendarId,
        resource: testEvent,
      });
      
      console.log('✅ Successfully created test event');
      console.log('🆔 Event ID:', response.data.id);
      console.log('🔗 Event Link:', response.data.htmlLink);
      
      // Clean up - delete the test event
      await calendar.events.delete({
        calendarId: testCalendarId,
        eventId: response.data.id,
      });
      
      console.log('🧹 Test event cleaned up');
      
    } catch (error) {
      console.log('❌ ERROR: Failed to create test event');
      console.log('Error:', error.message);
      return false;
    }
    
    console.log('\n🎉 SUCCESS: Google Service Account is properly configured!');
    console.log('✅ Users can now book meetings directly without authentication');
    
    return true;
    
  } catch (error) {
    console.log('\n❌ UNEXPECTED ERROR:', error.message);
    console.log('Stack trace:', error.stack);
    return false;
  }
}

// Run the check
checkServiceAccount().then(success => {
  if (success) {
    console.log('\n🚀 Your calendar booking system is ready to use!');
    process.exit(0);
  } else {
    console.log('\n❌ Service account configuration needs to be fixed');
    console.log('📖 Please follow the GOOGLE_SERVICE_ACCOUNT_SETUP.md guide');
    process.exit(1);
  }
});
