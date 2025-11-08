import pkg from 'pg';
const { Pool } = pkg;
import dotenv from 'dotenv';

dotenv.config();

// PostgreSQL configuration for Supabase
let dbConfig;

if (process.env.DATABASE_URL) {
  // Use connection string if provided
  console.log('🔧 Using DATABASE_URL connection string');
  
  // Parse the connection string to extract components
  const url = new URL(process.env.DATABASE_URL);
  
  // Check if this is a PgBouncer connection (pooler)
  const isPgBouncer = url.port === '6543' || url.searchParams.get('pgbouncer') === 'true';
  
  // Store original connection string for fallback
  const originalConnectionString = process.env.DATABASE_URL;
  
  dbConfig = {
    host: url.hostname,
    user: url.username,
    password: url.password,
    database: url.pathname.slice(1), // Remove leading slash
    port: parseInt(url.port) || 5432,
    ssl: { rejectUnauthorized: false }
  };
  
  // Add PgBouncer-specific configuration
  if (isPgBouncer) {
    console.log('🔧 Detected PgBouncer connection (IPv4 enabled)');
    dbConfig.application_name = 'ally-chatbot';
    dbConfig.connectionTimeoutMillis = 10000;
    dbConfig.idleTimeoutMillis = 30000;
    
    // PgBouncer requires specific settings
    dbConfig.statement_timeout = 30000; // 30 seconds
    dbConfig.query_timeout = 30000; // 30 seconds
    
    // Store fallback config for direct connection
    dbConfig.fallbackConfig = {
      host: url.hostname.replace('pooler.supabase.com', 'supabase.co'),
      user: url.username,
      password: url.password,
      database: url.pathname.slice(1),
      port: 5432,
      ssl: { rejectUnauthorized: false },
      application_name: 'ally-chatbot',
      connectionTimeoutMillis: 10000,
      idleTimeoutMillis: 30000
    };
  }
  
  console.log('🔧 Parsed connection string:', {
    host: dbConfig.host,
    user: dbConfig.user,
    database: dbConfig.database,
    port: dbConfig.port,
    ssl: 'enabled',
    isPgBouncer: isPgBouncer
  });
} else {
  // Use individual environment variables
  console.log('🔧 Using individual environment variables');
  dbConfig = {
    host: process.env.DB_HOST || 'localhost',
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'postgres',
    port: process.env.DB_PORT || 5432,
    ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : false
  };
}

// Debug: Log the configuration (without password)
console.log('🔧 Environment check:', {
  hasDatabaseUrl: !!process.env.DATABASE_URL,
  hasDbHost: !!process.env.DB_HOST,
  hasDbUser: !!process.env.DB_USER,
  hasDbPassword: !!process.env.DB_PASSWORD,
  hasDbName: !!process.env.DB_NAME,
  hasDbPort: !!process.env.DB_PORT,
  hasDbSsl: !!process.env.DB_SSL
});

class DatabaseManager {
  constructor() {
    this.pool = null;
    this.useWordPressDB = process.env.USE_WORDPRESS_DB === 'true';
    this.tablePrefix = process.env.WP_TABLE_PREFIX || '';
  }

