const express = require('express');
const cors = require('cors');
const bodyParser = require('body-parser');

const app = express();

// Middleware
app.use(cors());
app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: true }));

// In-memory storage
const users = new Map();
const sessions = new Map();
const payments = [];

// Generate unique ID
function generateId() {
  return Date.now().toString(36) + Math.random().toString(36).substr(2);
}

// ============================================
// DEVICE VERIFICATION
// ============================================

app.post('/api/verify-device', (req, res) => {
  const { deviceId, macAddress } = req.body;
  
  if (!deviceId || !macAddress) {
    return res.status(400).json({ 
      success: false, 
      error: 'Device ID and MAC address required' 
    });
  }

  const userId = `${macAddress}_${deviceId}`;
  let user = users.get(userId);
  
  if (!user) {
    user = {
      userId,
      deviceId,
      macAddress,
      registeredAt: Date.now(),
      appOpenedAt: Date.now(),
      verificationComplete: false,
      wifiTimeMinutes: 0,
      totalTimeEarned: 0
    };
    users.set(userId, user);
  }
  
  console.log(`✅ Device registered: ${userId}`);
  
  return res.json({
    success: true,
    userId,
    message: 'Keep app open for 5 minutes',
    timeRequired: 300
  });
});

app.get('/api/verify-status/:userId', (req, res) => {
  const { userId } = req.params;
  const user = users.get(userId);
  
  if (!user) {
    return res.status(404).json({ 
      success: false, 
      error: 'User not found' 
    });
  }
  
  const timeElapsed = Math.floor((Date.now() - user.appOpenedAt) / 1000);
  const verified = timeElapsed >= 300;
  
  if (verified && !user.verificationComplete) {
    user.verificationComplete = true;
    user.wifiTimeMinutes = 180;
    user.totalTimeEarned = 180;
    users.set(userId, user);
    
    console.log(`🎉 User verified: ${userId} - Granted 3 hours`);
  }
  
  return res.json({
    success: true,
    verified: user.verificationComplete,
    timeElapsed,
    timeRemaining: Math.max(0, 300 - timeElapsed),
    wifiTimeMinutes: user.wifiTimeMinutes
  });
});

// ============================================
// WIFI ACCESS MANAGEMENT
// ============================================

app.post('/api/grant-access', (req, res) => {
  const { userId, minutes, source } = req.body;
  const user = users.get(userId);
  
  if (!user) {
    return res.status(404).json({ 
      success: false, 
      error: 'User not found' 
    });
  }
  
  user.wifiTimeMinutes += minutes;
  user.totalTimeEarned += minutes;
  users.set(userId, user);
  
  const sessionId = generateId();
  const expiresAt = Date.now() + (minutes * 60 * 1000);
  
  sessions.set(sessionId, {
    sessionId,
    userId,
    macAddress: user.macAddress,
    startedAt: Date.now(),
    expiresAt,
    minutes,
    source,
    active: true
  });
  
  console.log(`✅ Access granted: ${userId} - ${minutes} minutes from ${source}`);
  
  return res.json({
    success: true,
    sessionId,
    expiresAt,
    minutes,
    totalTime: user.wifiTimeMinutes,
    message: `Access granted for ${minutes} minutes`
  });
});

app.get('/api/session/:userId', (req, res) => {
  const { userId } = req.params;
  const user = users.get(userId);
  
  if (!user) {
    return res.status(404).json({ success: false, error: 'User not found' });
  }
  
  let activeSession = null;
  for (const session of sessions.values()) {
    if (session.userId === userId && 
        session.active && 
        Date.now() < session.expiresAt) {
      activeSession = session;
      break;
    }
  }
  
  if (activeSession) {
    const remainingMinutes = Math.ceil((activeSession.expiresAt - Date.now()) / 60000);
    return res.json({
      success: true,
      active: true,
      remainingMinutes,
      expiresAt: activeSession.expiresAt
    });
  }
  
  return res.json({
    success: true,
    active: false,
    remainingMinutes: 0
  });
});

// ============================================
// CPA NETWORK POSTBACK
// ============================================

app.all('/api/offer-postback', (req, res) => {
  const params = { ...req.query, ...req.body };
  
  console.log('📥 Offer postback received:', params);
  
  const { 
    user_id,
    subid,
    offer_id,
    payout,
    status,
    transaction_id 
  } = params;
  
  const userId = user_id || subid;
  
  if (!userId) {
    console.log('❌ No user_id in postback');
    return res.status(400).send('Missing user_id');
  }
  
  const isCompleted = status === 'completed' || status === '1' || status === 'true';
  
  if (!isCompleted) {
    console.log(`⏳ Offer not completed yet: ${userId}`);
    return res.status(200).send('OK');
  }
  
  let minutes = 30;
  const payoutAmount = parseFloat(payout) || 0;
  
  if (payoutAmount >= 0.50) {
    minutes = 180;
  } else if (payoutAmount >= 0.20) {
    minutes = 60;
  }
  
  const user = users.get(userId);
  if (user) {
    user.wifiTimeMinutes += minutes;
    user.totalTimeEarned += minutes;
    users.set(userId, user);
    
    console.log(`✅ Offer completed: ${userId} earned ${minutes} minutes`);
  } else {
    console.log(`⚠️ User not found: ${userId}`);
  }
  
  return res.status(200).send('OK');
});

