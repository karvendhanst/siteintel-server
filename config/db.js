import mongoose from 'mongoose';

export const connectDB = async () => {
  if (process.env.BILLING_ENFORCE_ANALYTICS === 'true') mongoose.set('transactionAsyncLocalStorage', true);
  const uri = process.env.MONGO_URL || process.env.MONGODB_URL || process.env.MONGODB_URI;

  if (!uri) {
    console.error('[siteintel] MONGO_URL is missing from environment variables.');
    return;
  }

  try {
    mongoose.connection.on('connected', () => {
      console.log('[analytics] Mongoose connection established.');
    });

    mongoose.connection.on('error', (err) => {
      console.error('[analytics] Mongoose connection error:', err.message);
    });

    mongoose.connection.on('disconnected', () => {
      console.warn('[analytics] Mongoose connection lost.');
    });

    const conn = await mongoose.connect(uri);
    console.log('[analytics] Connected to MongoDB host:', conn.connection.host);
  } catch (error) {
    console.error('[analytics] Database connection failed:', error.message);
  }
};