  async connect() {
    try {
      console.log('🔧 Database config:', {
        host: dbConfig.host || 'connection-string',
        user: dbConfig.user || 'from-connection-string',
        database: dbConfig.database || 'from-connection-string',
        port: dbConfig.port || 'from-connection-string',
        ssl: dbConfig.ssl ? 'enabled' : 'disabled',
        isPgBouncer: dbConfig.statement_timeout ? 'enabled' : 'disabled'
      });
      
      this.pool = new Pool(dbConfig);
      
      // Test connection with timeout
      const client = await this.pool.connect();
      
      // Set session parameters for PgBouncer
      if (dbConfig.statement_timeout) {
        await client.query(`SET statement_timeout = ${dbConfig.statement_timeout}`);
        await client.query(`SET query_timeout = ${dbConfig.query_timeout}`);
      }
      
      await client.query('SELECT NOW()');
      client.release();
      
      console.log('✅ PostgreSQL database connected successfully');
      
      // Test if tables exist
      const testClient = await this.pool.connect();
      try {
        const tableCheck = await testClient.query(`
          SELECT EXISTS (
            SELECT FROM information_schema.tables 
            WHERE table_name = '${this.tablePrefix}chatbot_conversations'
          )
        `);
        
        if (!tableCheck.rows[0].exists) {
          console.log('🔧 Tables do not exist, creating them...');
          await this.createTables();
        } else {
          console.log('✅ Database tables already exist');
        }
      } catch (error) {
        console.log('🔧 Error checking tables, creating them...');
        await this.createTables();
      } finally {
        testClient.release();
      }
      
      return true;
    } catch (error) {
      console.error('❌ PostgreSQL database connection failed:', error.message);
      
      // Try fallback connection if PgBouncer failed
      if (error.code === 'ECONNREFUSED' && dbConfig.fallbackConfig) {
        console.log('🔄 Trying fallback direct connection...');
        return await this.tryFallbackConnection();
      }
      
      // Provide specific guidance based on error type
      if (error.code === 'ECONNREFUSED') {
        console.error('🔧 Connection refused - possible issues:');
        console.error('   • PgBouncer service not available');
        console.error('   • Wrong port number (should be 6543 for PgBouncer)');
        console.error('   • Network/firewall blocking connection');
        console.error('   • Try using direct connection instead of PgBouncer');
      } else if (error.code === 'ENOTFOUND') {
        console.error('🔧 Host not found - check your connection string');
      } else if (error.code === 'ETIMEDOUT') {
        console.error('🔧 Connection timeout - check network connectivity');
      }
      
      return false;
    }
  }

  async tryFallbackConnection() {
    try {
      console.log('🔧 Trying fallback direct connection...');
      console.log('🔧 Fallback config:', {
        host: dbConfig.fallbackConfig.host,
        user: dbConfig.fallbackConfig.user,
        database: dbConfig.fallbackConfig.database,
        port: dbConfig.fallbackConfig.port,
        ssl: 'enabled'
      });
      
      this.pool = new Pool(dbConfig.fallbackConfig);
      
      const client = await this.pool.connect();
      await client.query('SELECT NOW()');
      client.release();
      
      console.log('✅ Fallback direct connection successful');
      
      // Test if tables exist
      const testClient = await this.pool.connect();
      try {
        const tableCheck = await testClient.query(`
          SELECT EXISTS (
            SELECT FROM information_schema.tables 
            WHERE table_name = '${this.tablePrefix}chatbot_conversations'
          )
        `);
        
        if (!tableCheck.rows[0].exists) {
          console.log('🔧 Tables do not exist, creating them...');
          await this.createTables();
        } else {
          console.log('✅ Database tables already exist');
        }
      } catch (error) {
        console.log('🔧 Error checking tables, creating them...');
        await this.createTables();
      } finally {
        testClient.release();
      }
      
      return true;
    } catch (fallbackError) {
      console.error('❌ Fallback connection also failed:', fallbackError.message);
      return false;
    }
  }

