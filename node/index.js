const express = require('express');
const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode');
const cors = require('cors');
const fs = require('fs').promises;
const path = require('path');

const app = express();
app.use(cors());
app.use(express.json());

// Client state
let client = null;
let isInitializing = false;
let isAuthenticated = false;
let currentQR = '';
let qrGenerating = false;
let lastError = null;
let connectionState = 'disconnected';

// Configuration
const CONFIG = {
    retryDelay: 2000,
    sessionCleanupDelay: 1000,
    clientOptions: {
        authStrategy: new LocalAuth({
            clientId: "client-one",
            dataPath: path.join(__dirname, '.wwebjs_auth')
        }),
        puppeteer: {
            args: ['--no-sandbox', '--disable-setuid-sandbox'],
            headless: true
        }
    }
};

async function cleanSession() {
    const sessionDir = path.join(__dirname, '.wwebjs_auth/session');
    try {
        await fs.rm(sessionDir, { recursive: true, force: true });
        console.log('Session cleaned successfully');
    } catch (err) {
        console.log('Session cleanup error:', err);
        lastError = err.message;
    }
}

async function destroyClient() {
    if (client) {
        try {
            await client.destroy();
            console.log('Client destroyed successfully');
        } catch (err) {
            console.error('Error destroying client:', err);
            lastError = err.message;
        }
        client = null;
    }
}

async function initializeClient() {
    if (isInitializing) {
        console.log('Client initialization already in progress');
        return;
    }

    isInitializing = true;
    connectionState = 'initializing';
    lastError = null;

    try {
        console.log('Starting client initialization');
        await destroyClient();
        await cleanSession();

        client = new Client(CONFIG.clientOptions);

        // QR Code Event
        client.on('qr', async (qr) => {
            try {
                console.log('New QR code received');
                qrGenerating = true;
                isAuthenticated = false;
                currentQR = await qrcode.toDataURL(qr);
                connectionState = 'waiting_for_scan';
            } catch (err) {
                console.error('Error generating QR code:', err);
                lastError = err.message;
            } finally {
                qrGenerating = false;
            }
        });

        // Ready Event
        client.on('ready', () => {
            console.log('WhatsApp client is ready');
            isAuthenticated = true;
            currentQR = '';
            connectionState = 'connected';
            lastError = null;
        });

        // Disconnected Event
        client.on('disconnected', async (reason) => {
            console.log('WhatsApp client disconnected:', reason);
            connectionState = 'disconnected';
            isAuthenticated = false;
            
            // Keep QR code briefly to avoid flashing
            await new Promise(resolve => setTimeout(resolve, CONFIG.sessionCleanupDelay));
            
            await cleanSession();
            setTimeout(() => {
                if (connectionState === 'disconnected') {
                    initializeClient();
                }
            }, CONFIG.retryDelay);
        });

        // Authentication Failure Event
        client.on('auth_failure', async (reason) => {
            console.log('WhatsApp authentication failed:', reason);
            connectionState = 'auth_failed';
            isAuthenticated = false;
            lastError = 'Authentication failed';
            
            await new Promise(resolve => setTimeout(resolve, CONFIG.sessionCleanupDelay));
            
            await cleanSession();
            setTimeout(() => {
                if (connectionState === 'auth_failed') {
                    initializeClient();
                }
            }, CONFIG.retryDelay);
        });

        // Loading Screen Event
        client.on('loading_screen', (percent, message) => {
            console.log('Loading screen:', percent, '%', message);
            connectionState = 'loading';
        });

        // Initialize Client
        console.log('Initializing WhatsApp client...');
        await client.initialize();
        
    } catch (err) {
        console.error('Client initialization error:', err);
        connectionState = 'error';
        lastError = err.message;
        
        setTimeout(() => {
            if (connectionState === 'error') {
                initializeClient();
            }
        }, CONFIG.retryDelay);
    } finally {
        isInitializing = false;
    }
}

// Initialize on startup
initializeClient();

// Graceful shutdown
process.on('SIGINT', async () => {
    console.log('Shutting down...');
    await destroyClient();
    process.exit(0);
});

// Routes
app.get('/status', (req, res) => {
    res.json({
        isAuthenticated,
        qrCode: isAuthenticated ? null : currentQR,
        state: connectionState,
        isInitializing,
        qrGenerating,
        lastError
    });
});

app.post('/send-message', async (req, res) => {
    if (!isAuthenticated || !client) {
        return res.status(401).json({ 
            error: 'WhatsApp not authenticated',
            state: connectionState
        });
    }

    try {
        const { phone, message } = req.body;
        if (!phone || !message) {
            return res.status(400).json({ 
                error: 'Phone and message are required' 
            });
        }

        const formattedPhone = `${phone}@c.us`;
        await client.sendMessage(formattedPhone, message);
        res.json({ 
            success: true,
            state: connectionState
        });
    } catch (error) {
        console.error('Send message error:', error);
        res.status(500).json({ 
            error: error.message,
            state: connectionState
        });
    }
});

// Health check endpoint
app.get('/health', (req, res) => {
    res.json({
        status: 'ok',
        timestamp: new Date().toISOString(),
        state: connectionState,
        isAuthenticated,
        hasClient: !!client
    });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});