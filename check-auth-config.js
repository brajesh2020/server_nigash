import axios from 'axios';
import fs from 'fs';
import path from 'path';

const SERVER_URL = 'https://server-elc9.onrender.com';

async function checkAuthConfiguration() {
  console.log('🔍 Checking Google Calendar Authentication Configuration...\n');
  
  try {
    // Check authentication status
    console.log('📋 Checking current authentication status...');
    const statusResponse = await axios.get(`${SERVER_URL}/auth/status`);
    const status = statusResponse.data;
    
    console.log('✅ Authentication Status:');
    console.log(`   - Authenticated: ${status.authenticated ? 'Yes' : 'No'}`);
    if (status.authenticated) {
      console.log(`   - Token expires in: ${status.minutesUntilExpiry} minutes`);
      console.log(`   - Token type: ${status.tokenType}`);
    }
    
    // Check credentials configuration
    console.log('\n📋 Checking credentials configuration...');
    const reauthResponse = await axios.post(`${SERVER_URL}/auth/reauth`);
    const reauthData = reauthResponse.data;
    
    console.log('✅ Re-authentication Response:');
    console.log(`   - Auth URL: ${reauthData.authUrl}`);
    console.log(`   - Message: ${reauthData.message}`);
    
    // Check for common issues
    console.log('\n🔍 Diagnosing potential issues...');
    
    if (!reauthData.authUrl.includes('server-elc9.onrender.com')) {
      console.log('❌ ISSUE: Auth URL is not configured for production');
      console.log(`   Current: ${reauthData.authUrl}`);
      console.log('   Expected: Should include server-elc9.onrender.com');
      console.log('   Solution: Check your Google Cloud Console redirect URI configuration');
    }
    
    if (status.authenticated && status.minutesUntilExpiry < 30) {
      console.log('⚠️  WARNING: Token will expire soon');
      console.log(`   Expires in: ${status.minutesUntilExpiry} minutes`);
      console.log('   Solution: Re-authenticate before token expires');
    }
    
    if (!status.authenticated) {
      console.log('\n🔄 Authentication required. Here\'s what to do:');
      console.log(`1. Click this link to authenticate: ${reauthData.authUrl}`);
      console.log('2. Complete the Google OAuth flow');
      console.log('3. Return to the chatbot and try booking a meeting');
      
      // Try to get debug info by making a calendar request that will fail
      console.log('\n🔍 Attempting to get debug information...');
      try {
        const calendarResponse = await axios.get(`${SERVER_URL}/calendar/check-availability?date=2024-12-25&time=10:00`);
        console.log('✅ Calendar API is working!');
      } catch (calendarError) {
        if (calendarError.response && calendarError.response.data) {
          const errorData = calendarError.response.data;
          console.log('📋 Debug information from failed calendar request:');
          if (errorData.debug) {
            console.log(`   - Client ID: ${errorData.debug.client_id}`);
            console.log(`   - Client Secret: ${errorData.debug.client_secret}`);
            console.log(`   - Redirect URI: ${errorData.debug.redirect_uri}`);
            
            if (errorData.debug.client_id === 'Not set') {
              console.log('❌ ISSUE: GOOGLE_CLIENT_ID environment variable is not set');
              console.log('   Solution: Set GOOGLE_CLIENT_ID in your Render environment variables');
            }
            
            if (errorData.debug.client_secret === 'Not set') {
              console.log('❌ ISSUE: GOOGLE_CLIENT_SECRET environment variable is not set');
              console.log('   Solution: Set GOOGLE_CLIENT_SECRET in your Render environment variables');
            }
            
            if (!errorData.debug.redirect_uri.includes('server-elc9.onrender.com')) {
              console.log('❌ ISSUE: Redirect URI is not configured for production');
              console.log(`   Current: ${errorData.debug.redirect_uri}`);
              console.log('   Expected: https://server-elc9.onrender.com/auth/callback');
              console.log('   Solution: Set GOOGLE_REDIRECT_URI in your Render environment variables');
            }
          }
        }
      }
    } else {
      console.log('\n✅ Authentication is working properly!');
      console.log('   You should be able to book meetings without issues.');
    }
    
  } catch (error) {
    console.error('❌ Error checking authentication configuration:', error.message);
    
    if (error.response) {
      console.error('📋 Server response:', error.response.data);
    }
    
    console.log('\n🔧 Troubleshooting steps:');
    console.log('1. Check that your Render environment variables are set correctly:');
    console.log('   - GOOGLE_CLIENT_ID');
    console.log('   - GOOGLE_CLIENT_SECRET');
    console.log('   - GOOGLE_REDIRECT_URI (optional, should be https://server-elc9.onrender.com/auth/callback)');
    console.log('2. Verify your Google Cloud Console configuration:');
    console.log('   - OAuth 2.0 Client ID is correct');
    console.log('   - Authorized redirect URIs include: https://server-elc9.onrender.com/auth/callback');
    console.log('   - Calendar API is enabled');
  }
}

// Run the check
checkAuthConfiguration();