  async createTables() {
    try {
      const client = await this.pool.connect();
      
      // Set session parameters for PgBouncer
      if (dbConfig.statement_timeout) {
        await client.query(`SET statement_timeout = ${dbConfig.statement_timeout}`);
      }
      
      // Conversations table
      const conversationsTable = `
        CREATE TABLE IF NOT EXISTS ${this.tablePrefix}chatbot_conversations (
          id VARCHAR(255) PRIMARY KEY,
          user_id VARCHAR(255) NOT NULL,
          status VARCHAR(50) DEFAULT 'ai_responding' CHECK (status IN ('ai_responding', 'employee_responding', 'ended')),
          employee_id VARCHAR(255) NULL,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          ended_at TIMESTAMP NULL,
          user_ip VARCHAR(45) NULL,
          user_agent TEXT NULL,
          page_url VARCHAR(500) NULL,
          user_mobile_number VARCHAR(15) NULL
        )
      `;

      // Messages table
      const messagesTable = `
        CREATE TABLE IF NOT EXISTS ${this.tablePrefix}chatbot_messages (
          id SERIAL PRIMARY KEY,
          conversation_id VARCHAR(255) NOT NULL,
          message_text TEXT NOT NULL,
          is_user BOOLEAN DEFAULT FALSE,
          sender VARCHAR(50) DEFAULT 'user' CHECK (sender IN ('user', 'ai', 'employee', 'system')),
          timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          message_order INTEGER DEFAULT 0,
          metadata JSONB NULL,
          FOREIGN KEY (conversation_id) REFERENCES ${this.tablePrefix}chatbot_conversations(id) ON DELETE CASCADE
        )
      `;

      // Analytics table
      const analyticsTable = `
        CREATE TABLE IF NOT EXISTS ${this.tablePrefix}chatbot_analytics (
          id SERIAL PRIMARY KEY,
          conversation_id VARCHAR(255) NOT NULL,
          event_type VARCHAR(50) NOT NULL CHECK (event_type IN ('conversation_started', 'ai_response', 'employee_joined', 'employee_left', 'conversation_ended')),
          event_data JSONB NULL,
          timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (conversation_id) REFERENCES ${this.tablePrefix}chatbot_conversations(id) ON DELETE CASCADE
        )
      `;

      // Unanswered questions table
      const unansweredQuestionsTable = `
        CREATE TABLE IF NOT EXISTS ${this.tablePrefix}chatbot_unanswered_questions (
          id SERIAL PRIMARY KEY,
          conversation_id VARCHAR(255) NOT NULL,
          user_question TEXT NOT NULL,
          ai_response TEXT NOT NULL,
          user_ip VARCHAR(45) NULL,
          user_agent TEXT NULL,
          page_url VARCHAR(500) NULL,
          status VARCHAR(50) DEFAULT 'unanswered' CHECK (status IN ('unanswered', 'answered', 'ignored')),
          answered_by VARCHAR(255) NULL,
          answer_text TEXT NULL,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (conversation_id) REFERENCES ${this.tablePrefix}chatbot_conversations(id) ON DELETE CASCADE
        )
      `;

      // Create indexes
      const indexes = [
        `CREATE INDEX IF NOT EXISTS idx_conversations_user_id ON ${this.tablePrefix}chatbot_conversations(user_id)`,
        `CREATE INDEX IF NOT EXISTS idx_conversations_status ON ${this.tablePrefix}chatbot_conversations(status)`,
        `CREATE INDEX IF NOT EXISTS idx_conversations_created_at ON ${this.tablePrefix}chatbot_conversations(created_at)`,
        `CREATE INDEX IF NOT EXISTS idx_messages_conversation_id ON ${this.tablePrefix}chatbot_messages(conversation_id)`,
        `CREATE INDEX IF NOT EXISTS idx_messages_timestamp ON ${this.tablePrefix}chatbot_messages(timestamp)`,
        `CREATE INDEX IF NOT EXISTS idx_messages_sender ON ${this.tablePrefix}chatbot_messages(sender)`,
        `CREATE INDEX IF NOT EXISTS idx_analytics_conversation_id ON ${this.tablePrefix}chatbot_analytics(conversation_id)`,
        `CREATE INDEX IF NOT EXISTS idx_analytics_event_type ON ${this.tablePrefix}chatbot_analytics(event_type)`,
        `CREATE INDEX IF NOT EXISTS idx_analytics_timestamp ON ${this.tablePrefix}chatbot_analytics(timestamp)`,
        `CREATE INDEX IF NOT EXISTS idx_unanswered_questions_conversation_id ON ${this.tablePrefix}chatbot_unanswered_questions(conversation_id)`,
        `CREATE INDEX IF NOT EXISTS idx_unanswered_questions_status ON ${this.tablePrefix}chatbot_unanswered_questions(status)`,
        `CREATE INDEX IF NOT EXISTS idx_unanswered_questions_created_at ON ${this.tablePrefix}chatbot_unanswered_questions(created_at)`
      ];

      // Function to update updated_at timestamp
      const updateFunction = `
        CREATE OR REPLACE FUNCTION update_updated_at_column()
        RETURNS TRIGGER AS $$
        BEGIN
            NEW.updated_at = CURRENT_TIMESTAMP;
            RETURN NEW;
        END;
        $$ language 'plpgsql'
      `;

      // Trigger to automatically update updated_at
      const trigger = `
        DROP TRIGGER IF EXISTS update_conversations_updated_at ON ${this.tablePrefix}chatbot_conversations;
        CREATE TRIGGER update_conversations_updated_at 
          BEFORE UPDATE ON ${this.tablePrefix}chatbot_conversations 
          FOR EACH ROW 
          EXECUTE FUNCTION update_updated_at_column()
      `;

      console.log('🔧 Creating database tables...');
      
      await client.query(conversationsTable);
      console.log('✅ Conversations table created/verified');
      
      await client.query(messagesTable);
      console.log('✅ Messages table created/verified');
      
      await client.query(analyticsTable);
      console.log('✅ Analytics table created/verified');
      
      await client.query(unansweredQuestionsTable);
      console.log('✅ Unanswered questions table created/verified');
      
      await client.query(updateFunction);
      console.log('✅ Update function created/verified');
      
      await client.query(trigger);
      console.log('✅ Trigger created/verified');
      
      // Create indexes
      for (const index of indexes) {
        await client.query(index);
      }
      console.log('✅ Database indexes created/verified');
      
      client.release();
      console.log('✅ PostgreSQL database tables created/verified successfully');
    } catch (error) {
      console.error('❌ Error creating PostgreSQL tables:', error.message);
      console.error('❌ Error details:', error);
      throw error;
    }
  }