// ============================================
// PAYMENT VERIFICATION
// ============================================

app.post('/api/submit-payment', (req, res) => {
  const { userId, amount, reference, method } = req.body;
  
  const minutesMap = {
    2: 30,
    5: 180,
    15: 1440
  };
  
  const minutes = minutesMap[amount];
  
  if (!minutes) {
    return res.status(400).json({ 
      success: false, 
      error: 'Invalid amount. Use 2, 5, or 15 pesos' 
    });
  }
  
  const paymentId = generateId();
  const payment = {
    paymentId,
    userId,
    amount,
    minutes,
    reference,
    method,
    status: 'pending',
    submittedAt: Date.now()
  };
  
  payments.push(payment);
  
  console.log(`💰 Payment submitted: ${paymentId} - ₱${amount} for ${minutes} minutes`);
  
  return res.json({
    success: true,
    paymentId,
    message: 'Payment submitted. Waiting for verification.',
    status: 'pending'
  });
});

app.post('/api/verify-payment', (req, res) => {
  const { paymentId, approved } = req.body;
  
  const payment = payments.find(p => p.paymentId === paymentId);
  
  if (!payment) {
    return res.status(404).json({ success: false, error: 'Payment not found' });
  }
  
  if (approved) {
    payment.status = 'approved';
    payment.approvedAt = Date.now();
    
    const user = users.get(payment.userId);
    if (user) {
      user.wifiTimeMinutes += payment.minutes;
      user.totalTimeEarned += payment.minutes;
      users.set(user.userId, user);
      
      console.log(`✅ Payment approved: ${paymentId} - ${payment.minutes} minutes granted`);
    }
    
    return res.json({
      success: true,
      message: 'Payment approved and access granted'
    });
  } else {
    payment.status = 'rejected';
    payment.rejectedAt = Date.now();
    
    console.log(`❌ Payment rejected: ${paymentId}`);
    
    return res.json({
      success: true,
      message: 'Payment rejected'
    });
  }
});

app.get('/api/pending-payments', (req, res) => {
  const pending = payments.filter(p => p.status === 'pending');
  return res.json({
    success: true,
    payments: pending
  });
});

// ============================================
// ADMIN ENDPOINTS
// ============================================

app.get('/api/admin/stats', (req, res) => {
  const now = Date.now();
  
  const activeSessions = Array.from(sessions.values()).filter(s => 
    s.active && now < s.expiresAt
  );
  
  const stats = {
    totalUsers: users.size,
    verifiedUsers: Array.from(users.values()).filter(u => u.verificationComplete).length,
    activeSessions: activeSessions.length,
    totalSessions: sessions.size,
    pendingPayments: payments.filter(p => p.status === 'pending').length,
    totalRevenue: payments
      .filter(p => p.status === 'approved')
      .reduce((sum, p) => sum + p.amount, 0)
  };
  
  return res.json(stats);
});

app.get('/api/admin/users', (req, res) => {
  const userList = Array.from(users.values()).map(u => ({
    userId: u.userId,
    deviceId: u.deviceId,
    macAddress: u.macAddress,
    verified: u.verificationComplete,
    wifiTime: u.wifiTimeMinutes,
    totalEarned: u.totalTimeEarned,
    registered: new Date(u.registeredAt).toISOString()
  }));
  
  return res.json({
    success: true,
    users: userList
  });
});

app.get('/api/admin/sessions', (req, res) => {
  const now = Date.now();
  
  const sessionList = Array.from(sessions.values()).map(s => ({
    sessionId: s.sessionId,
    userId: s.userId,
    macAddress: s.macAddress,
    minutes: s.minutes,
    source: s.source,
    active: s.active && now < s.expiresAt,
    remainingMinutes: Math.ceil((s.expiresAt - now) / 60000),
    started: new Date(s.startedAt).toISOString(),
    expires: new Date(s.expiresAt).toISOString()
  }));
  
  return res.json({
    success: true,
    sessions: sessionList
  });
});

// ============================================
// CLEANUP
// ============================================

setInterval(() => {
  const now = Date.now();
  let cleaned = 0;
  
  for (const [sessionId, session] of sessions.entries()) {
    if (now > session.expiresAt && session.active) {
      session.active = false;
      cleaned++;
      console.log(`⏰ Session expired: ${sessionId}`);
    }
  }
  
  if (cleaned > 0) {
    console.log(`🧹 Cleaned ${cleaned} expired sessions`);
  }
}, 60000);

// ============================================
// START SERVER
// ============================================

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
  console.log('');
  console.log('🚀 DenzkiFreeWiFi Backend Server Started!');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log(`📡 Server running on: http://localhost:${PORT}`);
  console.log('');
  console.log('📋 Available Endpoints:');
  console.log(`   POST   /api/verify-device`);
  console.log(`   GET    /api/verify-status/:userId`);
  console.log(`   POST   /api/grant-access`);
  console.log(`   GET    /api/session/:userId`);
  console.log(`   ALL    /api/offer-postback`);
  console.log(`   POST   /api/submit-payment`);
  console.log(`   POST   /api/verify-payment`);
  console.log(`   GET    /api/pending-payments`);
  console.log(`   GET    /api/admin/stats`);
  console.log(`   GET    /api/admin/users`);
  console.log(`   GET    /api/admin/sessions`);
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('');
});