  async saveConversation(conversation) {
    try {
      const { id, userId, status, employeeId, createdAt, userIp, userAgent, pageUrl } = conversation;
      
      const query = `
        INSERT INTO ${this.tablePrefix}chatbot_conversations 
        (id, user_id, status, employee_id, created_at, user_ip, user_agent, page_url) 
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        ON CONFLICT (id) DO UPDATE SET 
        status = EXCLUDED.status, 
        employee_id = EXCLUDED.employee_id, 
        updated_at = CURRENT_TIMESTAMP
      `;
      
      const client = await this.pool.connect();
      
      // Set session parameters for PgBouncer
      if (dbConfig.statement_timeout) {
        await client.query(`SET statement_timeout = ${dbConfig.statement_timeout}`);
      }
      
      await client.query(query, [
        id, userId, status, employeeId, createdAt, userIp, userAgent, pageUrl
      ]);

      // Save all messages
      for (const message of conversation.messages) {
        await this.saveMessage(id, message);
      }

      client.release();
      console.log(`✅ Conversation ${id} saved to PostgreSQL database`);
      return true;
    } catch (error) {
      console.error('❌ Error saving conversation:', error.message);
      console.error('❌ Error details:', error);
      return false;
    }
  }

  async saveMessage(conversationId, message) {
    try {
      const { id, text, isUser, sender, timestamp, metadata } = message;
      
      const query = `
        INSERT INTO ${this.tablePrefix}chatbot_messages 
        (conversation_id, message_text, is_user, sender, timestamp, message_order, metadata) 
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (id) DO UPDATE SET 
        message_text = EXCLUDED.message_text,
        metadata = EXCLUDED.metadata
      `;
      
      const client = await this.pool.connect();
      await client.query(query, [
        conversationId, text, isUser, sender, timestamp, id, JSON.stringify(metadata || {})
      ]);
      client.release();
      
      return true;
    } catch (error) {
      console.error('❌ Error saving message:', error.message);
      return false;
    }
  }

  async loadConversation(conversationId) {
    try {
      const client = await this.pool.connect();
      
      // Load conversation
      const conversationQuery = `
        SELECT * FROM ${this.tablePrefix}chatbot_conversations 
        WHERE id = $1
      `;
      
      const conversationResult = await client.query(conversationQuery, [conversationId]);
      
      if (conversationResult.rows.length === 0) {
        client.release();
        return null;
      }
      
      const conversation = conversationResult.rows[0];
      
      // Load messages
      const messagesQuery = `
        SELECT * FROM ${this.tablePrefix}chatbot_messages 
        WHERE conversation_id = $1 
        ORDER BY message_order ASC, timestamp ASC
      `;
      
      const messagesResult = await client.query(messagesQuery, [conversationId]);
      
      // Format messages
      const messages = messagesResult.rows.map(row => ({
        id: row.message_order,
        text: row.message_text,
        isUser: row.is_user,
        sender: row.sender,
        timestamp: row.timestamp,
        metadata: row.metadata || {}
      }));
      
      client.release();
      
      return {
        id: conversation.id,
        userId: conversation.user_id,
        messages,
        status: conversation.status,
        employeeId: conversation.employee_id,
        createdAt: conversation.created_at,
        updatedAt: conversation.updated_at,
        endedAt: conversation.ended_at,
        userIp: conversation.user_ip,
        userAgent: conversation.user_agent,
        pageUrl: conversation.page_url
      };
    } catch (error) {
      console.error('❌ Error loading conversation:', error.message);
      return null;
    }
  }

  async updateConversationStatus(conversationId, status, employeeId = null) {
    try {
      const query = `
        UPDATE ${this.tablePrefix}chatbot_conversations 
        SET status = $1, employee_id = $2, updated_at = CURRENT_TIMESTAMP
        WHERE id = $3
      `;
      
      const client = await this.pool.connect();
      await client.query(query, [status, employeeId, conversationId]);
      client.release();
      return true;
    } catch (error) {
      console.error('❌ Error updating conversation status:', error.message);
      return false;
    }
  }

  async endConversation(conversationId) {
    try {
      const query = `
        UPDATE ${this.tablePrefix}chatbot_conversations 
        SET status = 'ended', ended_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
        WHERE id = $1
      `;
      
      const client = await this.pool.connect();
      await client.query(query, [conversationId]);
      client.release();
      return true;
    } catch (error) {
      console.error('❌ Error ending conversation:', error.message);
      return false;
    }
  }

  async getConversations(limit = 50, offset = 0, status = null) {
    try {
      let query = `
        SELECT c.*, 
               COUNT(m.id) as message_count,
               MIN(m.timestamp) as first_message_time,
               MAX(m.timestamp) as last_message_time
        FROM ${this.tablePrefix}chatbot_conversations c
        LEFT JOIN ${this.tablePrefix}chatbot_messages m ON c.id = m.conversation_id
      `;
      
      const params = [];
      let paramCount = 0;
      
      if (status) {
        // Support comma-separated status values
        const statusList = status.split(',').map(s => s.trim());
        if (statusList.length === 1) {
          // Single status
          paramCount++;
          query += ` WHERE c.status = $${paramCount}`;
          params.push(statusList[0]);
        } else {
          // Multiple statuses
          const placeholders = statusList.map((_, index) => `$${paramCount + index + 1}`).join(', ');
          query += ` WHERE c.status IN (${placeholders})`;
          params.push(...statusList);
          paramCount += statusList.length;
        }
      }
      
      query += `
        GROUP BY c.id
        ORDER BY c.updated_at DESC
        LIMIT $${paramCount + 1} OFFSET $${paramCount + 2}
      `;
      
      params.push(limit, offset);
      
      const client = await this.pool.connect();
      const result = await client.query(query, params);
      
      // For each conversation, load the messages
      const conversationsWithMessages = [];
      for (const row of result.rows) {
        const messagesQuery = `
          SELECT * FROM ${this.tablePrefix}chatbot_messages 
          WHERE conversation_id = $1 
          ORDER BY message_order ASC, timestamp ASC
        `;
        
        const messagesResult = await client.query(messagesQuery, [row.id]);
        
        // Format messages
        const messages = messagesResult.rows.map(msgRow => ({
          id: msgRow.message_order,
          text: msgRow.message_text,
          isUser: msgRow.is_user,
          sender: msgRow.sender,
          timestamp: msgRow.timestamp,
          metadata: msgRow.metadata || {}
        }));
        
        conversationsWithMessages.push({
          ...row,
          messages: messages
        });
      }
      
      client.release();
      return conversationsWithMessages;
    } catch (error) {
      console.error('❌ Error getting conversations:', error.message);
      return [];
    }
  }

  async getConversationStats() {
    try {
      // Check if pool is available
      if (!this.pool) {
        console.log('⚠️ Database pool not available, returning default stats');
        return {
          total_conversations: 0,
          active_ai: 0,
          active_employee: 0,
          ended: 0,
          last_24h: 0,
          last_7d: 0
        };
      }

      const query = `
        SELECT 
          COUNT(*) as total_conversations,
          COUNT(CASE WHEN status = 'ai_responding' THEN 1 END) as active_ai,
          COUNT(CASE WHEN status = 'employee_responding' THEN 1 END) as active_employee,
          COUNT(CASE WHEN status = 'ended' THEN 1 END) as ended,
          COUNT(CASE WHEN created_at >= NOW() - INTERVAL '24 hours' THEN 1 END) as last_24h,
          COUNT(CASE WHEN created_at >= NOW() - INTERVAL '7 days' THEN 1 END) as last_7d
        FROM ${this.tablePrefix}chatbot_conversations
      `;
      
      const client = await this.pool.connect();
      
      // Set session parameters for PgBouncer
      if (dbConfig.statement_timeout) {
        await client.query(`SET statement_timeout = ${dbConfig.statement_timeout}`);
      }
      
      const result = await client.query(query);
      client.release();
      
      return result.rows[0];
    } catch (error) {
      console.error('❌ Error getting conversation stats:', error.message);
      
      // Don't log the full error details repeatedly to avoid spam
      if (error.code === 'ECONNREFUSED') {
        console.log('⚠️ Database connection refused - check your connection string and network');
      }
      
      return {
        total_conversations: 0,
        active_ai: 0,
        active_employee: 0,
        ended: 0,
        last_24h: 0,
        last_7d: 0
      };
    }
  }

  async logAnalytics(conversationId, eventType, eventData = {}) {
    try {
      const query = `
        INSERT INTO ${this.tablePrefix}chatbot_analytics 
        (conversation_id, event_type, event_data) 
        VALUES ($1, $2, $3)
      `;
      
      const client = await this.pool.connect();
      await client.query(query, [
        conversationId, eventType, JSON.stringify(eventData)
      ]);
      client.release();
      
      return true;
    } catch (error) {
      console.error('❌ Error logging analytics:', error.message);
      return false;
    }
  }

  // Delete conversation by ID (will cascade delete messages and analytics)
  async deleteConversation(conversationId) {
    try {
      const query = `
        DELETE FROM ${this.tablePrefix}chatbot_conversations 
        WHERE id = $1
      `;
      
      const client = await this.pool.connect();
      
      // Set session parameters for PgBouncer
      if (dbConfig.statement_timeout) {
        await client.query(`SET statement_timeout = ${dbConfig.statement_timeout}`);
      }
      
      const result = await client.query(query, [conversationId]);
      client.release();
      
      if (result.rowCount > 0) {
        console.log(`✅ Deleted conversation: ${conversationId}`);
        return { success: true, deletedCount: result.rowCount };
      } else {
        console.log(`⚠️ Conversation not found: ${conversationId}`);
        return { success: false, error: 'Conversation not found' };
      }
    } catch (error) {
      console.error('❌ Error deleting conversation:', error.message);
      return { success: false, error: error.message };
    }
  }

  // Delete all conversations for a specific user
  async deleteUserConversations(userId) {
    try {
      const query = `
        DELETE FROM ${this.tablePrefix}chatbot_conversations 
        WHERE user_id = $1
      `;
      
      const client = await this.pool.connect();
      
      // Set session parameters for PgBouncer
      if (dbConfig.statement_timeout) {
        await client.query(`SET statement_timeout = ${dbConfig.statement_timeout}`);
      }
      
      const result = await client.query(query, [userId]);
      client.release();
      
      console.log(`✅ Deleted ${result.rowCount} conversations for user: ${userId}`);
      return { success: true, deletedCount: result.rowCount };
    } catch (error) {
      console.error('❌ Error deleting user conversations:', error.message);
      return { success: false, error: error.message };
    }
  }

  // Delete conversations by date range
  async deleteConversationsByDateRange(startDate, endDate) {
    try {
      console.log(`🗄️ Deleting conversations between ${startDate} and ${endDate}`);
      
      const query = `
        DELETE FROM ${this.tablePrefix}chatbot_conversations 
        WHERE created_at >= $1 AND created_at <= $2
      `;
      
      console.log(`📝 SQL Query: ${query}`);
      console.log(`📝 Parameters: [${startDate}, ${endDate}]`);
      
      const client = await this.pool.connect();
      
      // Set session parameters for PgBouncer
      if (dbConfig.statement_timeout) {
        await client.query(`SET statement_timeout = ${dbConfig.statement_timeout}`);
      }
      
      const result = await client.query(query, [startDate, endDate]);
      client.release();
      
      console.log(`✅ Deleted ${result.rowCount} conversations between ${startDate} and ${endDate}`);
      return { success: true, deletedCount: result.rowCount };
    } catch (error) {
      console.error('❌ Error deleting conversations by date range:', error.message);
      return { success: false, error: error.message };
    }
  }

  // Delete conversations by status
  async deleteConversationsByStatus(status) {
    try {
      const query = `
        DELETE FROM ${this.tablePrefix}chatbot_conversations 
        WHERE status = $1
      `;
      
      const client = await this.pool.connect();
      
      // Set session parameters for PgBouncer
      if (dbConfig.statement_timeout) {
        await client.query(`SET statement_timeout = ${dbConfig.statement_timeout}`);
      }
      
      const result = await client.query(query, [status]);
      client.release();
      
      console.log(`✅ Deleted ${result.rowCount} conversations with status: ${status}`);
      return { success: true, deletedCount: result.rowCount };
    } catch (error) {
      console.error('❌ Error deleting conversations by status:', error.message);
      return { success: false, error: error.message };
    }
  }

  // Delete old conversations (older than specified days)
  async deleteOldConversations(daysOld) {
    try {
      const query = `
        DELETE FROM ${this.tablePrefix}chatbot_conversations 
        WHERE created_at < NOW() - INTERVAL '${daysOld} days'
      `;
      
      const client = await this.pool.connect();
      
      // Set session parameters for PgBouncer
      if (dbConfig.statement_timeout) {
        await client.query(`SET statement_timeout = ${dbConfig.statement_timeout}`);
      }
      
      const result = await client.query(query);
      client.release();
      
      console.log(`✅ Deleted ${result.rowCount} conversations older than ${daysOld} days`);
      return { success: true, deletedCount: result.rowCount };
    } catch (error) {
      console.error('❌ Error deleting old conversations:', error.message);
      return { success: false, error: error.message };
    }
  }

  // Get conversation count by user
  async getConversationCountByUser(userId) {
    try {
      const query = `
        SELECT COUNT(*) as count 
        FROM ${this.tablePrefix}chatbot_conversations 
        WHERE user_id = $1
      `;
      
      const client = await this.pool.connect();
      const result = await client.query(query, [userId]);
      client.release();
      
      return result.rows[0].count;
    } catch (error) {
      console.error('❌ Error getting conversation count by user:', error.message);
      return 0;
    }
  }

  // Save unanswered question
  async saveUnansweredQuestion(questionData) {
    try {
      const { conversationId, userQuestion, aiResponse, userIp, userAgent, pageUrl } = questionData;
      
      console.log('🔍 Saving unanswered question:', {
        conversationId,
        userQuestion: userQuestion.substring(0, 50) + '...',
        aiResponse: aiResponse.substring(0, 50) + '...',
        userIp,
        userAgent: userAgent ? userAgent.substring(0, 50) + '...' : null,
        pageUrl
      });
      
      // First, check if the table exists and get its structure
      const client = await this.pool.connect();
      
      // Set session parameters for PgBouncer
      if (dbConfig.statement_timeout) {
        await client.query(`SET statement_timeout = ${dbConfig.statement_timeout}`);
      }
      
      // Check if table exists
      const tableCheckQuery = `
        SELECT EXISTS (
          SELECT FROM information_schema.tables 
          WHERE table_name = '${this.tablePrefix}chatbot_unanswered_questions'
        )
      `;
      
      const tableExists = await client.query(tableCheckQuery);
      console.log('🔍 Table exists check:', tableExists.rows[0].exists);
      
      if (!tableExists.rows[0].exists) {
        console.log('🔧 Table does not exist, creating it...');
        await this.createTables();
      } else {
        // Get table structure
        const structureQuery = `
          SELECT column_name, data_type 
          FROM information_schema.columns 
          WHERE table_name = '${this.tablePrefix}chatbot_unanswered_questions'
          ORDER BY ordinal_position
        `;
        
        const structure = await client.query(structureQuery);
        console.log('🔍 Table structure:', structure.rows);
        
        // Check if the required columns exist
        const hasUserQuestion = structure.rows.some(row => row.column_name === 'user_question');
        const hasAiResponse = structure.rows.some(row => row.column_name === 'ai_response');
        
        if (!hasUserQuestion || !hasAiResponse) {
          console.log('🔧 Table exists but missing required columns, recreating...');
          // Drop and recreate the table
          await client.query(`DROP TABLE IF EXISTS ${this.tablePrefix}chatbot_unanswered_questions`);
          await this.createTables();
        }
      }
      
      const query = `
        INSERT INTO ${this.tablePrefix}chatbot_unanswered_questions 
        (conversation_id, user_question, ai_response, user_ip, user_agent, page_url) 
        VALUES ($1, $2, $3, $4, $5, $6)
      `;
      
      await client.query(query, [
        conversationId, userQuestion, aiResponse, userIp, userAgent, pageUrl
      ]);
      
      client.release();
      console.log(`✅ Unanswered question saved for conversation: ${conversationId}`);
      return true;
    } catch (error) {
      console.error('❌ Error saving unanswered question:', error.message);
      console.error('❌ Full error:', error);
      return false;
    }
  }

  // Get unanswered questions
  async getUnansweredQuestions(limit = 50, offset = 0, status = 'unanswered') {
    try {
      const query = `
        SELECT uq.*, c.user_id, c.created_at as conversation_created_at
        FROM ${this.tablePrefix}chatbot_unanswered_questions uq
        LEFT JOIN ${this.tablePrefix}chatbot_conversations c ON uq.conversation_id = c.id
        WHERE uq.status = $1
        ORDER BY uq.created_at DESC
        LIMIT $2 OFFSET $3
      `;
      
      console.log('🔍 Getting unanswered questions:', {
        status,
        limit,
        offset,
        query: query.replace(/\s+/g, ' ').trim()
      });
      
      const client = await this.pool.connect();
      
      // Set session parameters for PgBouncer
      if (dbConfig.statement_timeout) {
        await client.query(`SET statement_timeout = ${dbConfig.statement_timeout}`);
      }
      
      const result = await client.query(query, [status, limit, offset]);
      client.release();
      
      console.log(`🔍 Found ${result.rows.length} unanswered questions`);
      return result.rows;
    } catch (error) {
      console.error('❌ Error getting unanswered questions:', error.message);
      console.error('❌ Full error:', error);
      return [];
    }
  }

  // Update unanswered question status
  async updateUnansweredQuestionStatus(questionId, status, answeredBy = null, answerText = null) {
    try {
      const query = `
        UPDATE ${this.tablePrefix}chatbot_unanswered_questions 
        SET status = $1, answered_by = $2, answer_text = $3, updated_at = CURRENT_TIMESTAMP
        WHERE id = $4
      `;
      
      const client = await this.pool.connect();
      
      // Set session parameters for PgBouncer
      if (dbConfig.statement_timeout) {
        await client.query(`SET statement_timeout = ${dbConfig.statement_timeout}`);
      }
      
      await client.query(query, [status, answeredBy, answerText, questionId]);
      client.release();
      
      console.log(`✅ Unanswered question ${questionId} status updated to: ${status}`);
      return true;
    } catch (error) {
      console.error('❌ Error updating unanswered question status:', error.message);
      return false;
    }
  }

  // Get unanswered questions count
  async getUnansweredQuestionsCount(status = 'unanswered') {
    try {
      const query = `
        SELECT COUNT(*) as count 
        FROM ${this.tablePrefix}chatbot_unanswered_questions 
        WHERE status = $1
      `;
      
      const client = await this.pool.connect();
      
      // Set session parameters for PgBouncer
      if (dbConfig.statement_timeout) {
        await client.query(`SET statement_timeout = ${dbConfig.statement_timeout}`);
      }
      
      const result = await client.query(query, [status]);
      client.release();
      
      return parseInt(result.rows[0].count);
    } catch (error) {
      console.error('❌ Error getting unanswered questions count:', error.message);
      return 0;
    }
  }

  // Update conversation mobile number
  async updateConversationMobileNumber(conversationId, mobileNumber) {
    try {
      const query = `
        UPDATE ${this.tablePrefix}chatbot_conversations 
        SET user_mobile_number = $1, updated_at = CURRENT_TIMESTAMP
        WHERE id = $2
      `;
      
      const client = await this.pool.connect();
      
      // Set session parameters for PgBouncer
      if (dbConfig.statement_timeout) {
        await client.query(`SET statement_timeout = ${dbConfig.statement_timeout}`);
      }
      
      await client.query(query, [mobileNumber, conversationId]);
      client.release();
      
      console.log(`✅ Mobile number updated for conversation: ${conversationId}`);
      return true;
    } catch (error) {
      console.error('❌ Error updating mobile number:', error.message);
      return false;
    }
  }

  async close() {
    if (this.pool) {
      await this.pool.end();
      console.log('✅ PostgreSQL database connection closed');
    }
  }
}

export default DatabaseManager;
